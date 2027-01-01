# ADR-007: Synchronous Cross-Service Calls via gRPC Contracts

## Status
Accepted. Revised 2026-08-23 (the `[ServiceContract]` marker now has a dedicated fitness rule behind
it, `ServiceContractPurityTestsBase`, subclassed in all four repos; it is a ratchet that no marked
type triggers yet). Revised 2026-09-04: the `*.Contracts` gRPC adapter is named for what it is, the
module's **Anti-Corruption Layer**; no code changed. Revised 2026-10-06: the `[ServiceContract]` ratchet
is now triggered (ADC marks six interfaces and Store four), a second fitness rule keeps their
implementations non-public, and the h2c, JWKS and disabled-stub bullets are narrowed to current wiring.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: ADC now marks seven `[ServiceContract]` interfaces, and the auth bullets record
Store's one shared-secret exception (an HS256 service token on the Sales -> Identity Customers edge).
Revised 2026-10-26: anchors refreshed after the v1.261.0 release.
Revised 2026-10-28: anchors refreshed after the v1.265.1 release.
Revised 2026-11-23: ADC now carries three service-token edges (Store's Customers edge is no longer
the only one), the auth bullet records the service-only `ServiceCaller` policy, and ADC marks nine
`[ServiceContract]` interfaces.
Amended 2026-12-05: `IModule.RegisterDisabledStubs` and the `Disabled*` stubs are removed (ADR-059), so a multi-module host with a module switched off registers a gRPC client for that module's contracts, as an extracted host does. See the Revision (2026-12-05) at the end.
Revised 2026-12-06: ADC adds a fifth service-token edge (Notification -> Identity Attendees, so
Notification becomes a fourth minting host) and a tenth `[ServiceContract]` interface
(`IVerifiedParticipantService`), and the forwarded-JWT pin is the asymmetric list (RS256, PS256,
ES384), not RS256 alone.
Revised 2026-12-08: anchors refreshed after the ADC bicep moved the JWKS authority and
service-token signing-key lines.
Revised 2026-12-18: `[ServiceContract]` is a plain marker with no version argument, Common proves
both contract fitness rules on test fixtures, and the typed-client bullet records the default
deadline and the message-size limits.
Revised 2026-12-22 (MMCA.Common v1.350.0): the marker is mandatory. A third fitness rule fails
an interface a `*.Contracts` adapter serves without it, and ADC and Store register their Contracts
assemblies in the architecture map; see Revision (2026-12-22).
Revised 2027-01-01: Store marks a fifth `[ServiceContract]` interface (`ICustomerOpenOrderService`,
which account deletion calls fail-closed), the auth bullet records the three anonymous gRPC
services, and the transport rule is scoped to the Domain, Application and Shared layers it scans.

## Context
Once modules became separate service processes, the in-process interface calls between them (e.g.
Conference → Engagement's `IBookmarkCountService`, Engagement → Conference's
`ISessionBookmarkValidationService`) had to cross a process boundary. Asynchronous integration
events (outbox → broker, ADR-003) cover fire-and-forget flows, but some calls need a **synchronous
answer**. We needed a transport for those that preserved the existing application interfaces and the
`Result<T>` error model, without coupling application/domain code to a transport.

## Decision
Use **gRPC**, exposed through `MMCA.Common.Grpc`, with a contract-package convention:

- **`*.Contracts` projects** hold the `.proto` definitions plus a gRPC adapter that implements the
  **same in-process service interface** the modules already used. Any project ending in `.Contracts`
  auto-compiles `Protos/**/*.proto` with both server and client stubs (`Directory.Build.props`).
  That adapter is the module's **Anti-Corruption Layer**: it is the only place the peer's wire model
  (generated protobuf messages and client stubs) meets the module's own interface and `Result<T>`
  types, so a peer's contract never leaks into Domain or Application. The convention is documented on
  the typed-client registration itself ("register a hand-written adapter that implements the consuming
  module's own C# interface contract ... and delegates to this typed gRPC client. That adapter IS the
  consuming module's Anti-Corruption Layer", `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`, with the package's
  own class remarks naming both this pattern and the Strangler Fig route) and enforced by the
  transport fitness rule below, which forbids gRPC and protobuf types in the Domain, Application and
  Shared layers (it does not scan API, Infrastructure, UI or the service hosts).
- **Typed clients** via `AddTypedGrpcClient<T>(serviceName)` resolve `http://<service>` through
  Aspire service discovery, wrapped in the standard Polly resilience pipeline and a
  `JwtForwardingClientInterceptor` (the inbound bearer token is forwarded downstream). The same
  registration adds `GrpcDefaultDeadlineInterceptor`, which gives a unary call a default deadline when
  its caller sets none, and one message-size limit on both send and receive
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`).
  A client can also opt in, one registration at a time, to a service token with
  `.WithServiceToken()`, which needs the host to call `AddServiceTokenClient(configuration)` as well
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenHttpClientBuilderExtensions.cs`);
  registering the provider sends nothing by itself
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`).
  Five clients opt in. In Store, the Customers client
  (`MMCA.Store/Source/Services/MMCA.Store.Identity.Contracts/DependencyInjection.cs`, with
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). In ADC, the
  VerifiedUserLookup client
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`) and the
  LiveChannelPush client
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`), both
  registered by Engagement (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, provider), the TicketInvitation client
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Contracts/DependencyInjection.cs`), registered
  by Identity (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, provider), and the Attendees client
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`), registered by
  Notification (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`, provider).
- **`Result` failures over the wire**: the server-side `GrpcResultExceptionInterceptor` maps a failed
  `Result` to an `RpcException` carrying the structured `ErrorType`/code, mirroring the HTTP
  `HandleFailure` edge mapping (ADR-013). Adapters whose interface returns a `Result` (for example
  `SessionBookmarkValidationServiceGrpcAdapter`) re-hydrate that failure **client-side** by parsing the
  `error-{i}-*` trailers, so the caller sees the same `Result` shape it would from an in-process call.
  Adapters whose interface returns a plain type (for example `Task<int>` or `Task<IReadOnlyList<T>>`)
  surface a remote failure as a thrown exception instead.
- **HTTP/2 cleartext (h2c)**: every gRPC target serves HTTP/2 on a cleartext endpoint so clients
  negotiate without TLS/ALPN (a deliberate `SocketsHttpHandler` override). That is the default endpoint
  of an `Http2`-only service, or a dedicated `Http2`-only `grpc` endpoint on the mixed-profile services
  (see Trade-offs).
- **Federated auth, not a shared secret (except the service-token edges)**: services validate forwarded JWTs against the issuer's
  JWKS (ADR-004) through `AddForwardedJwtBearer`, which fetches OIDC discovery and the JWKS from the
  configured authority and pins the asymmetric algorithm list, RS256, PS256 and ES384
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`; `MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`). Under the AppHost the authority
  is wired by `WithJwksDiscovery(identity, gateway)`, whose gateway argument is optional
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`);
  in production the bicep points the authority straight at Identity's internal cleartext URL with
  `RequireHttpsMetadata=false`, not through the gateway (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). This holds for every user token. The shared-secret
  exception is five gRPC edges that a call with no user token must still cross. A host that serves
  one registers `AddServiceTokenAuthentication`, a second JwtBearer scheme that validates HS256
  against the shared `Grpc:ServiceToken:SigningKey`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`) and is never the default scheme (a startup guard fails the host otherwise), and
  maps the edge under one of two policies. `InternalCaller` accepts an authenticated caller under
  either scheme: a forwarded user JWT, or a service token. `ServiceCaller` accepts the
  service scheme alone and requires the `svc` claim. The scheme refuses a service token
  without a non-empty `svc` claim; it does not check which service the claim names.
  The edges are Store's Sales -> Identity Customers under `InternalCaller`
  (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), and in ADC
  Engagement -> Identity VerifiedUserLookup under `InternalCaller`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), Notification ->
  Identity Attendees under `InternalCaller` (same host, mapping), Engagement ->
  Notification LiveChannelPush under `ServiceCaller`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`) and Identity ->
  Engagement TicketInvitation under `ServiceCaller`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`). Four hosts mint
  a service token (Store Sales, ADC Engagement, ADC Identity, ADC Notification), each attaching it
  only on the opted-in clients and only when there is no user token to forward. ADC's AppHost hands
  the three ADC services that take part (Identity, Engagement, Notification) one generated key
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), and production supplies it as the
  `Grpc__ServiceToken__SigningKey` environment variable (`MMCA.ADC/infra/main.bicep`), bound to the container-app secret `grpc-service-token-signing-key`, which references the Key Vault secret `Grpc--ServiceToken--SigningKey`
  (`MMCA.ADC/infra/main.bicep`).
  Three more gRPC services are mapped `AllowAnonymous`, so a call reaches them without a valid user
  token and without a service token. Store Catalog's `ProductVariantsGrpcService`
  (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`) answers Sales' variant lookups:
  ids, product name and SKU for every live variant, whether or not its product is on sale, and prices
  with the promotion label only for products on sale
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Products/ProductVariantService.cs`).
  ADC Engagement's `BookmarkCountsGrpcService`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`) returns aggregate counts to a
  public Conference endpoint whose visitors may have no token. ADC Conference's
  `EventLiveValidationGrpcService`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceGrpcEndpoints.cs`) returns
  conference state, nothing per user, and its current-room lookup also checks the room check-in code
  that the caller sends. One of its callers has no user token to forward: Engagement's
  `AttendeeCheckedInPointsHandler` asks which sessions overlap while it handles a broker message,
  outside any HTTP request
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/IntegrationEventHandlers/AttendeeCheckedInPointsHandler.cs`).
  For all three services the boundary is the internal-only container-app ingress
  (`external: false`, `MMCA.Store/infra/main.bicep`; `MMCA.ADC/infra/main.bicep`).
- **Disabled-module contracts are the host's to register** (amended 2026-12-05): a module switched
  off in a multi-module host registers nothing
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`; `IModule.RegisterDisabledStubs`
  and the `Disabled*` stubs are removed, ADR-059). A contract of that module that an enabled module
  still resolves is satisfied by the typed gRPC client the host registers, as in an extracted service
  host, where peer modules are never discovered.

## Rationale
- **No business-logic rewrite**: the gRPC adapter implements the interface modules already depend
  on; swapping in-process for cross-process is a registration change.
- **Transport stays at the edge**: `MicroserviceExtractionTests` forbid `MassTransit`/gRPC types in
  Application/Domain/Shared, so the choice is reversible and the core stays clean.
- **Strong contracts**: the `.proto` definitions plus the in-process interface the adapter
  implements are the wire surface. A `[ServiceContract]` attribute (MMCA.Common.Shared) is
  provided to mark contract types explicitly; it takes no argument and carries no version
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ServiceContractAttribute.cs`). A
  fitness rule stands behind it:
  `ServiceContractPurityTestsBase.ServiceContracts_ShouldNotDependOn_ServiceInternals`
  (MMCA.Common.Testing.Architecture, rule body
  `ArchitectureRules.ServiceContractsDoNotDependOnServiceInternals`) scans every assembly the repo's
  architecture map registers and fails any marked type that depends on the producing service's
  Domain, Application or Infrastructure. All four repos subclass it. A second rule,
  `ContractImplementationTestsBase.ServiceContractImplementations_ShouldNotBe_Public`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/ContractImplementationTestsBase.cs`, rule body `ArchitectureRules.ServiceContractImplementationsAreNotPublic` at
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Contracts.cs`),
  fails any public concrete class implementing a marked interface, with an
  `AllowedPublicImplementations` escape hatch (`ContractImplementationTestsBase.cs`); all four repos
  subclass it too. A third rule makes the marker mandatory:
  `ServiceContractPurityTestsBase.ServedInterfaces_ShouldCarry_ServiceContract` (rule body
  `ArchitectureRules.ServedInterfacesCarryServiceContract`, `ArchitectureRules.Contracts.cs`) fails
  an interface declared in a module's Shared assembly that a class in a `Layer.Contracts` assembly
  implements without the marker. It also fails when a module Shared interface carries the marker and
  the map registers no Contracts assembly, because the rule would then check nothing. The first two
  rules are **triggered in ADC and Store**, whose architecture maps register the
  module Shared assemblies (`AdcArchitectureMap.cs`; `StoreArchitectureMap.cs`). ADC marks ten interfaces
  (`ISessionBookmarkValidationService.cs`, `IEventLiveValidationService.cs`, `IBookmarkCountService.cs`, `IUserEngagementExportService.cs`, `IAttendeeQueryService.cs`, `IUserNotificationExportService.cs`, `IUserConferenceExportService.cs`, `IPendingTicketInvitationService.cs`, `IVerifiedUserLookupService.cs`, `IVerifiedParticipantService.cs`) and Store five (`IProductVariantService.cs`, `IUserCatalogExportService.cs`, `IUserSalesExportService.cs`, `ICustomerService.cs`, `ICustomerOpenOrderService.cs`).
  MMCA.Common and Helpdesk ship no marked type
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ServiceContractAttribute.cs`), so
  there the inherited runs stay a ratchet that passes without asserting anything. MMCA.Common proves
  that both rules bite by running them against marked test fixtures
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/ServiceContractFixtures/ServiceContractFixtures.cs`).

## Trade-offs
- **Bidirectional pairs need care.** Conference ↔ Engagement is a mutual gRPC pair; the AppHost
  deliberately omits a reciprocal `WaitFor` to avoid a startup deadlock: transient "peer not ready"
  errors self-heal via the resilience pipeline.
- **h2c assumptions.** Target services must serve HTTP/2 on cleartext; the Notification service runs
  `Http1AndHttp2` on its default endpoint for its SignalR WebSocket upgrade, unlike the `Http2`-only
  REST services, and carries a second, `Http2`-only `grpc` endpoint for its gRPC ingress (ADR-012)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`; `appsettings.json`). Store's Sales service runs the same mixed profile: its default endpoints stay `Http1AndHttp2`
  because REST and the Stripe webhook arrive over HTTP/1.1, and a dedicated `Http2`-only `grpc`
  endpoint serves `IUserSalesExportService` and `ICustomerOpenOrderService`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`; `appsettings.json`).
- **A synchronous answer can block the caller.** Store Identity asks Sales whether a customer has an
  open order before it deletes the account. `DeleteUserHandler` fails closed: when Sales gives no
  answer, nothing is deleted and the user can try again later
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`).
- **Operational surface.** gRPC adds proto tooling, service discovery, and resilience tuning to the
  deployment.

## Revision (2026-10-06)
- The `[ServiceContract]` purity rule is no longer an untriggered ratchet: ADC marks six interfaces
  and Store four (including `ICustomerService`), so the rule asserts in both; Common and Helpdesk still
  mark nothing.
- Added the second fitness rule the ADR omitted, `ServiceContractImplementationsAreNotPublic` via
  `ContractImplementationTestsBase`, subclassed in all four repos.
- Federated auth: gateway-routed JWKS discovery is the AppHost wiring only; production bicep points
  the authority directly at Identity's internal cleartext URL.
- A multi-module host with a module switched off must register a gRPC client for every contract of
  that module its enabled modules resolve; nothing registers a fallback, so a missing client fails at
  dependency resolution (amended 2026-12-05).
- h2c: Store Sales joins ADC Notification on the ADR-012 mixed profile (default `Http1AndHttp2` plus
  an `Http2`-only `grpc` endpoint).
- Anchors re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the JWKS wiring and the `[ServiceContract]` adoption are
unchanged: ADC production bicep still sets the authority to Identity's internal cleartext URL with
`RequireHttpsMetadata=false`, and MMCA.Common and Helpdesk still mark no type.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the h2c profiles and the production JWKS wiring
are unchanged: both bicep files still set the authority to `http://${identityApp.name}` with
`RequireHttpsMetadata=false`, and MMCA.Common and Helpdesk still mark no type. The
`[ServiceContract]` adoption count and the auth description moved.

1. ADC marks seven `[ServiceContract]` interfaces, not six: the seventh is
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/IUserConferenceExportService.cs`,
   parameterless like the rest. Store's four are unchanged.
2. Federated auth now carries one shared-secret exception, recorded in the Decision: Store Identity
   registers `AddServiceTokenAuthentication`
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), an HS256 scheme over
   the shared `Grpc:ServiceToken:SigningKey`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`),
   and maps the Customers gRPC service under the `InternalCaller` policy, which accepts a user JWT
   or a service token carrying a `svc` claim, minted today only by Sales
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`). User tokens stay RS256
   over JWKS.
3. The typed-client bullet now records the per-client `WithServiceToken()` opt-in: Store's Customers
   client (`MMCA.Store/Source/Services/MMCA.Store.Identity.Contracts/DependencyInjection.cs`)
   with `AddServiceTokenClient` in Sales
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). ADC uses neither.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the ACL convention, the service-token edge, the production
JWKS wiring, the h2c profiles and the `[ServiceContract]` adoption (ADC seven, Store four) are unchanged: both
bicep files still set the authority to `http://${identityApp.name}` with `RequireHttpsMetadata=false`, and the
Engagement host still names only its own module assembly, so no `Disabled*` stub is registered.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision and the production JWKS wiring are unchanged: both bicep
files still set the authority to `http://${identityApp.name}` with `RequireHttpsMetadata=false`, and
`AddTypedGrpcClient` still adds only `JwtForwardingClientInterceptor`, so a service token goes out only
through `WithServiceToken()`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the ACL convention, the production JWKS wiring
(both bicep files still set the authority to `http://${identityApp.name}` with
`RequireHttpsMetadata=false`), the h2c profiles and Store's Customers edge are unchanged. The
service-token adoption, the policy set and the ADC `[ServiceContract]` count moved.

1. ADC adopts the service token on three clients, so "ADC uses neither" no longer holds:
   VerifiedUserLookup
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`) and
   LiveChannelPush
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`), both
   registered by Engagement (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `AddServiceTokenClient`), and TicketInvitation
   (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Contracts/DependencyInjection.cs`), registered
   by Identity (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `AddServiceTokenClient`). Minting hosts are now Store Sales, ADC Engagement and ADC
   Identity.
2. Federated auth carries four service-token edges, not one: Store Sales -> Identity Customers
   (`InternalCaller`), and ADC Engagement -> Identity VerifiedUserLookup (`InternalCaller`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), Engagement -> Notification
   LiveChannelPush (`ServiceCaller`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`) and Identity ->
   Engagement TicketInvitation (`ServiceCaller`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`). The Decision now records
   the second policy, `ServiceCaller`, which accepts the service scheme alone and requires the `svc`
   claim
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenServiceCollectionExtensions.cs`),
   and the startup guard that keeps the service scheme off the default. The ADC AppHost
   key (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and the production secret
   (`MMCA.ADC/infra/main.bicep`) are recorded beside them.
3. ADC marks nine `[ServiceContract]` interfaces, not seven, all parameterless: the additions are
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Tickets/Invitations/IPendingTicketInvitationService.cs`
   and `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IVerifiedUserLookupService.cs`.
   Store's four are unchanged, and MMCA.Common and Helpdesk still mark no type.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-05)
MMCA.Common removes `IModule.RegisterDisabledStubs` (ADR-059, owner decision Q1 A): a disabled module
registers nothing (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`). The two
disabled-stub bullets are rewritten in place: a host that switches a module off registers a gRPC
client for the contracts its enabled modules resolve, exactly as an extracted host does. The
`RegisterDisabledStubs` anchor in the dated Revisions is historical.

## Revision (2026-12-06)
Re-verified against current source. The decision, the ACL convention, the production JWKS wiring
(both bicep files still set the authority to `http://${identityApp.name}` with
`RequireHttpsMetadata=false`), the h2c profiles and the two service-token policies are unchanged.
The service-token adoption, the ADC `[ServiceContract]` count and the forwarded-JWT algorithm
wording moved.

1. A fifth client opts into `WithServiceToken()`: ADC's Attendees client
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Contracts/DependencyInjection.cs`), registered
   by Notification (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), which
   now calls `AddServiceTokenClient`. Minting hosts are Store Sales, ADC Engagement, ADC
   Identity and ADC Notification.
2. Federated auth carries five service-token edges, not four: the addition is Notification ->
   Identity Attendees under `InternalCaller`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The AppHost key still goes
   to the three ADC services (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`).
3. ADC marks ten `[ServiceContract]` interfaces, not nine, all parameterless: the addition is
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Participants/IVerifiedParticipantService.cs`.
   Store's four are unchanged, and MMCA.Common and Helpdesk still mark no type.
4. `AddForwardedJwtBearer` pins `JwtAlgorithms.Asymmetric`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
   which is RS256, PS256 and ES384 (`MMCA.Common/Source/Build/Auth/JwtAlgorithms.cs`), so the
   Decision no longer says it pins RS256 alone.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the ACL convention, the production JWKS wiring (the ADC
bicep still sets the authority to `http://${identityApp.name}` with `RequireHttpsMetadata=false` on
Conference, Engagement and Notification), the five service-token edges and the production signing-key chain
(Key Vault secret -> container-app secret -> environment variable on Identity, Engagement and Notification)
are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the ACL convention, the production JWKS wiring
(both bicep files still set the authority to `http://${identityApp.name}` with
`RequireHttpsMetadata=false`), the five service-token edges, the production signing-key chain, the
h2c profiles and the `[ServiceContract]` adoption (ADC ten, Store four) are unchanged. The
description of the attribute, of Common's own use of the two contract rules and of the typed-client
registration moved.

1. `[ServiceContract]` marks a contract type and does not version it: the attribute has only a
   parameterless constructor and no version property
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/ServiceContractAttribute.cs`), so
   the Rationale no longer shows a version argument.
2. MMCA.Common and Helpdesk still ship no marked type, but Common's architecture tests mark two
   fixture interfaces
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/ServiceContractFixtures/ServiceContractFixtures.cs`) and assert that each rule flags a violation
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/ServiceContractPurityTests.cs`, `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Contracts/ContractImplementationTests.cs`).
3. `AddTypedGrpcClient` adds two things the Decision omitted: `GrpcDefaultDeadlineInterceptor`
   beside `JwtForwardingClientInterceptor`
   (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs`) and
   send and receive message-size limits. A service token still goes out only through
   `WithServiceToken()`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-22)
Until MMCA.Common v1.350.0 the two contract rules looked only at interfaces that already carried
`[ServiceContract]`, so forgetting the marker switched both off for that interface with no failure.
The marker is now mandatory on what an adapter serves, and a fitness rule finds the interfaces by
what implements them (a class in a `Layer.Contracts` assembly) rather than by the marker itself. ADC
and Store register every `*.Contracts` assembly in their architecture maps for it. An interface no
adapter implements needs no marker, and Common and Helpdesk, which ship no Contracts assembly and mark
no module interface, pass unchanged.

## Revision (2027-01-01)
Re-verified against current source. The decision, the five service-token edges with their policies, the
Store Sales mixed endpoint profile and ADC's ten `[ServiceContract]` interfaces are unchanged. Store's
count, the contracts on its Sales `grpc` endpoint, and the description of the anonymous gRPC services
and of the transport rule moved.

1. Store marks five `[ServiceContract]` interfaces, not four: the addition is
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Orders/Erasure/ICustomerOpenOrderService.cs`,
   served to peers by `CustomerOpenOrderServiceGrpcAdapter`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Contracts/CustomerOpenOrderServiceGrpcAdapter.cs`).
2. Store Sales maps `CustomerOpenOrderGrpcService` with `RequireAuthorization` beside the export
   service (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`). Identity registers
   `AddSalesOpenOrderClient` (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`),
   which resolves the named endpoint `_grpc.sales` by default
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Contracts/DependencyInjection.cs`). The Trade-offs
   record that account deletion fails closed on this call.
3. The Decision records the three gRPC services mapped `AllowAnonymous`, which it omitted:
   `ProductVariantsGrpcService` in Store Catalog, `BookmarkCountsGrpcService` in ADC Engagement and
   `EventLiveValidationGrpcService` in ADC Conference.
4. The transport rule `ArchitectureRules.TransportDoesNotLeakIntoCoreLayers`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`)
   scans Domain, Application and Shared only, so the Decision no longer says that it covers every
   layer outside the adapter's.
