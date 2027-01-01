# ADR-012: gRPC-Host Transport Convention (Http2-only h2c vs. Http1AndHttp2 + ALPN)

## Status
Accepted (re-verified against source 2026-09-03).
Revised 2026-09-07 (the rate-limit and HTTPS-redirect exemptions that used to key on a caller-set
`Content-Type: application/grpc` now key on gRPC endpoint metadata and on the negotiated protocol).
Revised 2026-10-01 (stale line anchors refreshed; no decision changed).
Revised 2026-10-06: Store Sales dev ports corrected to 5266/5265/5267 with their Hyper-V/WinNAT rationale, and anchors re-verified.
Revised 2026-10-07: Context now lists both apps' current gRPC edges (including Store's authorized Identity -> Sales and Identity -> Catalog export edges), Profile B's HTTPS/ALPN gRPC and single-argument JWKS bullets are marked historical, and ADC anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: Context now lists ADC's Identity -> Conference export edge, and anchors refreshed across both apps' Program.cs, AppHost and Bicep files.
Revised 2026-10-23: the east-west gRPC values moved into `HttpResilienceDefaults` (`Grpc`-prefixed) with their own 8s/20s timeouts instead of reusing the outbound-HTTP 30s/90s, and `AddTypedGrpcClient` gained a per-client override.
Revised 2026-10-26: anchors refreshed across both apps' Program.cs, AppHost and Bicep files after line shifts in recent releases; no decision or value changed.
Revised 2026-10-28: anchors refreshed across ADC's and Store's Bicep files and two ADC Program.cs files after line shifts in recent releases; no decision or value changed.
Amended 2026-11-12: the local Aspire startup probe for each service resource is selected by `WithMmcaServiceInfrastructure` from an explicit `ServiceEndpointProfile` value (the first 2026-08-29 update below).
Revised 2026-11-23: hosts now select their Kestrel profile through `MmcaServiceHostOptions` on `AddMmcaServiceHost` instead of calling `ConfigureEndpointsWithHealthProbe` themselves, both Notification gRPC services are authorized, the Context lists ADC's service-token edges (Engagement -> Identity verified-user lookup, Identity -> Engagement ticket invitation, Engagement -> Conference event-live validation), and anchors refreshed across both apps.
Revised 2026-12-06: east-west gRPC clients retry only a failure to reach the peer, their circuit breaker counts failing grpc-status values and expired deadlines, and unary calls get a 5 s default deadline, so the 2026-08-29 resilience update no longer calls a status-aware predicate deferred; the Context marks which ADC edges carry a service token (Notification -> Identity attendee lookup does, Engagement -> Conference event-live validation is anonymous); anchors refreshed across both apps and MMCA.Common.
Revised 2026-12-08: anchors refreshed after line shifts in ADC's `infra/main.bicep` and MMCA.Common's `MiddlewarePipelineBuilder`; no decision or value changed.
Revised 2026-12-18: the Store Gateway readiness note no longer says the gateway's `/health/ready` fans out to its downstreams (those checks run only on `/health`), the Context notes that Store's Sales -> Identity customer lookup carries a service token under the `InternalCaller` policy, and anchors refreshed across both apps and MMCA.Common.
Revised 2027-01-01: Store's Sales serves a second authorized gRPC service on its `grpc` endpoint (`CustomerOpenOrderGrpcService`), so the Context lists a third Identity-driven Store edge, the Identity -> Sales open-order check that an account deletion depends on; the mixed-endpoint port cost names `appsettings.Development.json` instead of the launch profile.
## Update (2026-06-22): Store converged to Profile A
Store originally chose Profile B, but its cross-service gRPC failed in Azure Container Apps. With
`Http1AndHttp2` Kestrel + `transport: 'auto'` ingress on a **cleartext** endpoint there is no ALPN, so
envoy delivered HTTP/1.1 to Catalog and Identity (which **do** serve inbound gRPC: Sales → Catalog,
Sales → Identity) and Kestrel rejected it with `HTTP_1_1_REQUIRED` (Sales `AddItemCommand` 500'd calling
`IProductVariantService.ExistsAsync`). The lesson: a "consumer-only / one-directional" edge topology
still has inbound **cleartext gRPC servers**, and ACA cleartext ingress cannot deliver HTTP/2 to them
under Profile B.

Fixed in commit 49b7283 (deployed green) by adopting **Profile A** for Store:
- Catalog + Identity run `Http2`-only on cleartext (`Kestrel:EndpointDefaults:Protocols=Http2`), ACA
  ingress `transport: 'http2'`, and shipped at the time with **TCP** startup/liveness probes
  (Http2-only Kestrel rejects the kubelet's HTTP/1.1 `httpGet` probes with GOAWAY).
  *(The TCP-probe half of this bullet was superseded on 2026-07-27: Store replaced those probes with
  the dedicated Http1-only probe listener. The Kestrel and ingress halves still hold. See the
  2026-07-28 update below.)*
- The gateway clusters fronting Catalog and Identity declare `Version` 2 with
  `VersionPolicy=RequestVersionExact`, so their routes carry HTTP/2; the Sales cluster states no
  version pair, so its routes stay HTTP/1.1.
- Sales (no gRPC server) stays `Http1AndHttp2` with `transport: 'http'`.
  *(The "no gRPC server" half was superseded on 2026-08-14: Sales serves inbound gRPC
  from a dedicated `Http2`-only named endpoint. Its default endpoint and `transport: 'http'` ingress
  still hold. See the 2026-08-14 update below.)*
- JWKS authority differs by environment: **prod ACA** keeps the direct `http://identity` authority (the
  http2 ingress carries the HTTP/1.1 JwtBearer JWKS metadata fetch to the container), while the
  **local-Aspire** path was subsequently moved to the gateway-routed `WithJwksDiscovery(identity, gateway)`
  form (the D32 fix): a single-arg local `WithJwksDiscovery` would aim the HTTP/1.1 backchannel at the
  now-Http2-only Identity HTTPS endpoint and fail on the ALPN mismatch. So Store's local JWKS now matches
  Profile A's gateway-routed discovery; only prod uses the in-cluster direct authority.

**Both consumers now use Profile A** for their gRPC-serving edges. `Http1AndHttp2` (Profile-B Kestrel)
survives on two non-gRPC-serving hosts for two different reasons: ADC's **Notification** service (its
WebSocket Upgrade handshake needs HTTP/1.1) and Store's **Sales** service (a consumer-only host that
serves no inbound cleartext gRPC, so it never needed Http2-only). Profile B is retained below as (a) the
original rationale for the split and (b) the still-valid rule for those no-inbound-gRPC hosts.
*(Since 2026-07-09, ADC's Notification does serve inbound gRPC, from a dedicated Http2-only
endpoint alongside its Http1AndHttp2 default endpoint: see the mixed-endpoint update below, and the
2026-08-07 update for the second gRPC service that endpoint now carries. Store's Sales is no longer
a no-inbound-gRPC host either: it runs that same mixed-endpoint profile today, for
`IUserSalesExportService` and `ICustomerOpenOrderService`. See the 2026-08-14 update below.)*

## Update (2026-07-09): ADC Notification adds a mixed-endpoint profile (per-endpoint protocols)

The live-channel push pipeline (ADR-039) gave ADC's Notification service an **inbound cleartext gRPC
server** (`LiveChannelPushService.PushToChannel`, called best-effort by Engagement command handlers)
while it still hosts the SignalR hub whose WebSocket transport needs the HTTP/1.1 Upgrade handshake.
That combination breaks the original per-host rule ("a WebSocket host cannot be a cleartext gRPC
server"): neither whole-host profile fits, because the constraint was only ever per **endpoint**, not
per host. The resolution is to split protocols across two Kestrel endpoints in one process:

- **Kestrel (per-endpoint, not per-host):** the default `http` endpoint (container port 8080) stays
  `Http1AndHttp2` for REST, health probes, and the SignalR WebSocket Upgrade; a second named `grpc`
  endpoint (container port 8081) is `Http2`-only for h2c prior-knowledge gRPC. Declared in
  `Kestrel:Endpoints` in the service's appsettings (with distinct fixed dev ports in
  `appsettings.Development.json`, not in the launch profile: see the 2026-08-07 update below).
- **Aspire (local):** the AppHost wires `engagementService.WithReference(notificationService)`, which
  injects `services__notification__grpc__0`; the typed client registers against the **named endpoint
  scheme** `http://_grpc.notification` so service discovery resolves the gRPC port, not the default
  one. Deliberately no `WaitFor`: the publish path is best-effort and must not couple Engagement
  startup to Notification availability.
- **ACA (prod):** the main ingress stays HTTP/1.1-capable for WebSockets; the gRPC port is exposed via
  `additionalPortMappings` as a dedicated **internal TCP** port mapping (TCP passthrough sidesteps the
  envoy single-transport limitation: one app cannot serve HTTP/1.1 WebSockets and end-to-end HTTP/2 on
  the same HTTP ingress). The Bicep injects the same discovery variable pointing at
  `http://<app>-notification:8081`.
- **Probes and gateway: unchanged.** The default endpoint still answers the kubelet's HTTP/1.1
  `httpGet` probes (no TCP-probe workaround needed, unlike full Profile A hosts), and the gateway
  never routes the gRPC endpoint (it is service-to-service only).
  *(The probes half of this bullet was superseded on 2026-07-25: Notification's probes now target a
  third, dedicated Http1-only listener, and no ADC host uses TCP probes. The gateway half still
  holds. See the 2026-07-25 update below.)*

Rule refinement: a service that needs the HTTP/1.1 Upgrade handshake AND must serve inbound cleartext
gRPC uses this **mixed-endpoint profile**: Profile B protocols on the default endpoint, a Profile A
`Http2`-only named endpoint for gRPC, discovery via the named-endpoint scheme, and (in ACA) an
additional internal TCP port. It costs one extra port everywhere (`appsettings.json`,
`appsettings.Development.json`, and the Bicep `additionalPortMappings`) and is only worth it when
both constraints genuinely meet in one host.

## Update (2026-07-25): probe listeners are ADC's answer, not TCP probes; and gateway-routed JWKS is a local-only rule

Two claims above were written from an earlier state of the code and no longer describe either app.

**1. ADC probes never touch the traffic endpoint; TCP probes were then Store-only.** Every ADC service now
adds a dedicated `Http1`-only Kestrel listener whose only job is to answer the platform's HTTP/1.1
`httpGet` probes, on a port that is never exposed via ingress:

- The three Profile A hosts (Identity, Conference, Engagement) listen on **8081**. Bicep injects
  `HealthProbe__Port=8081` (`MMCA.ADC/infra/main.bicep`) and points startup,
  liveness, and readiness at it (three `httpGet` probes on 8081, `main.bicep` for
  Identity, under the explanatory comment). The listener is added by each service's
  `AddMmcaServiceHost` call (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, Conference `Program.cs`, Engagement `Program.cs`; see the 2026-08-07 update below); the per-service
  `KestrelConfiguration.ConfigureHttp2WithHealthProbe` helper this update originally named no longer
  exists and has been replaced by a shared framework method (see the 2026-08-07 update below).
- The mixed-endpoint host (Notification) listens on **8082**, one port above its `grpc` endpoint:
  `HealthProbe__Port=8082` at `main.bicep`, with all three probes on 8082 at
  `main.bicep`. Its listener is added by the `AddMmcaServiceHost` call at
  `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs` and is strictly
  additive on top of the config-declared 8080 and 8081 endpoints, explicitly so that all four
  services probe the same way.

So Notification's default endpoint no longer serves the probes either, and the parenthetical
contrast with "full Profile A hosts" was backwards: those hosts use the same dedicated-listener
pattern, not TCP probes. As of this update `tcpSocket` probes were still in use in **MMCA.Store**,
on Identity and Catalog, whose Http2-only default endpoint would answer an HTTP/1.1 `httpGet` with
GOAWAY `HTTP_1_1_REQUIRED`. The trade is real: a TCP probe only proves the listener is bound, while
the dedicated listener lets readiness run the actual `/health/ready` check (warmup gate plus the
DB-aware check), which is why ADC moved, and (two days later) why Store followed: see the
2026-07-28 update below.

**2. `WithJwksDiscovery(identity, gateway)` is local Aspire wiring, not ADC's production rule.**
The two-argument call sites are all in the AppHost
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), which configures the local
Aspire environment only. In production ACA, ADC's Bicep hardcodes the **direct in-cluster authority**
`http://${identityApp.name}` on every token-validating service: Conference (`main.bicep`),
Engagement, and Notification. Identity's own ingress is `transport: 'http2'`
(`main.bicep`; Conference and Engagement match, while Notification, the Gateway, and the UI stay `'http'`), so envoy accepts the HTTP/1.1 JwtBearer
metadata fetch and carries it to the container. That is exactly the arrangement the Store update
above describes, so the
"JWKS authority differs by environment" nuance is **not** Store-specific: both apps route discovery
through the gateway locally and use the direct in-cluster authority in production. Read the Profile A
JWKS bullet below as the local-development rule plus the reason the direct authority cannot be used
from a default backchannel outside ACA.

## Update (2026-07-28): the probe listener is the single pattern in both apps (no TCP probes anywhere)

Store PR #55 (commit `297064bb`, merged 2026-07-27) ported ADC's dedicated probe listener to Store,
so the Store-only `tcpSocket` exception recorded in the 2026-07-25 update above is gone. **Neither
production Bicep file contains a `tcpSocket` probe: every container app in both apps is probed over
HTTP/1.1 `httpGet`.** The pattern is now uniform:

- **Each `Http2`-only host adds a dedicated `Http1`-only Kestrel listener** whose only job is to
  answer the platform's HTTP/1.1 probes, on a port that is never exposed via ingress. It is added
  when `HealthProbe:Port` is set: the call re-declares the h2c traffic endpoint on 8080 and opens
  the probe port as `Http1`. At this update the two apps carried byte-identical copies of a
  per-service `KestrelConfiguration.ConfigureHttp2WithHealthProbe`; those copies have since been
  folded into one framework method (the 2026-08-07 update below). Store's hosts reach it through
  their `AddMmcaServiceHost` calls,
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs` and
  `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`.
- **Bicep injects the port and points startup, liveness, and readiness at it.** Store sets
  `HealthProbe__Port=8081` on Identity (`MMCA.Store/infra/main.bicep`) and Catalog, with `/alive` for startup
  and liveness and `/health/ready` for readiness on 8081 (`main.bicep`). ADC is unchanged (8081 for the three
  Profile A hosts, 8082 for Notification).
- **Hosts whose default endpoint never went Http2-only keep probing their traffic port.** Store's
  Sales, Gateway, and UI probe 8080 directly (`MMCA.Store/infra/main.bicep`), because an `Http1AndHttp2` endpoint answers the HTTP/1.1 probe on its own. (The
  Gateway's readiness probe targets `/alive`, not `/health/ready`, `main.bicep`: it has no
  dependency of its own to wait for, and its downstream checks are tagged optional
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs`), so
  they run only on `/health` and a failed downstream never takes the gateway out of rotation.)

Rule: the dedicated probe listener is part of Profile A, not an app-specific workaround. A host that
goes `Http2`-only on cleartext gets the extra `Http1` listener plus `HealthProbe__Port` in its Bicep
in the same change. A TCP probe is not the answer: it only proves the socket is bound and never
reaches the readiness pipeline (the warmup gate plus the DB-aware check), so a replica that cannot
reach its database keeps serving traffic.

## Update (2026-08-07): the probe listener moved into MMCA.Common, and Notification's gRPC endpoint carries a second service

**1. One shared framework method, not a per-service file.** The `KestrelConfiguration.cs` copies the
two updates above cite no longer exist in either app. The pattern was extracted into
`MMCA.Common.Aspire` as one `WebApplicationBuilder` extension,
`ConfigureEndpointsWithHealthProbe(HttpProtocols defaultProtocols, bool redeclareCleartextEndpoint =
true, int cleartextPort = DefaultCleartextPort)`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Kestrel/KestrelEndpointExtensions.cs`, with
`DefaultCleartextPort = 8080`). It applies the protocol set to the endpoint defaults and declares each explicit listener; with no `HealthProbe:Port` configured it
declares no explicit listener at all, so the endpoint defaults stand alone and Aspire's
dynamic local ports keep working. No ADC or Store host calls it directly (the framework's own sample service host still does, `MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests.SampleService/Program.cs`): the
composed service-host start-up `AddMmcaServiceHost` makes the framework's one call
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) with the
host's `MmcaServiceHostOptions.Protocols` (default `HttpProtocols.Http2`, `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`) and
`RedeclareCleartextEndpoint` (default `true`). Both deployed profiles are that one call with
different option values:

- **Profile A hosts** take both defaults, `Http2` with the cleartext endpoint re-declared, because
  an explicit `Listen` call overrides the container's `ASPNETCORE_HTTP_PORTS` binding, so the h2c
  traffic endpoint has to be re-declared alongside the probe port
  (`KestrelEndpointExtensions.cs`). Their `AddMmcaServiceHost` calls: ADC Identity
  `Program.cs`, Conference `Program.cs`, Engagement `Program.cs`; Store Identity
  `Program.cs`, Catalog `Program.cs`.
- **The mixed-endpoint hosts** set `Protocols = HttpProtocols.Http1AndHttp2` and
  `RedeclareCleartextEndpoint = false`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, and
  Store's Sales at `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). That flag is the
  parameter name for the "strictly additive" behavior the 2026-07-25 update described: a host whose
  endpoints come from configuration must not re-bind a port the configuration already owns
  (`KestrelEndpointExtensions.cs`).

No host writes `ConfigureEndpointDefaults` by hand any more: the call appears nowhere in either
app's source, and every service that constrains its Kestrel protocols does it through this one
framework method (the Gateway and UI hosts constrain nothing and keep the platform defaults).
(This section originally recorded Store's Sales as
the one holdout still writing the call literally. That is no longer true: Sales runs the
mixed-endpoint profile on the shared helper, `Program.cs`. See the 2026-08-14 update below.)

**2. Notification's `grpc` endpoint now serves two gRPC services, both authorized.** The
mixed-endpoint profile is no longer a one-edge exception. Notification maps `LiveChannelGrpcService`
(the best-effort Engagement push ingress, with
`.RequireAuthorization(ServiceTokenDefaults.ServiceCallerPolicy)`, so only a service token is
accepted, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`) and
`UserNotificationExportGrpcService` with `.RequireAuthorization()` on the same `Http2`-only
`grpc` endpoint. The second consumer is Identity: its data-subject export aggregates the user's
notification inbox rows through the client registered at
`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, wired by
`identityService.WithReference(notificationService)` locally
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and by the same
`services__notification__grpc__0` discovery variable in production (`MMCA.ADC/infra/main.bicep`, pointing at the `additionalPortMappings` h2c port). The contracts are
`Protos/live_channel.proto` and `Protos/user_notification_export.proto` in
`MMCA.ADC.Notification.Contracts`. Transport-wise nothing changes, which is the point: the one extra
port the mixed-endpoint profile costs carries any number of gRPC services. Ingress isolation is not
treated as the authorization boundary, though: the export endpoint returns personal data keyed by a
raw user id, so it requires the caller's forwarded JWT on top of being internal-only.

**3. Notification's dev ports live in `appsettings.Development.json`, not the launch profile.** Its
`launchSettings.json` carries no `applicationUrl` (two bare profiles that set only
`ASPNETCORE_ENVIRONMENT`). The fixed dev ports are Kestrel endpoint configuration
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.Development.json`: http
5998 `Http1AndHttp2`, https 5997 `Http1AndHttp2`, grpc 5996 `Http2`), and the in-file comment records why: Aspire models endpoints from Kestrel config, and mixing an `applicationUrl`
with Kestrel endpoint configuration is an AppHost error. The same comment records why the three
numbers sit **below 49152**: at or above that they fall in the OS ephemeral range, where an
unrelated outbound socket can already hold the port when the service binds, and the failure
surfaces as an h2c 502 from the gateway rather than as a bind error in this host. So the "declare
the extra port in three places" trade-off is appsettings (production),
`appsettings.Development.json` (local), and the ACA `additionalPortMappings`.

## Update (2026-08-14): Store's Sales runs the mixed-endpoint profile too, so no pure Profile B host remains

Sales gained an inbound gRPC edge of its own (`IUserSalesExportService`, the Identity-driven
data-subject export), and it resolved that the same way ADC's Notification did: not by flipping the
host to `Http2`-only, but by adding a dedicated `Http2`-only named endpoint beside an
`Http1AndHttp2` default. The mixed-endpoint profile is therefore a two-app pattern, and its driver
is not only the WebSocket Upgrade handshake. Sales' default endpoint has to stay HTTP/1.1-capable
because the ACA `http`-transport envoy delivers HTTP/1.1 and because the Gateway forwards Sales'
REST routes plus the Stripe webhook over HTTP/1.1
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`).

- **Kestrel:** `http` on 8080 `Http1AndHttp2` and `grpc` on 8081 `Http2`, both declared in
  configuration (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`), with the fixed dev ports in `appsettings.Development.json` (http 5266, https 5265, grpc 5267) for the same reason Notification uses that file rather than a launch
  profile; there the ports sit below 49152 because Windows reserves blocks of the
  dynamic range as Hyper-V/WinNAT excluded port ranges. The host reaches the shared
  framework method through `AddMmcaServiceHost` (`Program.cs`) with
  `Protocols = HttpProtocols.Http1AndHttp2` and `RedeclareCleartextEndpoint = false`
  (`Program.cs`), exactly as Notification does.
- **The gRPC service is authorized, not merely internal:** `UserSalesExportGrpcService` is mapped
  with `.RequireAuthorization()` (`Program.cs`) because it returns personal data keyed by a raw
  `CustomerId`; the caller forwards the end user's JWT. That matches the reasoning recorded for
  ADC's export endpoint in the 2026-08-07 update.
- **The same endpoint carries a second gRPC service:** `CustomerOpenOrderGrpcService`
  (`ICustomerOpenOrderService`), also mapped with `.RequireAuthorization()` (`Program.cs`), answers
  whether a customer has an open order before Identity deletes the account. As with Notification, the
  extra service costs no extra port.
- **Discovery:** Identity registers the clients with `AddSalesUserExportClient()` and
  `AddSalesOpenOrderClient()`
  (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), whose default service
  name is the named-endpoint scheme `_grpc.sales`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Contracts/DependencyInjection.cs`). Locally the
  AppHost wires `identityService.WithReference(salesService)`
  (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`); in production the Bicep injects
  `services__sales__grpc__0 = http://<prefix>-sales:8081` on Identity
  (`MMCA.Store/infra/main.bicep`).
- **ACA:** Sales' main ingress stays `transport: 'http'` (`main.bicep`) and the gRPC port is an
  internal TCP `additionalPortMappings` entry on 8081, the same TCP-passthrough arrangement ADC's Notification
  uses. Sales still needs no `HealthProbe__Port`: its `Http1AndHttp2` default endpoint answers the platform's
  HTTP/1.1 probes on 8080 directly.

Consequence for this ADR's taxonomy: **no deployed host is pure Profile B any more.**
`Http1AndHttp2` survives in both apps only as the default-endpoint half of the mixed-endpoint
profile (ADC Notification for the SignalR WebSocket Upgrade, Store Sales for REST plus the Stripe
webhook), each paired with an `Http2`-only named endpoint for cleartext gRPC. Read the Profile B
section below as the description of that half, plus the historical rationale for the original split.

## Context
Once modules were extracted into separate service hosts (ADR-008) that call each other synchronously
over gRPC (ADR-007), each service's Kestrel had to serve **both** REST traffic (HTTP/1.1 from the
gateway and clients) and gRPC traffic (HTTP/2 from peer services). On a **cleartext** endpoint there
is no TLS, so there is no ALPN to negotiate the protocol: Kestrel must be told up front which
protocol(s) the cleartext port speaks. Two valid configurations exist, and the two downstream apps
deliberately pick different ones because their cross-service topologies differ:

- **MMCA.ADC** has a **bidirectional** gRPC pair (Conference <-> Engagement, plus Notification ->
  Identity). A gRPC client over h2c must reach a server that speaks HTTP/2 on cleartext. That was
  the original topology; today ADC also runs Identity -> Engagement (the authorized
  `UserEngagementExportGrpcService`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, wired at `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, and the service-only
  `TicketInvitationGrpcService`, mapped with
  `.RequireAuthorization(ServiceTokenDefaults.ServiceCallerPolicy)` at Engagement `Program.cs`, client `AddEngagementTicketInvitationClient` at
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), Engagement -> Identity (the
  `VerifiedUserLookupGrpcService`, mapped with
  `.RequireAuthorization(ServiceTokenDefaults.InternalCallerPolicy)` at Identity `Program.cs`, client `AddIdentityVerifiedUserLookupClient` at Engagement `Program.cs`, AppHost, production discovery `services__identity__http__0` at `MMCA.ADC/infra/main.bicep`),
  Engagement -> Conference event-live validation (`AddConferenceEventLiveValidationClient`, Engagement `Program.cs`, AppHost), Identity -> Notification and Engagement ->
  Notification (AppHost), Notification -> Conference
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, AppHost), and
  Identity -> Conference (the authorized `UserConferenceExportGrpcService`, mapped by
  `ConferenceGrpcEndpoints.Map` at `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`
  with `.RequireAuthorization()` at `ConferenceGrpcEndpoints.cs`, client
  `AddConferenceUserExportClient` at `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, AppHost, production discovery `services__conference__http__0` at
  `MMCA.ADC/infra/main.bicep`).
  Four of these edges carry a service token on calls with no user token to forward, through a
  client that calls `WithServiceToken()`: Engagement -> Identity verified-user lookup
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`), Notification
  -> Identity attendee lookup (`AttendeesGrpcService` with `InternalCallerPolicy` at Identity
  `Program.cs`, client at `MMCA.ADC.Identity.Contracts/DependencyInjection.cs`), Identity ->
  Engagement ticket invitation (`MMCA.ADC.Engagement.Contracts/DependencyInjection.cs`), and
  Engagement -> Notification live-channel push
  (`MMCA.ADC.Notification.Contracts/DependencyInjection.cs`, mapped with `ServiceCallerPolicy` at
  Notification `Program.cs`). Event-live validation is not one of them:
  `EventLiveValidationGrpcService` is mapped `.AllowAnonymous()` (`ConferenceGrpcEndpoints.cs`)
  and its client attaches no service token. The Conference <-> Engagement pair also carries
  Engagement -> Conference session-bookmark validation (`SessionBookmarksGrpcService`, `.RequireAuthorization()` at `ConferenceGrpcEndpoints.cs`, client registered at Engagement
  `Program.cs`), `BookmarkCountsGrpcService` (anonymous, Engagement `Program.cs`) and
  `VerifiedParticipantGrpcService` (`.RequireAuthorization()`).
- **MMCA.Store** was *originally assumed* to have only **one-directional, consumer-only** gRPC edges
  (Sales -> Catalog, Sales -> Identity). That assumption proved wrong in Azure Container Apps (Catalog
  and Identity **do** serve inbound cleartext gRPC) which is why Store later converged on Profile A
  (see the Update above). Today Store also runs two Identity-driven export edges: Identity -> Sales
  (the authorized `UserSalesExportGrpcService`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`, AppHost
  `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`) and Identity -> Catalog (the
  authorized `UserCatalogExportGrpcService`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, AppHost).
  A third Identity-driven edge is not an export: before an account deletion, Identity asks Sales
  whether the customer has an open order (the authorized `CustomerOpenOrderGrpcService`, Sales
  `Program.cs`, client `AddSalesOpenOrderClient` at
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), over the same AppHost
  reference and `_grpc.sales` endpoint as the Sales export. It forwards the caller's JWT and attaches
  no service token. Unlike the exports it is not best effort: when Sales gives no answer,
  `DeleteUserHandler` refuses the deletion and nothing is erased.
  Sales -> Identity carries a service token on calls with no user token to forward
  (`AddIdentityCustomerClient` calls `WithServiceToken()`, `MMCA.Store/Source/Services/MMCA.Store.Identity.Contracts/DependencyInjection.cs`), and Identity
  maps `CustomersGrpcService` with `.RequireAuthorization(ServiceTokenDefaults.InternalCallerPolicy)`
  (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`). Sales -> Catalog carries
  none: `ProductVariantsGrpcService` is mapped `.AllowAnonymous()` (Catalog `Program.cs`).
  The original-assumption sentences in these two bullets are kept as historical rationale; the
  edge lists are current.

The subtlety: a gRPC client using h2c **prior knowledge** sends an HTTP/2 preface with no upgrade
handshake. If the server's cleartext endpoint is `Http1AndHttp2`, Kestrel (lacking ALPN on
cleartext) answers HTTP/1.1 and the client fails with `HTTP_1_1_REQUIRED`. Forcing `Http2`-only on
cleartext fixes gRPC but then a default `HttpClient` (HTTP/1.1): e.g. the JwtBearer JWKS backchannel
or the YARP forwarder: can no longer hit that endpoint directly. So the Kestrel choice forces
matching choices for **gateway forwarding** and **JWKS discovery routing**.

## Decision
Pick one of two coherent transport profiles per app, and wire the gateway forwarder and JWKS
discovery to match.

### Profile A (ADC): `Http2`-only h2c + gateway-routed JWKS
Use when services must **serve** gRPC on cleartext (any bidirectional / inbound gRPC edge).

- **Kestrel:** endpoint defaults set to `HttpProtocols.Http2` (also
  `"Kestrel:EndpointDefaults:Protocols": "Http2"` in appsettings). No Profile A host writes the
  `ConfigureEndpointDefaults` call itself: it lives inside the shared framework method
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Kestrel/KestrelEndpointExtensions.cs`), which
  `AddMmcaServiceHost` invokes with its default `Protocols = HttpProtocols.Http2`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`, `MmcaServiceHostOptions.cs`), so a Profile A host states no protocol at all. The
  cleartext endpoint is HTTP/2-only (h2c prior knowledge), so peer gRPC clients negotiate without
  TLS/ALPN.
- **Gateway:** the cluster fronting the host declares `Version` 2 with
  `VersionPolicy = RequestVersionExact` in its `ReverseProxy` configuration
  ([ADR-089](089-gateway-topology-owned-by-configuration.md)), so YARP forwards REST as HTTP/2 with
  h2c prior knowledge. `RequestVersionOrLower` would silently downgrade to HTTP/1.1, which the
  Http2-only backend rejects with `HTTP_1_1_REQUIRED`, so the policy must be *exact*. In Azure
  Container Apps, ingress must be `transport: http2`.
- **JWKS discovery (local):** `WithJwksDiscovery(identity, gateway)`. The default JwtBearer metadata
  backchannel is HTTP/1.1 and **cannot** reach the Http2-only Identity endpoint directly, so the authority is
  set to the **gateway** HTTPS origin; the gateway terminates TLS, speaks HTTP/1.1 + 2 via ALPN, and routes
  `/.well-known/*` on to Identity over HTTP/2 (ADR-004). This is the **local Aspire** wiring only
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). **In production ACA both apps set the direct
  in-cluster authority** `http://<identity app>` and let the `transport: 'http2'` ingress carry the HTTP/1.1
  metadata fetch to the container: see the 2026-07-25 update above for the ADC Bicep references.
- **Exception:** the Notification service keeps `Http1AndHttp2` on its default endpoint because
  SignalR's WebSocket transport needs the HTTP/1.1 Upgrade handshake. Since 2026-07-09 it also serves
  inbound gRPC from a dedicated `Http2`-only named endpoint (the mixed-endpoint profile in the update
  above), today two authorized services on that one endpoint: the service-only
  `LiveChannelGrpcService` and the user-token `UserNotificationExportGrpcService`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). So "serves no
  inbound gRPC" no longer holds for the host, only for its default endpoint.

### Profile B: `Http1AndHttp2` + HTTPS/ALPN + no cluster version pair + direct JWKS (Store's original choice; now retained only as the default-endpoint half of the mixed-endpoint profile)
Use when no service needs to **serve** gRPC on cleartext (consumer-only / one-directional gRPC).

- **Kestrel:** `ConfigureEndpointDefaults(o => o.Protocols = HttpProtocols.Http1AndHttp2)` (also
  `"Protocols": "Http1AndHttp2"`), applied today by the shared framework method rather than written
  by hand: the two hosts that keep this profile on their default endpoint both pass
  `Protocols = HttpProtocols.Http1AndHttp2` and `RedeclareCleartextEndpoint = false` to
  `AddMmcaServiceHost`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). The cleartext endpoint
  defaults to HTTP/1.1 (no ALPN); the **HTTPS** endpoint negotiates HTTP/1.1 **or** HTTP/2 via ALPN.
  gRPC clients use the HTTPS endpoint
  (the AppHost selects the `https` launch profile) so they get HTTP/2 through ALPN.
  *(Historical: neither mixed-endpoint host serves gRPC this way today. Inbound gRPC on ADC
  Notification and Store Sales rides the named `Http2`-only h2c `grpc` endpoint, not HTTPS/ALPN.)*
- **Gateway:** the cluster fronting the host states no version pair, so YARP keeps its own
  negotiating default, which resolves to HTTP/1.1 against a cleartext `Http1AndHttp2` endpoint (there
  is no ALPN there to negotiate h2). The backends accept it on cleartext. In ACA, envoy ingress is
  plain HTTP/1.1.
- **JWKS discovery:** `WithJwksDiscovery(identity)` with **no gateway argument**. The default
  JwtBearer backchannel reaches Identity's HTTPS endpoint and ALPN negotiates HTTP/2, so no gateway
  hop is needed for discovery (the gateway still routes `/.well-known/*` so the canonical issuer
  origin serves the discovery doc for clients).
  *(Historical: no host uses single-argument discovery today. Both mixed-endpoint hosts call the
  gateway-routed form, `salesService.WithJwksDiscovery(identityService, gateway)`
  (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`) and
  `notificationService.WithJwksDiscovery(identityService, gateway)`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`).)*

## Update (2026-08-29): Aspire-local health gating for Http2-only endpoints, and the downstream probe negotiates its version

Two v1.167.0 framework additions close the last two operational gaps this profile family carried.

**1. Profile A resources are now health-gated locally.** Aspire's stock `WithHttpHealthCheck` probes
over HTTP/1.1, which an `Http2`-only cleartext endpoint refuses with `HTTP_1_1_REQUIRED`, so until
now the five Profile A resources (ADC Identity/Conference/Engagement, Store Catalog/Identity)
carried no Aspire health check at all and every `WaitFor` on them waited only for process start.
`MMCA.Common.Aspire.Hosting` now ships `WithH2cHealthCheck(path = "/alive")`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/H2cHealthCheckExtensions.cs`, whose
`DefaultProbePath` is `"/alive"`): an AppHost-side health check that issues the same GET
over HTTP/2 exact version against the resource's existing endpoint, exactly the profile the
gateway's downstream probe already speaks. Neither the MMCA.ADC nor the MMCA.Store AppHost picks the
probe per service by hand (the framework's own sample AppHost does, `MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests.SampleAppHost/Program.cs`): each
service resource states its cleartext profile as an explicit `ServiceEndpointProfile` value
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceEndpointProfile.cs`) passed to
`WithMmcaServiceInfrastructure` (ADR-098; `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`), and that value selects the probe. `Http2Only` (`ServiceEndpointProfile.cs`)
registers `WithH2cHealthCheck` on the named endpoint, or on `DefaultEndpointName` `"http"`
(`H2cHealthCheckExtensions.cs`) when none is named; `Mixed` (`ServiceEndpointProfile.cs`), the
mixed-endpoint profile's `Http1AndHttp2` default endpoint, registers Aspire's stock
`WithHttpHealthCheck`. Both probe `DefaultProbePath` (`ServiceInfrastructureExtensions.cs`).
ADC passes `Http2Only` for Identity, Conference and Engagement and `Mixed` for Notification, naming
its `http` endpoint (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`); Store passes `Http2Only` for Catalog and Identity and `Mixed` for Sales, naming its `http`
endpoint (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). Every probe
targets **`/alive` (liveness), not `/health/ready`**: service readiness includes the warm-up gate,
whose OIDC metadata task fetches through the gateway, and the gateway `WaitFor`s the services, so a
readiness startup gate is a cycle (each service retries against the not-yet-started gateway until
warm-up fails open at ~90s). Liveness proves what a `WaitFor` needs, a live Kestrel serving the
real protocol, without pulling cross-resource readiness into the startup order; the mixed-endpoint
hosts' stock gates moved to `/alive` for the same reason, and only the UI resources, which nothing
`WaitFor`s, gate on `/health/ready`. Production is untouched: ACA `httpGet` probes keep targeting
the dedicated Http1-only probe listener (the 2026-07-25/28 updates above). The alternative design,
surfacing the `HealthProbe:Port` listener as an Aspire endpoint, was rejected because the explicit
Kestrel listeners it activates override the `ASPNETCORE_URLS` binding Aspire injects locally and
collide on the fixed cleartext port; the extension's XML docs record the rejection.

**2. The gateway downstream probe negotiates its HTTP version per downstream.**
`GatewayDownstreamHealthCheckOptions.ProbeVersion` (`DownstreamProbeVersion.Auto` default) tries
HTTP/2 exact first and, on a protocol refusal (not on a transient failure), retries HTTP/1.1 inside
the same check, latching the answering version for the life of the process. The Profile A
downstreams latch HTTP/2; the mixed-endpoint hosts (ADC Notification, Store Sales), whose cleartext
`Http1AndHttp2` default endpoint never negotiates h2 without ALPN, latch HTTP/1.1 after a one-time
fallback. The per-downstream `ProbeOverHttp2` opt-out both gateways used to carry was obsoleted by
this change and **removed in v1.168.0**: `ProbeVersion` (and its per-downstream
`DownstreamProbeVersion`) is the API, with no compatibility facade left behind. Each gateway
registers all its downstreams in a single `AddGatewayDownstreamHealthChecks` call.

## Update (2026-08-29): east-west gRPC clients state their own circuit breaker (v1.168.0)

The health checks above are the **gateway's** view of a downstream. An east-west call
(`AddTypedGrpcClient`, `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`)
addresses a peer directly and never passes the gateway, so none of those active probes apply to it:
the client-side circuit breaker is the only thing on that path that notices a peer going bad. It is
therefore stated explicitly rather than left at the standard resilience handler's library defaults.

The values live in `HttpResilienceDefaults` as its `Grpc`-prefixed members
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`), applied by
`AddTypedGrpcClient` (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`):

| Knob | Value | Why |
|------|-------|-----|
| `FailureRatio` | 0.5 | An in-cluster peer is healthy or hard-down; a tighter ratio trips on ordinary replica-rollover blips (`HttpResilienceDefaults.cs`) |
| `MinimumThroughput` | 10 | Keeps one failed call against a low-traffic service from opening the breaker |
| `BreakDuration` | 10 s | About one container-replica restart, so recovery is not gated on the breaker |

The timeouts are the east-west path's own rather than the outbound-HTTP 30 s / 90 s: an 8 s attempt
timeout and a 20 s total request timeout, the attempt timeout about ten times the
slowest measured east-west gRPC p99 of 784 ms, so a hung peer no longer holds its caller
for a minute and a half. Below both sits a 5 s default deadline (`GrpcCallDeadline`) that the typed client puts on any unary call whose caller set none, through
`GrpcDefaultDeadlineInterceptor` (`DependencyInjection.cs`). The peer receives that deadline
too, so a hung call ends as `DeadlineExceeded` at 5 s, before the attempt timeout fires; a deadline
the caller sets always wins. The sampling duration (60 s, `HttpResilienceDefaults.cs`) and the one-retry budget
are shared with the outbound-HTTP path that `MMCA.Common.Aspire`'s `ConfigureHttpClientDefaults`
applies, but that path's own resilience handler is removed from every typed gRPC client
(`DependencyInjection.cs`), so each client runs exactly one pipeline, this one, with its
concurrency limiter sized from `GrpcMaxConcurrentCalls` (1000, `HttpResilienceDefaults.cs`) and
`GrpcConcurrentCallQueueLimit` (0), applied at `DependencyInjection.cs`. A
consumer whose edge is legitimately slower passes `AddTypedGrpcClient`'s optional
`configureResilience` callback, which runs after the defaults and so only needs to set what differs
(`DependencyInjection.cs`); it must keep the sampling duration at least twice the
attempt timeout, which the resilience library validates when the client is first resolved.

**Keep-alive stays as configured, with no per-service knob.** The typed client forces its primary
handler to a `SocketsHttpHandler` (the global HTTP defaults can wrap the primary handler in a way
that defeats HTTP/2 negotiation), and re-applies the connection hygiene from the same
`HttpResilienceDefaults`: `KeepAlivePingDelay` 60 s, `KeepAlivePingTimeout` 30 s,
`KeepAlivePingPolicy.WithActiveRequests`, plus the pooled-connection lifetime that makes an ACA
replica rollover pick up new DNS. Socket-level pings do not count as user traffic to the ACA
platform, and these in-cluster defaults are sufficient at current scale, so the values stay a single
framework constant rather than a per-service setting.

**The retry is not status-aware; the breaker is.** Every gRPC call is a POST, so the typed client
replaces the standard handler's transient-fault classification with its own retry predicate: within
the one-retry budget it retries only a failure to reach the peer before the request was sent, an
`HttpRequestException` whose `HttpRequestError` is `NameResolutionError`, `ConnectionError` or
`SecureConnectionError` (an ACA replica rollover) (`DependencyInjection.cs`). A grpc-status,
an attempt timeout, or a failure after the request frames were written is never replayed, because
the peer may already have run the call. The circuit breaker does read gRPC outcomes: its HTTP
predicate is widened by `GrpcCircuitBreakerPredicate.Extend` (`DependencyInjection.cs`) to count
a response carrying grpc-status `Unavailable`, `Internal`, `Unknown` or `DeadlineExceeded`
(`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Resilience/GrpcCircuitBreakerPredicate.cs`),
and `GrpcDeadlineObserverHandler`, added inside the resilience handler so it runs once per attempt
(`DependencyInjection.cs`), marks a request whose deadline expired so the breaker counts that
too. A peer that fails as HTTP 200 with a failing status, or hangs until the 5 s deadline, therefore
moves the breaker even though neither is retried. These behaviors postdate the v1.168.0 release
this section is named for: the pre-send-only retry predicate shipped in v1.247.0
(`MMCA.Common/CHANGELOG.md`), and the default deadline, the status-aware breaker predicate and
the deadline observer in v1.326.0 (`CHANGELOG.md`).

### When to use which
- **Any service that hosts an inbound gRPC server reachable over cleartext h2c (especially a
  bidirectional pair) → Profile A.** Cleartext h2c prior knowledge requires an `Http2`-only endpoint;
  that in turn forces the HTTP/2 exact version pair on the gateway cluster fronting it, and
  gateway-routed JWKS.
- **Only consumer-only / one-directional gRPC, with gRPC riding the HTTPS/ALPN endpoint → Profile B.**
  Keep `Http1AndHttp2`, leave the gateway cluster's version pair unstated, and use direct
  `WithJwksDiscovery(identity)`. No deployed host runs this whole-host profile today (see the
  2026-08-14 update above).
- A service whose default endpoint must stay HTTP/1.1-capable must keep `Http1AndHttp2` on that
  endpoint, whether the reason is the **HTTP/1.1 Upgrade** handshake (SignalR WebSockets, ADC's
  Notification) or an HTTP/1.1 REST and webhook surface behind an `http`-transport ingress (Store's
  Sales). If it must also serve cleartext gRPC, do not flip the host profile: add a dedicated
  `Http2`-only named endpoint instead (the 2026-07-09 mixed-endpoint update above, and the
  2026-08-14 update for the second host on it).

## Rationale
- **The Kestrel protocol choice is the root constraint**; the gateway-forward mode and the JWKS
  authority are downstream consequences, not independent knobs. Documenting them as a pair prevents
  the half-configured failure modes (`HTTP_1_1_REQUIRED` on gRPC, or a JwtBearer backchannel that
  can't fetch JWKS from an Http2-only endpoint).
- **Each app picks the minimum that its topology needs.** ADC's bidirectional gRPC forced the
  `Http2`-only profile (and the gateway-routed JWKS that comes with it) from the start. Store
  originally chose Profile B on the assumption its gRPC edges were consumer-only, but Catalog and
  Identity in fact serve inbound cleartext gRPC (Sales -> Catalog, Sales -> Identity, and today
  Identity -> Catalog), so it converged on Profile A (see the Update above). Profile B now survives only as the default-endpoint half of
  the mixed-endpoint profile, on the two hosts whose default endpoint has to answer HTTP/1.1: ADC's
  Notification (the SignalR WebSocket Upgrade) and Store's Sales (REST plus the Stripe webhook).

## Trade-offs
- **Two profiles to keep straight.** A service that gains an inbound gRPC edge must migrate from
  Profile B to Profile A *and* move its gateway cluster onto the HTTP/2 exact version pair and its
  JWKS wiring together, or it breaks.
- **ACA ingress coupling.** Profile A requires `transport: http2` on the container app ingress;
  Profile B uses default HTTP/1.1 ingress. The Bicep must match the chosen profile.
- **Mixed profiles within one app are possible but sharp-edged** (ADC's Notification and Store's Sales
  each run `Http1AndHttp2` Kestrel defaults inside an otherwise-Profile-A app); only do this for a
  service whose default endpoint serves no cleartext gRPC, and document why.
- **Mixed endpoints within one host cost a port.** The Notification mixed-endpoint profile needs the
  extra gRPC port declared consistently in `appsettings.json`, `appsettings.Development.json` (the
  dev ports, not the launch profile), and the ACA `additionalPortMappings`; a missing declaration in
  any one of them fails only at runtime (discovery resolves a port nothing listens on, or ACA never
  exposes it). The port is a per-host cost, not a per-edge one: that one endpoint already serves two
  gRPC services.

## Revision (2026-09-07)
The transport profiles are unchanged. What changed is how the rest of the pipeline **recognises** an
h2c gRPC request, from the 2026-09-07 security review (SEC-Common-44).

Two exemptions used to accept a client-supplied `Content-Type: application/grpc` as proof that a
request was inter-service gRPC: the global rate limiter's bypass and the HTTPS-redirect skip that
exists precisely because a cleartext HTTP/2 endpoint (Profile A) cannot be redirected. Both now key
on something the server owns.

- The limiter bypass reads gRPC **endpoint metadata**, which routing produces from the host's own
  `MapGrpcService` registrations: `IsRateLimitBypassed`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.cs`, applied).
- The redirect skip reads the **negotiated protocol**: `MiddlewarePipelineBuilder.IsCleartextHttp2`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/Pipeline/MiddlewarePipelineBuilder.cs`, which requires a non-HTTPS request speaking HTTP/2) is what
  `UseHttpsRedirection` is now branched on.

The practical effect for this record is that Profile A's cleartext HTTP/2 endpoint keeps its redirect
exemption on the strength of the protocol it actually negotiated, and an ordinary HTTP/1.1 caller can
no longer claim the same exemption by naming a content type.

Store's Identity gRPC surface also gained a caller-side guard on the customer-contact lookup:
`CustomersGrpcService` composes `CustomerContactLookupGuard` in front of the inner service
(`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Grpc/CustomersGrpcService.cs`, rationale).

## Revision (2026-10-01)
No decision or rationale changed: both apps still run Profile A on their gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales. The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
No decision or rationale changed: both apps still run Profile A on their gRPC-serving hosts and the
mixed-endpoint profile on ADC Notification and Store Sales.

- Store Sales dev Kestrel ports corrected: http 5266, https 5265, grpc 5267
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.Development.json`), replacing 55996/55995/55990. The below-49152 rationale there cites Windows Hyper-V/WinNAT
  excluded port ranges, not the ephemeral-range squatting Notification's comment records.
- Store Gateway readiness probe targets `/alive`, not `/health/ready`
  (`MMCA.Store/infra/main.bicep`); it still probes 8080 directly.
- ADC Engagement also receives `services__notification__grpc__0` in production
  (`MMCA.ADC/infra/main.bicep`), beside Identity.
- The code the 2026-09-07 Revision cites now lives at `IsRateLimitBypassed` in
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`
  (endpoint-metadata check `IsGrpcEndpoint`, applied) and `MiddlewarePipelineBuilder.IsCleartextHttp2` at
  `MiddlewarePipelineBuilder.cs`, with the `UseHttpsRedirection` branch.
- Line anchors in the dated update sections and the Decision section were re-verified against current
  source and refreshed (ADC and Store `Program.cs` call sites, AppHost wiring, both Bicep files, `live_channel.proto`).

## Revision (2026-10-07)
Re-verified against current source. No decision changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, and every
value the ADC Bicep sets (ports, transports, authorities, discovery variables) is unchanged. What
moved is the ADC Bicep and AppHost line positions, plus three content gaps in the live sections
(Context, Rationale and Profile B).

1. The Context section now lists ADC's current gRPC edges beside the original Conference <->
   Engagement pair and Notification -> Identity (`AddIdentityAttendeeClient`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`): Identity -> Engagement
   (`UserEngagementExportGrpcService` mapped with `.RequireAuthorization()`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, AppHost
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), Identity -> Notification (AppHost), Engagement -> Notification (AppHost), and Notification -> Conference
   (`AddConferenceEventLiveValidationClient`, Notification `Program.cs`, AppHost).
2. The Context Store bullet now lists Store's current Identity-driven export edges, and the
   Rationale names Identity -> Catalog among the inbound edges. Identity -> Sales maps
   `UserSalesExportGrpcService` with `.RequireAuthorization()`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`, AppHost
   `identityService.WithReference(salesService)` at
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). The second edge: Catalog maps
   `UserCatalogExportGrpcService` with `.RequireAuthorization()`
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`) on its `Http2`-only
   default endpoint. Identity registers `AddCatalogUserExportClient()`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, default service name
   `catalog` at `MMCA.Store/Source/Services/MMCA.Store.Catalog.Contracts/DependencyInjection.cs`),
   wired locally by `identityService.WithReference(catalogService)`
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`) and in production by
   `services__catalog__http__0 = http://<prefix>-catalog` (`MMCA.Store/infra/main.bicep`). Because Catalog is a full Profile A host, its default endpoint already
   serves gRPC, so this edge needs no named endpoint and no `additionalPortMappings`.
3. Profile B's gRPC-over-HTTPS/ALPN sentence and its single-argument `WithJwksDiscovery(identity)`
   bullet are now marked historical in place. Neither mixed-endpoint host uses them: both call the
   gateway-routed form (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`, `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), and their inbound gRPC rides the
   named `Http2`-only h2c `grpc` endpoint. The "When to use which" Profile B bullet notes that no
   deployed host runs that whole-host profile.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, and every
port, transport and authority value both Bicep files set is unchanged. The one value-bearing
addition is a discovery variable for a new ADC edge (item 1); Store's discovery values are
unchanged. Otherwise what moved is line positions in both apps' `Program.cs`, AppHost and Bicep
files, plus that ADC edge, now listed in the Context section.

1. The Context ADC bullet now lists Identity -> Conference: Identity's data-subject export reads its
   Conference section through `AddConferenceUserExportClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), wired locally by
   `identityService.WithReference(conferenceService)`
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and in production by
   `services__conference__http__0 = http://<prefix>-conference` on Identity
   (`MMCA.ADC/infra/main.bicep`). Conference serves the authorized
   `UserConferenceExportGrpcService` through `ConferenceGrpcEndpoints.Map`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`; `.RequireAuthorization()` at `ConferenceGrpcEndpoints.cs`), not through a `MapGrpcService`
   call in `Program.cs`. Conference is a full Profile A host, so the edge needs no named endpoint.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, the protocol
arguments at every `ConfigureEndpointsWithHealthProbe` call site are unchanged, and every port,
transport, authority and discovery value both Bicep files set is unchanged (still no `tcpSocket`
probe in either file). What moved is line positions in both apps' `Program.cs`, AppHost and Bicep
files, refreshed in place in the dated update sections, Context and Decision.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision changed: both apps still run Profile A on their gRPC-serving
hosts and the mixed-endpoint profile on ADC Notification and Store Sales, the protocol arguments at every
`ConfigureEndpointsWithHealthProbe` call site are unchanged, and every port, transport, authority and
discovery value both Bicep files set is unchanged (still no `tcpSocket` probe in either file).

1. The code references in this ADR were re-checked against the source. The Store Gateway's readiness probe is on `/alive`.

## Revision (2026-11-23)
Re-verified against current source. No profile changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, and every
port, transport, authority and discovery value both Bicep files set is unchanged (still no
`tcpSocket` probe in either file). What moved is where a host states its profile, one authorization
fact, three missing ADC edges, and line positions across both apps.

1. No ADC or Store service host calls `ConfigureEndpointsWithHealthProbe` any more (only the
   framework's sample service host does, `MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests.SampleService/Program.cs`).
   `AddMmcaServiceHost` makes the framework's one call
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`) from
   `MmcaServiceHostOptions.Protocols` (default `Http2`, `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`) and
   `RedeclareCleartextEndpoint` (default `true`). Profile A hosts take the defaults (ADC
   Identity `Program.cs`, Conference, Engagement; Store Identity, Catalog); the mixed-endpoint hosts set `Http1AndHttp2` and `false`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). The 2026-07-25,
   2026-07-28, 2026-08-07 and 2026-08-14 updates and the Profile A and B Kestrel bullets are
   corrected in place.
2. Notification's `LiveChannelGrpcService` is now mapped with
   `.RequireAuthorization(ServiceTokenDefaults.ServiceCallerPolicy)`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), so both services on
   the `grpc` endpoint are authorized; the 2026-08-07 update and the Profile A exception bullet now
   say so.
3. The Context ADC bullet now lists Engagement -> Identity (`VerifiedUserLookupGrpcService` with
   `.RequireAuthorization(ServiceTokenDefaults.InternalCallerPolicy)`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, client
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, AppHost
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, Bicep
   `services__identity__http__0` `MMCA.ADC/infra/main.bicep`), Identity -> Engagement
   `TicketInvitationGrpcService` with the `ServiceCaller` policy (Engagement `Program.cs`, client Identity `Program.cs`), and Engagement -> Conference event-live validation (client
   Engagement `Program.cs`, AppHost).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No profile changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, and every
port, transport, authority and discovery value both Bicep files set is unchanged (still no
`tcpSocket` probe in either file). What moved is the east-west gRPC client's resilience behavior,
the service-token labelling of ADC's edges, and line positions across both apps and MMCA.Common.

1. The east-west gRPC client's retry and breaker changed, and the 2026-08-29 resilience update is
   rewritten in place. The retry predicate retries only a failure to reach the peer
   (`NameResolutionError`, `ConnectionError`, `SecureConnectionError`; `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`), replacing the
   standard handler's transient-fault classification. The circuit breaker counts grpc-status
   `Unavailable`, `Internal`, `Unknown` and `DeadlineExceeded` (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Resilience/GrpcCircuitBreakerPredicate.cs`)
   and an expired deadline (`GrpcDeadlineObserverHandler`, `DependencyInjection.cs`). Unary calls
   get a 5 s default deadline (`GrpcDefaultDeadlineInterceptor`; `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`), below the
   8 s attempt timeout, so a hung peer ends as `DeadlineExceeded` at 5 s. The outbound-HTTP
   resilience handler is stripped from gRPC clients (`DependencyInjection.cs`), leaving one
   pipeline whose concurrency limiter is sized from `GrpcMaxConcurrentCalls`
   (`HttpResilienceDefaults.cs`, applied at `DependencyInjection.cs`). The paragraph that
   called a status-aware predicate deliberately deferred no longer described the code: the retry is
   still not status-aware, but the breaker is.
2. The Context ADC bullet now says which edges carry a service token. Notification -> Identity
   (`AttendeesGrpcService` with `InternalCallerPolicy`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, client
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`) is one of the
   four, and Engagement -> Conference event-live validation is not: `EventLiveValidationGrpcService`
   is mapped `.AllowAnonymous()`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceGrpcEndpoints.cs`). The
   2026-11-23 Status sentence that grouped event-live validation with the service-token edges stays
   as written; this item supersedes it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No profile, port, transport, authority or discovery value
changed: ADC's Profile A hosts still probe on 8081 and Notification on 8082 with `httpGet` probes
only (still no `tcpSocket` probe in `MMCA.ADC/infra/main.bicep`), the direct in-cluster JWKS
authority is unchanged, and the rate-limit and HTTPS-redirect exemptions behave as the 2026-09-07
Revision describes. What moved is line positions in ADC's Bicep file and in
`MiddlewarePipelineBuilder`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No profile changed: both apps still run Profile A on their
gRPC-serving hosts and the mixed-endpoint profile on ADC Notification and Store Sales, and every
port, transport, authority and discovery value both Bicep files set is unchanged (still no
`tcpSocket` probe in either file). What moved is one health-check statement, the authorization facts
recorded for Store's Sales -> Identity edge, and line positions across both apps and MMCA.Common.

1. The 2026-07-28 update no longer says the Store Gateway's `/health/ready` fans out to every
   downstream. `AddGatewayDownstreamHealthChecks` tags each downstream check optional
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs`),
   which keeps it on `/health` and off both `/health/ready` and `/alive`. The readiness probe still
   targets `/alive` (`MMCA.Store/infra/main.bicep`).
2. The Context Store bullet now records how the two original edges are authorized. Sales -> Identity
   attaches a service token when there is no user token to forward
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Contracts/DependencyInjection.cs`) and is mapped
   with `InternalCallerPolicy`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`); Sales -> Catalog is
   anonymous (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`).
3. The customer-contact guard the 2026-09-07 Revision describes still runs first
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Grpc/CustomersGrpcService.cs`, constructor parameter, rationale), and a subject check now follows it: a
   service token passes, while a user token passes only for the caller's own customer or for a holder
   of `CustomersManage`. Anything else is refused with `PermissionDenied`.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No profile changed: Store's Sales still runs the mixed-endpoint
profile, with `Http1AndHttp2` on 8080 and an `Http2`-only `grpc` endpoint on 8081. What changed is
the number of gRPC services that endpoint carries, one Store edge, and one statement about where the
extra port is declared.

1. Sales maps a second gRPC service on its `grpc` endpoint, `CustomerOpenOrderGrpcService`, with
   `.RequireAuthorization()` (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). The
   service answers only for the caller's own customer or for a holder of `OrdersManage`, and refuses
   anything else with `PermissionDenied`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Grpc/CustomerOpenOrderGrpcService.cs`). The
   2026-06-22 and 2026-08-14 updates are corrected in place.
2. The Context Store bullet now lists the edge that calls it, Identity -> Sales through
   `AddSalesOpenOrderClient`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Contracts/DependencyInjection.cs`, default service
   name `_grpc.sales`). It reuses `identityService.WithReference(salesService)`
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`) and the
   `services__sales__grpc__0` variable (`MMCA.Store/infra/main.bicep`), so it adds no wiring. It
   fails closed: `DeleteUserHandler.EnsureNoOpenOrderAsync`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`)
   returns an `Unavailable` error when Sales gives no answer, where an unreachable export peer only
   degrades its section.
3. The 2026-07-09 update's rule refinement no longer names the launch profile as a place the extra
   port is declared. Both mixed-endpoint hosts declare their dev ports in
   `appsettings.Development.json`, as the 2026-08-07 and 2026-08-14 updates already say.

## Related
- ADR-004 (cross-service token validation via JWKS / OIDC discovery), ADR-007 (gRPC cross-service
  calls), ADR-008 (monolith → services + gateway topology), ADR-039 (live-channel push: the pipeline
  that gave Notification its inbound gRPC edge and motivated the mixed-endpoint profile).
