# Aspire: one command brings up the whole distributed app

> Series: MMCA.Common · Article #31 (tutorial) · Pillar P2/P5 · Group G16 · Rubric §13,§33 · ADR-023/025/041/070 ·
> Status: grounded in `MMCA.Common/AGENTS.md` (the "Aspire package" bullet and the "Microservices Extraction
> Boundaries" section), `Website/docs-src/onboarding/devops-aspire.md`, and
> `Website/docs-src/onboarding/group-16-aspire-orchestration.md`.
> No em dashes.

**Subtitle:** Four service processes, four databases, a broker, a cache, a mail interceptor, and a
live telemetry dashboard, all from a single `dotnet run`. Here is how MMCA.Common wires that with
.NET Aspire, step by step.

---

Spinning up a distributed system on a laptop is usually where good intentions go to die. You need SQL
Server, a message broker, maybe Redis, a way to read the emails the app sends, and the four service
processes themselves. Each one wants a connection string, a port, and an environment variable, and the
README that explains the order to start them in is always a little out of date.

The result is the worst kind of friction: a new engineer spends a day getting the stack to boot, and
even then "works on my machine" hides a topology that does not match production. Integration bugs wait
until CI, or worse, until a deploy.

This tutorial walks the other path. With .NET Aspire and the two `MMCA.Common.Aspire*` packages, the
whole distributed application is declared once as code, and one command brings it up with a dashboard
showing live logs, metrics, and traces from every process. We will go from a clone to a running
dashboard, and then look at exactly what the framework wired for you.

## Prerequisites

You need a few things in place before the first run:

- **.NET 11 SDK** (`global.json` pins 11.0.101). The framework libraries multi-target `net10.0` and
  `net11.0` with C# 15.0; ADC runs on `net11.0`, and Store stays on `net10.0`.
- **Docker** (or a compatible container runtime) running locally. Aspire provisions SQL Server, Redis,
  RabbitMQ, and a mail interceptor as containers.
- An app that consumes MMCA.Common. You can scaffold one in a command
  (`dotnet new install MMCA.Templates` then `dotnet new mmca-app -n Your.App`), which generates an
  AppHost wired to SQL Server plus an API and a Blazor UI. Or clone one of the two reference consumers,
  **MMCA.ADC** (the Atlanta Developers Conference app) and **MMCA.Store** (e-commerce). The walkthrough
  below uses ADC's topology because it is the fuller example: four services, a gateway, and a UI. A
  scaffolded app starts at the monolith end of that spectrum and grows into it.

The two framework packages that make this work:

- **`MMCA.Common.Aspire`** is the *service-side* baseline. Every running process opts into it for
  OpenTelemetry, health checks, service discovery, HTTP resilience, and startup warm-up.
- **`MMCA.Common.Aspire.Hosting`** is the *AppHost-side* orchestration vocabulary. It exports the
  fluent helpers that wire the broker, JWKS discovery, and per-service databases.

They are deliberately separate assemblies so a running service never drags in the full `Aspire.Hosting`
tooling graph (the doc comment on the hosting package spells this out).

## Step 1: run the whole stack with one command

From the consumer repo, the entire local topology comes up with:

```powershell
# From MMCA.ADC/ (in MMCA.Store/ the project is Source/Hosting/MMCA.Store.AppHost)
dotnet run --project Source/Hosting/MMCA.ADC.AppHost
```

That single command brings up everything the application needs locally: four SQL Server databases,
Redis, RabbitMQ with its management UI, a MailDev SMTP interceptor, four extracted microservice
processes, a YARP gateway pinned to `https://localhost:6001`, and the Blazor UI pinned to
`https://localhost:6002`. The Aspire dashboard opens automatically and shows live logs, metrics, and
distributed traces from every process via an OTLP endpoint it injects into each one.

No Docker Compose file is needed. No environment variables need to be set by hand. The AppHost is the
single source of truth for the local topology.

> A heads-up for headless or scripted runs: the AppHost wants an interactive console to launch the
> dashboard and the control plane. If you launch it from a background process it can stall at
> control-plane init. Run it interactively in a terminal you can watch.

Once it is up, the dashboard (the URL is printed in the console) is your control panel: every resource,
its health, its logs, its traces, and the endpoint links for the RabbitMQ management UI and the MailDev
inbox (`http://localhost:1080`).

## Step 2: understand what `AddServiceDefaults()` configured

Each service host gets one baseline before anything app-specific, either by calling `AddServiceDefaults()`
itself, as below, or through `AddMmcaServiceHost`, which calls it for the ADC and Store services:

```csharp
// A service's Program.cs (representative shape, calling it directly)
var builder = WebApplication.CreateBuilder(args);
builder.AddServiceDefaults();   // from MMCA.Common.Aspire
// ... app-specific registration ...
var app = builder.Build();
app.MapDefaultEndpoints();      // health + liveness probes
```

`AddServiceDefaults()` is the service-side baseline, and it is identical across both consumer apps
because it lives in the framework, versioned in lockstep, with no per-app copy to drift. It configures
three things you would otherwise hand-roll:

1. **OpenTelemetry** for logging, metrics, and tracing. Logs include the formatted message and scopes;
   metrics cover ASP.NET Core, `HttpClient`, and the .NET runtime unless a host turns those cost knobs
   off (Step 6); tracing instruments ASP.NET Core and `HttpClient` and subscribes
   five activity sources: the application's own, `MMCA.Common.Outbox`, `MMCA.Common.Messaging` (the
   broker transport), `MMCA.Common.InternalCommands`, and `MMCA.Common.AI`. It also registers thirteen
   MMCA-specific meters
   by literal name: `MMCA.Common.Outbox` (a dead-letter counter, a processed counter, a dispatch-lag
   histogram, a pending-depth gauge, and an oldest-pending-age gauge), `MMCA.Common.Cqrs` (RED
   histograms for command and query handlers, query cache hit and miss counters, and the
   authorization-denied and timeout counters), `MMCA.Common.Idempotency` (the idempotency filter's
   replay, conflict, and degraded counters), `MMCA.Common.Scheduler` (the recurring scheduler's run
   outcomes, duration, and schedule lag, inert in a host that never turns `Scheduler:Enabled` on),
   `MMCA.Common.Broker` (the broker transport's dead-lettered messages and failed settles plus outbox
   circuit-breaker openings, inert in a host that stays on the in-process bus), `MMCA.Common.OutputCache` (the output-cache
   eviction consumer's failed tag evictions), `MMCA.Common.BestEffort` (the swallowed failures of
   best-effort side effects), `MMCA.Common.InternalCommands` (the durable internal-command runner),
   `MMCA.Common.Persistence` (the optimistic-concurrency conflict counter, tagged by entity type),
   `MMCA.Common.Auth` (password sign-in outcomes, refresh-token reuse, account lockouts, and admin
   actions), `MMCA.Common.Mcp` (MCP tool calls and refusals), `MMCA.Common.OriginSigning` (origin
   signature verifications), and `MMCA.Common.AI` (the optional AI package's token spend and call duration, inert until a host
   adds that package and enables `Ai:Enabled`). Polly's own `Polly` meter is subscribed alongside
   them, so retries, timeouts, and circuit transitions leave the process instead of looking like
   plain latency from the outside.
2. **Service discovery**, so a service resolves a peer by name (`http://identity`,
   `http://conference`) rather than a hardcoded address.
3. **Polly resilience handlers on every `HttpClient`**: a **30 second per-attempt timeout**, a
   **60 second circuit-breaker sampling window**, a **90 second total-request timeout**, and one retry
   per hop that never replays a POST or PATCH. Every typed and named `HttpClient` rides this pipeline
   by default (this is the runtime side of ADR-009). Two paths differ: the YARP forwarder builds its
   clients through its own factory and stays outside it, and the gRPC typed clients keep the one-retry
   budget but use their own, tighter timeouts (8 seconds per attempt, 20 seconds total).

It also installs a `SocketsHttpHandler` tuned for Azure Container Apps and a startup warm-up gate (the
gate is covered in Step 3, the handler in Step 7), redacts classified values (a `[Pii]` member logged
through a source-generated logger) before any logging provider writes them, strips Kestrel's `Server`
response header, and registers a startup tripwire that fails the host when configuration asks for a
vendor integration (an Application Insights connection string, say) that no adapter call registered. The point of Step 2 is simply this: the moment a
service calls `AddServiceDefaults()`, it has production-grade telemetry and resilience without writing any
of it.

## Step 3: read the health endpoints from `MapDefaultEndpoints()`

`MapDefaultEndpoints()` exposes the probe surface your platform reads:

- **`/health`** runs all registered checks. This is the one for humans and dashboards. It is served
  through `MapCachedHealthChecks`, a short-TTL single-flight cache, so an anonymous flood on a path
  that sits on the rate-limit bypass costs one probe round per window rather than one per request.
- **`/alive`** is the liveness probe. It runs only the `"live"`-tagged "self" check, so a transient
  dependency outage (SQL Server briefly down, say) does **not** mark the process dead and get it
  killed and restarted. It is deliberately left uncached.
- **`/health/ready`** is the readiness probe, behind the same cache as `/health`. It reports unhealthy
  until the warm-up gate opens, so the platform holds traffic off a replica that is still cold, and
  its predicate excludes both the `Live` and the `Optional` tags. A dependency the app degrades
  gracefully without (a distributed cache behind an in-memory fallback, a broker behind a retrying
  outbox) must not gate readiness: making it readiness-fatal takes every replica out of rotation at
  once and turns a partial degradation into a total outage. Those checks still surface on `/health`.

That split matters. A liveness probe that fails on a downstream outage produces a restart storm; a
readiness probe that ignores cold-start produces slow, failing first requests. Separating the two is
the difference between a system that rides out a blip and one that amplifies it.

The warm-up gate behind `/health/ready` runs `IWarmupTask` implementations once at startup, then opens.
The built-in task, `OpenIdConnectMetadataWarmupTask`, pre-fetches the OIDC discovery document so the
first authenticated request does not pay a cold connection on a CPU-throttled idle replica (the classic
"first request fails, second succeeds" pattern). Failures are logged but never wedge the gate shut.

## Step 4: see how the AppHost wires the distributed app

The AppHost `Program.cs` does not start anything immediately. It builds a *resource model*: a graph of
containers, databases, services, the gateway, and the UI, with their dependency edges. The cross-cutting
wiring vocabulary lives in `MMCA.Common.Aspire.Hosting` as twenty-nine fluent helpers (thirty
methods, because `WithBroker` has one overload per broker resource). Here is the shape of a service
declaration (representative, condensed from ADC's AppHost):

```csharp
// Representative: the broker is chosen once, then every service host attaches it
var withBroker = builder.AddSelectedBroker("ADC_BROKER", sqlServer);   // RabbitMQ unless ADC_BROKER=servicebus

var conferenceService = builder.AddDotnetProject(
        "conference",
        "../../Services/MMCA.ADC.Conference.Service/MMCA.ADC.Conference.Service.csproj",
        options => options.LaunchProfileName = "https")
    .WithMmcaServiceInfrastructure(
        conferenceDb, "Conference",                // per-service database (ADR-006)
        redis, mailDev,                            // distributed cache and mail interceptor
        withBroker,                                // WithBroker on the selected broker resource
        ServiceEndpointProfile.Http2Only);         // liveness over the HTTP/2 cleartext endpoint
```

What each framework helper does:

- **`WithMmcaServiceInfrastructure(...)`** is the chain every service shares, in one call and one
  order: `WithSQLServerDataSource` for its own database, `WithReference` on the cache,
  `WithSelectedBroker` for the broker, `WaitFor` on the cache and the mail server, then the liveness probe
  the endpoint profile selects (`WithH2cHealthCheck` for an HTTP/2-only service, the stock HTTP probe for
  a mixed one). It marks no endpoint external, because a backend service is reached through the gateway:
  only the gateway and UI helpers (`WithMmcaGateway`, `WithMmcaUi`) expose endpoints. It references the
  cache, the database and the broker and never another project, so the AppHost's project-to-project
  edges are exactly the ones it declares itself (Step 5).

- **`AddMessageBroker()`** wraps `builder.AddRabbitMQ(name).WithManagementPlugin()`. One call provisions
  the broker container with its admin UI. `AddServiceBusEmulatorBroker()` is its peer for the official
  Azure Service Bus emulator, so the local topology can stand up either transport. In production the
  same projects point at Azure Service Bus by config alone, with no AppHost change.
- **`WithBroker(rabbit)`** chains `.WithReference(broker).WaitFor(broker)` and sets
  `MessageBus__Provider=RabbitMq`. That environment variable is what the service's `AddBrokerMessaging`
  reads to select the RabbitMQ transport over the in-process bus. When the variable is absent (for
  example in integration tests), messaging short-circuits to in-process, so tests need no real broker.
  The Service Bus emulator overload is the same shape one resource type over: it sets
  `MessageBus__Provider=AzureServiceBus` plus the emulator's connection string and admin endpoint.
- **`AddSelectedBroker("ADC_BROKER", sqlServer)`** makes the broker choice once. When the named
  environment variable reads `servicebus` (case-insensitive) it provisions the emulator through
  `AddServiceBusEmulatorBroker(sqlServer)`; otherwise it provisions RabbitMQ through `AddMessageBroker()`
  with a persistent container lifetime. It returns an attach delegate, and **`WithSelectedBroker(withBroker)`**
  applies it to each service. The two `WithBroker` overloads take different resource types, so the choice
  cannot be one variable handed to one call; the delegate keeps every service chain reading the same single
  line, so a new service cannot quietly be wired to the other broker.
- **`WithSQLServerDataSource(db, "Conference")`** is the AppHost face of database-per-service (ADR-006).
  (The package also ships `WithPostgreSQLDataSource`, `WithCosmosDataSource`, and
  `WithSqliteDataSource` for the polyglot engines in ADR-018.) In one
  chain it references the database, waits for it to be healthy, and injects the multi-source routing
  layer's connection-string environment variable, `DataSources__Conference__SQLServerConnectionString`.
  That entry is what the framework's routing reads:
  with no top-level connection string, the single database a host declares this way also becomes its
  `Default` source, so the framework's own tables and the readiness health check land on it too, and
  each service runs as a clean single-database monolith with one change tracker and one migration set,
  while still owning its own `OutboxMessages` table.
- **`WithH2cHealthCheck()`** gives the AppHost its own health check on a service: a GET to a probe path
  over the service's HTTP/2 cleartext endpoint, so a resource that waits on that service waits for a
  verified answer. An endpoint name the resource never declares is not an error at wiring time; it
  surfaces as a permanently unhealthy check, which keeps dependents waiting instead of letting them
  start against a service nobody verified.

## Step 5: wire the extraction points (gRPC and JWKS)

The same AppHost wires the extraction boundaries that make the modular monolith behave like real microservices: typed
gRPC clients and cross-service auth.

**gRPC references** are declared as directed edges, only where a real call exists:

```csharp
// Representative: only actual call edges are declared
notificationService.WithReference(identityService).WaitFor(identityService);
engagementService.WithReference(conferenceService).WaitFor(conferenceService);
conferenceService.WithReference(engagementService);   // reverse edge, deliberately no WaitFor
```

`WithReference` injects the `services__{name}__http__0` discovery variables the consumer's
`AddTypedGrpcClient<T>(serviceName)` uses to resolve a peer. The deliberate asymmetry on the
Conference and Engagement pair avoids a circular `WaitFor` deadlock: transient "peer not ready" errors
during startup self-heal through the Polly pipeline baked into the typed client.

**JWKS discovery** is wired with one helper per consuming service:

```csharp
notificationService.WithJwksDiscovery(identityService, gateway);
engagementService.WithJwksDiscovery(identityService, gateway);
conferenceService.WithJwksDiscovery(identityService, gateway);
```

`WithJwksDiscovery` sets `Authentication__JwtBearer__Authority` so each service validates RS256 tokens
against Identity's published keys, with no shared symmetric secret. The non-obvious part: it prefers the
**gateway's** HTTPS endpoint over Identity's. The services run HTTP/2-only on cleartext so gRPC can use
prior-knowledge negotiation, but the default JwtBearer backchannel `HttpClient` speaks HTTP/1.1, which
a Kestrel HTTP/2-only endpoint rejects. The gateway terminates TLS, speaks both protocols via ALPN, and
forwards the `/.well-known/*` fetch to Identity over h2c. The metadata fetch works end to end without
weakening any service (ADR-004 and ADR-008).

## Step 6: make the telemetry coherent, and keep the bill down

There are a few more pieces worth knowing, because they shape what you see in the dashboard, and what
you pay for it. Start with the noise. The `OutboxProcessor` background service polls every relational
outbox table on a recurring cycle (high in production, for example 300 seconds, to cut idle work), and
the `InternalCommandProcessor` polls every internal-command queue table the same way. Each idle poll
would otherwise generate a poll span, plus, under the Azure Monitor distro, a child `SqlClient`
dependency span. At scale, those idle spans would dominate ingestion and clutter the dashboard.

`OutboxPollFilterProcessor` (in the Aspire package) is an OpenTelemetry `BaseProcessor<Activity>` that
walks each ending span's parent chain and, for anything descended from a recurring poll activity
(`OutboxPoll` on the `MMCA.Common.Outbox` source, `InternalCommandPoll` on
`MMCA.Common.InternalCommands`), clears the `Recorded` flag so the batch exporters skip it. It is
registered before the exporters so its `OnEnd` runs first. Real per-message `OutboxProcess` spans and
per-command `InternalCommandExecute` spans use restored parent contexts and are never poll descendants,
so genuine outbox and internal-command telemetry survives. The net effect: your traces show real work,
not idle polling, and your observability bill reflects that.

Idle polling is not the only chatter worth refusing. Health probes are the other, and they are bigger:
Container Apps liveness and readiness probes, the gateway's downstream aggregate probes, YARP active
health checks, and the availability web test account for the whole `AppRequests` stream in both
production workspaces, and their children (the health check's `SELECT 1`, the Redis PING, the gateway's
calls to each backend's `/alive`) for most of the dependency rows. `Telemetry:FilterProbeTelemetry` is
on by default, so `ProbeTelemetryFilter` refuses those request and outgoing spans at the
instrumentation options and `ProbeTelemetryFilterProcessor` un-records the dependency children that
were sampled independently. Metrics are left untouched on purpose, so probe traffic still shows up on
dashboards, just not in the trace bill. Four metric knobs sit next to it:
`Telemetry:DisableAspNetCoreMetrics`, `Telemetry:DisableHttpClientMetrics` and
`Telemetry:DisableRuntimeMetrics` each drop a whole meter family through a View (the ASP.NET Core one
matches every meter under the `Microsoft.AspNetCore.` prefix; a View, rather than simply skipping the
instrumentation, because a vendor distro such as Azure Monitor adds those meters itself, which makes the toggle
authoritative instead of advisory), and `Telemetry:EnablePollyDurationMetrics` runs the other way:
Polly's two duration histograms stay dropped unless a host opts in, while its retry and circuit-breaker
event counter always ships.

That filtering only matters because of where the telemetry actually flows, and the framework decides
that by environment, not by code. `AddServiceDefaults()` enables the OTLP exporter when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set, which is exactly the variable the Aspire dashboard injects into
every process, so the dashboard on your laptop lights up with no configuration. OTLP is the one built-in,
vendor-neutral exporter (`Extensions.Telemetry.cs`). A vendor exporter is an adapter package's
single call made after `AddServiceDefaults()`: `AddAzureMonitorExporter()` from the
`MMCA.Common.Azure.Startup` adapter (namespace `MMCA.Common.Azure`, also reachable through
`MMCA.Common.Azure`, which references it) enables Azure Monitor (through `UseAzureMonitor`) when
`APPLICATIONINSIGHTS_CONNECTION_STRING` is set, which the cloud deployment supplies, so production ships
to workspace-based Application Insights (`AzureMonitorExporterExtensions.cs`), and it refuses
to run ahead of the service defaults, whose filter processors must sit before its batch processor. Both exporters can run at once, each
shipping its own copy, so the same pipeline feeds the local dashboard and the cloud with no code change
between them ([how the adapters work](cloud-neutral-vendor-adapters.md)).

A dashboard is only as readable as the trail through it, and one id ties that trail together.
`CorrelationIdMiddleware` reads an `X-Correlation-ID` header off each request, cut to 64 characters (the
width of the persisted correlation columns). When the client sends none, sends a blank value, or sends
one with a control or non-ASCII character (which Kestrel would refuse to echo), it falls back to the
current W3C trace id, then to ASP.NET Core's `TraceIdentifier`. It sets that
id on a scoped `ICorrelationContext` and echoes it on the response header, and the CQRS logging
decorators stamp the same id into every log scope they open. So one id lines up a request's logs, its
response header, and its distributed trace: the first thing you reach for when a call that crossed the
gateway and three services goes wrong.

The last lever is the one a FinOps owner reaches for, because trace volume is the single largest
observability line item. `Telemetry:TracesSampleRatio` is unset by default, so a host keeps every trace
and behavior does not change. A deployed host sets a ratio in the open interval (0,1), for example `0.1`
to keep one trace in ten, and the framework wraps a `TraceIdRatioBasedSampler` in a `ParentBasedSampler`
so a sampled-in request keeps its whole trace intact across service boundaries instead of being shredded
hop by hop. Under the Azure Monitor adapter the distro installs its own sampler in place of that one,
so `AddAzureMonitorExporter()` hands the same ratio to the distro as `AzureMonitorOptions.SamplingRatio`
(fixed-percentage sampling) and switches the distro's trace-based log sampler off, so a sampled-out
trace never takes its error logs with it. The fallback is deliberately biased toward data: a key that is absent, unparseable, or
outside (0,1) reverts to sampling everything, so a typo can raise the bill but can never silently drop
all telemetry.

## Step 7: harden the response headers, and reuse connections

Two smaller pieces round out the baseline, and both are the kind of thing each host would otherwise
hand-roll and drift on.

First, **security headers at the host edge.** Instead of each host independently setting `X-Frame-Options`,
`Referrer-Policy`, `Permissions-Policy`, HSTS, and a Content-Security-Policy (and slowly disagreeing as
they do), the framework ships the pair a host wires in two lines. `AddCommonSecurityHeaders` binds the
`"SecurityHeaders"` config section (when the host passes its configuration) and registers the default CSP
provider; `UseCommonSecurityHeaders` inserts the `SecurityHeadersMiddleware` into the pipeline. Call both
and a new host inherits hardened defaults automatically, with per-host overrides through that config section.
The CSP comes from an `ICspPolicyProvider`: the framework ships a `StaticCspPolicyProvider`, and a host
that needs a dynamic policy (the Blazor web host does) registers its own. The policy travels as a
`CspPolicy(Value, Enforce)` record, so a provider can emit `Content-Security-Policy` to enforce, or
`Content-Security-Policy-Report-Only` to trial a tightened policy without breaking the page first. That
enforce-vs-report switch is the standard safe way to roll a CSP out.

Second, **connection reuse.** The `SocketsHttpHandler` that `AddServiceDefaults()` installs is tuned for
Azure Container Apps so outbound HTTP connections are reused across requests rather than reopened on a
consumption-plan platform, where idle reconnects cost both latency and CPU. It is the same "configure it
once in the shared baseline" move as everything else in this article: the tuning lives in the framework,
not copied into each `Program.cs`.

## Step 8: refuse to boot on bad configuration

One command bringing the stack up is only useful if a misconfigured process says so immediately. A bad
settings value can surface in two places. At **first use**, where a missing SMTP host becomes a 500 on the
first password-reset mail and an unparseable outbox interval becomes a background loop that never drains,
both on a replica that already passed its readiness probe and is taking live traffic. Or at **boot**, where
the host refuses to start and the platform never routes to it. The framework picks boot (ADR-070).

The framework's validated settings sections bind through one shape of chain:

```csharp
services.AddOptions<ConnectionStringSettings>()
    .Bind(configuration.GetSection(ConnectionStringSettings.SectionName))
    .ValidateDataAnnotations()
    .ValidateOnStart();
```

`ValidateOnStart()` is the load-bearing link. `ValidateDataAnnotations()` on its own defers evaluation to
the first resolution, which for a section only a background service reads can be minutes after the replica
started taking traffic; pairing the two converts "configured wrong" into "did not start". Thirty-seven
framework sections bind with both links: the twenty-five Infrastructure sections (connection strings,
SMTP, persistence, outbox, inbox, login protection, password reset, refresh sessions, view-as, message bus, JWKS,
tenancy, cache, query-cache pipeline, feature-flag overrides, scheduler, audit trail, internal commands,
two-factor, email confirmation, sign-in links, permission grants, notifications, push notifications,
outbound webhooks),
plus idempotency, JWT, API rate limiting, UI rate limiting, the Blazor circuit limit, the health-report
cache, the host-edge security headers, the gateway settings, gateway rate limiting, the gRPC service-token
settings, and the optional AI package's settings and content policy, including the
ones behind opt-in features. Two of them, UI rate limiting and the Blazor circuit limit, bind through
`BindConfiguration(...)` instead of `Bind(GetSection(...))`, and the security headers attach the
validation chain first and bind their section only when the host passes its configuration. Ten more
sections call `ValidateOnStart()` without `ValidateDataAnnotations()` and validate another way: the UI's
API settings, whose annotations a source-generated `ApiSettingsValidator` checks so a WebAssembly client
needs no reflection; the cache-key prefix, whose `CacheKeyPrefixOptionsValidator` requires a non-empty
prefix to end in `:` (it is concatenated verbatim into every key); the machine-client, passkey and
origin-signing settings, each with its own `IValidateOptions<T>` validator; the MCP endpoint's settings,
with an inline `Validate` rule; the Google Cloud Storage adapter's settings, which build the storage client
at start so missing credentials fail the boot rather than the first upload; and three Blazor-host sections,
the CSP settings, the browser-host tenant map (`BrowserHostTenants`) and the same-origin API proxy settings
(the proxy section also runs a `PostConfigure` that
fills its gateway address from the API settings). Two registrations add a startup check on a section that
is already validated: webhook delivery fails, naming `AddWebhooks(configuration)`, when the host
registered no subscription store, and the notification pipeline fails, naming the registration, when
the host registered no recipient provider.
The section every host needs, `ApplicationSettings`, binds on the identical chain inside the framework's
module-host wiring, so a consuming app inherits it instead of repeating it and adds only its module-level
sections, such as Store's Stripe configuration. `ModulesSettings` is bound eagerly there and handed
straight to the module loader: nothing resolves it as `IOptions<T>` and the type carries no annotations, so
it is never registered for validation.

Validation lives on the settings type, as data annotations extended by `IValidatableObject` where a rule
spans fields. `JwtSettings` marks `Issuer` and `Audience` required and then checks key material
conditionally on the selected algorithm: HS256 demands a Base64 secret that decodes to at least 32 bytes
(256 bits), RS256 and PS256 demand an RSA private key, and ES384 demands an EC private key. So a host configured for RS256 with no private key fails to boot rather than failing to
sign its first token.

The second half of the contract is uniformity. A section binds in exactly one place and is read through
`Microsoft.Extensions.Options` at the point of consumption, so there is no second path by which an
unvalidated section can reach a handler. The exceptions are deliberate.
`OwnerOrAdminFilterOptions` validates data annotations but skips `ValidateOnStart`, because its required
`BypassRole` has no default the framework could know (the framework knows no role names), so validating it
at startup would fail every host that never applies the filter; validating on first resolve puts the message
in front of the host that actually uses it, and the call site says so. `LegalAcceptanceOptions` binds with
no validation at all, because its one setting has no invalid value (any version string turns the feature on,
null or whitespace turns it off), which its call site also states. A set of optional sections binds without
the validation chain: the UI's layout, legal-link, registration, sign-in and
notification-bell options (where the call sites note that an absent section leaves the defaults), and the
vendor adapters' own settings, such as Azure Blob file storage and Azure Notification Hubs push. The hybrid cache options have no section of their own: they are configured from the
validated cache settings.

## Trade-offs and gotchas, honestly

A single-command stack is a force multiplier, but it has edges worth naming:

- **It wants Docker and an interactive console.** No container runtime means no SQL, Redis, or broker.
  And the AppHost launched headless can stall at control-plane init; run it in a real terminal.
- **Local broker is RabbitMQ by default; production is Azure Service Bus.** The transport switch is
  entirely environment-driven (`MessageBus__Provider`), so no code path changes, but they are not the
  same product. Basic-tier Service Bus supports only queues, while the framework's transport publishes
  each event on its own topic and binds each consuming host to it through a subscription that forwards
  into the host's queue, so the production tier is Standard. ADC narrows the gap on demand: with `ADC_BROKER=servicebus`, the framework's
  `AddSelectedBroker` swaps the official Azure Service Bus emulator in locally through
  `AddServiceBusEmulatorBroker`. That costs a second container and a
  warm-up, which is why the everyday inner loop still runs on RabbitMQ.
- **MailDev is not a real SMTP relay.** The mail interceptor is a local convenience; production uses a
  real relay and is not provisioned by Aspire. Alongside the broker above, this is a deliberate gap
  between local and cloud topology.
- **Persistent containers keep state across runs.** Aspire marks SQL, Redis, and RabbitMQ as persistent
  so you are not re-seeding on every restart. That is a feature, but it also means stale local data can
  outlive a schema change; reset the container when a migration changes shape.
- **Telemetry meters are registered by literal name.** Because the Aspire package has no project
  reference to the assemblies that define `MMCA.Common.Outbox`, `MMCA.Common.Messaging`,
  `MMCA.Common.Cqrs`, `MMCA.Common.Idempotency`, `MMCA.Common.Scheduler`, `MMCA.Common.Broker`,
  `MMCA.Common.OutputCache`, `MMCA.Common.BestEffort`, `MMCA.Common.InternalCommands`,
  `MMCA.Common.Persistence`, `MMCA.Common.Auth`, `MMCA.Common.Mcp`, `MMCA.Common.OriginSigning`, and
  `MMCA.Common.AI` (nor to Polly's own assemblies for the `Polly` meter), those source and meter names
  are duplicated string literals. Fitness tests hold the two framework lists equal to the meters and
  activity sources the Common packages actually create, in both directions, so a rename on one side
  alone, or a new meter nobody added to the list, fails the build instead of shipping unexported.
- **Nothing gates the fail-fast chain.** No fitness test asserts that a new `AddOptions<T>` call carries
  `ValidateDataAnnotations().ValidateOnStart()`. The uniformity in Step 8 is convention held by review,
  not an enforced gate, so a section added without the chain fails silently, which is to say it fails
  later. The related trade: bad configuration becomes a crash loop rather than a degraded start, which is
  the intended exchange but takes the whole rollout instead of one code path.

None of these are reasons to avoid Aspire. They are the reasons to know what the one command actually
stood up.

## Apply this even without MMCA

The pattern ports cleanly to any Aspire app:

1. Put **service defaults** (telemetry, discovery, resilience) in one shared method every host calls,
   not copy-pasted per service. Drift between hosts is where observability gaps hide.
2. Split **liveness** from **readiness**. Liveness ignores dependency outages; readiness gates on
   warm-up. Conflating them causes restart storms or slow first requests.
3. Declare topology as **code in the AppHost**, with `WaitFor` edges only where a real dependency
   exists. The resource graph becomes the documentation.
4. **Filter recurring background spans** out of export. Idle polling at scale is a real line item.
5. **Validate configuration at startup**, not at first use. Bind every section with
   `ValidateDataAnnotations().ValidateOnStart()` so a misconfigured host never reaches the readiness gate
   and never takes traffic it cannot serve.

---

**What we covered:** how one `dotnet run` on the AppHost brings up the full distributed stack with a
live dashboard; what `AddServiceDefaults()` configures (OpenTelemetry, service discovery, Polly
resilience at 30s/60s/90s); what `MapDefaultEndpoints()` exposes (`/health`, `/alive`,
`/health/ready`); how the AppHost wires the broker, per-service databases, gRPC references, and JWKS
discovery through the `MMCA.Common.Aspire.Hosting` helpers; how `OutboxPollFilterProcessor` and the
probe-telemetry filter keep idle poll spans and health-probe traffic out of telemetry while
`Telemetry:TracesSampleRatio` and the four metric knobs cap ingestion cost with fail-safe defaults;
how `CorrelationIdMiddleware` ties a request's logs to its trace and the built-in OTLP exporter plus
the adapter-registered Azure Monitor exporter feed the local dashboard and workspace-based Application
Insights; how
`AddCommonSecurityHeaders` plus `UseCommonSecurityHeaders` and a tuned `SocketsHttpHandler` harden
responses and reuse connections from the same shared baseline; and how the fail-fast configuration
contract binds the framework's settings sections with `ValidateOnStart()` so a misconfigured host
refuses to boot instead of failing on its first request.

**Next in the series:** extracting a module out of the monolith into its own gRPC service, live, using
the AppHost wiring you just met.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the Aspire chapter, or
`dotnet add package MMCA.Common.API` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- Packages: `MMCA.Common.Aspire` (service defaults) and `MMCA.Common.Aspire.Hosting` (AppHost wiring).

*Tags: .NET, C Sharp, Microservices, DevOps, Observability*

*Notes: 2026-12-24: 29 helpers and 30 methods in `MMCA.Common.Aspire.Hosting` (three are in `OriginSigningExtensions.cs:48,72,93`); ten sections validate without data annotations, `BrowserHostTenants` added (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/DependencyInjection.cs:249-256`); ADC and Store services reach `AddServiceDefaults()` through `AddMmcaServiceHost` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:85`); the broker meter counts dead letters and failed settles (`BrokerMetrics.cs:38-53`).
re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`). Paths are under
`MMCA.Common/Source/` unless stated. Every anchor below was re-read this pass unless marked "carried", which
means it keeps its 2026-11-25 value and was not re-opened this pass.
Prerequisites: SDK 11.0.101 pinned at `MMCA.ADC/global.json:3` and `MMCA.Common/global.json:3`; libraries
multi-target `net10.0;net11.0`, default `net11.0` (`MMCA.Common/build/Frameworks.props:23-24`); `LangVersion`
15.0 at `MMCA.Common/Directory.Build.props:18`, `MMCA.ADC/Directory.Build.props:50` and
`MMCA.Store/Directory.Build.props:47`; ADC and Store take `TargetFramework` from `$(MmcaNet)`
(`MMCA.ADC/Directory.Build.props:42`, `MMCA.Store/Directory.Build.props:39`), ADC on net11.0 and Store on
net10.0 per ADR-141 (all carried except the two `global.json` pins).
Baseline (`Hosting/MMCA.Common.Aspire/Extensions.cs`): `AddServiceDefaults` `:45` (doc comment naming the
`Server` header and log redaction `:31-43`), `AddClassifiedLogRedaction` `:52`, `AddWarmupReadiness` called
`:54` and defined `:153` with `OpenIdConnectMetadataWarmupTask` at `:158`, `AddServerHeader = false` `:59`,
host-integration tripwire `:65` (validator `:66-67`, comment `:61-64`), `ConfigureHttpClientDefaults` `:72` with
the YARP-forwarder exclusion comment `:69-71`, `AddStandardResilienceHandler` `:83` (timeouts and retry budget
`:85-88`, POST/PATCH never retried `:99`), `SocketsHttpHandler` `:130` (tuning comment `:117-129`). Carried:
`Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:15,18,21` (30s / 60s / 90s),
`MaxRetryAttempts = 1` `:32`, `GrpcAttemptTimeout` 8s `:72`, `GrpcTotalRequestTimeout` 20s `:75`, applied
to typed gRPC clients at `Presentation/MMCA.Common.Grpc/DependencyInjection.cs:142-146`.
Telemetry (`Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`): `FrameworkActivitySourceNames` `:87-93`
(four entries) plus the application name, subscribed `:132-133`, five trace sources in all (`MMCA.Common.Messaging`
is `BrokerWire.ActivitySourceName`, `Core/MMCA.Common.Infrastructure/Messaging/BrokerWire.cs:19`, carried;
`AiTelemetryName = "MMCA.Common.AI"` `:43`); `FrameworkMeterNames` `:59-74`, thirteen MMCA meters by literal
name (doc comment `:45-58`), `MMCA.Common.Auth` `:70`, `MMCA.Common.Mcp` `:71`, `MMCA.Common.OriginSigning` `:72`,
subscribed `:353`; `ConfigureMetrics` defined `:293`; Polly meter `:360` (`PollyMeterName` `:30`, literal because
Aspire holds no Polly reference, comment `:26-29`), the duration View and the `EnablePollyDurationMetrics` gate
are carried; `OutboxPollFilterProcessor` `:171`, `ProbeTelemetryFilterProcessor` `:184`,
`ParentBasedSampler(TraceIdRatioBasedSampler)` `:193-194`, `TryGetTraceSampleRatio` fallback `:235-248`; OTLP
`AddOpenTelemetryExporters` doc and body `:206-226`, `OTEL_EXPORTER_OTLP_ENDPOINT` read `:220`. The Aspire project
references only `MMCA.Common.Shared` (`Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj:73`), which is why the
source and meter names are literals. Fitness tests hold both lists equal to what Common creates, in both
directions: `Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:17-32`
(`:18` every meter exported, `:29` list names only real meters) and `FrameworkActivitySourceExportTests.cs:28`/`:34`
and `:39`/`:46`. `MMCA.Common.Auth` instruments: sign-in `Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:257`
(meter `:224`), refresh reuse `:288`; lockout `Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:68`
(meter `:59`); admin action `Presentation/MMCA.Common.API/Controllers/Administration/AdminActionMetrics.cs:46`
(meter `:20`). `MMCA.Common.Mcp` `Presentation/MMCA.Common.Mcp/McpToolAudit.cs:31` (tool calls `:51`);
`MMCA.Common.OriginSigning` `Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningMetrics.cs:12`
(verifications `:23`). The three metric-knob anchors (`DisableAspNetCoreMetrics`, `DisableHttpClientMetrics`,
`DisableRuntimeMetrics`) and `FilterProbeTelemetryConfigKey` are carried. Azure Monitor:
`Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs` (namespace `MMCA.Common.Azure` `:6`,
`ConnectionStringKey` `:18`, `AddAzureMonitorExporter` `:55`, order guard `:57-64`, `UseAzureMonitor()` `:86`,
sampler hand-off to `AzureMonitorOptions.SamplingRatio` `:78-96` (doc `:35-40`), `EnableTraceBasedLogsSampler = false`
`:91` (doc `:41-47`)); `MMCA.Common.Azure` references it (`Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`,
carried).
Health (`Hosting/MMCA.Common.Aspire/Extensions.Health.cs`), carried: `MapDefaultEndpoints` `:143`, `/health`
cached `:154`, `/health/ready` cached with the `Live`/`Optional` exclusion `:174-176`, the `/alive` mapping and the
"self" check tag. Also carried: the poll filter (`OutboxPollFilterProcessor.cs:26-29`, `:49`, `:60-64`), the
outbox meter instruments (`OutboxMetrics.cs:41,47,57,75,98`), `CorrelationIdMiddleware.cs:23,26,40-50,61-65` and
the security headers (`SecurityHeaders.cs:268`, `:288`, `:296`, `:299`, `CspPolicy` `:78`; its `:276-277` chain
was re-read). Re-read: CQRS instruments `Core/MMCA.Common.Application/UseCases/Decorators/CqrsMetrics.cs:34,40,46,52,58,64`;
`Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs` `[Required]` `Issuer` `:84` and `Audience` `:88`,
`MinimumHmacKeyBytes = 32` `:26`, algorithm summary `:9-13`, `Validate` doc `:107-108`, HS256 check `:114`,
RS256/PS256 RSA key `:121`, ES384 EC key `:128`, 256-bit message `:168`.
Step 4 vocabulary (carried), twenty-six helper names across twenty-seven methods (`Hosting/MMCA.Common.Aspire.Hosting/`):
`Extensions.cs` `AddMailDev` `:201`, `AddMessageBroker` `:220` (`AddRabbitMQ(name).WithManagementPlugin()` `:224`),
`AddServiceBusEmulatorBroker` `:261`, `WithBroker` `:312` (`MessageBus__Provider=RabbitMq` `:321`) and `:341`
(`AzureServiceBus` plus the emulator connection string and admin endpoint `:350-352`), `WithJwksDiscovery` `:370`,
`WithE2eRsaKeys` `:414`, `WithE2eRegistrationThrottleLift` `:456`, `WithE2eForceServer` `:490`,
`WithE2eForceWebAssembly` `:514`, `WithE2eGatewayRateLimitLift` `:548`, `WithSQLServerDataSource` `:587` (chain
`:595-597`, "becomes Default" doc comment `:578-581`), `WithPostgreSQLDataSource` `:617`, `WithCosmosDataSource`
`:646`, `WithSqliteDataSource` `:671`; `BrokerSelection.cs` `AddSelectedBroker` `:58` (emulator branch `:65-67`,
persistent RabbitMQ `:71-72`) and `WithSelectedBroker` `:82` (the static `IsServiceBusSelected` `:36`, matching
`ServiceBusSelection = "servicebus"` `:28`, is not a fluent helper and is not counted); `GatewayUiExtensions.cs`
`WithMmcaGateway` `:41`, `WithMmcaUi` `:82`, `WithGatewayApiEndpoints` `:122`; `H2cHealthCheckExtensions.cs`
`WithH2cHealthCheck` `:111`; `IdentityLinkExtensions.cs` `WithUiLinks` `:74`, `WithIssuer` `:100`;
`MmcaReplicas.cs` `WithMmcaReplicas` `:63`; `ServiceInfrastructureExtensions.cs` `WithMmcaServiceInfrastructure`
`:57` (chain `:73-78`, probe choice `:80-84`, endpoints-stay-internal doc `:28-31`, no-project-reference doc
`:39-42`); `ServiceTokenExtensions.cs` `AddServiceTokenSigningKey` `:46`, `WithServiceTokenSigningKey` `:67`.
ADC AppHost (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, carried): 15672 comment `:50`,
`AddSelectedBroker("ADC_BROKER", sqlServer)` `:98`, `AddMailDev()` `:106`, shared-chain comment `:118-122`, every
service calls `WithMmcaServiceInfrastructure` (`:137-138`, `:159`, `:197`, `:222`); the Step 4 source is the
Conference chain `:191-201` (`AddDotnetProject` `:191-194`, infrastructure `:197`; the snippet omits its
`Seeding__IncludeSampleConferenceData` variable, `:201`); the Step 5 gRPC snippet shows the edges at `:267`,
`:269`, `:276` (further edges at `:273`, `:284`, `:294-295`, `:300`, `:308`); `WithMmcaGateway(6001, ...)` `:364`;
JWKS `:373-375`; `WithMmcaUi(gateway, 6002, ...)` `:394`. Store's AppHost project path is carried.
Step 8 (ADR-070): canonical chain `Core/MMCA.Common.Infrastructure/DependencyInjection.cs:80-83`. A Grep of
`ValidateOnStart()` under `Source/` (`*.cs`) returns 52 hits: 37 sections with `ValidateDataAnnotations().ValidateOnStart()`,
the one module-host chain (`ApplicationSettings`), nine sections validated another way, the webhook-delivery and
notification-recipient registration checks, the two startup tripwires and the service-token default-scheme guard.
Infrastructure (25): `DependencyInjection.cs:83,109,160,165,171,182,188,196,226,256,261,379` (`:168-171` is the new
`InboxSettings`, `:373-379` tenancy), `.Auth.cs:54,90,122,190`, `.Caching.cs:56,61`, `.FeatureFlags.cs:70`,
`.Jobs.cs:42,118,161`, `.Notifications.cs:40` (`NotificationSettings`, `:37-40`) and `:67` (push),
`Webhooks/WebhookServiceCollectionExtensions.cs:76`.
Others (12): `Presentation/MMCA.Common.API/DependencyInjection.cs:84` (idempotency),
`API/Startup/WebApplicationBuilderExtensions.Authentication.cs:147` (JWT), `WebApplicationBuilderExtensions.RateLimiting.cs:420`,
`UI.Web/Hardening/UiRateLimitingExtensions.cs:204` and `BlazorCircuitLimitExtensions.cs:58` (both `BindConfiguration`,
carried), `Hosting/MMCA.Common.Aspire/Extensions.Health.cs:36` (HealthReportCacheOptions),
`Hosting/MMCA.Common.Aspire/Security/SecurityHeaders.cs:276-277`, `Hosting/MMCA.Common.Gateway/GatewayReverseProxyExtensions.cs:66`,
`Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:361`,
`Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs:116`,
`Core/MMCA.Common.AI/DependencyInjection.cs:129`, `Core/MMCA.Common.AI/Guardrails/GuardrailServiceCollectionExtensions.cs:72`.
Validated another way (9): `Presentation/MMCA.Common.UI/DependencyInjection.cs:58` (`ApiSettingsValidator`, carried),
`Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:47-51` (`CacheKeyPrefixOptionsValidator`, trailing-colon
comment `:45-46`), `DependencyInjection.MachineClients.cs:44`, `Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs:43`,
`Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningRegistration.cs:27-31` (`OriginSigningSettingsValidator`),
`Presentation/MMCA.Common.Mcp/McpHostingExtensions.cs:63`, `Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:68-70`
(`GcsFileStorageSettings`, storage client built at start, comment `:65-67`), `UI.Web/DependencyInjection.cs:78-79`
(BlazorCspSettings) and `UI.Web/SameOriginProxy/SameOriginApiProxyServiceExtensions.cs:65` (its `PostConfigure` is carried).
Webhook-delivery check: `Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs:98`. Notification-recipient check:
`Core/MMCA.Common.Application/Notifications/DependencyInjection.cs:98-99` (comment `:96-97`). Tripwires:
`Core/MMCA.Common.Infrastructure/DependencyInjection.cs:289`, `Hosting/MMCA.Common.Aspire/Extensions.cs:65`; default-scheme
guard ending `ServiceTokenServiceCollectionExtensions.cs:88`. Module host
`Presentation/MMCA.Common.API/Startup/ModuleHostExtensions.cs:61-64` (`ApplicationSettings` chain); `ModulesSettings`
bound eagerly with `GetSection().Get<ModulesSettings>()` and never registered as `IOptions<T>` `:69-73`. Store Stripe
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs:43-46` (validator `:48-50`).
Exclusions: `OwnerOrAdminFilterOptions` (`API/DependencyInjection.cs:93-97`), `LegalAcceptanceOptions`
(`Infrastructure/DependencyInjection.Auth.cs:155-156`), `HybridCacheOptions` (`.Caching.cs:208`; configured from
`CacheSettings`, carried), the UI's `LayoutSettings` / `LegalSettings` / `RegistrationSettings` / `SignInSettings` /
`NotificationBellOptions` (`UI/DependencyInjection.cs`, carried), and vendor adapter settings such as
`AzureBlobFileStorageSettings` and `AzureNotificationHubSettings` (`Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`,
carried; no `ValidateOnStart()` hit in that package).
"Nothing gates the chain" re-run: the `ValidateOnStart` hits under `MMCA.Common/Tests/` are twelve behavior-test files,
none under `Tests/Architecture/`, so none a governance test; the `Testing.Architecture` check is carried.
Broker trade-off (carried): Basic rejected because each event publishes on its own topic with a forwarding subscription
and Basic supports only queues (`MMCA.ADC/infra/main.bicep:1484-1486`); Standard sku `:1494-1496`; MassTransit is banned
(ADR-118, `MMCA.Common/AGENTS.md`). ADR cells unchanged (ADR-023 / 025 / 041 / 070), range 001-149 per
`Website/docs-src/adr/README.md:6`. The headless-launch caveat is a known operational note (`MMCA.ADC/AGENTS.md`,
"interactive terminal only"), not a code limitation, and is not determinable from source.
Flag (2026-12-11): the scaffold sentence (`dotnet new install MMCA.Templates`, then `dotnet new mmca-app`, generating
an AppHost wired to SQL Server plus an API and a Blazor UI) is still not verified against the template source, which
is not in this workspace. The docs corroborate it: `Website/docs-src/guides/common-TEMPLATES.md:17` (`dotnet new
mmca-app`), `:52` (default `--database sqlserver`), `:53` (an AppHost unless `--no-aspire`). Text left as is.
Changed 2026-12-11: SDK pin 11.0.100 to 11.0.101; meters eleven to thirteen (`MMCA.Common.Mcp`,
`MMCA.Common.OriginSigning`), both also in the literal-name trade-off, and `MMCA.Common.Auth` names refresh reuse,
lockouts and admin actions beside sign-in; Step 2 names log redaction, the stripped `Server` header and the
host-integration tripwire; the literal-name trade-off says fitness tests enforce the lists instead of code comments;
the sampling paragraph adds the Azure Monitor sampler hand-off and the disabled log sampler; OTLP cite `:153-173` to
`:206-226`; Azure Monitor cites `:42`/`:65`/`:50-51` to `:55`/`:86`/`:57-64`; Step 8 dual-chain sections 35 to 37
(Infrastructure 23 to 25: inbox, notifications), validated-another-way 6 to 9 (cache-key prefix, origin signing,
Google Cloud Storage), the cache-key prefix leaves the unvalidated list, the notification-recipient check joins the
webhook check, and only `ApplicationSettings` (not `ModulesSettings`) binds on the module-host chain; the JWT sentence
names the Base64 32-byte HS256 key and the PS256 and ES384 rules; `ValidateOnStart()` hits 47 to 52; behavior-test
files 9 to 12; ADR range 001-147 to 001-149; anchors re-stamped.
Changed 2026-11-25: prerequisite .NET 10 SDK with C# preview to .NET 11 SDK 11.0.100, net10.0/net11.0 multi-target,
C# 15.0; trace sources four to five (`MMCA.Common.Messaging`); meters ten to eleven (`MMCA.Common.Auth`), both
also added to the literal-name trade-off; the resilience bullet names the one retry, the POST/PATCH exclusion,
the YARP forwarder exclusion and the gRPC 8s/20s timeouts instead of "every outbound call"; Step 4 helpers 16/17
to 26/27, the snippet follows the ADC `AddDotnetProject(...).WithMmcaServiceInfrastructure(...)` chain (dropping
`.WithExternalHttpEndpoints()`, which no backend service sets) and a bullet for that helper was added; OTLP cite
`:152-172` to `:153-173`; Azure Monitor exporter attributed to `MMCA.Common.Azure.Startup` with `:65` and `:50-51`;
Step 8 validated sections 32 to 35 (Infrastructure 19 to 23: view-as, feature-flag overrides, sign-in links,
outbound webhooks; the UI's API settings moved to the validated-another-way group), the no-data-annotations group
2 to 6 plus the webhook-delivery check; the unvalidated optional list drops native push, file storage and the UI
read cache, and adds the sign-in options and the vendor adapter settings; the broker trade-off states the
topic-per-event reason for Standard instead of MassTransit; `ValidateOnStart()` hits 39 to 47; behavior-test files
8 to 9; ADR range 001-136 to 001-147; every anchor re-stamped.
Changed 2026-10-29: meters nine to ten (`MMCA.Common.Persistence`, the concurrency-conflict counter, added to
Step 2 and the literal-name trade-off); the exporter paragraph and the closing summary say OTLP is the one
built-in exporter and Azure Monitor comes from the `MMCA.Common.Azure` adapter's `AddAzureMonitorExporter()`
(ADR-134), replacing the claim that `AddServiceDefaults()` itself enables Azure Monitor; `ValidateOnStart()`
hits 37 to 39 (the two tripwires; the 32 validated sections are unchanged); behavior-test files 6 to 8; ADR
range 001-132 to 001-136; anchors re-stamped (`Extensions.cs` and `Extensions.Telemetry.cs` members,
`HttpResilienceDefaults`, Infrastructure `:287` to `:302`, `.Caching.cs` `:46`/`:51` to `:47`/`:52`,
`.Notifications.cs` `:46` to `:43`, and every ADC AppHost anchor from the broker selection on moved one line).
Changed 2026-10-22: Step 4 helper count 15/16 to 16/17 (`WithE2eForceServer`, Common #569 per the audit); Step 8
validated sections 31 to 32, with the gRPC service-token settings added to the list (Common #563/#565 per the
audit), and `ValidateOnStart()` hits 35 to 37 (the second new hit is the default-scheme guard); the correlation
sentence names the blank and unechoable-value fallback; behavior-test files 4 to 6; anchors re-stamped (hosting
helpers moved 12 lines, Infrastructure `:191`/`:196`/`:282` to `:195`/`:200`/`:287`, ADC gateway pin `:359` to
`:364` and JWKS `:368-370` to `:373-375`); the items previously carried (health endpoints, poll filter,
`MaxRetryAttempts`, the H2c doc comment, the 6002 pin, `JwtSettings`, Store Stripe) were re-read this pass.
Earlier pass 2026-10-08 (v1.233.0):
Step 4 helper count 13/14 to 15/16 (`BrokerSelection` added `AddSelectedBroker` and
`WithSelectedBroker`, Common #513 per the audit); the Step 4 snippet shows `AddSelectedBroker` plus
`WithSelectedBroker(withBroker)` instead of `.WithBroker(rabbit)`, matching ADC's chain, and a bullet for the
pair was added; the trade-offs broker bullet names `AddSelectedBroker` as the owner of the switch; the host-edge
security headers moved from the unvalidated list to the validated list (Common #516 per the audit), so validated
sections went 30 to 31 and `ValidateOnStart()` hits 34 to 35; `LegalAcceptanceOptions`, `LegalSettings` and
`RegistrationSettings` joined the exclusions; the hybrid cache options are described as configured from the
cache settings rather than as an unvalidated section; the Step 1 comment names Store's own AppHost path; ADR
range 001-131 to 001-132. The articles.js card ADR cell omits 070 (handled centrally). Earlier pass 2026-10-02
(v1.221.0): the Aspire `Extensions.cs` split into `Extensions.cs`, `Extensions.Telemetry.cs` and
`Extensions.Health.cs`, and Infrastructure `DependencyInjection.cs` into `.Auth` / `.Caching` / `.Jobs` /
`.Notifications` partials; numbers changed then: helpers 12/13 to 13/14, metric knobs 3 to 4, outbox
instruments 4 to 5, validated sections 23 to 30 (BlazorCsp dropped from the list), test files 3 to 4; header
re-grounded from `MMCA.Common/CLAUDE.md` (a stub importing `AGENTS.md`) to `MMCA.Common/AGENTS.md`.*


- Full series index: https://ivanball.github.io/writing.html
