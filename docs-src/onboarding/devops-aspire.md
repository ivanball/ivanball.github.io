# Aspire Orchestration and Containers

This chapter teaches how the MMCA.ADC system goes from a single `dotnet run` on your workstation to a
running stack of six .NET processes, four containers (SQL Server, a broker, a cache and a mail
interceptor) and a dashboard.
You will learn which resources the AppHost provisions and why, how service discovery and health-based
startup ordering wire everything together, which probe each resource carries and why the choice of
probe is load-bearing, what service defaults each service host gets from the framework's
`MMCA.Common.Aspire` package (there is no ADC-local `ServiceDefaults` project), how the two
`MMCA.Common.Aspire*` framework packages embed that machinery at the framework level, and how each
deployable is packaged into its Docker image. By the end you should be able to follow a `WithReference`
edge from first principles and explain local-to-cloud parity without looking at any other document.

Cross-references: [primer §1, the big picture](00-primer.md#1-the-big-picture),
[primer §2, architectural styles](00-primer.md#2-architectural-styles-this-codebase-commits-to),
and the per-type reference in [group 16, Aspire orchestration and service defaults](group-16-aspire-orchestration.md).

---

## The one-command local run

```
dotnet run --project Source/Hosting/MMCA.ADC.AppHost
```

That command brings up everything the application needs locally: four SQL Server databases, Redis,
RabbitMQ with management UI, a MailDev SMTP interceptor, four extracted microservice processes, a YARP
gateway pinned to `https://localhost:6001`, and the Blazor UI pinned to `https://localhost:6002`. The
Aspire dashboard, opened automatically, shows live logs, metrics, and distributed traces from every
process via an OTLP endpoint it injects into each one. No Docker Compose file is needed and no environment
variable has to be set by hand; the AppHost is the single source of truth for the local topology. One
secret is yours to supply: Identity's RSA key pair, which its `appsettings.json` marks
`SET-VIA-USER-SECRETS`.

One environment variable changes the shape of that stack. Setting `ADC_BROKER=servicebus` before the
run swaps RabbitMQ for the official Azure Service Bus emulator container, so the whole stack speaks the
same transport production speaks.
Unset is the default, and the comment above the switch in `Program.cs` is explicit about why: the emulator costs a second container plus a warm-up, which is not a price the
everyday inner loop should pay, but a developer chasing a transport-specific bug (entity-name limits,
topic and subscription provisioning through the admin plane, scheduled redelivery pacing) otherwise
could not reproduce it locally at all.

One operational caveat that no source file states: run that command in an **interactive terminal only**.
Launched from a background or non-interactive shell the AppHost stalls at control-plane init, so a
headless "verification run" hangs rather than failing (`MMCA.ADC/AGENTS.md`, the Build, Test, Run
section).

[Rubric §33, Developer Experience] assesses how quickly a new engineer becomes productive. A
single-command local run that matches production topology (same services, a database each, the same
broker on request) means the feedback loop is: edit, restart, observe real cross-service behavior, rather than
mocking everything and discovering integration bugs in CI. The `ADC_BROKER` opt-in is the same category
of decision applied to the one place where local and production genuinely diverge: parity is available
on demand rather than either always paid for or permanently missing.

---

## `MMCA.ADC.AppHost`, the orchestration project

> Source file: `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`
> Framework helpers: `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/` (`Extensions.cs`,
>   `BrokerSelection.cs`, `ServiceInfrastructureExtensions.cs`, `GatewayUiExtensions.cs`,
>   `IdentityLinkExtensions.cs`, `ServiceTokenExtensions.cs`, `OriginSigningExtensions.cs`,
>   `MmcaReplicas.cs`, `H2cHealthCheckExtensions.cs`)
> Project file: `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/MMCA.ADC.AppHost.csproj`

The AppHost carries no helper code of its own: `Program.cs` is its only C# file, and every wiring chain the AppHosts share is one call into `MMCA.Common.Aspire.Hosting`. What stays in
`Program.cs` is what only this application knows: its resource names, its databases, its gRPC edges and
its local-only switches. Its inline comments are the canonical explanation of the cross-service topology.

### Project identity

The `.csproj` is a plain `Microsoft.NET.Sdk` executable with `IsAspireHost` set.
Aspire 17 retired the `Aspire.AppHost.Sdk` project SDK, and the comment in the file records what
replaces it: `Aspire.Hosting.AppHost` brings the AppHost build targets and the orchestrator
wiring, and `Aspire.Hosting.Dotnet` brings `AddDotnetProject`. Three more hosting integrations are
referenced directly (`Aspire.Hosting.Redis`, `.SqlServer`, `.RabbitMQ`), plus
`MMCA.Common.Aspire.Hosting` for the framework helpers.

There are **no `ProjectReference`s**, and so no generated `Projects.*` types. Each service, the Gateway
and the UI is declared by its `.csproj` path through `AddDotnetProject`, for example
`builder.AddDotnetProject("notification", "../../Services/MMCA.ADC.Notification.Service/MMCA.ADC.Notification.Service.csproj", options => options.LaunchProfileName = "https")`. `.Build().RunAsync()` launches the dashboard and every declared
resource.

Building the project needs the matching Aspire CLI bundle (ASPIRE013): the build finds the CLI on `PATH`
or fetches the paired `aspire.cli` package through `dnx`. CI installs the CLI first
through MMCA.Common's `aspire-cli` composite action, in `MMCA.ADC/.github/workflows/e2e.yml`,
`deploy.yml` and `apphost-tests.yml`.

### Infrastructure containers

**SQL Server** is declared as a persistent container named `"sql"`. The
`ContainerLifetime.Persistent` option keeps the container alive across AppHost restarts, preserving
data and avoiding re-seeding during inner-loop development. Four databases
are carved from it:

```
adc-identity     ->  ADC_Identity      (Identity service)
adc-conference   ->  ADC_Conference    (Conference service)
adc-engagement   ->  ADC_Engagement    (Engagement service)
adc-notification ->  ADC_Notification  (Notification service)
```

One database per service is the direct implementation of [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) (database-per-service). No service
touches another service's database; no service races for another service's outbox rows. The long comment
above the declarations is the honest part: the
legacy single `AtlDevCon` database is deliberately not provisioned here, and it is gone in Azure too.
It was exported to a bacpac blob and dropped on 2026-09-02, so the template does not declare it,
and the bacpac itself was deleted on 2026-10-03, so there is no restore path; the template points at
`infra/DISASTER-RECOVERY.md` for the outcome (the archive note above the per-service databases in
`MMCA.ADC/infra/main.bicep`). These four databases are the entire application
data estate. Database-per-service is the topology everywhere, not a
local-development shortcut.

**Redis** is also persistent. Every service host uses it as the distributed cache behind
`ICacheService`, and Conference also keeps its output cache there. All four service hosts receive a reference to it and a wait on it through
`WithMmcaServiceInfrastructure` (below).

**The broker is chosen, not hardcoded.** One line picks it:

```csharp
var withBroker = builder.AddSelectedBroker("ADC_BROKER", sqlServer);
```

`AddSelectedBroker` lives in the framework (`BrokerSelection`); the
application passes only the name of its own selector variable. When that variable reads `servicebus`
(case-insensitive, the `ServiceBusSelection` constant) it provisions the
emulator with `AddServiceBusEmulatorBroker(sqlServer)`; otherwise a persistent RabbitMQ with
`AddMessageBroker()`. Either way it returns an attach delegate rather than a resource, because the two
`WithBroker` overloads take different resource types (`RabbitMQServerResource` and
`ServiceBusEmulatorResource`), so the
choice cannot be expressed as one variable handed to one call. `WithSelectedBroker` applies the delegate, and the class comment says what that buys: every
service's wiring chain reads the same single line, which stops a new service from quietly being wired
to the wrong broker. See [`BrokerSelection`](group-16-aspire-orchestration.md#brokerselection) for the
per-type entry.

`AddMessageBroker()` wraps `builder.AddRabbitMQ(name).WithManagementPlugin()` with the resource name
defaulting to `"rabbitmq"` (`DefaultBrokerResourceName`); the management plugin exposes the admin UI on a host port Aspire picks,
because no port is passed, so open it from its link in the dashboard.
`AddServiceBusEmulatorBroker(sqlServer)` provisions the official emulator image
`mcr.microsoft.com/azure-messaging/servicebus-emulator:2.0.1` and points it at
the **existing** SQL Server resource rather than starting a second engine, because the emulator stores
its state in SQL Server. It passes the server's host and password as `SQL_SERVER` and
`MSSQL_SA_PASSWORD`, and adds a `WaitFor(sqlServer)` because the emulator's first act is to create its
schema.

**MailDev** comes from a framework helper rather than an inline container declaration:

```csharp
var mailDev = builder.AddMailDev();
```

`AddMailDev` adds the MailDev container, pinned to image tag 3.0.0 (`MailDevImageTag`), with a persistent
lifetime and two **fixed** host ports: 1080 for the web UI and 1025 for SMTP (`MailDevHttpPort` /
`MailDevSmtpPort`, both taken from the shared `MailDevDefaults`). Fixed rather
than Aspire's dynamic ports because a developer opens the web UI by hand, and the SMTP port is what each
consumer's `Smtp:Port` setting names. Every service waits for MailDev but none
references it, because the address is a literal in configuration rather than a discovered one.

[Rubric §17, DevOps and Deployment] assesses whether the local environment closely mirrors
production. Persistent container lifetime means you are not starting from an empty database on every
run; the same SQL, broker and Redis containers back both development and the Aspire-driven E2E CI run,
so there is no "works on my machine" topology gap between developer and pipeline.

### Health-gated startup, and which resource carries which probe

This is the part of the AppHost that is easiest to skim past and most expensive to get wrong. A
`WaitFor` edge on its own only proves that the target **process started**. Adding a health check to the
target turns every existing `WaitFor` into "the app is up and answering". Every service resource in this
AppHost carries one; only the probe differs, because of the Kestrel profile each target serves, and the
`ServiceEndpointProfile` argument to `WithMmcaServiceInfrastructure` is what selects it
(the comment block above the gateway in `Program.cs` records all of this):

- **Notification** passes `ServiceEndpointProfile.Mixed` and so takes Aspire's stock
  `WithHttpHealthCheck("/alive")`. It runs the
  [ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed `Http1AndHttp2` profile on its default endpoint (`Notification.Service/appsettings.json`)
  so the SignalR WebSocket Upgrade works, which means Aspire's default HTTP/1.1 `HttpClient` gets a real
  answer. The probe names the `http` endpoint explicitly (`probeEndpointName: "http"`), because
  Notification declares more than one named Kestrel endpoint and the `grpc` one is `Http2`-only.
- **Identity, Conference and Engagement** pass `ServiceEndpointProfile.Http2Only` and so take
  `WithH2cHealthCheck()`.
  Those three run Kestrel `Http2`-only on cleartext (h2c prior knowledge) so gRPC clients negotiate
  HTTP/2 without TLS. A stock HTTP/1.1 probe is answered with a 400 ("An HTTP/1.x request was sent to an
  HTTP/2 only endpoint") rather than the health payload, so it would never turn healthy, and since the gateway and the UI `WaitFor` all four
  services an always-failing check would deadlock the whole stack at startup.

`WithH2cHealthCheck` lives in the framework (`H2cHealthCheckExtensions`). It issues the same GET over HTTP/2
with `RequestVersionExact`, registers the check under a key of the form `{resource}-h2c-{endpoint}`
(`CheckKey`), and then associates it with the resource,
because association and registration are two separate halves and a `WaitFor` gates only when both are
present. A second call for the same resource and endpoint is a no-op rather than a duplicate
registration, which the health-check service rejects at startup. The probe budget is two seconds
(`ProbeTimeout`) because Aspire polls the check for as long as a
dependent resource is waiting, and a probe slower than the poll interval turns the wait into a queue.
With no endpoint named it probes `DefaultEndpointName`, `http`.

The class comment also records a **rejected alternative** so it is not re-proposed. A deployed service already runs a dedicated HTTP/1.1 probe listener
driven by the `HealthProbe:Port` key, so injecting that key locally and pointing a stock probe at it
looks tempting. Doing so flips `ConfigureEndpointsWithHealthProbe` out of endpoint-defaults mode into
explicit-listener mode, whose `Listen` calls override the `ASPNETCORE_URLS` binding Aspire injects: the
service stops listening on its Aspire-allocated port and every co-hosted service collides on one fixed
port. The probe listener is a deployment-only construct.

The second half of the rule is which **path** the gate probes. Every service startup gate is `/alive`
(liveness), never `/health/ready`, and the reason is a cycle. Service readiness
includes the [ADR-025](https://ivanball.github.io/docs/adr/025-startup-warmup-readiness.html) warm-up gate, whose OIDC metadata task fetches the discovery document **through the
gateway**; the gateway in turn `WaitFor`s these services. A readiness gate there means each service
hammers the not-yet-started gateway with 30 second Polly timeouts until warm-up fails open at roughly
90 seconds. `WithMmcaServiceInfrastructure` therefore always probes liveness, and the default path in the framework helper is `/alive`
for the same reason (`DefaultProbePath`).

The gateway resource stays on `/alive` too (`WithMmcaGateway` hard-codes that probe, and its doc comment
gives the reason), because `/alive` proves Kestrel is serving, which is all
`ui.WaitFor(gateway)` needs. Its `downstream-{name}` probes are tagged `optional` and sit outside
`/health/ready` (see
[Readiness that reflects the edge's job](#readiness-that-reflects-the-edges-job)), but a startup gate on
any aggregate that fans out to the downstreams would let one unreachable service stop
`ui.WaitFor(gateway)` from ever releasing. That is the 2026-08-29 UI WaitFor wedge, from when the
gateway's readiness still included those probes, and how Store's run 33237319737 died before it: the
stack never became ready and a whole E2E run reported zero tests executed. Deployed environments own
their own probes, and the deployed gateway's readiness probe targets `/alive` as well (the gateway app's
probes in `MMCA.ADC/infra/main.bicep`). Only the UI, which nothing `WaitFor`s, gates on `/health/ready`
(`WithMmcaUi`).

[Rubric §29, Resilience and Business Continuity] assesses whether the system survives partial failure.
The liveness-versus-readiness split here is that rubric applied to startup: readiness is the correct
signal for a load balancer and the wrong one for a dependency graph, because readiness aggregates other
resources and a startup gate that aggregates its own waiters cannot converge.

### The `WithSQLServerDataSource` extension (and its Cosmos/SQLite siblings)

`WithSQLServerDataSource` is a framework extension method, not an AppHost-local helper. It lives in
`MMCA.Common.Aspire.Hosting`'s `Extensions` class. `WithMmcaServiceInfrastructure` calls it
first, so no ADC service calls it directly.

It is declared inside a C# `extension(...)` block rather than as a classic `this`-parameter static
method, which is why the receiver does not appear in the signature:

```csharp
extension(IResourceBuilder<DotnetProjectResource> service)
{
    public IResourceBuilder<DotnetProjectResource> WithSQLServerDataSource(
        IResourceBuilder<SqlServerDatabaseResource> database,
        string logicalName)
    {
        ArgumentNullException.ThrowIfNull(service);
        ArgumentNullException.ThrowIfNull(database);
        ThrowIfInvalidLogicalName(logicalName);

        return service
            .WithReference(database)
            .WaitFor(database)
            .WithEnvironment($"DataSources__{logicalName}__SQLServerConnectionString", database.Resource.ConnectionStringExpression);
    }
}
```

`ThrowIfInvalidLogicalName` rejects a blank name, or one carrying `:` or `__`, at AppHost time: such a name
would nest the connection string under another key and the service would bind no named data source.

The method injects the connection string **once**, and that single entry is the whole configuration. `DataSources__{logicalName}__SQLServerConnectionString` feeds the MMCA.Common
multi-database routing: entities whose logical source matches `logicalName` are routed to this database.
With no top-level connection string present, the one database a host declares this way also seeds its
`Default` source, so the framework's own tables, the `[Required]` validation and the readiness health
check all resolve from it, and the logical name collapses onto Default: one `SQLServerDbContext`
instance, one EF change tracker, one migrations set per service. The Azure side matches exactly: the
Bicep (`identityApp` in `MMCA.ADC/infra/main.bicep`) hands Identity only
`DataSources__Identity__SQLServerConnectionString` plus its migrations assembly and
`Outbox__DatabaseName`, with no top-level `ConnectionStrings__SQLServerConnectionString`
anywhere. The `WaitFor(database)` ensures the service process does not start until
SQL Server is healthy. Its PostgreSQL peer, `WithPostgreSQLDataSource`, has the
same shape and injects `DataSources__{logicalName}__PostgreSQLConnectionString`.

**Polyglot siblings ([ADR-018](https://ivanball.github.io/docs/adr/018-polyglot-persistence.html)).** Two more helpers wire Cosmos and SQLite.
Neither ADC nor Store calls them: they are the AppHost half of the polyglot-persistence extension points
ADR-018 keeps, so a module can place an entity on Cosmos or SQLite without new orchestration code.
MMCA.Common's own sample AppHost exercises the SQLite one
(`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests.SampleAppHost/Program.cs`), and
Helpdesk's template staging emits a `WithSqliteDataSource` or a `WithPostgreSQLDataSource` call,
depending on the database option (`MMCA.Helpdesk/build/templates/stage.ps1`).

- `WithCosmosDataSource(database, logicalName)` takes an
  `AzureCosmosDBDatabaseResource`, references it and waits for it, and injects two env vars,
  `DataSources__{logicalName}__CosmosConnectionString` and
  `DataSources__{logicalName}__CosmosDatabaseName` (Cosmos's `UseCosmos` takes the database name
  separately). It layers **on top of** `WithSQLServerDataSource` (a service uses Cosmos for one module
  alongside its SQL Server source).
- `WithSqliteDataSource(logicalName, filePath)` takes a file path (SQLite has no
  Aspire container resource) and injects `DataSources__{logicalName}__SqliteConnectionString`
  (`Data Source=<path>`). It adds no reference and no wait, because there is no resource to wait on.

### The four service hosts and their wiring

Services are declared in this order: Notification, Engagement, Conference, Identity. Declaration order
matters because the cross-service references, the gateway and the UI are added after all four are
declared. Each service is one
`AddDotnetProject` plus one framework call:

```csharp
var engagementService = builder.AddDotnetProject(
        "engagement",
        "../../Services/MMCA.ADC.Engagement.Service/MMCA.ADC.Engagement.Service.csproj",
        options => options.LaunchProfileName = "https")
    .WithMmcaServiceInfrastructure(engagementDb, "Engagement", redis, mailDev, withBroker, ServiceEndpointProfile.Http2Only);
```

`LaunchProfileName = "https"` selects the HTTPS launch profile from `launchSettings.json` so Aspire
registers both HTTP and HTTPS endpoints for service discovery.
`WithMmcaServiceInfrastructure` is the chain every extracted service shares, applied in a fixed order:
`WithSQLServerDataSource(database, logicalName)` (its own database plus a wait on it), `WithReference(cache)`,
`WithSelectedBroker(attachBroker)`, `WaitFor(cache)`, `WaitFor(mailServer)`, then the startup probe the
profile selects. Two things it deliberately does not do: it
marks no endpoint external, because a backend service is reached through the gateway (a host that needs
one service reachable directly chains `WithExternalHttpEndpoints()` after the call), and it references
no project resource, so the AppHost's project-to-project edge set is exactly what `Program.cs` declares
itself. Host-specific additions (seeding switches, cross-service references, E2E keys) chain after it.

`WithSelectedBroker` resolves to one of the two `WithBroker` overloads. The RabbitMQ one
chains `.WithReference(broker).WaitFor(broker).WithEnvironment("MessageBus__Provider", "RabbitMq")`. The emulator one sets
`MessageBus__Provider=AzureServiceBus` plus two more variables:
`MessageBus__ConnectionString` (which ends in `UseDevelopmentEmulator=true`, the marker the framework's
own Azure Service Bus transport keys its emulator branch off) and
`MessageBus__EmulatorAdminEndpoint`, the management-plane address that transport needs to build its
administration client. That branch only exists in a service that registered the transport: each ADC
service passes `RegisterBrokerTransports = services => services.AddAzureServiceBusTransport()` in its
`Program.cs`, and `AddBrokerMessaging` throws, naming the package and the call, when the selected
provider has no registered transport. Either way each service waits for the broker and gets the environment variable that makes `AddBrokerMessaging()` select the
transport. When that variable is absent (integration tests running via `WebApplicationFactory`),
`AddBrokerMessaging` short-circuits to in-process mode so existing tests continue to work without a real
broker. The two waits differ in strength: `ServiceBusEmulatorResource` declares no health check, so a wait
on the emulator proves only that its container runs, and the transport's receiver retries in the background
until the warm-up is over.

**Conference service** has one extra line:

```csharp
.WithEnvironment("Seeding__IncludeSampleConferenceData", "true")
```

This seeds sample speakers and sessions so the public browse grids are non-empty for the Playwright E2E
suite. The comment explicitly restricts this to local dev and E2E CI; production
leaves it unset, and the AppHost never runs in production at all.

**Identity service** carries two extras. `Seeding__IncludeSampleUsers=true` seeds the
well-known organizer/attendee accounts the Playwright suite logs in with; the comment restricts it to local dev and E2E CI so production creates no weak-credential
accounts. `WithE2eRsaKeys()` is a framework extension, not AppHost-local code: when
`E2E_JWT_PRIVATE_KEY_PEM` and `E2E_JWT_PUBLIC_KEY_PEM` are present in the AppHost's own environment
(injected by the `e2e.yml` workflow for the ephemeral CI keypair, generated at 3072 bits because that is
MMCA.Common's `Jwt:MinimumRsaKeySizeBits` floor, enforced outside Development) it maps them onto
`Jwt__RsaPrivateKeyPem`, `Jwt__RsaPublicKeyPem` and `Jwks__RsaPublicKeyPem` on the Identity resource. Without either variable the method returns the resource
untouched, so locally and in production user-secrets and Azure Key Vault are
used instead.

**The service-to-service token key** is the first of two symmetric keys the AppHost generates.
`AddServiceTokenSigningKey()` declares a generated secret parameter, and
`WithServiceTokenSigningKey` hands it to Identity, Engagement and
Notification: the HS256 key (`Grpc:ServiceToken`) for the gRPC calls that carry no
user token to forward. It is generated rather than read from user-secrets because three services must
hold it identically; Aspire keeps the generated value in this AppHost's user secrets, so it is never
committed, and production injects the Key Vault secret `Grpc--ServiceToken--SigningKey` instead.

**The origin-signing key** is the second. `AddOriginSigningKey()` declares another generated secret
parameter, persisted the same way, and `WithOriginSigning(key, enforceAfter)` hands it to all four
services. A background hop (a broker message, an outbox row, an internal-command row) carries an HMAC over
the identity it restores, so a party that can write to the broker or to a service database cannot run a
handler as a user it picks. The call sets `MessageBus__OriginSigning__Mode=Enforce` with an
`EnforceAfterUtc` of `2026-12-12T18:00:00Z`, the same instant production uses: an unsigned or altered
origin is refused from then on. Production signs with the Key Vault secret `origin-signing-key-adc1`,
which `deploy.yml` creates when it does not exist. The same four lines of `Program.cs` chain
`WithoutAnonymousRateLimit()`, which sets `RateLimiting__AnonymousPermitLimit=0`: the gateway's edge
limiter and the UI host already meter anonymous calls, so a second per-address window in each service is
not wanted, and the Bicep sets the same value. See
[`OriginSigningExtensions`](group-16-aspire-orchestration.md#originsigningextensions).

### gRPC cross-service references

Nine directed edges express the gRPC topology:

```csharp
// Notification -> Identity
notificationService.WithReference(identityService).WaitFor(identityService);
// Engagement -> Conference
engagementService.WithReference(conferenceService).WaitFor(conferenceService);
// Engagement -> Identity (verified-user lookup for the ticket roster)
engagementService.WithReference(identityService).WaitFor(identityService);
// Conference -> Engagement (reverse edge, deliberately no WaitFor)
conferenceService.WithReference(engagementService);
// Engagement -> Notification (live-channel push, deliberately no WaitFor)
engagementService.WithReference(notificationService);
// Identity -> Engagement, Notification and Conference (data-subject export aggregation, no WaitFor)
identityService.WithReference(engagementService);
identityService.WithReference(notificationService);
identityService.WithReference(conferenceService);
// Notification -> Conference (live-channel join gate, deliberately no WaitFor)
notificationService.WithReference(conferenceService);
```

`WithReference` on a project resource injects `services__{name}__http__0` (and `https__0`) environment
variables into the consumer. Each service's `Program.cs` registers its peers through the client methods of
the `*.Contracts` projects (`AddIdentityAttendeeClient`, `AddConferenceSessionValidationClient` and so on),
and each of those calls `AddTypedGrpcClient<T>(serviceName)`, which resolves `http://{name}` through
Aspire's service discovery. The two edges into Notification (Engagement's live-channel push and Identity's
export) target a **named** endpoint rather than the default one: Notification
keeps `Http1AndHttp2` on its default endpoint so the SignalR WebSocket Upgrade works and declares a
separate `Http2`-only `grpc` endpoint (8081 in the container, 5996 in Development), so the
reference injects `services__notification__grpc__0` and the client resolves `http://_grpc.notification`,
the default service name in `Notification.Contracts`.

The deliberate asymmetry in the Conference/Engagement pair is explained in the inline comment: bidirectional `WaitFor` would produce a circular wait and deadlock. Instead,
transient "peer not ready" gRPC errors during startup self-heal via the Polly retry and circuit-breaker
pipeline baked into `AddTypedGrpcClient`. Engagement waits for Conference as a best-effort ordering hint
since Conference is the heavier producer. Engagement's wait on Identity cannot
deadlock, because Identity is a leaf that waits on no service. The remaining edges
omit `WaitFor` too, each for its own reason: Engagement's live-channel publish is
fire-and-forget-with-logging; Engagement, Notification and Conference already depend
on Identity, so a reciprocal wait for the export aggregation would deadlock startup, and an unreachable
peer degrades only its own section of the export (the Engagement edge also carries the pending-invitation
lookup of Identity's sign-in link request, where a failed call is logged and no mail is sent); and the live-channel join gate
fails the join closed when the Conference lookup fails, so a join that finds Conference not up yet costs a
retry and never a wedged host. These are stock `WithReference` calls: MMCA.Common.Aspire.Hosting adds no gRPC-specific helper.

One more edge sits outside this list. `WithJwksDiscovery` (below) adds a reference to and a wait on
Identity for Notification, Engagement and Conference; for Conference that is its only edge to Identity.

What consumes those injected variables lives in a third package, `MMCA.Common.Grpc`. On the server side
`AddGrpcServiceDefaults()` registers `AddGrpc` with the `GrpcResultExceptionInterceptor` (mapping
`Result` failures to `RpcException`), turns detailed errors off, sets the 4 MiB message-size limit and adds
server reflection; `AddMmcaServiceHost` calls it for all four ADC services. On the client side
`AddTypedGrpcClient<TClient>(serviceName)` sets the address to
`http://{serviceName}`, which is HTTP/2 cleartext with prior knowledge, adds the
`JwtForwardingClientInterceptor` so an inbound bearer token rides along to the peer, puts a default deadline on a
unary call whose caller set none, removes the outbound-HTTP pipeline the service defaults put on every
factory client, forces a
`SocketsHttpHandler` (the global `ConfigureHttpClientDefaults` wrapper can otherwise defeat HTTP/2
negotiation) and applies a resilience pipeline whose values come from
the `Grpc`-prefixed members of `HttpResilienceDefaults`. Those members are the interesting part: their
timeouts are the east-west path's own (8 s per attempt, 20 s total, a 5 s default call deadline), sized from measured gRPC latency, while the retry budget is shared with the
outbound-HTTP path. The one retry fires only when the service could not be reached before the request was
sent (name resolution, connect, TLS), because every gRPC call is a POST and anything later may already have
run. The circuit-breaker shape is stated explicitly (failure ratio 0.5, minimum throughput
10, break duration 10 seconds) because an east-west gRPC call addresses a peer
directly and bypasses the gateway's destination health checks, so the breaker is the only thing that notices
a peer going bad. The h2c choice is not a shortcut. Per the comment on `AddTypedGrpcClient`, Aspire's endpoint discovery does not reliably
produce a `services__{name}__https__0` key for project resources, so the resolver falls back to `http`
regardless of the requested scheme, and the target must therefore serve HTTP/2 on its cleartext endpoint.

[Rubric §7, Microservices Architecture] assesses how cleanly services are decoupled and how
inter-service calls are managed. Declaring `WithReference` only for actual call edges (not broadcasting
every service to every other service) keeps the service-discovery injection minimal and makes the
topology readable as code.

[Rubric §29, Resilience and Business Continuity] assesses whether the system can survive partial
failures. The no-WaitFor choice on the reverse edges, combined with a resilience pipeline on the typed
gRPC clients, means two services that call each other can both start, and a call that finds its peer not
up yet is retried rather than fatal.

### The Gateway

```csharp
var gateway = builder.AddDotnetProject("gateway", "../../Hosts/MMCA.ADC.Gateway/MMCA.ADC.Gateway.csproj")
    .WithMmcaGateway(6001, notificationService, engagementService, conferenceService, identityService);
```

`WithMmcaGateway` adds a
`WithReference` and a `WaitFor` for each service in the order given, marks the gateway's endpoints
external, gates it on `/alive`, and pins its `https` endpoint to the port passed in. The gateway has no
data source, no Redis reference, and no broker attachment. It is stateless: no database, no cache, no
broker traffic. The four references are purely for Aspire service-discovery
injection: they make the gateway able to resolve `http://identity`, `http://conference`, and so on at
runtime through YARP's configured route table. The HTTPS endpoint is pinned to port 6001 because
the E2E suite and any other client outside Aspire cannot participate in its dynamic port allocation and
need one well-known URL. The MAUI native client is not one of them as shipped: its embedded
`appsettings.json` names the production gateway.

Aspire starts the gateway only once all four backend services answer `/alive`. The UI, which
in turn waits for the gateway and for each service, therefore starts last, a deliberate staging of the
startup sequence.

#### Why the gateway proxies JWKS discovery, and stamps the issuer

Identity runs `Http2`-only on cleartext (h2c prior knowledge) so gRPC clients can negotiate HTTP/2
without TLS. The downside is that the default JwtBearer backchannel `HttpClient` sends HTTP/1.1, which
a Kestrel `Http2`-only endpoint rejects. The local solution is `WithJwksDiscovery`, which sets
`Authentication__JwtBearer__Authority` to the **gateway's** HTTPS endpoint rather than Identity's:

```csharp
notificationService.WithJwksDiscovery(identityService, gateway);
engagementService.WithJwksDiscovery(identityService, gateway);
conferenceService.WithJwksDiscovery(identityService, gateway);
```

The gateway accepts both HTTP/1.1 and HTTP/2 via ALPN, and its `/.well-known/*` routes forward the
discovery fetch on to Identity over h2c internally. So the JwtBearer middleware's HTTP/1.1 metadata
fetch works end-to-end without any workaround on the services themselves.

The other half of that contract follows the JWKS wiring:

```csharp
identityService.WithIssuer(gateway);
```

`WithIssuer` sets `Jwt__Issuer` on Identity to the gateway's `https`
endpoint. The issuer Identity stamps into every token it signs has to be the same URL
its peers just discovered, or every cross-service call fails validation on the issuer claim. The
`appsettings` default hardcodes the pinned dev port for a standalone F5 run, so deriving the value from
the gateway resource means an Aspire run cannot mint wrong-issuer tokens if that port ever moves. Production sets the equivalent from the gateway's ACA FQDN as `Jwt__Issuer`
(`identityApp` in `MMCA.ADC/infra/main.bicep`).

Production does not route the discovery fetch through the gateway, and the split is deliberate. On
Conference, Engagement and Notification the Bicep sets `Authentication__JwtBearer__Authority` to the
Identity container app's internal address over plain HTTP, `http://<identity app>`, together with
`Authentication__JwtBearer__RequireHttpsMetadata=false`,
so the metadata fetch goes straight to Identity through Container Apps internal ingress; the framework
honors a configured `RequireHttpsMetadata=false` outside Development, with one startup warning, because
that internal ingress needs it (`MMCA.Common/AGENTS.md`, cross-service auth). The gateway hop is the
local answer to a local constraint: under Aspire a default backchannel cannot reach the cleartext
`Http2`-only endpoint directly. The Store AppHost records the same split beside its own
`WithJwksDiscovery` calls (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). The
consequence for testing is that the E2E stack exercises the gateway path, not the direct one that ships.

[Rubric §11, Security] assesses how credentials and tokens flow through the system. No symmetric
JWT secret is shared between services for user tokens; each non-Identity service fetches the RSA public
key dynamically. Locally, routing that fetch through the gateway keeps the internal topology (cleartext
h2c) invisible to callers, and deriving the issuer from the gateway resource keeps discovery and
issuance from drifting apart.

### The Blazor UI

```csharp
var ui = builder.AddDotnetProject("ui", "../../Hosts/UI/MMCA.ADC.UI.Web/MMCA.ADC.UI.Web.csproj", options => options.LaunchProfileName = "https")
    .WithMmcaUi(gateway, 6002, notificationService, engagementService, conferenceService, identityService);
```

`WithMmcaUi` marks the
UI's endpoints external, references and waits for the gateway, then **waits for** each service without
referencing it, gates on `/health/ready` and pins `https` to 6002. The services are waited for, not
referenced, because the UI calls every API through the gateway: a `services__{service}__*` variable in
the UI process would be a discovery name nothing resolves, and an edge production does not have, since
the UI container app is given only the gateway. One value travels the other
way: the call also sets `OAuth__UIBaseUrl` on the **gateway** to the UI's `https` endpoint, because the edge
rate limiter refuses a throttled external sign-in itself and redirects the browser to the UI's `/login`;
without the origin that redirect would land on the gateway. It is the one resource
gated on `/health/ready` rather than `/alive`, and it can be: nothing waits for the UI, so there is no
cycle to close, and the UI head runs the default `Http1AndHttp2` profile so the stock probe answers. Port 6002 is pinned for the same reason as 6001: E2E tests and
out-of-Aspire clients need a stable address.

Several environment-derived values are then pushed onto other resources, all of them things only the
AppHost knows:

- `Api__ApiEndpoint` and `Api__WasmApiEndpoint` on the UI, through `ui.WithGatewayApiEndpoints(gateway)`.
  These are both halves of the split `uiApp` in `infra/main.bicep` makes in production (the internal
  gateway name for the server head, the public FQDN for the browser), here both derived from the gateway's
  `https` endpoint
  instead of hardcoded. The WASM one is what `/client-config` hands the **browser** (and what the Blazor
  CSP pins `connect-src` to), so it must be an externally reachable URL: a browser cannot resolve an
  Aspire service-discovery name. The server-side one is overridden here because exactly one consumer is
  not an `IHttpClientFactory` client: `NotificationHubService` builds a SignalR `HubConnection`, which
  creates its own message handler and never sees the service-discovery handler.
- The UI origin on Identity, through `identityService.WithUiLinks(ui)`: the OAuth post-login redirect base `OAuth__UIBaseUrl`, so the redirect
  lands on the UI host rather than staying on the API server, and the three emailed links, the password
  reset (`/reset-password`), the email confirmation (`/confirm-email`) and the sign-in link and
  ticket-holder invitation (`/auth/sign-in-link`). Under Aspire the UI answers on the pinned 6002, while
  Identity's `appsettings.json` names `https://localhost:7108`, the UI's own launch-profile port for a
  standalone F5 run, so without this call each emailed link would point at a host that is not listening.
- Passkeys (ADR-139) and machine clients (ADR-140). Both ship switched off (`Passkeys:Enabled` and
  `MachineClients:Enabled` are false in the Identity service's appsettings and nothing in `infra/` turns
  them on), and the local stack turns them on: `Passkeys__Enabled`, `Passkeys__Origins__0` set to the
  UI's `https` endpoint as the one WebAuthn origin, and `MachineClients__Enabled` on Identity,
  plus `SignIn__OfferPasskeys` on the UI so the web head offers them.

Between the UI declaration and those lines sit the E2E switches, all absent in
production. Each is a single framework call; the trigger, the target setting and any lifted value live
in `MMCA.Common.Aspire.Hosting`:

```csharp
ui.WithE2eForceWebAssembly();
ui.WithE2eForceServer();
identityService.WithE2eRegistrationThrottleLift();
gateway.WithE2eGatewayRateLimitLift();
```

`E2E_FORCE_WASM` sets `E2E__ForceWebAssembly` on the UI to run the suite without a Blazor Server circuit; it is a local fast-box option only, since on the two-core hosted runner the
per-context WASM boot never wins the race against the suite's waits, so `e2e.yml` deliberately does not
set it. `E2E_FORCE_SERVER` sets `E2E__ForceServer` to pin the UI to
InteractiveServer, and loses to `E2E_FORCE_WASM` when both are set. `E2E_LIFT_REGISTRATION_THROTTLE`, set by `e2e.yml` and implied by `E2E_FORCE_WASM`
for local runs, lifts the registration throttle to the framework constant
`E2eRegistrationsPerIpPerHour = 1000`, from the production
default of 10 (`LoginProtectionSettings`), because the suite
registers far more than ten accounts from one localhost IP. The same call lifts Identity's per-IP
`auth-ip` limiter too: with passkeys offered, every login-page visit spends one permit on the passkey
options call before the login spends another. The gateway lift is covered in the
package section below.

### The multi-replica opt-in

`ADC_REPLICAS=<n>` is the second environment variable that changes the stack's shape. Conference mode runs Identity, Conference, Engagement and the Gateway at up to four
replicas and Notification at two, and nothing in the inner loop otherwise exercises more than one: the
shared-store lockout, refresh-rotation reuse grace, outbox claims, the `MigrateAsync` applock and the
non-sticky SignalR negotiate only misbehave across processes. `MmcaReplicas.FromEnvironment("ADC_REPLICAS")`
reads the count, and
`WithMmcaReplicas(replicas, distributedRateLimiting)` runs the four services and the
gateway at that many replicas behind Aspire's proxy, each replica on its own target port. The flag is
`true` on the services and `false` on the gateway, mirroring production, which sets
`RateLimiting__Distributed` on the four services and not on the gateway, whose edge limiters stay per
replica. The UI stays single-instance. Aspire's proxy balances per TCP connection
rather than per request, so the gateway's pooled HTTP/2 connections tend to pin to one service replica
while browser, WebSocket and SignalR connections spread: the run proves correctness under concurrency,
not capacity. Unset, or 1, keeps the single-instance stack.

---

## Where service defaults come from, `MMCA.Common.Aspire`, not a local project

There is **no** `MMCA.ADC.ServiceDefaults` project. `Source/Hosting/` contains the AppHost and the four
per-service migrations assemblies, nothing else. In place of the conventional Aspire "ServiceDefaults"
shared project that scaffolding generates, each service host (and the UI, and the Gateway)
calls `AddServiceDefaults()` from the framework's `MMCA.Common.Aspire` package, and `MapDefaultEndpoints()`
to expose the health endpoints. All six ADC deployables do this. The four service hosts reach both through the framework's
`AddMmcaServiceHost` and `UseMmcaServiceHostAsync` (`MMCA.Common.ServiceHost`), the UI through
`AddMmcaBlazorWebHost` and `UseMmcaBlazorWebPipeline` (`MMCA.Common.UI.Web`), and the Gateway calls them
itself in its `Program.cs`.
Each host then runs `AddAzureMonitorExporter()` from the `MMCA.Common.Azure.Startup` adapter package
straight after `AddServiceDefaults()`: the services and the UI make the call in their
`AfterServiceDefaults` callback, the Gateway on the line after `AddServiceDefaults()` (see
[Dual telemetry export](#dual-telemetry-export) below). This means the OpenTelemetry wiring, health checks, service discovery, and Polly resilience
are identical across both downstream apps (ADC and Store, neither of which has a `ServiceDefaults`
project) and are versioned in lockstep with the rest of the framework, so there is no per-app copy
to drift. The full behavior of those methods is documented in the next section.

### Framework host extensions that are opt-in per host

Not every framework host extension is bundled into the defaults. The ones below are separate calls, made
either by a host's own `Program.cs` or by the composed `AddMmcaServiceHost`, and several are **gated on a
configuration key that is absent locally**,
so they no-op on a developer machine and in the test tiers while doing real work in Azure. That gating
is what keeps local-to-cloud parity honest: the same call sites run in both places, and only the
configuration differs.

- **`AddCommonSerilog(path)`** is called
  **before** `AddServiceDefaults` in every ADC service and in the UI head (`AddMmcaServiceHost` and
  `AddMmcaBlazorWebHost` make the call). The
  provider registration is the load-bearing part, and the class comment says why: `UseSerilog()` replaces the
  whole `ILoggerFactory` and so silently bypasses every other provider, including the OpenTelemetry to
  Azure Monitor one `AddAzureMonitorExporter()` wires, so a host that calls it publishes no application log
  line to Application Insights at all. `builder.Logging.AddSerilog(Log.Logger, dispose: true)` adds Serilog as one provider
  alongside the others. The one provider the helper removes is the default console logger, because the
  Serilog console sink already writes every event to stdout and a container platform would bill both
  copies. Production then caps what ships to Azure Monitor with
  `Logging__OpenTelemetry__LogLevel__Default=Warning` (`otelLogLevelEnv` in `MMCA.ADC/infra/main.bicep`); Serilog
  keeps writing Information to stdout, so container logs stay complete while only warnings and above
  bill against the workspace.
- **`ConfigureEndpointsWithHealthProbe(protocols, redeclareCleartextEndpoint, cleartextPort)`**
  applies `protocols` to every
  Kestrel endpoint default and, when `HealthProbe:Port` is set (`HealthProbePortConfigKey`), adds a dedicated Http1-only listener for the platform probes. Both
  deployed profiles are this one call with different arguments, and the second parameter is the reason
  there are two. The three h2c REST services pass
  `HttpProtocols.Http2` and keep `redeclareCleartextEndpoint` at its default of `true` (both are the defaults of `MmcaServiceHostOptions`), because an explicit `Listen` call overrides the
  container's `ASPNETCORE_HTTP_PORTS` default binding and the main h2c endpoint has to be re-declared
  alongside the probe port or it disappears. Notification passes
  `HttpProtocols.Http1AndHttp2` and `RedeclareCleartextEndpoint = false`
  because its endpoints come from configuration
  already; there the probe listener is strictly additive and nothing re-binds a port the configuration
  owns. A non-integer probe port throws at startup rather than silently producing no listener, since
  the platform would then probe a closed port and the revision would never come up. In Azure the key is `8081` on Identity, Conference and
  Engagement and `8082` on Notification, because the
  [ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed profile already owns 8080 for ingress and 8081 for gRPC there.
  Locally the key is absent on every host, which is exactly why the AppHost has to use the h2c probe
  instead.
- **`AddAzureKeyVaultConfiguration()`**
  layers an Azure Key
  Vault over the host configuration, so a secret in the vault reads back through `IConfiguration` like
  any other setting and overrides the sources added before it. It lives in the `MMCA.Common.Azure.Startup`
  adapter package, not in `MMCA.Common.Aspire`, so the core packages
  reference no Azure hosting SDK. That package holds the three start-up extension classes (this one, the
  DataProtection key ring and the Azure Monitor exporter) under the `MMCA.Common.Azure`
  namespace, and `MMCA.Common.Azure` references it, so a host on the full adapter gets all three. The gate is
  `KeyVault:Uri`: absent or whitespace and the method returns without adding a source, which is why local dev, CI and the integration tier take
  no Azure dependency at startup. Only past the gate does it register the marker the core startup tripwire
  checks, so a host with `KeyVault:Uri` set but no call fails at startup
  naming the missing call (`HostIntegrationTripwire`) instead of
  running with every vault secret absent; registering nothing on the absent path means a URI that only
  appears in a source added after the call still trips that check. An optional
  `KeyVault:ReloadIntervalMinutes` re-reads the vault on that interval, and a value that is not a positive
  whole number throws at startup rather than silently falling back to "never reload"; left unset, the vault is read once and a rotated secret
  reaches the host only on its next restart. Two details worth knowing. It is called **early**, before
  `AddServiceDefaults()` and anything else that binds settings, because `ConfigurationManager` builds and
  loads each source as it is added (`AddMmcaServiceHost` runs the host's `ConfigureConfigurationSources` callback first, and the Gateway calls it on
  the line after `CreateBuilder`); and a secret name cannot contain a colon, so the provider maps `--` onto the
  configuration separator, meaning `Jwt--SigningKey` arrives as `Jwt:SigningKey`. Authentication is `DefaultAzureCredential`, so a
  deployed host uses its managed identity. All four ADC services call it, as do the Gateway and the UI.
- **`AddAzureDataProtection()`** (also in `MMCA.Common.Azure.Startup`)
  persists the ASP.NET Core DataProtection key ring to a single Azure blob so every replica of a
  scaled-out host shares one key ring. Without persistence the key ring stays on the local file system, or in
  memory where that is not writable, which is
  correct for one process and wrong for two: a cookie or antiforgery token minted by replica A cannot be
  decrypted by replica B, and the user sees sign-outs that follow the load balancer rather than any
  pattern. The gate is `DataProtection:BlobStorageUri`, and like the
  vault call it registers the tripwire marker only once past that gate, so the URI set
  without the call fails startup instead of leaving every replica on its own key ring. A second,
  deliberately **separate** gate, `DataProtection:KeyVaultKeyUri`, encrypts the master key of each entry in that ring at rest
  (rationale in the code comment beside the gate): the two are not folded together because blob persistence is what
  fixes cross-replica decryption and has to work on its own, since the Key Vault Crypto User role is
  granted out of band and can lag a deployment, so coupling them would turn a missing role assignment
  into a total auth outage. Leaving that key unset is therefore not a failure, but outside Development
  it registers a hosted service that logs one startup Warning naming the key, so the hardening gap is visible rather than silent. The two ADC hosts that do cookie cryptography call it: Identity
  and the UI.
- **`AddRedisCaching()` / `AddRedisOutputCaching()`**
  are two separate calls. The first registers the Aspire distributed cache plus the
  `IConnectionMultiplexer` client that the two-level cache's invalidation tokens, the distributed lock, the
  distributed rate limiter and the PING health check all resolve. The second backs the output cache with
  the same Redis over that same client, so a replica holds one Redis connection. `AddMmcaServiceHost`
  always makes the first call and makes the second only when the host sets `UseRedisOutputCaching`, which
  in ADC is Conference alone. Both no-op when the connection string
  is absent, where the in-memory fallback is the documented behavior.
  The load-bearing argument is `DisableHealthChecks = true` on every Aspire registration: the raw Aspire integration registers an **untagged**
  StackExchange.Redis check, which `/health/ready` therefore includes, and against Azure Managed Redis it
  issues `CLUSTER INFO`, a command StackExchange.Redis 3.x refuses outside admin mode. Every probe threw
  against a healthy cache and every replica reported not ready. Common contributes its own PING-only
  check instead (see `AddInfrastructureHealthChecks` below). The class comment records the
  whole incident (2026-09-02). `AddMmcaServiceHost` gates one more cache on the same key:
  `AddCommonHybridCacheWhenRedisConfigured(builder.Configuration)` registers the two-level cache only when
  a `redis` connection string is present and otherwise leaves the in-memory `MemoryCacheService` in place.
- **`AddScheduledJobs(builder.Configuration)`** registers the recurring-job runner: it binds the `Scheduler` section and adds `ScheduledJobRunner` as a
  hosted service via `TryAddEnumerable`, so two callers in one process cannot end
  up with two runners racing for the same job rows. Registering it is
  not the same as turning it on: the runner's `ExecuteAsync` logs once and returns when `Scheduler:Enabled`
  is false. The runner owns no jobs of
  its own; jobs are `IScheduledJob` implementations contributed separately. The framework ships one,
  `AuditTrailCleanupJob`, registered by `AddAuditTrail` and running daily at 03:00 UTC
  (`CronExpression => "0 3 * * *"`) to prune the change trail and view-as grants past their retention.
  Conference, Engagement and Identity all call `AddScheduledJobs` and set `Scheduler:Enabled` to true in
  their `appsettings.json`; Notification does neither.

[Rubric §11, Security] assesses how secrets and key material reach a running process. Vault-backed
configuration lets a host read connection strings and signing keys without a copy in the repository or in
its environment variables, and a shared, optionally vault-encrypted DataProtection key ring keeps auth cookies
portable across replicas. Both are single calls in the framework, so every consumer opts in the same
way rather than inventing its own.

One more AI signal is worth noting because ADC's session scorer is its only producer. Conference
needs no subscription of its own: `AddServiceDefaults` already subscribes every host to `"MMCA.Common.AI"`
(`AiTelemetryName`), as a meter and as an activity source. The meter carries the
paid-call cost counters `mmca.ai.input_tokens` and `mmca.ai.output_tokens`, emitted by the governed chat
client rather than by ADC code and tagged with `model`, `prompt_name`, `prompt_version` and `provider`
(`AiUsageMeter` in `MMCA.Common.AI`). ADC's AI spend alert (`ai-scoring-token-ceiling` in
`MMCA.ADC/infra/main.bicep`) sums the two over a rolling two-day window. Reusing
the one name is the point: it is also the governed client's `ActivitySource`, so one name turns on both
the token metrics and the per-call spans. The tags that move spend are the model (a swap changes the
per-token price) and the prompt version (a revision changes the token count), which is why these
counters are the aggregate a budget alert queries. A background scoring run that exhausts its retries
shows on a framework meter too: it runs as an internal command (`ScoreEventSessionsInternalCommand`), so
`internal_commands.dead_letter.count`, tagged `reason` `attempts_exhausted`, reports it.
Like the framework meters, the name is a literal so
`MMCA.Common.Aspire` does not have to
reference `MMCA.Common.AI`.

---

## `MMCA.Common.Aspire`, the framework service-defaults package

> Source: `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`
> Tags: `.../HealthCheckTags.cs`
> Telemetry: `.../Telemetry/OutboxPollFilterProcessor.cs`
> Security: `.../Security/SecurityHeaders.cs`
> Warmup: `.../Warmup/`
> Health: `.../Health/RedisPingHealthCheck.cs`
> Gateway building blocks: `.../Gateway/`

This package is the canonical, and the only, service-defaults implementation. Every ADC host runs its
methods, directly or through a composed host call; there is no ADC-local copy that shadows or extends it.

### `AddServiceDefaults<TBuilder>`

The `Extensions` class is partial: `Extensions.cs` holds the
service defaults and the warm-up registration, while the health half lives in `Extensions.Health.cs` and
the telemetry half in `Extensions.Telemetry.cs`. `AddServiceDefaults` runs early in every host. It
chains `ConfigureOpenTelemetry()`, `AddClassifiedLogRedaction()`, `AddDefaultHealthChecks()`,
which adds a `"self"` check tagged `"live"`,
`AddWarmupReadiness()`, and `Services.AddServiceDiscovery()`. It
then registers the startup tripwire for missing vendor calls (`HostIntegrationTripwire`) and applies a
Polly resilience pipeline to every factory-built `HttpClient` (`ConfigureHttpClientDefaults`) with 30 s per-attempt / 60 s circuit-breaker sampling / 90 s total-request timeouts
and **one** retry per hop. Four kinds of client take that pipeline back off: the typed gRPC clients, which
carry their own; the Blazor web head's `"APIClient"`, which runs on one 90 s `HttpClient.Timeout`; the
gateway's downstream health probes, which must answer inside a two-second budget; and the Azure Notification
Hubs push client, which carries its own retry. That one retry is switched off for POST and PATCH: an attempt that timed out may still be running server-side, and most hops carry no
idempotency key, since a server-to-server call never does and the UI's `"APIClient"` carries one only where a
UI service mints it for a write it may resend (`EntityServiceBase` creates and updates,
`ChildEntityServiceBase` joins, the push-notification send, plus whatever app services add), and the UI
service base classes own that replay. GET,
PUT, DELETE and the other idempotent verbs keep their retry, which is why the code names the two verbs
instead of calling `DisableForUnsafeHttpMethods`, a helper that would also switch the retry off for PUT
and DELETE. The retry also waits out a 429's `Retry-After` only within budget: a 429
asking for longer than `MaxRetryAfterWait` (8 s) is not retried, matching the UI service base classes, so a
refused action stays one request rather than a request held for up to a minute. The
same predicate never retries a 500 marked as a commit with an unknown outcome (`CommitOutcomeUnknown`),
because a retried PUT or DELETE would run again against a write that may already be durable.
Finally it installs a `SocketsHttpHandler` tuned explicitly for Azure Container Apps Consumption plan:

- `PooledConnectionLifetime = 10 min`, forces connection recycling so DNS changes during ACA replica
  rollovers are picked up without an app restart.
- `PooledConnectionIdleTimeout = 5 min`, keeps idle connections in the pool long enough for low-traffic
  inter-service calls to reuse them.
- `KeepAlivePingDelay = 60 s` with `KeepAlivePingTimeout = 30 s` under
  `KeepAlivePingPolicy = HttpKeepAlivePingPolicy.WithActiveRequests`, HTTP/2 PING
  frames sent only while the connection has a request in flight, so a peer that dies during a long call
  or stream is detected within the ping timeout. An idle connection is never pinged and sends nothing at
  all, which is what keeps an idle replica on idle-vCPU billing (roughly 8x cheaper than active);
  `PooledConnectionIdleTimeout` alone decides how long it stays pooled.
- `EnableMultipleHttp2Connections = true`, avoids a single multiplexed connection becoming a bottleneck
  under concurrent requests.

Two host-wide hardening steps ride along. Kestrel sends no `Server` response header on any host, and `AddClassifiedLogRedaction()` erases every classified log
value, a `[Pii]` property of an object logged with `[LogProperties]` for example, before any logging
provider writes it. The limit is stated in the method's own remarks: only source-generated
`[LoggerMessage]` logging is covered, so an ad-hoc `Log*` call, destructuring or an interpolated message is
written as it is.

None of the resilience and handler numbers above are literals here. They all come from
`HttpResilienceDefaults` in `MMCA.Common.Shared`, the one file that answers "what timeout does this client
get" for the Aspire HTTP defaults, the UI service base classes and the `MMCA.Common.Grpc` typed clients.
The gRPC clients share the retry budget, the breaker's sampling window and the socket-handler values, and
have their own `Grpc`-prefixed timeouts. `MaxRetryAttempts` is deliberately 1,
because the UI service base classes own the user-facing retries and stacking a full budget at every hop
turns a backend brownout into an up-to-16x request storm.

### Health-check tags, the vocabulary the endpoints filter on

`HealthCheckTags.cs` defines the framework's three health-check tag literals:
`Live`, `Ready` and `Optional`. Reading the doc comment on `Optional` is the fastest way to understand the whole health model: a distributed cache
sitting behind an in-memory fallback, or a broker behind a retrying outbox, can fail without the app
losing the ability to serve, and gating readiness on it converts a partial degradation into a **total**
outage because every replica goes unready simultaneously. Leave a check untagged only when the app
genuinely cannot serve correct responses without it, its own database being the standard example. See
[`HealthCheckTags`](group-16-aspire-orchestration.md#healthchecktags).

The endpoint **paths** are declared once alongside the tags, in `HealthEndpointPaths`, with an `IsProbePath` predicate that also matches anything
below `/health/`. That single declaration is what keeps the mapping and the
probe-telemetry filters described below from drifting apart: a probe route added below `/health/` is
filtered automatically, while one at any other path also needs a line in `IsProbePath`. The gateway's edge
limiter does not read it: `GatewayRateLimitingExtensions` lists its own always-exempt prefixes
(`/health`, `/alive` and `/.well-known`).

### Warmup infrastructure

`AddWarmupReadiness<TBuilder>` registers:

- `WarmupReadinessGate` (singleton), a boolean gate that opens once every warm-up task has finished, failed or
  timed out.
- `WarmupHostedService`, runs all registered `IWarmupTask` implementations in parallel on startup, then opens the
  gate in a `finally` block, so a failing task degrades to a slow
  start rather than a permanently unready replica. Each task is capped at 120 seconds
  (`TaskTimeoutSeconds`), a backstop rather than a latency budget: the built-in
  OIDC task is already bounded at 90 s by the resilience pipeline, so a task reaching this limit is one
  waiting on something that will never arrive.
- `WarmupReadinessHealthCheck` tagged `"ready"`, reports unhealthy until the gate
  opens. Because it appears on `/health/ready` (the readiness probe) but not on `/alive`, ACA ingress
  holds back user traffic from a replica that is still warming up.
- `OpenIdConnectMetadataWarmupTask`, pre-fetches `{authority}/.well-known/openid-configuration`, where
  `{authority}` is the `Authentication:JwtBearer:Authority` key `WithJwksDiscovery` sets; with that key
  unset the task returns immediately. The problem it
  solves is documented in the class summary: on a
  CPU-throttled idle ACA replica, a lazy metadata fetch on the first request can stretch past the client
  timeout, producing the "first request fails, second succeeds" pattern. What it warms is narrower than
  "the connection", and the remarks say so: the authority
  process and the discovery document it builds on the first request, and name resolution for its host, plus one connection in the task's own
  `IHttpClientFactory` client pool. The
  JwtBearer `ConfigurationManager` caches discovery state separately and fetches through its own default
  backchannel `HttpClient`, because no `Backchannel` or `BackchannelHttpHandler` is configured, so the
  first authenticated request still performs its own fetch over a connection of its own. What the
  warm-up buys is a warmed authority, not a shared warm connection.

Hosts can contribute their own tasks with `services.AddWarmupTask<TTask>()`, and
three ADC services do. Identity, Engagement and Conference each register a subclass of the framework's `SelfHttpWarmupTaskBase`
(`SelfHttpWarmupTask` in Identity and Engagement, `SelfHttpOutputCacheWarmupTask` in Conference), which replays a short list of hot read paths against the
host's **own** Kestrel endpoint once the server is listening. The OIDC task warms the authority side
of one outbound call; this warms the inbound path, which is where an idle CPU-throttled replica's
cold-start cost actually sits. Conference replays anonymous reads, so its warm-up runs the full path
(Kestrel, output cache, routing, authentication, controller, EF Core, SQL); Identity and Engagement replay
one protected path each, which stops at the expected 401 after routing and authentication. Three details are load-bearing. Each path is asked for twice, plain and with `X-Forwarded-Proto: https`, because the
scheme is part of every output-cache key and callers arrive with both. The request version defaults to HTTP/2
with `RequestVersionExact`, because these hosts serve h2c only and
an `OrLower` policy would downgrade to HTTP/1.1 and fail the warm-up on every startup; and the whole task is skipped under the `Testing` environment, where `WebApplicationFactory`'s in-memory `TestServer` opens no
socket for a self-request to reach. The derived class contributes its name and path list (Identity and Engagement also
switch off the success-status requirement, because of that 401), and that list has to match the URLs real callers issue in their **values**, not just their shape, or a query-keyed output
cache is warmed with an entry nothing ever reads.

[Rubric §12, Performance] assesses whether the system is tuned for its hosting environment. The
`SocketsHttpHandler` tuning and the OIDC warmup task both target the same class of problem: ACA
Consumption plan cold-starts and idle-replica penalties. Solving them in the framework means every
consumer inherits the fix.

### `ConfigureOpenTelemetry<TBuilder>`

This method, in `Extensions.Telemetry.cs`, configures OTel logging (`IncludeFormattedMessage` +
`IncludeScopes`), metrics (`ConfigureMetrics`:
ASP.NET Core, HttpClient, .NET runtime), and tracing (the application's own source plus
`"MMCA.Common.Outbox"`, `"MMCA.Common.Messaging"`, `"MMCA.Common.InternalCommands"` and the optional AI
package's `"MMCA.Common.AI"`, read from the one `FrameworkActivitySourceNames` list, with ASP.NET Core and HttpClient instrumentation). Five
MMCA.Common-specific additions stand out:

1. **MMCA.Common meters, thirteen of them, from one list** (`FrameworkMeterNames`, subscribed in a single `AddMeter` call). `"MMCA.Common.Outbox"`
   (outbox counters and dispatch lag), `"MMCA.Common.Cqrs"` (RED histograms for command/query handlers
   plus query cache hit/miss, authorization denials and expired timeout budgets), `"MMCA.Common.Idempotency"` (the idempotency filter's replay, conflict
   and degraded counters), `"MMCA.Common.Scheduler"` (the recurring runner's run outcomes, duration and
   schedule lag, inert in a host that never sets `Scheduler:Enabled`), `"MMCA.Common.Broker"` (every
   dead-lettered message tagged by reason, failed settles, publishes the outbox circuit breaker
   refused, and a dead-letter depth gauge, all inert on the in-process bus),
   `"MMCA.Common.OutputCache"` (the eviction consumer's failed tag evictions),
   `"MMCA.Common.BestEffort"` (swallowed failures of best-effort side effects),
   `"MMCA.Common.InternalCommands"` (the internal-command queue's completions, dead letters, latency and
   backlog), `"MMCA.Common.Persistence"` (the optimistic-concurrency conflicts the API answers),
   `"MMCA.Common.Auth"` (password sign-in outcomes, lockouts, refresh-token reuse and administrative actions), `"MMCA.Common.Mcp"` (MCP tool calls and refusals),
   `"MMCA.Common.OriginSigning"` (origin signature verifications) and `"MMCA.Common.AI"` (the optional AI package's
   token spend plus call duration, inert until a host adds that package and enables `Ai:Enabled`). They are literal names because the Aspire package references
   none of the defining assemblies, and a meter with no publisher in a host is inert, so subscribing all
   of them costs nothing where a capability is off. The list is a public property rather than an inline
   chain so a fitness test can hold it equal to the meters the Common packages actually create: a new
   meter cannot ship unexported (`FrameworkMeterExportTests`).

2. **Polly's own meter** (`PollyMeterName = "Polly"`). Resilience
   pipelines run on the factory-built `HttpClient`s and on every gRPC typed client, so it is the component that
   decides whether an inter-service call is retried, timed out or refused by an open circuit; without
   this meter none of that leaves the process, and a brownout looks from the outside exactly
   like latency (ADR-009).

3. **`OutboxPollFilterProcessor`** is added to the tracing pipeline
   before the exporters, so its `OnEnd` runs first.

4. **`AccessTokenQueryRedactionProcessor`** is registered next. A SignalR WebSocket client sends its bearer as `?access_token=`, and the ASP.NET Core and
   HttpClient instrumentation would otherwise record it in the URL tags, so the processor rewrites those
   tags before any exporter reads them. It is always on, and the hub's query-string authentication is
   unaffected.

5. **Six cost knobs** ([Rubric §31, Cost and FinOps]): four that change nothing until a host sets
   them, and two whose saving is the default.
   `Telemetry:DisableHttpClientMetrics` and `Telemetry:DisableRuntimeMetrics` each drop a metric family. Both branches are more than "skip the
   instrumentation call", and the comments explain why: a deployed
   host also registers the Azure Monitor distro (`AddAzureMonitorExporter()`
   calls `UseAzureMonitor()`), and that distro adds the `System.Net.Http` and
   `System.Runtime` meters itself, so skipping `AddHttpClientInstrumentation` left
   `http.client.open_connections` as the single largest AppMetrics stream in both production workspaces
   despite the toggle being on. A `MetricStreamConfiguration.Drop` **View** applies to the whole
   MeterProvider regardless of which component added the meter, which is what makes the toggle
   authoritative instead of advisory (`System.Net.NameResolution` rides along because DNS-lookup metrics
   carry no signal without the rest of the family). The third knob,
   `Telemetry:TracesSampleRatio`, installs a `ParentBasedSampler` over a `TraceIdRatioBasedSampler` for
   head-based trace sampling. Traces are the largest observability
   line item while unsampled; once sampled, metrics can outweigh them (ADR-041). Under Azure Monitor the same ratio
   governs by another route: the distro installs its own sampler, so `AddAzureMonitorExporter()` hands it
   the ratio as `SamplingRatio`. A value outside the open interval (0,1), or one
   that fails to parse, counts as no ratio at all rather than silently blinding the host
   (`TryGetTraceSampleRatio`; the same defensive shape in
   `IsInstrumentationDisabled`): every trace is sampled, or, under Azure Monitor, the distro's own
   rate-limited default sampler applies. The fourth,
   `Telemetry:FilterProbeTelemetry`, is the first of the two that default **on** and is covered on its
   own below (`IsProbeTelemetryFilterEnabled`). A fifth,
   `Telemetry:DisableAspNetCoreMetrics`, drops the ASP.NET Core meter family (`http.server.*`,
   `kestrel.*`, `aspnetcore.*`, `signalr.server.*`) with the same whole-provider `Drop` View, matched on
   the `Microsoft.AspNetCore.` meter-name prefix, for the same reason: the distro adds those meters on its
   own (`ConfigureAspNetCoreMetrics`). The sixth,
   `Telemetry:EnablePollyDurationMetrics`, is the second default-on saving:
   unless a host sets it to `true` (while debugging a retry storm, say), a `Drop` View removes Polly's two
   duration histograms, `resilience.polly.strategy.attempt.duration` and
   `resilience.polly.pipeline.duration`. They are per-bucket streams on
   a pipeline that runs on every outbound call and re-measure what `http.client.request.duration` and the
   dependency traces already report, while the `resilience.polly.strategy.events` counter (retries,
   circuit opens and closes, timeouts) is never dropped, because it is the signal the meter exists for. ADC's production Bicep (`MMCA.ADC/infra/main.bicep`) sets four of the first five explicitly:
   `Telemetry__TracesSampleRatio=0.25`,
   `Telemetry__DisableHttpClientMetrics=true`
   and `Telemetry__DisableRuntimeMetrics=true` (its comments give the measured shares quoted here), those two at roughly 65% of
   AppMetrics ingestion, about 290 MB of a 500 MB daily stream, and
   `Telemetry__DisableAspNetCoreMetrics=true`, whose family was 73% of workspace
   ingestion over 2026-09-22..28 with no alert reading it, since request latency and failures alert off
   `AppRequests`. Alongside them it sets the distro's own
   `AzureMonitor__EnableLiveMetrics=false`: Live Metrics is on by default and keeps
   every replica talking to the Live Metrics service with nobody watching, which held every app just
   above the Container Apps idle line so that 64% of vCPU-seconds billed at the active rate. All six container apps carry that entry. It also stretches the OTel export cadence with the
   standard `OTEL_METRIC_EXPORT_INTERVAL=300000`: the exporter ships cumulative
   aggregates, so a 5x longer interval drops roughly 80% of the remaining datapoints, and every
   alert window in the file is 15 minutes or longer, so each one still sees several exports. The Bicep sets no
   `Telemetry__EnablePollyDurationMetrics`, so production keeps the Polly histograms dropped. An unset
   host keeps every other metric family, samples every trace (under Azure Monitor, as many as the distro's
   rate-limited default lets through) and exports on the SDK's 60 second default.

### `MapDefaultEndpoints`

This method, in `Extensions.Health.cs`, maps three endpoints, each at its `HealthEndpointPaths`
constant rather than a literal, and each declared anonymous explicitly: a host that adopts the framework's
fallback authorization policy would otherwise 401 its own liveness and readiness probes, and a probe that
cannot answer takes the replica out of rotation.

- `/health`, all checks must pass; used by humans and dashboards.
- `/alive`, liveness probe: `"live"`-tagged checks only, so a transient
  dependency outage (SQL Server down, say) does not mark the process dead and get it killed.
- `/health/ready`, readiness: everything except `"live"`-only **and
  `"optional"`** checks. This includes the warmup check (tagged `"ready"`) and any untagged dependency
  checks, so a replica still in cold-start or with a failing dependency is removed from ACA ingress
  without being killed. The `"optional"` exclusion is deliberate and the comment above it restates the rule from `HealthCheckTags`: a dependency the app degrades
  gracefully without must not gate readiness, or a partial degradation takes every replica unready at
  once and becomes a total outage. Those checks still surface on `/health`, so the degradation is
  visible without being self-inflicted.

`/health` and `/health/ready` are served by `MapCachedHealthChecks`, not by
plain `MapHealthChecks`: a GET/HEAD endpoint that asks `CachedHealthReportProvider` for the report,
answers 503 only when the status is `Unhealthy` (200 otherwise, so `Degraded` still passes) and writes the
status as `text/plain`. The provider is a short-TTL, single-flight report cache that
`AddDefaultHealthChecks` registers next to the `"self"` check, with `HealthReportCacheOptions` bound from
the `HealthChecks` section and validated at startup: `CacheSeconds` defaults to 5 (ADC's gateway pins
10). The reason is SEC-Common-71 /
SEC-ADC-17: both paths sit on a rate-limit bypass (see the gateway pipeline below), and that bypass cannot
bound the amplification of an anonymous flood in which every request runs a full round of dependency
probes. The cache can: one probe round per window instead of one per request. `/alive` is deliberately left uncached; it runs only the `"self"` check,
which answers `Healthy` without touching a dependency.

The checks that carry that `"optional"` tag come from `AddInfrastructureHealthChecks(bool requireDatabase)`, which a host calls separately from `AddServiceDefaults`; all four
ADC services get `requireDatabase: true` from `AddMmcaServiceHost`. Every check runs under `HealthChecks:CheckTimeoutSeconds` (5 seconds by
default, 1 to 60), so a dependency that never answers turns `/health` unhealthy instead of hanging the
probe. It registers:

- **Relational checks, one per distinct database** (`AddDatabaseHealthChecks`).
  Three engines are read, SQL Server, PostgreSQL and SQLite, because a host picks its engine from configuration, and both the top-level
  `ConnectionStrings` section and every named `DataSources` entry are scanned (`RelationalSources`). Deduplication is by connection string, so the entries that collapse onto
  one physical database contribute one check rather than one per logical name; the first database of each
  engine keeps the bare `sqlserver` / `postgresql` / `sqlite` check name and later ones are named
  `{engine}:{entry}`. None is tagged optional, so every one
  gates readiness.
- **Redis**, via the framework's own `RedisPingHealthCheck`, tagged `"optional"`.
  The comment beside the registration is the postmortem: the `AspNetCore.HealthChecks.Redis` check this
  replaced issued `CLUSTER INFO` against any server it detected as clustered, which is how
  StackExchange.Redis 3.x sees Azure Managed Redis (Enterprise tier), and the client library refuses that
  command outside admin mode, so every probe threw against a healthy cache. The replacement issues PING only and
  is registered as a singleton so the fallback multiplexer is built once rather than per probe. See
  [`RedisPingHealthCheck`](group-16-aspire-orchestration.md#redispinghealthcheck).
- **RabbitMQ**, also tagged `"optional"`, when a `rabbitmq` or `messaging`
  connection string parses as an absolute URI. One singleton connection (`RabbitMqHealthConnection`) serves
  every probe, so probing leaves no connections behind on the broker.

The asymmetry is intentional: Redis and RabbitMQ are optional per host, but a host that cannot resolve
any relational database at all is misconfigured, so `requireDatabase: true` throws at startup instead of
quietly registering no check and reporting healthy.

### Dual telemetry export

Two exporters can run, and they come from two packages. `AddServiceDefaults` enables only the
vendor-neutral one: `AddOpenTelemetryExporters` turns
on **OTLP** when `OTEL_EXPORTER_OTLP_ENDPOINT` is present. The Aspire
dashboard sets this automatically; standalone deployments must supply it.

**Azure Monitor** is an adapter call each host makes itself: `AddAzureMonitorExporter()`
(from `MMCA.Common.Azure.Startup`) calls
`UseAzureMonitor()` only when `APPLICATIONINSIGHTS_CONNECTION_STRING` is present, injected by the Bicep deployment so logs, metrics, and traces flow
to the workspace-based Application Insights resource (`appInsights` in `MMCA.ADC/infra/main.bicep`). Keeping the vendor SDK in an adapter package is what lets the core packages stay cloud-neutral, and
two guards keep the split from failing silently:

- **Ordering.** The call throws unless `AddServiceDefaults()` (or `ConfigureOpenTelemetry()`) has already
  run, because the outbox-poll and probe filter processors must sit
  ahead of the exporter's batch processor or the spans they drop are exported anyway. The check runs whether
  or not the connection string is set, so a misordered host fails on a developer machine rather than only in
  Azure. All six ADC hosts call it right after `AddServiceDefaults()`: the services and the UI through
  their `AfterServiceDefaults` callback, the Gateway directly.
- **Omission.** The call registers a marker only when it exports;
  with no connection string at call time it registers nothing, so a connection string that only appears in a
  source added later still trips the check. The core startup tripwire fails a host that
  has `APPLICATIONINSIGHTS_CONNECTION_STRING` set without that marker, naming the missing call (`HostIntegrationTripwire`),
  instead of letting it start with no telemetry export.

The call also switches off the distro's trace-based log sampler
(`EnableTraceBasedLogsSampler = false`). With it on, the
distro default, ADC's 0.25 trace ratio would drop about three in four of the logs written inside a
request, Critical and Error included, and any alert reading them would undercount. Log volume is governed
by the log-level floor instead.

Both can be active simultaneously; each exports an independent copy.

[Rubric §13, Observability and Operability] assesses whether a running system can be understood from
the outside. Dual export means local runs use the lightweight Aspire
dashboard (no Azure subscription required) while the same binary, with a different environment variable,
ships telemetry to Application Insights in production. The switch is purely environment-driven; no code
path changes.

### `OutboxPollFilterProcessor`

`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs`

This OpenTelemetry `BaseProcessor<Activity>` drops recurring background
poll spans from export. The `OutboxProcessor` background service polls every relational outbox table on a
recurring cycle (2 s by default, `OutboxSettings.PollingIntervalSeconds`; ADC's production sets 300 s).
Without filtering, those idle polls would dominate Application Insights ingestion, both by span count
and by spawning `SqlClient` dependency spans when the Azure Monitor distro's auto-instrumentation is
active. The `InternalCommandProcessor` polls every internal-command
queue table the same way, so its idle polls are dropped by the same processor for the same reason.

The processor walks the in-process parent chain in `OnEnd`,
matching spans on source and operation name together: `"MMCA.Common.Outbox"` with `"OutboxPoll"`, or
`"MMCA.Common.InternalCommands"` with `"InternalCommandPoll"`.
Matching on both avoids suppressing an unrelated consumer span that happens to share a poll's name. When a match is found it clears the `ActivityTraceFlags.Recorded`
flag, which tells the batch export processors to skip the span. It is registered before the
exporters so its `OnEnd` runs before the batch
processors check the flag. A null activity returns early rather than throwing, because a telemetry
callback must never throw.

Real work is unaffected: per-message `OutboxProcess` and per-command `InternalCommandExecute` spans
restore explicit parent contexts from the stored trace IDs and are never descendants of a poll span.

The four name constants are deliberately duplicated from
`MMCA.Common.Infrastructure`; the comment explains that the Aspire package's only `ProjectReference` is
`MMCA.Common.Shared` (for `HttpResilienceDefaults`), so `AddServiceDefaults` stays usable from a host
that does not take the persistence stack. `FrameworkActivitySourceExportTests` pins all four to their
owners, so a rename on either side fails a test.

[Rubric §31, Cost and FinOps] assesses whether observability costs are controlled. ADC production
paces the outbox poll at 300 s (`Outbox__PollingIntervalSeconds=300` on all four service container apps in
`MMCA.ADC/infra/main.bicep`), and this processor keeps the spans of the polls that remain out of the bill. The framework makes this the default for every consumer; individual
services do not need to configure it.

### Probe telemetry filtering

`MMCA.Common.Aspire/Telemetry/ProbeTelemetryFilter.cs` and `.../ProbeTelemetryFilterProcessor.cs`

The outbox poll is not the only span nobody asked for. By the measurement recorded in the code comments,
Container Apps liveness and readiness probes, the
gateway's `downstream-{name}` aggregate probes, YARP's active health checks and the outside-in availability
web test between them accounted for **every** `AppRequests` row in both production workspaces, and their
children (the health check's SQL `SELECT 1`, the Redis PING, the gateway's HttpClient call to each backend's
`/alive`) for most of the `AppDependencies` rows. None of it carries end-user signal, and none of it is
touched by `Telemetry:TracesSampleRatio`, because proportional sampling keeps a proportion of exactly the
traffic you did not want (`MMCA.Common.Aspire/Extensions.Telemetry.cs`).

The knob is `Telemetry:FilterProbeTelemetry` and its value defaults to **on**: absent, blank or
unparseable all mean "filter", and only an explicit `false` turns it off, for a host debugging its own
probes (`IsProbeTelemetryFilterEnabled`). Enabled, it
installs two halves:

- **Instrumentation predicates**. `ShouldCollectRequest` refuses an inbound
  request whose path `HealthEndpointPaths.IsProbePath` matches and
  `ShouldCollectOutgoing` refuses an outbound call to a probe path.
  Both configure the DEFAULT-named instrumentation options, which is why they are authoritative without
  a View, unlike the metric toggles. The outbound half exists because a probe
  call that starts outside any inbound request, such as a YARP active check on its own timer, is nobody's
  descendant, so the processor could not recognize it.
- **`ProbeTelemetryFilterProcessor`**, registered under the same condition and,
  like the outbox processor, before the exporters. It walks the in-process parent chain and unrecords
  any span sitting under a probe request, because the probe's
  children are sampled independently of the request the predicate just refused.

The load-bearing detail is how the two halves talk to each other. When `ShouldCollectRequest` refuses a
request, the ASP.NET Core instrumentation returns before writing `url.path`. On the `net10.0` line that
would leave the descendants no way to recognize their own probe ancestor (on `net11.0`, which ADC runs,
ASP.NET Core writes the tag itself). The predicate therefore stamps a `mmca.probe` tag on the
server activity on its way out, and that tag, which does not depend on the framework line, is the
processor's first match test. It falls back to
`url.path` and `http.route`, and to the route portion of the display name for the case where an
exporter-side enricher has already consumed the tags. That fallback matches **server-kind spans only**, so a
normal request never loses its whole subtree because one dependency happened to be a probe. The pass runs at
both `OnStart` and `OnEnd`: clearing `Recorded` at end is what keeps the span out of the exporters, while
the start pass additionally stops the instrumentation from enriching data it will never export, and running
only at start would depend on callback ordering this processor does not control.

Metrics are deliberately untouched. `http.server.request.duration`, the Kestrel instruments and the
routing instruments keep flowing, so probe traffic stays visible on dashboards and only the per-request
trace rows stop being billed.

[Rubric §13, Observability and Operability] assesses whether the signal a system emits is usable. Filtering
here is not "less telemetry", it is a better ratio: the rows that remain in `AppRequests` come from callers,
not from the platform checking on itself. [Rubric §31, Cost and FinOps] gets the other half, and note the
default direction: the three metric-family knobs are opt-in because dropping a metric family is a judgement
call, while this one is opt-out because probe chatter is ingestion no host wants billed.

### Security headers

`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs` provides
`SecurityHeadersMiddleware` and `SecurityHeadersExtensions`. The middleware sets
`X-Content-Type-Options: nosniff`, `X-Frame-Options` (default `DENY`, configurable), `Referrer-Policy`
(`strict-origin-when-cross-origin`), `Permissions-Policy`, HSTS outside Development, and a
Content-Security-Policy resolved from `ICspPolicyProvider`. On the pages a credential arrives on
(`CredentialPathPrefixes`, by default `/reset-password` and `/auth/oauth-complete`) it sends
`Referrer-Policy: no-referrer` and a no-store `Cache-Control` instead, so a one-time token neither travels
in a `Referer` header nor sits in a cache.

The default static policy is a **complete hardened baseline**, not a minimal one:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

It ships `script-src` and `style-src` at exactly the strength Blazor (`'wasm-unsafe-eval'`) and MudBlazor
(`'unsafe-inline'` styles) require, so an HTML host that never registers a provider still gets a functional
policy instead of one silently missing both directives, while the JSON, WebSocket and static responses of
API and Gateway hosts are unaffected. A host needing something stricter or looser configures the
`SecurityHeaders` section or registers its own `ICspPolicyProvider`; the supported path off
`'unsafe-inline'` is the `{nonce}` placeholder, which the middleware replaces with a freshly generated
16-byte value per request and also stashes in `HttpContext.Items` under `CspNonce.ItemKey` before the
pipeline runs, because the page render is what stamps it onto its tags. Consumers call
`AddCommonSecurityHeaders()` and `UseCommonSecurityHeaders()`; the ADC UI gets the first from
`AddMmcaBlazorWebHost`, which registers the dynamic `BlazorCspPolicyProvider` ahead of the static default,
and the second from `UseMmcaBlazorWebPipeline` (both in `BlazorWebHostExtensions.cs`), with `EnableHsts` at
its default. Its `Program.cs` deliberately never calls the built-in `UseHsts()`, which would overwrite the
shared one-year value with a 30-day default.

The same package also ships `AddCommonGatewayCors` (`MMCA.Common.Aspire/GatewayCorsExtensions.cs`), which
the ADC Gateway calls. It is deliberately looser than `MMCA.Common.API`'s allow-list version, because a
reverse proxy has to pass arbitrary client headers through: allow-any in Development, and in every other
environment the origins from `Cors:AllowedOrigins` with any header/method plus credentials.

---

## `MMCA.Common.Aspire.Hosting`, the AppHost extensions package

> Source: `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/`
> Files: `Extensions.cs`, `BrokerSelection.cs`, `ServiceInfrastructureExtensions.cs`, `GatewayUiExtensions.cs`,
>   `IdentityLinkExtensions.cs`, `ServiceTokenExtensions.cs`, `OriginSigningExtensions.cs`,
>   `MmcaReplicas.cs`, `ServiceEndpointProfile.cs`,
>   `H2cHealthCheckExtensions.cs`, `H2cEndpointHealthCheck.cs`,
>   `ServiceBusEmulatorResource.cs`

This package lives in a separate assembly from `MMCA.Common.Aspire` so running services do not pull in the
full `Aspire.Hosting` package, as the class comment on `Extensions` records. `Extensions.cs` and its sibling
files export the extension methods the AppHosts that orchestrate extracted microservices are composed from,
and `H2cHealthCheckExtensions.cs` adds the h2c probe. It exposes no gRPC API at all: gRPC peers are wired
with stock Aspire `WithReference`, as shown above.

### Builder-level resource helpers

- **`AddMailDev(name = "maildev")`**. The MailDev container with a persistent
  lifetime and the two fixed host ports, covered above.
- **`AddMessageBroker(name = "rabbitmq")`**. Wraps
  `builder.AddRabbitMQ(name).WithManagementPlugin()`. The management plugin is always enabled for local
  debug.
- **`AddServiceBusEmulatorBroker(sqlServer, name = "servicebus")`**. The official Azure Service Bus emulator
  container. Both planes are published because the emulator serves two: AMQP on container port 5672 carries
  every publish and consume, and the HTTP management plane on 5300 is what the framework's Azure Service Bus
  transport provisions topology through (`ServiceBusEmulatorResource.cs`). The image tag floor is 2.x for
  that exact reason: the admin plane shipped in 2.0.0, and the transport provisions its whole topology when
  its receiver starts, so a silent downgrade to a 1.x image would leave the broker unusable rather than
  merely older (`ServiceBusEmulatorImageTag` is `2.0.1`). Host ports are left dynamic because nothing
  outside the stack dials these, and `ACCEPT_EULA=Y` is set explicitly because the emulator refuses to start
  without it. No health check is declared, so a `WaitFor` gates on the container running rather than on
  warm-up finishing; the consuming service absorbs the remainder because the transport's receiver provisions
  and connects in the background, retrying, rather than failing host startup. See
  [`ServiceBusEmulatorResource`](group-16-aspire-orchestration.md#servicebusemulatorresource).

### `WithBroker<TResource>`, two overloads

One overload takes the RabbitMQ resource, the other the emulator resource. Each chains
`WithReference(broker).WaitFor(broker)` plus the provider environment variable, so a single call is the
complete wiring for a broker-aware service: the reference, the wait, and the variable that
`AddBrokerMessaging()` reads to select the transport. The emulator overload adds the connection string and
the management-plane address. The `UseDevelopmentEmulator=true` suffix on that connection string is the
marker the Azure Service Bus transport (`AddAzureServiceBusTransport()` from `MMCA.Common.Azure`,
`AzureServiceCollectionExtensions.cs`, which the service must register) keys its emulator branch off, and a
real Azure Service Bus connection string never carries it, so the emulator path cannot be entered by
accident.

### `WithJwksDiscovery<TResource>`

Injects `Authentication__JwtBearer__Authority` pointing to the gateway's HTTPS endpoint (when a gateway is
passed) or Identity's HTTPS endpoint (the fallback). The routing-through-gateway rationale is in the method
comment: Identity runs `Http2`-only, so the default HTTP/1.1 backchannel is rejected; the gateway terminates
TLS, speaks ALPN, and routes `/.well-known/*` to Identity over h2c. The method also calls
`WithReference(identity).WaitFor(identity)`. That `WaitFor` is easy to miss and it shapes the startup graph:
all three non-Identity ADC services wait on Identity because they call `WithJwksDiscovery`; Conference has
no other wait on Identity, while Notification and Engagement also carry an explicit one on their gRPC edge.

### `WithE2eRsaKeys`

Reads `E2E_JWT_PRIVATE_KEY_PEM` / `E2E_JWT_PUBLIC_KEY_PEM` from the AppHost's own
process environment and, only when both are non-blank, maps them onto `Jwt__RsaPrivateKeyPem`,
`Jwt__RsaPublicKeyPem` and `Jwks__RsaPublicKeyPem` on the Identity resource. Without the forwarding
every CI login and register fails with "No supported key formats were found" and the readiness gate
times out. Both ADC and Store
(`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`) call it, which is why it lives in the
framework rather than in either AppHost.

### The two E2E lifts

Both are parameterless and read their triggers from the AppHost's own environment, returning the
resource untouched when no trigger fires. The trigger names, the target settings and the lifted values
all live in the framework, so a consuming AppHost writes one line per lift. Two variables
trigger both lifts: `E2E_LIFT_REGISTRATION_THROTTLE` (`E2eLiftTriggerVariable`), which `e2e.yml` sets, and
`E2E_FORCE_WASM`, because a forced-WebAssembly local run produces the same request volume.

- **`WithE2eRegistrationThrottleLift()`** sets `LoginProtection__MaxRegistrationsPerIpPerHour` to
  `E2eRegistrationsPerIpPerHour` (1000), lifted from the production default of 10. An E2E suite registers
  far more than ten accounts from a single localhost IP, so the production default refuses every register
  test past the tenth and the failures look like broken registration rather than the anti-abuse control
  doing its job. It also lifts the service's per-IP `auth-ip` limiter from 30 a minute to 100000
  (`E2eAuthIpPermitLimit`), because with passkeys offered each login-page visit spends one permit on the
  options call before the login spends another.
- **`WithE2eGatewayRateLimitLift()`** lifts three gateway values: `GatewayRateLimiting__PermitLimit` to
  100000 (`E2eGatewayPermitLimit`), `GatewayRateLimiting__GlobalConcurrencyLimit` to 10000, and the
  `auth-tight` route policy's `PermitLimit` to 100000. The whole E2E suite arrives from one loopback client
  IP, so the per-IP window that protects production from a single-source flood reads the suite itself as
  that flood (2026-08-18 ADC run 32185349945: 12 login failures once the window saturated), and the
  anti-credential-stuffing `auth-tight` policy has the same problem for the same reason. The keys are built
  from constants that **mirror** the settings types rather than referencing them
  (`GatewayRateLimitingSection`, `MmcaGatewaySection`, `AuthTightPolicyName`), because this AppHost-tier
  package must not pull in the service-defaults graph to spell one configuration key.

ADC and Store call both the same way in their AppHost `Program.cs`, parameterless, leaving the
environment as the only trigger. A silent regression here surfaces as login and register E2E reds,
never as a build failure.

### `WithH2cHealthCheck`

`H2cHealthCheckExtensions.cs`, covered in full in the health-gating section above. The point to
carry away is that it is the AppHost-side counterpart of the `Http2`-only Kestrel profile: without it,
a `WaitFor` edge into an h2c service silently degrades to "the process started", which is precisely the
condition that lets a dependent resource race a service that has not finished migrating or seeding
(the probe reads `/alive`, which does not wait for warm-up). See
[`H2cHealthCheckExtensions`](group-16-aspire-orchestration.md#h2chealthcheckextensions).

### The data-source helpers

`WithSQLServerDataSource`, its PostgreSQL peer `WithPostgreSQLDataSource`, `WithCosmosDataSource` and
`WithSqliteDataSource` are covered in the AppHost section above.

### The composition helpers

The rest of the package is the wiring every gateway-fronted AppHost repeats, one call each, walked
through in the AppHost section above: `AddSelectedBroker` and `WithSelectedBroker`
(`BrokerSelection.cs`), `WithMmcaServiceInfrastructure` (`ServiceInfrastructureExtensions.cs`)
over the `ServiceEndpointProfile` enum (`ServiceEndpointProfile.cs`), `WithMmcaGateway`, `WithMmcaUi`
and `WithGatewayApiEndpoints` (`GatewayUiExtensions.cs`), `WithUiLinks` and `WithIssuer`
(`IdentityLinkExtensions.cs`), `AddServiceTokenSigningKey` and `WithServiceTokenSigningKey`
(`ServiceTokenExtensions.cs`), `MmcaReplicas.FromEnvironment` and `WithMmcaReplicas`
(`MmcaReplicas.cs`), and the two UI render-mode switches `WithE2eForceServer` and
`WithE2eForceWebAssembly`. The Store AppHost is composed from the same calls
(`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`).

Three more calls (`OriginSigningExtensions.cs`) carry the background-hop settings.
`AddOriginSigningKey` adds one generated secret parameter of 64 letters and digits, kept in the AppHost's
user secrets. `WithOriginSigning(signingKey, enforceAfter)` gives a service that key in `Enforce` mode: the
service signs the identity it writes on a broker message, an outbox row or an internal-command row, and
from the `enforceAfter` instant it refuses one that is unsigned or altered. `WithoutAnonymousRateLimit` sets
`RateLimiting__AnonymousPermitLimit` to 0, because the gateway and the UI host already meter anonymous
callers where they enter. ADC calls the last two on all four services with production's cutoff, and
[`BackgroundHopDeploymentTests`](group-29-testing-infrastructure.md#backgroundhopdeploymenttests) keeps the
AppHost and Bicep settings together. See
[`OriginSigningExtensions`](group-16-aspire-orchestration.md#originsigningextensions).

---

## The six Dockerfiles

All six Dockerfiles share the same multi-stage structure (`base`, `build`, `publish`, `final`) and the same
digest-pinned base images, and each builds either of the two framework lines the repo carries (Store's five
images, with no Notification service, build `net10.0` only:
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Dockerfile`). None build the AppHost: it is a local-only
orchestration artifact, never deployed.

### Common structure

**The framework line is a build argument.** Each file declares `ARG MMCA_NET=net11.0`: `net11.0` is
production and `net10.0` the permanent second line, selected with `--build-arg MMCA_NET=net10.0`, which
`deploy.yml` passes from its `runtime` input. That one argument picks the runtime base image and, through
the `MmcaNet` environment variable in the build stage, the target framework and the lock-file set.

**Stage `base`**: one runtime stage per line, `base-net11.0` on
`mcr.microsoft.com/dotnet/aspnet:11.0-resolute-chiseled-extra` and `base-net10.0` on
`aspnet:10.0-noble-chiseled-extra`, each **pinned by digest**, with `FROM base-${MMCA_NET} AS base` choosing
between them, then `WORKDIR /app` and `EXPOSE 8080`, the one port the gateway binds. Each image exposes
exactly the ports its host binds: the UI image 8080 too, the three h2c services 8080 plus their 8081 probe
listener (`MMCA.ADC.Identity.Service/Dockerfile`), and Notification 8080, its 8081 gRPC endpoint and its
8082 probe port (`MMCA.ADC.Notification.Service/Dockerfile`). BuildKit builds only the stage the final image
descends from, so the other line's base image is never pulled. The digest is the point of each `FROM`: the
tag still names the channel, but the digest is what resolves, so a re-tagged tag cannot silently change the
runtime under a rebuild. The images are **chiseled**: no shell, package manager or coreutils in the runtime
image, and non-root by default; the `-extra` variant keeps ICU and tzdata, which the `es` culture and the
event time zones need, and SkiaSharp's `NativeAssets.Linux.NoDependencies` removes any fontconfig
requirement. The human-readable versions (11.0.1 and 10.0.16 for aspnet, 11.0.101 for the SDK) live in the
comment directly above each `FROM` (the `net11.0` note adds that .NET 11 ships no `noble` images, which is
why the two lines name different distributions), because a Dockerfile comment has to sit on its own line,
and each is bumped together with its digest.

**Stage `build`**: a single `mcr.microsoft.com/dotnet/sdk:11.0` image, digest-pinned for the same reason,
because the .NET 11 SDK builds both framework lines. It re-declares `ARG MMCA_NET` (an `ARG` before the
first `FROM` is visible to `FROM` lines only) and promotes it to `ENV MmcaNet`, which MSBuild reads as the
`MmcaNet` property, so restore and publish need no `-p:` flag. The stage restores the `MMCA.Common.*`
packages from GitHub Packages, and the token is a **BuildKit secret**, never a build argument: each restore
step is `RUN --mount=type=secret,id=github_token` and reads `/run/secrets/github_token` into `GITHUB_TOKEN`
for that one command. The comment in that stage says why: an `ARG` promoted to `ENV` lands in image layers, the
build cache, and `docker history`. CI therefore hands it over as a `github_token` secret, not a
`--build-arg`.

**Restore runs in locked mode wherever a lock file exists.** The gateway copies **both** lock files
alongside its `.csproj`: `packages.lock.json` belongs to the `net11.0` line, and on `net10.0`
`Directory.Build.props` points `NuGetLockFilePath` at `packages.net10.0.lock.json` instead. Both travel
because `--locked-mode` with the selected lock file absent does not fail: it restores unlocked and writes a
fresh one. With them in place the restore passes `--locked-mode`, and the four service images do the same
against their own project (`MMCA.ADC.Identity.Service/Dockerfile`). That turns the image build into a
reproducible restore: a transitive version that moved since the lock was written fails the build instead of
quietly shipping. The UI image follows the same rule: each of its eight project files travels with both of
its lock files, and its restore of `MMCA.ADC.UI.Web` passes `--locked-mode`. That works because
`Directory.Build.props` enables lock files for every project, the Blazor WASM subtree (`MMCA.ADC.UI.Web` +
`MMCA.ADC.UI.Web.Client`) included: its comment records that the NETSDK1124 trimming-evaluation failure
which once kept that subtree out no longer reproduces, and that a locked package-mode publish of UI.Web
passes on both framework lines (`MMCA.ADC/Directory.Build.props`). The **publish** restore is never locked
in any of the six, and the comment in the five ReadyToRun files is explicit about why: publish is
RID-specific (`linux-x64`, inferred for ReadyToRun) while the committed lock files are RID-agnostic, so
locked mode fails there with NU1004. The restore step above it is the locked gate.

There is deliberately **no `dotnet build` step** in any of the six. The comment in the five ReadyToRun
files records the measurement (CI run 30115729720, 2026-07-24): a build stage emitted `bin/Release/<tfm>/`
while the ReadyToRun publish emits `bin/Release/<tfm>/linux-x64/`, so publish never reused the build
output and every image compiled twice, about 75 s of waste per image. Publish does its own restore and
build.

**Stage `publish`**: runs `dotnet publish ... -o /app/publish /p:UseAppHost=false` against the same project,
with the same secret mount because publish performs its own restore pass. The four services and the Gateway
add `/p:PublishReadyToRun=true` so cold starts on fractional-vCPU containers skip first-request JIT; the UI
image does **not**, and its comment notes that without R2R the publish reuses the same `obj/` path a build
step would have produced. Every publish also passes `-p:RunAnalyzers=$RUN_ANALYZERS`, an argument declared
in the publish stage only, so its value never invalidates the build stage's restore layer, and defaulting to
`true`. `deploy.yml` passes `false` on `main` and `true` from any other ref, because a squash merge onto an
up-to-date branch means the PR jobs already ran the analyzers at error severity on this exact tree; source
generators run either way. The analyzer gate (`TreatWarningsAsErrors`, `AnalysisMode=All`) therefore lives
in the PR jobs, and the image build on `main` does not pay for it a second time.

**Stage `final`**: `COPY --from=publish /app/publish .` into the `base` layer, sets
`ASPNETCORE_ENVIRONMENT=Production`, declares `HEALTHCHECK NONE`, because the chiseled image has no shell or
HTTP client to run a container-level check and Azure Container Apps ignores `HEALTHCHECK` anyway (liveness
and readiness are the ACA probes in `infra/main.bicep`, see
[Local-to-cloud parity](#local-to-cloud-parity)), and then **drops privileges** with `USER $APP_UID`.
`APP_UID` (1654) and its matching non-root `app` user come from the aspnet base image. Nothing in these
images writes to the container filesystem at runtime: the Gateway, for one, registers no Serilog file sink
at all, because unlike the service hosts it never calls `AddCommonSerilog` and logs through the default
console and OpenTelemetry providers; the Serilog rolling file sink of the UI and the four services is skipped in Production; and the
DataProtection key ring, where configured, lives in blob storage. Read and execute on the root-owned `/app`
payload is all the runtime needs. Every port the hosts bind is 8080 or higher, outside the privileged range
a non-root user cannot bind. The line is kept **last** in the final stage on purpose: the build and publish
stages still need write access to `/src` and the NuGet folder. The `ENTRYPOINT` form of the `dotnet`
invocation closes each file.

### Gateway Dockerfile

`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Dockerfile`

The build stage copies only the gateway's `.csproj` and its two lock files before restoring, then copies the
full `Source/` tree before publishing. The comment explains why the full tree is needed:
`Directory.Build.props` links `GlobalUsings.IdentifierType.cs` from each module's `Shared` project, so the
source tree must be present even though the gateway itself references no module projects. The gateway has
minimal NuGet dependencies (`MMCA.Common.Aspire`, Azure.Startup, Gateway and YARP, per the comment above the
project-file `COPY`), so restoring from the project file alone works, and the lock files travelling with the
project file are what let that restore run `--locked-mode`.

Entrypoint: `dotnet MMCA.ADC.Gateway.dll`.

### UI (Blazor Web) Dockerfile

`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Dockerfile`

The build stage copies the solution file and then eight `.csproj` files
individually, each with its `packages.lock.json` and `packages.net10.0.lock.json`, before restoring in
locked mode: three `*.Shared` projects, three `*.UI`
projects, and the two web host projects (`MMCA.ADC.UI.Web` + `MMCA.ADC.UI.Web.Client`). This is a
layer-caching optimization: a change in a source file does not invalidate the restore cache. After
restoring, the full `Source/` tree is copied and the publish stage builds it.

Entrypoint: `dotnet MMCA.ADC.UI.Web.dll`.

### Four service Dockerfiles

`MMCA.ADC/Source/Services/MMCA.ADC.{Identity,Conference,Engagement,Notification}.Service/Dockerfile`

All four are identical except for the project they restore, publish and start, and for the third port
Notification exposes. Each opens with a pinned BuildKit frontend,
`# syntax=docker/dockerfile:1.29.0@sha256:...`, pinned by tag and digest for the `COPY --parents` the
restore layer relies on, rather than whatever frontend the daemon happens to bundle; a parser directive must
be the first line, so its version note sits below it. The restore layer copies only what restore reads:
every project file under `Source/` and both lock files beside each one, with `--parents` keeping each file
at its path. Services reach most of the tree through project references (each Migrations project to its own
module Infrastructure), so the set is wide, but a change to source files alone leaves that layer and the
restore below it cached; only a project, lock or build-configuration change busts it. Each service then
restores its own `.Service.csproj` in locked mode, copies the full `Source/` tree for publish because
`Directory.Build.props` links each module's `GlobalUsings.IdentifierType.cs`, and publishes with ReadyToRun;
all four drop to `USER $APP_UID` and carry their entrypoint:

- `dotnet MMCA.ADC.Identity.Service.dll`
- `dotnet MMCA.ADC.Conference.Service.dll`
- `dotnet MMCA.ADC.Engagement.Service.dll`
- `dotnet MMCA.ADC.Notification.Service.dll`

[Rubric §17, DevOps and Deployment] continues: having one Dockerfile per deployable means each image is
independently versioned and deployed. CI declares all six as a six-way parallel matrix
(`.github/workflows/deploy.yml`), skipped on pull requests and gated as a whole on the `changes` job
classifying the diff as code, and it also waits on the `foundation` job, which deploys
`infra/foundation.bicep` (the ACR and the Log Analytics workspace only, nothing traffic-facing) ahead of the
gates so the images build concurrently with the roughly 20-minute `e2e-gate` instead of after it, and whose
job outputs carry the registry name and login server every leg pushes to, since `acrName` comes from a
`uniqueString` that cannot be recomputed outside Bicep. Each leg additionally carries a `changed` column
from the `changes` job's per-image dirty map. A leg whose image is clean skips the build and push and
re-tags the last `:latest` to this sha instead, a registry-side `az acr import` manifest copy that pulls and
pushes no layer, so it still concludes **success**: the comment above the job records why that matters,
since `deploy` gates on the job-level `needs.build-images.result == 'success'` equality and a skipped leg
would turn the whole job `skipped` and silently cancel the deploy. The `UseAppHost=false` publish flag
strips the native executable wrapper; the Docker entrypoint invokes the DLL directly via the already-present
runtime in the base image.

A dirty leg builds with `docker/build-push-action` on a Buildx builder, because the default docker
driver cannot import or export a layer cache and every leg starts on a fresh runner with an empty local
cache. The cache lives in the ACR the job already authenticates to, `mode=max`,
one ref per image and framework line. The comment gives the reasons: the GitHub
Actions cache has a hard 10 GB per-repo quota with LRU eviction that six multi-stage SDK images would
thrash; `max` is required because the expensive restore and publish layers sit in the build stage, which
`min` does not cache; and the per-line ref keeps a rollback build from reading or overwriting the
production line's layers. The leg always pushes the sha tag and pushes `:latest`
only on a `net11.0` build, so a `net10.0` rollback build never moves the tag a later clean leg copies
from.

The same clean leg then copies the fresh sha tag back onto `:latest`. That
second copy exists because of the registry's own housekeeping: the daily ACR purge task deletes
image tags not updated for three days, sparing only the three most recently updated of those per
repository, and minting
a sha tag never touches `:latest`, so after a few deploys that leave an image clean the very tag the
re-tag reads from would age out, get purged, and fail the next clean leg, which blocks the whole deploy
through the same `success` equality. Copying the identical digest moves only the
tag's timestamp; the build-and-push leg already pushes `:latest` on every `net11.0` build, so both legs
keep it alive.

Every leg, built or re-tagged, then **pins the image digest** this run produced. The comment gives the
reason: the sha tag is mutable, so anyone holding `AcrPush` could re-point it between this job and the
rollout, and Container Apps would pull whatever it names. A built leg takes the digest `build-push-action`
reports for the manifest it pushed (the build step carries `id: build` for this), a re-tagged leg reads the
digest the `az acr import` just wrote with `az acr repository show`, and anything that is not a `sha256:`
digest fails the leg rather than fall back to the tag. Matrix legs cannot publish per-leg job outputs
reliably, so each leg hands its digest on as a one-line `image-digest-{image}` artifact kept for one day,
with `if-no-files-found: error`. The `deploy` job downloads all six and builds every image parameter for
`main.bicep` as `{acr}/{image}@{digest}`, refusing to deploy by tag when a digest is missing or malformed.

Each leg ends with a **container-image CVE scan** of that exact digest, so the scanned image is the deployed
image: Trivy against `{acr}/{image}@{digest}`, table format, `CRITICAL,HIGH`, `ignore-unfixed: true`,
`exit-code: '1'`. It exists because the supply-chain job's CycloneDX SBOM and `dotnet list --vulnerable`
cover the managed NuGet graph only, so nothing else inspects the OS layer (openssl, zlib, the ICU tail) of
any of the six images. It runs on every leg, the re-tagged clean images included: their content has not
changed but the vulnerability database has, so re-scanning is what catches a CVE disclosed after the image
was built. It is a **deploy gate** (ADR-093): the step carries no `continue-on-error`, so a fixable
CRITICAL/HIGH finding fails the leg, and because `deploy` needs `build-images`, nothing rolls out. The gate
was switched on only after the baseline was observed clean, as the workflow comment records: all six chiseled images scanned 0 OS and 0
dotnet-core CRITICAL/HIGH findings on the v1.277.0 deploy. Because the bases are digest-pinned, a CVE
disclosed against a pinned digest reds every deploy until the digest is bumped, and the comment states that
this is the intent, with two deliberate exits: bump the base-image digest to a patched one (the normal fix),
or accept a specific CVE in a repo-root `.trivyignore`, one line per id with a written justification and a
review date above it. That second exit is in use: `MMCA.ADC/.trivyignore` accepts `CVE-2026-136270`, a libc6
flaw in the .NET 11 chiseled base that Ubuntu has fixed but Microsoft has not yet rebuilt into a published
image, so there is no patched digest to move to. The entry ends in `exp:2027-01-15`, which makes the
exception lapse by itself and the gate red again if the digest has not moved by then. A failure of the
action itself (an ACR pull, a vulnerability-database download) also fails the leg, and the instruction is to
re-run the failed job rather than bypass the gate; `ignore-unfixed: true` stays because a CVE with no fixed
package version is not actionable inside a deploy.

[Rubric §32, Dependency and Supply-Chain] assesses whether what ships is known, pinned and checked. The
digest-pinned bases, the `--locked-mode` restores in all six images, the BuildKit-secret token and the
per-image Trivy scan of the digest the deploy then rolls out are four independent parts of that: what the
image is built *from* is pinned, what it restores is pinned, the credential never lands in a layer, and the
assembled image is inspected before the deploy job points a container app at it.

---

## Local-to-cloud parity

The AppHost topology maps directly to the Azure infrastructure provisioned by `infra/main.bicep`. The
table below cross-references the local resource with its Azure equivalent:

| Local (AppHost) | Azure (Bicep) |
|---|---|
| SQL Server container (persistent) | Azure SQL Server; the same four databases (`ADC_Identity`, `ADC_Conference`, `ADC_Engagement`, `ADC_Notification`), each Basic 5 DTU / 2 GB outside conference mode, with `conferenceMode` lifting all four to S2 for the day, because Conference and Engagement carry the attendee hot path, Identity reached 38 percent of Basic's 300 sessions in the rehearsals, and Notification was never loaded there, so its 400-user size is unproven; the template prices the four at about $9.20 a day over Basic while the mode is on, and carrying a `service` tag equal to the owning container app's, so one tag-grouped cost report splits compute and storage per service, with weekly/monthly/yearly long-term retention on top of Basic-tier PITR. The three databases that hold an audit-trail table (`ADC_Identity`, `ADC_Conference`, `ADC_Engagement`; Notification has no audited entities) also get a database-level audit policy recording every `UPDATE` or `DELETE` on `dbo.AuditTrailEntries` outside the database, routed both to the Log Analytics workspace and to a year-long archive storage account in the SQL region, because, while `useManagedIdentitySql` is off (its default), the services connect with the server admin login and could otherwise rewrite the [ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html) trail without a record. The legacy `AtlDevCon` database is declared in neither place, and with its bacpac deleted on 2026-10-03 it has no rollback source |
| Redis container (persistent) | Azure Managed Redis (`Microsoft.Cache/redisEnterprise`, Balanced B0, no HA), OSS-cluster policy and volatile-LRU eviction, injected as `ConnectionStrings__redis` from Key Vault on the four services |
| RabbitMQ container (persistent, management plugin), or the Service Bus emulator container under `ADC_BROKER=servicebus` | Azure Service Bus (Standard tier; Basic only supports queues, while the transport publishes each event on its own topic and binds each consuming host with a subscription that forwards into that host's queue). The template declares that topology itself: one queue per consuming host (Notification consumes nothing, so it has none), one topic per event, and the forwarding subscriptions, with one per-service SAS rule rather than one credential for the whole fleet |
| MailDev container (fixed ports 1080/1025) | Not provisioned; a real SMTP relay via `Smtp__Host` / `Smtp__Port` / `Smtp__From` on Identity, the one service that sends mail |
| `MessageBus__Provider=RabbitMq` (AppHost default) | `MessageBus__Provider=AzureServiceBus` (Bicep env var on all four services) |
| Aspire dashboard (OTLP) | Application Insights workspace-based resource (`APPLICATIONINSIGHTS_CONNECTION_STRING`) |
| `WithSQLServerDataSource` injects one connection-string env var | Bicep injects the same one plus `DataSources__{Module}__SQLServerMigrationsAssembly` and `Outbox__DatabaseName` |
| h2c health probe from the AppHost (`WithH2cHealthCheck`) | Dedicated HTTP/1.1 probe listener via `HealthProbe__Port`, 8081 on the three h2c services and 8082 on Notification, because the ACA platform probes speak HTTP/1.1 |
| `WithJwksDiscovery(identity, gateway)`: the JwtBearer authority is the gateway's `https` endpoint, which proxies the discovery fetch to Identity | `Authentication__JwtBearer__Authority=http://<identity app>` with `Authentication__JwtBearer__RequireHttpsMetadata=false` on Conference, Engagement and Notification: the fetch goes to Identity through Container Apps internal ingress, not through the gateway, a deliberate split the Store AppHost records beside its own `WithJwksDiscovery` calls (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). On Identity, the one app with configured keys, the signing key id comes from the `jwksKeyId` parameter; during a key rotation the optional `rsaPreviousPublicKeyPem` (fed by `deploy.yml` from the `JWT_RSA_PREVIOUS_PUBLIC_KEY_PEM` secret) keeps the outgoing public key published under its old kid as `Jwks__AdditionalKeys__0__*`, and drops `Jwt__MinimumRsaKeySizeBits` to 2048 only while that pre-rotation key is configured, so the three validators see both keys through the one JWKS document |
| `WaitFor` gates on `/alive`; only the UI gates on `/health/ready` | The ACA probe block splits the same two paths by job: startup and liveness on `/alive`, readiness on `/health/ready`, all three against the probe port on the four services and against the main port 8080 on the UI. The gateway is the exception: its readiness probe also targets `/alive` (see [Readiness that reflects the edge's job](#readiness-that-reflects-the-edges-job)). Readiness polls every 30 s rather than 10 s, because the DB-aware check issues a `SELECT 1` per probe; the probe request and its dependency row are kept out of trace export by the probe filter, which is on by default |
| Outbox poll interval: framework default 2 s | `Outbox__PollingIntervalSeconds=300` on every service; Identity, Conference and Engagement, the three hosts that call `AddScheduledJobs`, also slow the runner's idle wake to `Scheduler__PollingIntervalSeconds=300`. Internal commands (ADR-114) deliberately poll faster at `InternalCommands__PollingIntervalSeconds=60` on all four, because a row is signalled when it is written or, when enrolled in a transaction, once that transaction commits, so the interval mainly bounds the retry of a row that failed, and 60 s keeps such a retry from waiting five minutes |
| `WithOriginSigning` on all four services: one generated key, id `local`, in the AppHost's user secrets | `MessageBus__OriginSigning__*` on the same four services, with one shared Key Vault key, id `adc1`. Both sides run `Enforce` from the same fixed instant, and `BackgroundHopDeploymentTests` fails when the two instants differ |
| `WithoutAnonymousRateLimit` on all four services | `RateLimiting__AnonymousPermitLimit=0` on all four, because their ingress is internal and anonymous traffic is metered per visitor at the gateway and the UI host |
| Telemetry knobs at their defaults (sample everything, all metric families on, probe traces filtered, Polly duration histograms dropped) | `Telemetry__TracesSampleRatio=0.25`, `Telemetry__DisableHttpClientMetrics=true`, `Telemetry__DisableRuntimeMetrics=true`, `Telemetry__DisableAspNetCoreMetrics=true`, `OTEL_METRIC_EXPORT_INTERVAL=300000`, plus the distro switch `AzureMonitor__EnableLiveMetrics=false`. `Telemetry__FilterProbeTelemetry` and `Telemetry__EnablePollyDurationMetrics` are set nowhere, because their defaults are already the production behavior |
| UI pages uncompressed: `UseMmcaBlazorWebPipeline` skips response compression in Development, because hot reload injects its script into the HTML and cannot once the body is encoded | Response compression on, ahead of everything that writes a body, so rendered pages, `/Error` and the `/not-found` re-execute are all compressed; static assets keep their own precompressed files (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`) |
| Gateway: YARP request-routing lines at `Information` | `Logging__LogLevel__Yarp=Warning` on the gateway container and no other, because YARP's two lines per proxied request duplicated `AppRequests` and `AppDependencies` in the console-log stream; `Warning` keeps the forwarder's error lines |

The transport switch (`RabbitMq` to `AzureServiceBus`) is entirely environment-driven. No code path changes
between local and production: each service's
`Program.cs` registers the Azure Service Bus transport (`AddAzureServiceBusTransport()`) and calls
`AddBrokerMessaging` with its configuration and its consumers (Notification has none), and that call reads
`MessageBus:Provider` and branches accordingly. This is
[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (outbox + in-process dispatch +
background processor) combined with the infrastructure flexibility of `MessageBusProvider` selection.

Be honest about what that buys and what it does not. Environment-driven transport selection means no `#if`
and no second code path, but the **default** local run still uses a different broker than production:
RabbitMQ exercises the framework's built-in RabbitMQ transport
(`MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`), not the Service Bus
topic topology, its quotas, or its admin-plane behavior. ADC closes that gap on two fronts rather than one.
The `ADC_BROKER=servicebus` opt-in (its rationale is the comment above `AddSelectedBroker` in the AppHost)
runs the whole inner-loop stack against the official emulator, so a developer chasing a transport bug can
reproduce it locally; and `Tests/Integration/MMCA.ADC.ServiceBusEmulator.IntegrationTests` runs
MMCA.Common's native Azure Service Bus transport (`AzureServiceBusTransport.cs`) with ADC's real
integration-event contracts and the production entity names against the same emulator, proving admin-plane
topology provisioning and the AMQP round-trip (`ServiceBusRoundTripSmokeTests.cs`). It runs as the
`servicebus-emulator-smoke` job of `.github/workflows/cross-service-tests.yml`, on every pull request to
`main` (where it is a required check), on the weeknight schedule and on dispatch. Its recency also gates the
deploy: the `cross-service-freshness` step in `deploy.yml` requires it and the RabbitMQ `cross-service` job
to have succeeded in the same run within the last five days, so a red here is fixed rather than waved
through. The residual gap is what the emulator itself does not model (real quotas, real throttling, the real
admin plane), which is narrower than the gap a RabbitMQ-only inner loop leaves.

[Rubric §7, Microservices Architecture] is directly served by the fact that the extraction boundaries (gRPC
contracts, broker interfaces, JWKS token validation) are identical in both environments. An engineer can
validate a cross-service event flow locally before it reaches the Azure Service Bus in production.

[Rubric §17, DevOps and Deployment] is served by the single-command local run matching the production
topology in process count and service-discovery mechanism, and, with the emulator opt-in, in transport. Two
gaps in that match, MailDev versus a real SMTP relay and the default RabbitMQ versus Azure Service Bus, are
intentional and each is scoped: the first never runs in production, the second has both the opt-in emulator
and the emulator smoke tier above.

---

## The YARP Gateway's role

The gateway (`Source/Hosts/MMCA.ADC.Gateway`) is a pure YARP reverse proxy. It has no `DbContext`, no
`ModuleLoader`, no REST controllers, and no broker connection. Its `Program.cs` contains **no route
definitions at all**: the route table is configuration, not code. `appsettings.json`'s `ReverseProxy`
section owns every route pattern and every cluster, so adding or repointing a route is an appsettings edit
plus a matching entry in `RouteMapTests` (which pins the whole table), never a change to hand-written
`MapForwarder` calls.

### The route table

`Gateway/appsettings.json` declares **45 routes across 5 clusters** in its `ReverseProxy` section, every
destination an in-cluster service-discovery name over cleartext, never a public URL. The route families, in
file order:

- The identity and administration block: the credential routes `/Auth/login`,
  `/Auth/register` and `/Auth/token`, the `/Auth/{**catch-all}` that carries everything else, `/Users`,
  `/UserClaims`, the administration prefixes `/Admin/Users`, `/Admin/Roles`, `/Admin/ViewAsGrants` and
  `/Admin/MachineClients`, the three per-module audit-history prefixes (`/Admin/Identity/AuditHistory`,
  `/Admin/Conference/AuditHistory`, `/Admin/Engagement/AuditHistory`), and the two `/.well-known`
  documents (`jwks.json` and `openid-configuration`).
- The Conference block: seventeen aggregate prefixes from `/Events` to `/Activities`, the two
  `/SessionAssets` routes, `/Admin/Conference/FeatureFlags` and `/mcp`.
- The Engagement block: `/Bookmarks`, `/CheckIns`, `/LivePolls`, `/Points`, `/SessionQuestions`,
  `/Tickets` and `/Admin/Engagement/FeatureFlags`.
- `/Notifications` to cluster `notification-rest` and `/hubs/*` to cluster `notification-hub`. Both point at
  the same `http://notification` destination; they are two clusters because a cluster is what carries the
  forwarder request config, and these two need different ones.

The cluster each route names is pinned route by route, in both directions, by `RouteMapTests`, so an
unpinned route fails that test. `/Partners` shows the shape every new aggregate takes at the edge: one
prefix route, `"AuthorizationPolicy": "anonymous"`, the same `conference` cluster, no forwarder config of
its own, and a matching row in the test that pins the table. Nothing in `Program.cs` changes to carry it.

Two of those entries are worth reading rather than counting.

**The `auth-tight` policy sits on the credential submissions and nothing else.** `/Auth/login`,
`/Auth/register` and `/Auth/token` have routes of their own (`Order` -1, so they win over the `/Auth`
catch-all) because they are the surface a credential-stuffing run targets. The catch-all also matches
`/Auth/refresh`, which is routine traffic: the UI container calls it server-side for every SSR session
refresh. Those calls carry the visitor's address in `X-Forwarded-For`, but one address is often many people
(a conference venue is one NAT address), and under the policy they would share one 30-per-minute bucket for
renewals. ADR-019 leaves `RefreshAsync` without a per-IP policy at the service layer too. So everything else
under `/Auth` (refresh, logout, forgot/reset password, the OAuth callbacks) stays on the edge global
limiter alone.

The two `/.well-known` routes carry the only other named policy, `wellknown`: 60 requests per 60 seconds per
client IP. The edge limiter always lets `/.well-known` through, so this route policy is the only meter the
gateway has on those two anonymous documents.

**Every route states `"AuthorizationPolicy": "anonymous"`.** A proxied route carries no authorization
metadata of its own, so without the declaration the anonymous posture of the whole table would be an absence
rather than a statement, with nothing for a reviewer or a fitness test to read (SEC-Common-16). The
declaration makes the posture readable; it does not make a new route fail closed. The framework's fallback
policy is deliberately **not** registered in this host, so a route added without a policy still inherits the
anonymous default rather than failing closed at the edge. `builder.Services.AddAuthorization()` plus
`app.UseAuthorization()` evaluate the declared policy, with no `UseAuthentication` above them on purpose:
the gateway authenticates no one and the bearer travels untouched to the service that does. The fallback is
not adopted because it ships in `MMCA.Common.API`, and referencing that package would pull the whole MVC and
controller stack into a pure-YARP host and into the edge container image; the four services and the UI head,
which already reference it, do adopt it.

### Three forwarder profiles, on two axes

There are three profiles, not two, and they differ on HTTP version and activity timeout (the header comment
in `Program.cs` enumerates them).

The `identity`, `conference` and `engagement` clusters each state `"Version": "2.0"` with
`"VersionPolicy": "RequestVersionExact"` in their own `HttpRequest` block. Exact is load-bearing: on
cleartext there is no ALPN to negotiate, so `RequestVersionOrLower` silently downgrades to HTTP/1.1 and the
`Http2`-only backend rejects it. That pair stays per-cluster rather than moving into the shared defaults,
because **which** clusters speak h2c is a per-cluster fact, not a default.

The two Notification clusters state no `HttpRequest` block at all, so YARP's HTTP/1.1-capable defaults
apply, because SignalR's WebSocket transport begins with an HTTP/1.1 Upgrade handshake and Notification
therefore stays `Http1AndHttp2`.

The **timeouts** are not in the clusters at all. They live in the `MmcaGateway` section that
`MMCA.Common.Gateway` binds (`GatewaySettings.SectionName`,
`MMCA.Common/Source/Hosting/MMCA.Common.Gateway/GatewaySettings.cs`):

- `MmcaGateway:ClusterRequestDefaults:ActivityTimeout = "00:01:40"` applies to every cluster that states no
  value of its own. That value is the shared backend total-request budget of 90 s
  (`HttpResilienceDefaults.TotalRequestTimeout`,
  `Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`) plus a deliberate 10 second margin. The
  margin is the whole point: the forwarder must **outlive** the backend's own total request budget, or a
  call that exhausts the backend surfaces a gateway abort that hides the backend's real error.
- `MmcaGateway:ClusterRequestOverrides:notification-hub:ActivityTimeout = "01:00:00"` is the one cluster
  whose budget genuinely differs. A hub connection is long-lived by design (a WebSocket or long-poll stays
  open for the session), so applying the REST budget to it would tear down healthy hubs.

Precedence is per property and most-specific-wins, which is why the three h2c clusters keep their local
`Version`/`VersionPolicy` pair while inheriting the shared timeout.

### What `AddMmcaGateway` adds on top

`builder.Services.AddReverseProxy().LoadFromConfig(...).AddMmcaGateway(configuration).AddServiceDiscoveryDestinationResolver()`.
`AddServiceDiscoveryDestinationResolver` is what turns `http://identity` into a real endpoint; without it
YARP would treat `identity` as a DNS host. `AddMmcaGateway`
(`MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs`) binds the `MmcaGateway` section and adds seven
things on top of the loaded table, plus a connect retry this host leaves off:

1. The shared cluster request profiles described above.
2. Version forwarding exactly as each cluster states it. The same config filter merges each request
   property per cluster, most specific first, and adds no HTTP version of its own: HTTP/2 reaches the
   three h2c services only because their clusters declare `Version` 2.0 with `RequestVersionExact`, and a
   new cluster in front of an `Http2`-only service must state the pair too, or it answers 502.
3. Passive destination health checks on every cluster that declares none: YARP marks a destination unhealthy
   from the failures in the responses the gateway is already forwarding, with no extra probe traffic (the
   defaults are `GatewayPassiveHealthCheckDefaults`). Each cluster here has one destination, and YARP's
   default `HealthyOrPanic` policy keeps sending to it while it is marked unhealthy, so the signal steers
   traffic only where a cluster has a healthy peer to prefer. **Active** probes stay at the framework
   default, off: the gateway's `appsettings.json` declares no `HealthCheckDefaults` section, and the comment
   in its place gives the reasoning. Every cluster fronts exactly one Container Apps internal address, so an
   active probe has no healthy peer to steer traffic to, and each probe is an HTTP request that bills an
   otherwise idle downstream replica at the Container Apps active rate ([Rubric §31, Cost and FinOps]).
4. `X-MMCA-Route` / `X-MMCA-Cluster` trace headers on every proxied request, with any inbound value
   stripped first so a downstream can trust them (`GatewayTraceHeaderSettings`), plus the named per-route
   rate-limiter policies routes reference by name.
5. Removal of the edge limiter's trusted-caller and synthetic-traffic bypass headers from every proxied
   request, so a downstream never receives them.
6. Removal of a client-supplied tenant header (`X-Tenant-Id` unless `Tenancy:HeaderName` names another)
   from every proxied request, because this host leaves `MmcaGateway:ForwardTenantHeader` unset. A service
   that trusts the header would otherwise let any caller choose its tenant.
7. A Kestrel header-encoding selector that reads the correlation header as Latin-1, so a value that is not
   valid UTF-8 reaches the correlation middleware (which replaces it) instead of an empty 400.

### The gateway's own pipeline

The middleware order in `Gateway/Program.cs` is itself the documentation, and each position is
argued:

- `UseCommonForwardedHeaders()` comes **first**, because behind Azure Container Apps ingress
  every connection arrives from the ingress proxy's IP, and without it the per-client-IP rate-limit
  partition would collapse to one shared window for all real users.
- `UseGatewayCorrelation()` stamps the correlation ID on the **request** headers before
  anything can short-circuit (a 429 from the edge limiter included), so the proxied request carries it
  downstream and the service-side middleware adopts the same ID rather than minting a second one.
- `UseCommonSecurityHeaders()` is early so the headers apply to forwarded API responses, the
  SignalR hub, the static pages and the health endpoints alike.
- `MapDefaultEndpoints()` then `UseCors()`.
- `UseGatewayRateLimiting()` sits after CORS so a rejected preflight is still a CORS answer, and before the
  proxy is mapped so a throttled request never reaches a backend. One middleware serves both limiters: the
  edge global limiter from `AddGatewayRateLimiting` and the named per-route policies `AddMmcaGateway`
  registered (`auth-tight` on the credential routes, `wellknown` on the two discovery documents), and a
  request must satisfy both.
- `UseStaticFiles()` and three extension-less static pages, each `AllowAnonymous` and each served before
  `MapReverseProxy()` so it is answered locally rather than forwarded: `/privacy`, the URL the App Store and
  Google Play listings link to; `/terms`; and `/delete-account`, the deletion URL the Google Play listing
  requires, so it must answer without any credential.
- `UseAuthorization()` evaluates the per-route `AuthorizationPolicy` the table declares, with
  no `UseAuthentication` above it, and `MapReverseProxy()` maps the whole
  route table from configuration.

The pipeline has no request-size branch. Session-material uploads are the one request the gateway forwards
that is bigger than Kestrel's 30 MB default, so the cap is raised on that route alone: the
`conference-session-assets-file` route (`/SessionAssets/file`) carries `"MaxRequestBodySize": 52494336`, 50
MB plus multipart headroom, and `RouteMapTests.cs` pins it. A global raise would hand every other route a 50
MB body budget it has no use for, and the service that terminates the request enforces its own cap with
`[RequestSizeLimit]`.

The edge limiter's own numbers are configuration: 120 requests per 60 second window per client IP, a
replica-wide concurrency ceiling of 200, and `/hubs` on the bypass list because a SignalR connection is
long-lived and its negotiate/reconnect traffic must not be throttled (defaults in
`MMCA.Common.Aspire/Gateway/GatewayRateLimitingSettings.cs`); health probes and
`/.well-known` are always exempt from it. The `auth-tight` route policy is 30 requests per
60 seconds partitioned on client IP with no queue, declared in the `MmcaGateway` section of
`appsettings.json`. All of these count per replica. On a conference day the Bicep's `conferenceMode` raises
the per-IP window to 3000 and `auth-tight` to 300, because the whole venue arrives through one NAT address.

A trusted-caller path exists because every server-side call the UI container makes to this gateway, the SSR
session refresh above all, leaves from that container's single address, which the per-IP window would
otherwise treat as one client. `GatewayRateLimiting:TrustedCallerHeaderName` names the header (default
`X-Internal-Caller-Key`) and **only** the name; the secret arrives as
`GatewayRateLimiting__TrustedCallerSecret` from Key Vault, never from checked-in configuration. A request
that proves the secret skips the replica-wide concurrency ceiling, but it is **not** exempt from the per-IP
window by default: `TrustedCallerMode.PerVisitor`, the default, counts it against the visitor whose address
the UI host forwards in `X-Forwarded-For`, and lets it through unmetered only when no visitor address is
present. `TrustedCallerMode.Exempt` is the opt-in that exempts every trusted-caller request
(`MMCA.ADC/infra/OPERATIONS.md`).

The two health paths are cached rather than exempted-and-uncached. `/health` and `/health/ready` are
anonymous and unconditionally exempt from both limiters (which ADR-088 requires so a flood cannot starve
Container Apps' own probe), and without a cache that exemption turns one anonymous `/health` request into
four live internal GETs against a 0.25 vCPU gateway. `MMCA.Common.Aspire` serves both paths from a
single-flight `CachedHealthReportProvider` whose window is `HealthChecks:CacheSeconds`, pinned to 10 here.
The Container Apps readiness probe does not read this report (it targets `/alive`, see below), so its
consumers are the availability web test and operators, and ten seconds keeps a real outage visible almost
immediately.

### Readiness that reflects the edge's job

`AddGatewayDownstreamHealthChecks("identity", "conference", "engagement", "notification")` registers one
`downstream-{name}` check per service, each GETting `/alive` through a service-discovery-resolved client,
tagged `Optional` (`MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs`). The tag is the decision:
the checks show on `/health` but stay off both `/health/ready` and `/alive`. A deployment usually runs a
single gateway in front of every route, so a gateway made unready by one downstream outage would stop
serving the healthy routes too: one failed service becomes a whole-site outage, and a downstream that scales
to zero or rolls a deployment looks like one. Restarting the gateway fixes nothing about a downstream being
down either, so the checks gate neither probe, and the gateway's readiness is its own warm-up. Failure
status stays `Unhealthy` rather than `Degraded`, because `/health` answers `503` only for Unhealthy, so the
availability web test polling `/health` still alerts on a downstream outage and the report names the service
that failed.

Production points the platform's readiness probe at `/alive` as well. The gateway container app probes
`/alive` for startup, liveness **and** readiness, all on port 8080 (`MMCA.ADC/infra/main.bicep`),
and the comment on the readiness entry records why: `/alive` makes no downstream
request, so a 30 second probe never keeps an idle service replica off the Container Apps idle rate, and
because the downstream checks sit outside `/health/ready`, one failed downstream never marks the
**only** gateway replica unready and takes the whole site down, healthy routes included. The full
aggregate stays on `/health` for the availability web test and its alert. No cold-revision
protection is lost, because the gateway registers no JwtBearer scheme, so the OIDC metadata warm-up task
`AddServiceDefaults` would otherwise wait on has nothing to fetch. This is the gateway's exception to the
service pattern in the parity table, where readiness stays on `/health/ready`.

One call covers all four because the probe does not need to be told which protocol each downstream speaks.
`DownstreamProbeVersion.Auto` is the default; it negotiates per downstream and latches the answer for the
life of the process, so the three h2c REST services latch HTTP/2 on their first poll and Notification
answers `HTTP_1_1_REQUIRED` once and latches HTTP/1.1. The fallback is a one-time cost per downstream, not a
per-poll one.

Whatever still probes that aggregate has an observable cost, and the gateway's `appsettings.json` pays it
down at the logging layer: at `Information` the per-request `System.Net.Http.HttpClient` logs for the
`gateway-downstream-*` clients write lines per probe for traffic no user made, so that category sits at
`Warning`, as do `Polly` (the probe clients carry no retry handler, so it logs nothing per probe) and the
YARP health monitor, `Yarp.ReverseProxy.Health` (its active probes are off here), while YARP's own
request-routing lines stay at `Information`. Production goes one step further and caps YARP too:
the Bicep sets `Logging__LogLevel__Yarp=Warning` on the gateway container and no other host, because at
`Information` YARP writes two lines per proxied request that Container Apps ships to Log Analytics, measured
at about 177k lines and 77 MB a week, the largest console-log stream in the workspace and all of it already
recorded as `AppRequests` and `AppDependencies`. `Warning` keeps the forwarder's error lines, so a failed
proxy hop still logs.

### The three architectural purposes

1. **Single entry point.** The MAUI client and Blazor UI always talk to the gateway: the Blazor UI to the local
   one under Aspire and to the deployed one in production (where its server-side calls use the gateway's
   internal container-app address), and the MAUI client, as shipped, to the production gateway its
   embedded `appsettings.json` names. Neither client is hardcoded to individual service addresses.
   This allows services to be scaled, moved, or split without client changes.

2. **TLS termination.** The three REST backends (Identity, Conference, Engagement) run HTTP/2 cleartext
   (h2c) for gRPC; Notification keeps `Http1AndHttp2` defaults for the SignalR WebSocket Upgrade and serves
   gRPC on a separate `Http2`-only endpoint. The gateway terminates TLS (in Azure the Container Apps ingress
   in front of it does) and forwards to services over cleartext, so no service handles a certificate for
   the internal hop. In Azure the platform encrypts that hop itself: `infra/main.bicep` turns on the
   Container Apps environment's peer traffic encryption (`peerTrafficEncryptionEnabled`, on by default).
   Locally the JWKS discovery routing exploits this: JwtBearer's HTTP/1.1 backchannel hits the
   gateway over HTTPS, the gateway forwards to Identity over h2c, and the JWKS document is returned
   transparently. In Azure the services' authority is the Identity app's internal address instead, so that
   fetch does not pass through the gateway (see
   [Why the gateway proxies JWKS discovery](#why-the-gateway-proxies-jwks-discovery-and-stamps-the-issuer)).

3. **Extraction reversibility.** If a service needs to be re-merged into the monolith or split further, only
   the YARP route table changes, and it is a configuration file. Clients and other services are unaffected.
   This is [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) (service
   extraction topology): "transport at the edge keeps extraction reversible."

[Rubric §7, Microservices Architecture] is directly served: clients talk to one address; services
talk to each other via gRPC or the broker; the gateway is the only component that knows the current
service topology on behalf of clients.

---

## Startup ordering summary

The health-based `WaitFor` chain imposes this ordering. Two things shape it that are not visible at the
call site: every non-Identity service waits on Identity through `WithJwksDiscovery`, which adds
`WithReference(identity).WaitFor(identity)`, and every one
of those waits gates on a **liveness** answer over the protocol the target actually serves, not on
readiness. The database, broker, Redis and MailDev waits come from `WithMmcaServiceInfrastructure`.

```
SQL Server container health
  |- Database resources health (adc-identity, adc-conference, adc-engagement, adc-notification)
       |- Identity Service  (WaitFor: identityDb, broker, redis, mailDev; gate: h2c /alive)
            |- Conference Service (WaitFor: conferenceDb, broker, redis, mailDev,
            |    identity via JWKS; gate: h2c /alive)
            |    |- Engagement Service (WaitFor: engagementDb, broker, redis, mailDev,
            |         conferenceService, identityService explicit (gRPC edge) and
            |         again via JWKS; gate: h2c /alive)
            |- Notification Service (WaitFor: notificationDb, broker, redis, mailDev,
                 identityService explicit (gRPC edge) and again via JWKS;
                 gate: stock HTTP/1.1 /alive)
                 |- Gateway (WaitFor: all four services; gate: stock /alive, never /health/ready)
                      |- UI (WaitFor: gateway + all four services; gate: /health/ready)
```

Six edges deliberately carry a `WithReference` with no `WaitFor`: Conference to Engagement (the reverse half
of the bidirectional gRPC pair), Engagement to Notification (the fire-and-forget live channel), Identity to
Engagement, Notification and Conference (the export aggregation), and Notification to Conference (the
live-channel join gate). Conference to Engagement and the three Identity edges would close a cycle against a
wait that already exists in the other direction. The other two are left out because the caller tolerates an
absent peer: a failed live-channel publish is logged and never blocks Engagement, and a failed join lookup
refuses the join, which the client can retry. All six retry via the gRPC resilience pipeline until the peer
is ready.

---

## Where the composition is exercised

Everything above is composition code, and composition code has a specific blind spot: a renamed resource, a
reference that no longer resolves, a `WaitFor` cycle, or a data source that stopped being injected is
invisible to `dotnet build` and to every in-process test tier, because those tiers boot hosts directly
through `WebApplicationFactory` and bypass the orchestration. Three places run the orchestration for real.
The framework owns the test base: MMCA.Common's `apphost-testing` job boots a sample AppHost through
`Aspire.Hosting.Testing` and is both blocking and a required merge check
(`MMCA.Common/.github/workflows/ci.yml`; the base is
[ADR-117](https://ivanball.github.io/docs/adr/117-apphost-integration-test-base.html)). And ADC's `e2e.yml`
starts this AppHost for every Playwright run (`MMCA.ADC/.github/workflows/e2e.yml`, after the Aspire CLI
install through MMCA.Common's `aspire-cli` composite action; the step sets
`ASPIRE_SUPPRESS_CLI_RUN_HOOK=true` so Aspire 17's run hook does not turn that
`dotnet run -c Release --no-build` into an `aspire run` that drops `-c Release` and starts a never-built
`bin/Debug`), so a wiring break surfaces as a failed stack start or a red browser suite: on the deploy path
through the chromium `e2e-gate` on a UI diff (`MMCA.ADC/.github/workflows/deploy.yml`), and on the scheduled
firefox and webkit legs.

The third place is ADC's own **AppHost outage tier**, `apphost-tests.yml`. It boots this AppHost through
Aspire's testing builder on throwaway session-lifetime containers, stops Redis and then RabbitMQ, and
asserts what Notification's `/health`, `/health/ready` and `/alive` answer while each is down and after it
is back (`MMCA.ADC/.github/workflows/apphost-tests.yml`;
`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcDependencyOutageTests.cs`). That is the
liveness-versus-readiness split this chapter keeps returning to, tested against a real outage rather than a
mocked check. There is no SQL Server scenario, because a restarted SQL Server container comes back empty and
the services migrate only at start. It runs on dispatch, weekly on Tuesdays, and on pull requests that touch
the AppHost, the services, the tier itself or the package versions, and it is deliberately not a required
check and not a deploy gate. The test project sits outside the solution and both filters, and without its
opt-in variable, Docker or a development certificate every test skips with the reason, so an ordinary test
run never starts containers.

[Rubric §14, Testability and Test Strategy] assesses whether the test suite covers the risks the system
actually carries. An orchestration file is a genuine failure surface with no compiler covering it, and the
answer here is proportionate: the framework proves the shared test base once, and the consumer's
composition is proven by the suite that has to boot it anyway, with a narrow outage tier for the one thing a
healthy boot cannot show.

---

## Rubric category index for this chapter

| Category | Where primarily embodied |
|---|---|
| §7 Microservices Architecture | `WithReference` declared only for real call edges, so the gRPC topology reads as code; the gateway as the only component that knows the service topology on behalf of clients; identical extraction boundaries (gRPC contracts, broker interfaces, JWKS token validation) locally and in Azure |
| §11 Security | The GitHub Packages token as a BuildKit secret in all six Dockerfiles, and the non-root `USER $APP_UID` final stage; JWKS discovery, so user tokens share no symmetric secret, routed through the gateway locally and issuer-pinned from the same resource; `AddAzureKeyVaultConfiguration` and `AddAzureDataProtection` as single framework calls gated on configuration keys absent locally; the hardened default CSP baseline |
| §12 Performance & Scalability | The ACA-tuned `SocketsHttpHandler` (`MMCA.Common.Aspire/Extensions.cs`) and the OIDC metadata warm-up task, both aimed at Consumption-plan cold starts and idle-replica penalties; ReadyToRun publish on the five non-UI images |
| §13 Observability & Operability | Dual OTLP / Azure Monitor export from one binary; thirteen MMCA.Common meters registered by literal name from one `FrameworkMeterNames` list; probe-trace filtering that raises the signal ratio of `AppRequests` rather than only cutting volume |
| §14 Testability & Test Strategy | `AppHostBicepParityTests` (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs`) subclasses MMCA.Common's `AppHostBicepParityTestsBase`, which reads the AppHost `Program.cs` and `infra/main.bicep` as text, without booting the stack, and fails when a `WithReference` edge has no matching `services__` entry in Bicep or a Bicep entry has no matching edge (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/ServiceDiscovery/AppHostBicepParityTestsBase.cs`); ADC exempts only the one UI-to-gateway edge (`ui->gateway`), with a stated reason, and a blank reason fails the test, which pins the one failure surface no compiler covers; the booted composition is exercised by `e2e.yml`, and its behavior under a Redis or RabbitMQ outage by the opt-in `apphost-tests.yml` tier |
| §17 DevOps & Deployment | Persistent container lifetimes shared by the inner loop and the Aspire-driven E2E CI run; one Dockerfile per deployable behind the six-way `build-images` matrix with per-image dirty gating (`deploy.yml`); the parity table's environment-driven local-to-cloud mapping |
| §29 Resilience & Business Continuity | The liveness-versus-readiness split on every startup gate, including the gateway's `/alive` gate that avoids the readiness-aggregate wedge; `WithReference` without `WaitFor` on six edges, absorbed by the gRPC resilience pipeline; `"optional"`-tagged dependency checks that keep a degradation partial |
| §31 Cost / FinOps | The six telemetry knobs, the Live Metrics switch and the metric export interval; `OutboxPollFilterProcessor` and `ProbeTelemetryFilterProcessor` suppressing two classes of span nobody asked for; the gateway's probe-log trim and its production-only YARP log floor; the 30 s readiness cadence in the ACA probe block; the gateway's YARP active probe switched off and its readiness probe on `/alive` rather than the downstream fan-out |
| §32 Dependency & Supply-Chain | Digest-pinned `aspnet` and `sdk` base images in all six Dockerfiles; `--locked-mode` restore in all six; deploy by digest, pinned per image in `build-images` and refused when missing (`deploy.yml`); the per-image Trivy scan of that same digest, a deploy gate on any fixable CRITICAL/HIGH finding (`deploy.yml`) |
| §33 Developer Experience | One command brings up six processes and four containers with no Compose file and no hand-set environment variables; the `ADC_BROKER=servicebus` parity opt-in that is paid for only when needed |

---

## Not determinable from source

- The full set of integration events that flow over the broker is not in the AppHost. Its inline comments
  name three (`UserRegistered`, `SpeakerLinkedToUser`, `SpeakerUnlinkedFromUser`) and their handlers;
  `MMCA.ADC/infra/main.bicep` declares one topic for each of the ten published events
  (`brokerTopicNames`), and `BrokerTopologyBicepTests` holds that list equal to the code. The handlers
  themselves belong to the messaging chapter, not this one.
- The headless-AppHost stall is an operational fact recorded in `MMCA.ADC/AGENTS.md` and the workspace
  `CLAUDE.md`, not something any source file asserts. There is no code path or config key to cite for it.
- The AppHost declares the Service Bus emulator's endpoints and connection string. How the transport
  consumes `UseDevelopmentEmulator=true` and `MessageBus:EmulatorAdminEndpoint` is in `MMCA.Common.Azure`
  (`AzureServiceBusTransport`, `ServiceBusEmulatorSupport`), outside the files this chapter walks.
- Every ingestion figure quoted in the cost sections (roughly 65% of AppMetrics, about 290 MB of a 500 MB
  daily stream, 100% of `AppRequests` rows from probes, the ASP.NET Core meter family at 73% of ingestion,
  Live Metrics holding 64% of vCPU-seconds on the active rate, the YARP forwarder's roughly 177k console
  lines a week) comes from the inline comment that records the measurement, not from a workspace query this
  chapter ran: the comments above the telemetry variables in `MMCA.ADC/infra/main.bicep`, and, for the probe
  share, the summary of `ProbeTelemetryFilter`.
- That the `AtlDevCon` database is actually gone from the Azure SQL server is asserted by the template's
  comment, which is explicit that Incremental-mode Bicep never deleted it and an
  operator did, after the template stopped declaring it. The template can only prove the declaration is
  absent, not the server's current state.
