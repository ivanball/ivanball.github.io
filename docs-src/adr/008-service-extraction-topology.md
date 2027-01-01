# ADR-008: Extraction of the Modular Monolith into Per-Module Services + Gateway

## Status
Accepted. **Amended by [ADR-089](089-gateway-topology-owned-by-configuration.md) (2026-08-18)**: the
Gateway keeps the route-to-service map this record gave it, but stops expressing it as `MapForwarder`
calls in code. YARP `ReverseProxy` configuration becomes the single route source, the per-destination
HTTP version policy moves into cluster configuration, and a route-map test becomes the drift gate. The
topology decision itself is unchanged. See also
[ADR-088](088-gateway-edge-responsibilities.md) (2026-08-18) for the cross-cutting behavior the Gateway
gains at the same time, which is the first added to it since this record. Revised 2026-09-04: the
extraction sequence this topology supports is named as the **Strangler Fig** route (a new service
beside the combined host, one route prefix moved at a time at the Gateway, the old host retired last);
ADC's own history was a one-step cutover and is recorded as such below. Revised 2026-09-25: the
Gateway pipeline description is corrected against the code (both Gateways layer Key Vault
configuration, and ADC's Gateway alone carries an authorization middleware pair that evaluates each
route's declared `anonymous` policy, plus a session-asset upload body cap), and every anchor is
refreshed against current line numbers. The topology decision is unchanged. Revised 2026-10-01
(extracted hosts discover only their own module and reach peers over gRPC clients, and JWKS
federation bypasses the Gateway in production; see Revision below). Revised 2026-10-07: the
cross-service tier's cadence is corrected to weeknights only (a scheduled night is skipped when
`main` has not moved since the last successful run), the single arm-deploy step is scoped to
`main.bicep`, and anchors are refreshed after the v1.233.0 release. Revised 2026-10-21: anchors
refreshed after the v1.250.0 consumer sweep. Revised 2026-10-24: anchors refreshed against current source.
Revised 2026-10-26: anchors refreshed against current source, including the live-section host,
Gateway and `Extensions.cs` anchors the 2026-10-24 pass left stale. Revised 2026-10-28: anchors
refreshed against current source. Revised 2026-11-23: the service hosts are described through the
composed `AddMmcaServiceHost` call (module list, gRPC client and Key Vault passed as options) instead
of `AddModuleHost`, the session-asset upload cap is recorded as YARP route configuration rather than
Gateway pipeline code, and anchors are refreshed.
Amended 2026-12-05: the `Disabled*` stubs are gone (`IModule.RegisterDisabledStubs` is removed, ADR-059), so in Strangler Fig step (1) the combined host registers the extracted module's contracts as gRPC clients itself; see the Revision (2026-12-05) at the end.
Revised 2026-12-06: the Conference host is recorded as registering two Engagement gRPC clients
(bookmark counts and verified participants), and anchors are refreshed against current source.
Revised 2026-12-08: asynchronous flows are recorded as running over the outbox through MMCA.Common's
native broker transports chosen by `MessageBus:Provider` (MassTransit is banned, ADR-118), the
transport fitness rule's forbidden list is restated from source, the cross-service tier is recorded
as a required pull-request check as well as a weeknight run, and anchors are refreshed.
Revised 2026-12-18: the JWT-authority wiring is scoped to the non-Identity services (Identity is the
issuer), the Trade-offs name all three mutual gRPC pairs, and anchors are refreshed.
Revised 2027-01-01: the Gateway's per-downstream health checks are described as optional (reported on
`/health`, gating neither readiness nor liveness), ADC's own extraction is recorded as one module after
another in source with a single switch of the client entry point (this replaces the "one-step cutover"
of the 2026-09-04 sentence), and the 2026 peak of concurrent users is no longer given as a cause of
the extraction.

## Context
ADC began as a modular monolith: one `MMCA.ADC.WebAPI` host loaded every module (Identity, Conference,
Engagement, Notification) in-process via the `ModuleLoader`, sharing one database and dispatching
domain/integration events in-process. The modular structure (per-module Domain/Application/
Infrastructure/API/Shared, with strict module isolation enforced by the architecture tests) was always
maintained, but everything deployed and scaled as a single unit.

Two limits of that shape argue for a split (why ADC itself split is said plainly under Applicability):

- **Uneven scale + cost.** Load differs by module: schedule reads land on Conference, bookmarks on
  Engagement, password hashing on Identity, and long-lived SignalR connections on Notification.
  Scaling one monolith means scaling everything.
- **Fault & deploy isolation.** A bad deploy or a runaway path in one module took the others down with
  it, and every change redeployed the whole surface.

The modular boundaries were already clean enough to split along; the question was how to extract
**without rewriting business logic** or losing the ability to reason about (and revert) the system.

## Decision
Extract **one service host per module**: `MMCA.ADC.{Identity,Conference,Engagement,Notification}.Service`
and front them with a single **YARP reverse-proxy Gateway** (`MMCA.ADC.Gateway`, pinned to
`https://localhost:6001`). Delete the combined `MMCA.ADC.WebAPI` host.

- **Each service is the monolith with one module enabled.** The hosts still run `ModuleLoader`, just with
  `Modules:{Module}:Enabled=true` for their own module, and each names only its own module assembly
  in the `ModuleAssemblies` option it passes to `AddMmcaServiceHost`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, list), so
  peer modules are never discovered there; the cross-module interfaces a service consumes are
  satisfied by gRPC clients the host registers in its `ConfigurePipeline` option (Conference registers two Engagement clients, `AddEngagementBookmarkCountClient` and `AddEngagementVerifiedParticipantClient`). The Domain/Application/Shared code is identical whether it runs in-process or extracted.
- **Extraction follows the Strangler Fig route; a rewrite is never the plan.** Nothing in the topology
  needs a big-bang switch. A module is extracted by (1) starting its single-module service host beside
  the combined host, which keeps running with that module turned off (`Modules:{Module}:Enabled=false`)
  and the contracts of that module its peers still resolve registered by the combined host as typed
  gRPC clients to the new service, because a disabled module registers nothing
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`); (2) moving
  that module's route prefix at the Gateway from the combined host's cluster to the new service's, one
  YARP `ReverseProxy` configuration change under ADR-089 and no client change, because the Gateway is
  the only entry point; and (3) retiring the combined host once no route points at it. Old path and
  new path coexist until traffic has moved, and step (2) reverses by flipping the same route back. ADC
  took a shortened form of this route: in source the four modules were extracted one after another
  within a day (Notification, Engagement, Conference, then Identity), each turned off in
  `MMCA.ADC.WebAPI` as its service host appeared. Step (2) was skipped, because the Gateway arrived in
  the same change that deleted `MMCA.ADC.WebAPI`: hosting moved once per module, and the client entry
  point switched once, at the end. A consumer with a live monolith should move one module at a time.
- **The Gateway is the only client entry point.** It owns the route-to-service map (`/Auth`, `/Events`, `/Bookmarks`, `/hubs`, `/.well-known`, and so on); clients (Blazor/MAUI) never address a service directly. It has no DbContext or controllers. Its pipeline is edge rate limiting (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`), one optional health check per downstream service (`AddGatewayDownstreamHealthChecks`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs`; reported on `/health`, never gating `/health/ready` or `/alive`, so one failed service does not take the healthy routes out of rotation), forwarded headers, correlation, security-headers middleware (ADR-023), CORS, static files, `/privacy`, `/terms` and `/delete-account` minimal-API endpoints, authorization middleware that evaluates the `anonymous` policy every route declares (`AddAuthorization`, `UseAuthorization`; no authentication scheme is registered, so the Gateway authenticates no one, ADR-088), and the proxy itself: the route table is loaded from the `ReverseProxy` configuration section and mapped by `MapReverseProxy`, not expressed as `MapForwarder` calls in code (ADR-089). A request-body cap raised only for the session-asset upload path is route configuration, not pipeline code: the `conference-session-assets-file` route sets `MaxRequestBodySize` (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`). Both Gateways layer Azure Key Vault configuration before anything binds settings (ADC `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`, ahead of `AddServiceDefaults`; Store `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`). Every ADC service host follows the same order through the composed host: it passes `AddAzureKeyVaultConfiguration` in its `ConfigureConfigurationSources` option (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), which `AddMmcaServiceHost` invokes before it calls `AddServiceDefaults` (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`). The ADC UI host does the same through the composed Blazor host (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, invoked at `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`, before `AddServiceDefaults`). Store's Gateway is the same shape without the static files, the `/privacy`, `/terms` and `/delete-account` endpoints, the upload-cap route and the authorization pair: its routes declare `anonymous` too, but it registers no authorization middleware, by design (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`).
- **Cross-service communication uses edge transports:** synchronous calls over gRPC contracts (ADR-007);
  asynchronous flows over the outbox through MMCA.Common's native broker transports, the transport
  chosen by `MessageBus:Provider` (RabbitMQ locally, Azure Service Bus in production, where every
  service sets `MessageBus__Provider` to `AzureServiceBus`, `MMCA.ADC/infra/main.bicep`; transport policy in
  [ADR-118](118-message-transport-library-policy.md); ADR-003, ADR-006). Token validation is
  federated via JWKS (ADR-004): locally the AppHost points each non-Identity service at Identity through the
  Gateway (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), while in production each
  non-Identity service sets its JWT authority to Identity's internal URL directly
  (`MMCA.ADC/infra/main.bicep`). Identity is the issuer and validates with its
  own public key (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). Each service owns its own database (ADR-006).
- **Transport stays at the edge, enforced.** `MicroserviceExtractionTests` in the architecture suite
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`)
  forbid the broker clients (RabbitMQ, Azure Service Bus, Amazon SQS and SNS), MassTransit (banned
  outright, ADR-118), and the gRPC and Protobuf runtime in any Domain, Application, or Shared assembly
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`),
  so the core stays host-agnostic and the split stays reversible.

## Rationale
- **No business-logic rewrite.** Because a service is just the monolith with one module enabled,
  extraction was a hosting/wiring change, not a domain change, and the module-isolation tests already
  guaranteed modules didn't reach into each other's internals.
- **One entry point.** A single Gateway keeps client config trivial (one pinned URL the MAUI app bakes
  in), centralizes CORS and auth-forwarding, and lets the internal services run cleartext h2c without
  exposing that to clients.
- **Per-module split (not coarser or finer).** The module already was the consistency and ownership
  boundary; one service per module maps deploy/scale units onto boundaries the team already reasons about.
- **Reversible by construction.** Transport at the edge + the `ModuleLoader` mean a service can be
  re-collapsed into a combined host (or peers co-hosted) by a host-level change, not a domain change: a
  host names the module assemblies it boots in code
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), and configuration then
  enables or disables each of them. Useful
  insurance for a small team adopting microservices.

## Trade-offs
- **Operational complexity.** Four deployables plus a Gateway, service discovery, a broker, and
  per-service databases, versus one process. Mitigated locally by Aspire orchestration and in prod by
  Bicep / Azure Container Apps.
- **Distributed-systems semantics.** Cross-service consistency is eventual (outbox + integration events);
  there are no cross-service transactions or cross-database FKs (ADR-006). Bidirectional gRPC pairs
  (Conference and Engagement, Identity and Engagement, Identity and Notification) need deliberate
  startup handling (ADR-007): the AppHost references both directions of each pair but gives
  `WaitFor` to one direction only, because a reciprocal wait would deadlock startup
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`).
- **Transport constraints leak into hosting.** The REST services run `Http2`-only on cleartext for h2c
  gRPC, while Notification runs `Http1AndHttp2` for its SignalR WebSocket upgrade: a per-host Kestrel
  nuance that didn't exist in the monolith.
- **Per-host wiring.** Each service still has its own host project, but the shared start-up is one
  framework call: `AddMmcaServiceHost` from `MMCA.Common.ServiceHost` runs the configuration sources,
  the endpoints, Serilog, `AddServiceDefaults` (declared in `MMCA.Common.Aspire` at
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), Redis caching, `AddModuleHost` and
  the infrastructure health checks in a fixed order
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), and a
  host supplies only its options (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`).
  What stays per host is those options (module list, protocols, gRPC clients, vendor configuration),
  which is where drift between hosts can still arise. Neither consumer carries a `ServiceDefaults`
  project of its own.

## Applicability
This ADR is framed around ADC (the first repo extracted), but the same topology is now the framework's
**standard extraction shape**, not an ADC-only choice. MMCA.Store followed it: one service host per
module (`MMCA.Store.{Catalog,Identity,Sales}.Service`) behind a single `MMCA.Store.Gateway` (also
pinned to `https://localhost:6001`), with its combined `MMCA.Store.WebAPI` host likewise deleted.
Store's cross-service topology differs in transport detail (see ADR-012: both apps run Profile A on
their gRPC-serving edges, while ADC's Notification and Store's Sales run the mixed-endpoint profile, an
`Http1AndHttp2` default endpoint beside an `Http2`-only named gRPC endpoint), but the extraction shape
is identical.

**Why ADC extracted, said plainly.** The four hosts
(`MMCA.ADC/Source/Services/MMCA.ADC.{Identity,Conference,Engagement,Notification}.Service`) exist
first of all to demonstrate and continuously exercise the extraction path end to end, because
"build the monolith now, extract a service later" is the framework's core promise and a promise
nothing runs is a claim. They are not the output of a scale, team or deploy-cadence trigger. The
2026 conference-day peak, measured after the extraction, was roughly 67 concurrent users
(`MMCA.ADC/infra/main.bicep`), a load that did not require the split; one team owns every module; and all
six deployables still ship in a single pipeline run from one template
(`MMCA.ADC/infra/main.bicep`, deployed together by a
single `azure/arm-deploy` step for `main.bicep` at `MMCA.ADC/.github/workflows/deploy.yml`), so the
independent-deploy benefit this record lists is available rather than taken. What ADC does buy with the split is proof under load that the path
works: transport stays out of Domain, Application and Shared under a build gate
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`), and the
genuine cross-process flows (outbox to broker to consumer, and a real gRPC read) run against real
containers on every pull request to `main`, as the required `cross-service` and
`servicebus-emulator-smoke` checks, and on weeknights against `main`
(`MMCA.ADC/.github/workflows/cross-service-tests.yml`, trigger block; a scheduled night is skipped only when the branch head equals the head of the last successful run). A consumer adopting this topology should extract on an observable constraint (a module that must scale
or fail apart from the rest, or an owner who must deploy on their own clock) and stay a modular
monolith until then; ADC deliberately runs ahead of its own constraints so that consumers do not have
to discover the path for themselves.

## Revision (2026-10-01)
Three statements are corrected against the code; the topology itself is unchanged. The extracted service hosts do not rely on `Disabled*` stubs for their peers: each passes only its own module assembly to `AddModuleHost` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, and likewise in the Engagement, Identity and Notification hosts), so peer modules are never discovered and the cross-module interfaces are wired by host-registered gRPC clients. The `ModuleLoader` stub path (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`) serves a combined host that discovers a disabled module. Because the module list is named in host code, re-collapsing services is a host-level change rather than configuration alone. JWKS federation runs through the Gateway only under the AppHost (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`); production points each service at Identity directly (`MMCA.ADC/infra/main.bicep`).

## Revision (2026-10-06)
- No content changed: the topology and every decision above stand.
- The code references in this ADR were re-checked against the source.
- Anchors in the live sections were re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The topology and every decision above stand: each extracted host still
names a single module assembly to `AddModuleHost`, peers are still reached over host-registered gRPC clients,
JWKS federation still runs through the Gateway only under the AppHost, and all six container apps still deploy
from one `main.bicep` template. Two live statements (the cross-service cadence and the arm-deploy step)
changed.

1. The cross-service tier does not run nightly: its schedule is weeknights at 06:00 UTC
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, cron `0 6 * * 1-5`), and the
   should-run guard job skips a scheduled night only when the branch head SHA equals the head SHA of the last
   successful run, so a night after a failed run still runs. The Applicability section now says "on
   weeknights".
2. The single `azure/arm-deploy` step is single for `main.bicep`, which holds all six apps
   (`MMCA.ADC/.github/workflows/deploy.yml`); a separate arm-deploy step deploys
   `infra/foundation.bicep`. The Applicability sentence now names the `main.bicep` step.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No content changed: each extracted host still names a single module
assembly to `AddModuleHost`, the Conference host still registers its Engagement gRPC client, JWKS federation
still runs through the Gateway only under the AppHost, production still points the JWT authority at Identity's
internal URL, and exactly six container apps still deploy from one `main.bicep` arm-deploy step (a second
arm-deploy step deploys `infra/foundation.bicep`).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
Re-verified against current source. No content changed: production still points the JWT authority at
Identity's internal URL, and exactly six container apps still deploy from one `main.bicep` arm-deploy step.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No content changed: each extracted host still names a single module
assembly to `AddModuleHost`, the Conference host still registers its Engagement gRPC client, both Gateways
still layer Key Vault configuration ahead of `AddServiceDefaults`, the ADC Gateway pipeline holds the same
middleware in the same order, JWKS federation still runs through the Gateway only under the AppHost, and
exactly six container apps (and no container app jobs) still deploy from one `main.bicep` arm-deploy step.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No content changed: Store's Gateway still layers Key Vault configuration
ahead of `AddServiceDefaults` and registers no authorization middleware while every route declares
`anonymous`, production still points the JWT authority at Identity's internal URL, and exactly six container
apps (and no container app jobs) still deploy from one `main.bicep` arm-deploy step beside the separate
`foundation.bicep` step.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The topology and every decision above stand: each extracted host still
boots a single module assembly, peers are still reached over host-registered gRPC clients, Key Vault
configuration still precedes `AddServiceDefaults` in every host, the ADC Gateway still registers no
authentication scheme, JWKS federation still runs through the Gateway only under the AppHost, and exactly six
container apps (and no container app jobs) still deploy from one `main.bicep` arm-deploy step beside the
separate `foundation.bicep` step. Two live statements changed.

1. The service hosts no longer call `AddModuleHost` or their own `AddServiceDefaults`. Each passes
   its single module assembly in the `ModuleAssemblies` option of `AddMmcaServiceHost`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, list; likewise
   Engagement, Identity, Notification), registers its gRPC client in the
   `ConfigurePipeline` option (`AddEngagementBookmarkCountClient`), and supplies Key Vault
   through `ConfigureConfigurationSources`, which the composed host runs before
   `AddServiceDefaults`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`).
   The UI host supplies Key Vault the same way through the composed Blazor host
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`, run at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs` before
   `AddServiceDefaults`). The Decision and Rationale sections now name that call, and the
   Trade-offs bullet on host wiring now describes the composed start-up
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`)
   rather than a pipeline each service repeats.
2. The session-asset upload body cap is no longer Gateway pipeline code: it is the
   `MaxRequestBodySize` of the `conference-session-assets-file` route in the YARP configuration
   (`MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/appsettings.json`, value), so the
   Decision section now lists it beside the pipeline rather than inside it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-05)
MMCA.Common removes `IModule.RegisterDisabledStubs` (ADR-059, owner decision Q1 A). The topology is
unchanged. A module turned off in configuration now registers nothing: the loader logs the skip,
records the name and continues (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`).
Strangler Fig step (1) therefore needs the combined host to register, for each contract of the
extracted module that an enabled peer resolves, the same typed gRPC client an extracted service host
registers, and to list the module under `Modules:{Module}:RemoteDependencies` when the peer sets
`RequiresDependencies` (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`).
The Decision bullet is corrected in place. The 2026-10-01 Revision's "`ModuleLoader` stub path" and
the stub anchors in the dated Revisions are historical.

## Revision (2026-12-06)
Re-verified against current source. The topology and every decision above stand: each extracted host still
boots a single module assembly through `AddMmcaServiceHost`, peers are still reached over host-registered gRPC
clients, Key Vault configuration still precedes `AddServiceDefaults` in every host, the ADC Gateway still
registers no authentication scheme, JWKS federation still runs through the Gateway only under the AppHost, and
exactly six container apps (and no container app jobs) still deploy from one `main.bicep` arm-deploy step
beside the separate `foundation.bicep` step. One live statement changed.

1. The Conference host registers two Engagement gRPC clients in its `ConfigurePipeline` option, not
   one: `AddEngagementBookmarkCountClient`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and
   `AddEngagementVerifiedParticipantClient`, inside the option. The Decision
   bullet now names both.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The topology and every decision above stand: production still points the
JWT authority at Identity's internal URL, and exactly six container apps (and no container app jobs) still
deploy from one `main.bicep` arm-deploy step beside the separate `foundation.bicep` step. Three live
statements changed.

1. Asynchronous flows no longer run through MassTransit. Integration events go over the outbox
   through MMCA.Common's native broker transports, the transport chosen by `MessageBus:Provider`
   (production sets `MessageBus__Provider` to `AzureServiceBus` in every service, `MMCA.ADC/infra/main.bicep`), and MassTransit is banned
   ([ADR-118](118-message-transport-library-policy.md)). The Decision bullet now says so and links
   ADR-118.
2. The transport fitness rule forbids more than gRPC, MassTransit and Protobuf: its list is
   MassTransit, `RabbitMQ.Client`, `Azure.Messaging.ServiceBus`, `Amazon.SQS`,
   `Amazon.SimpleNotificationService`, `Grpc` and `Google.Protobuf`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`),
   applied to Domain, Application and Shared through the shared base ADC subclasses
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`).
   The Decision bullet now names the full list.
3. The cross-service tier is no longer a weeknight run alone: it runs on every pull request to `main`,
   with `cross-service` and `servicebus-emulator-smoke` as required checks, and keeps its weeknight
   schedule on `main` (`MMCA.ADC/.github/workflows/cross-service-tests.yml`; trigger
   block, `pull_request`, cron `0 6 * * 1-5`). The should-run guard
   skips only scheduled runs. The Applicability section now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The topology and every decision above stand: each extracted host still
boots a single module assembly, peers are still reached over host-registered gRPC clients, JWKS federation
still runs through the Gateway only under the AppHost, every service still selects Azure Service Bus in
production, and exactly six container apps (and no container app jobs) still deploy from one `main.bicep`
arm-deploy step beside the separate `foundation.bicep` step. Two live statements are made precise.

1. The JWT authority wiring applies to the three non-Identity services, not to every service. Under
   the AppHost, `WithJwksDiscovery` is called for Notification, Engagement and Conference
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), and in production only those three
   container apps set `Authentication__JwtBearer__Authority`. Identity is the token issuer and runs
   `ServiceHostAuthentication.TokenIssuer`, validating with its own RSA public key
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The Decision bullet now
   says so.
2. ADC has three mutual gRPC pairs, not one. The AppHost references both directions of Conference and
   Engagement (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), Identity and
   Engagement, and Identity and Notification, and omits the
   reciprocal `WaitFor` in each. Identity registers its clients for these pairs at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, with their
   counterparts at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs` and
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`; the Conference export
   client of the Identity host is one-way and belongs to no pair. The Trade-offs bullet now
   names all three.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The topology and every decision above stand. Three live statements are
corrected.

1. The Gateway's per-downstream checks are not readiness checks. `AddGatewayDownstreamHealthChecks`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayHealthCheckExtensions.cs`) registers
   each one with the `HealthCheckTags.Optional` tag, and `MapDefaultEndpoints`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`) leaves that tag out of
   `/health/ready` and takes only the live tag on `/alive`. A failed downstream therefore reports
   Unhealthy on `/health` alone. Both Gateways register their services this way, and the shared
   conformance test `Health_ReportsADownstreamCheckPerService_OutsideReadiness`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MmcaGatewayHardeningTestsBase.cs`) pins it.
2. ADC did not extract all four modules in one step. The repository history shows four separate
   changes, in order, on 2026-04-08 and 2026-04-09 (Notification, Engagement, Conference, Identity),
   each setting `Modules:{Module}:Enabled=false` in `MMCA.ADC.WebAPI` so that host stopped serving the
   module, and the AppHost comments still number them first to fourth
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). What happened once was the switch of the
   client entry point: the Gateway replaced `MMCA.ADC.WebAPI` in a single change, so no route prefix
   moved on its own. The Strangler Fig bullet now says so. The "one-step cutover" in the 2026-09-04
   Status sentence stays as dated history and is superseded by this item.
3. The roughly 67 concurrent users are not a cause of the extraction. The repository history dates the
   split into service hosts and the Gateway to April 2026 (the per-service databases followed in June
   2026), and both 2026 conferences are later than that split
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.Events.cs`
   holds their dates).
   The Context bullet keeps the uneven-scale argument without that figure and without the statement
   that the peak fell almost entirely on Conference, which no source in the repository supports. It no
   longer calls the other three modules flat either: the conference-day sizing in
   `MMCA.ADC/infra/main.bicep` raises Identity and Engagement as well as Conference. The Applicability
   section gives the peak as a later measurement.

## Related
ADR-003 (outbox dual dispatch), ADR-004 (cross-service token validation via JWKS), ADR-006 (database
per service), and ADR-007 (gRPC cross-service calls) are the facet decisions that sit under this extraction.
