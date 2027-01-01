# ADR-058: Runtime Conformance Suites Shipped as a Package

## Status
Accepted (2026-07-28; revised 2026-08-14, 2026-08-18, 2026-08-23, and 2026-09-03).
Revised 2026-09-22 (the layer rules also ship as compile-time MSBuild targets inside MMCA.Common.Shared; see the Revision below).
Revised 2026-09-25 (the live-document OpenAPI guard is reconciled with the committed OpenAPI documents both consumers now gate at build time, and the MMCA.Common.Testing.UI page-test bases for the confirm-email and role-admin pages are recorded; see the Revision (2026-09-25) below).
Revised 2026-09-10 (the security-headers suite reaches both UI web hosts) and 2026-10-01 (the switchable gateway probe gate and the two full-coverage suites are stated consistently); see those Revisions below.
Revised 2026-10-06: the consumers' lockstep `MMCA.Common.Shared` pin is now 1.232.0 and this Status block lists every Revision section; see the Revision (2026-10-06) below.
Revised 2026-10-07: the consumers' lockstep `MMCA.Common.Shared` pin is now 1.233.0; see the Revision (2026-10-07) below.
Revised 2026-10-21: the OpenAPI base gains an opt-in committed-baseline breaking-change diff that all seven OpenAPI subclasses adopt, the decorator pipeline is now sealed against late registration through the framework helpers, and the lockstep pin is 1.250.0; see the Revision (2026-10-21) below.
Revised 2026-10-26: the lockstep `MMCA.Common.Shared` pin is now 1.261.0 after the v1.261.0 consumer sweep; see the Revision (2026-10-26) below.
Revised 2026-10-28: the lockstep `MMCA.Common.Shared` pin is now 1.265.1, and the inventory of MMCA.Common's own conformance self-tests names the tenancy-base and breaking-change-detector tests; see the Revision (2026-10-28) below.
Amended 2026-11-12: the test tier gains `ServiceHostTestFactory` and `ReplaceWithFake`, and the structural package gains the cache-invalidation and process-timeout convention bases; see the Revision (2026-11-12) below.
Revised 2026-11-23: four consumer-host bases outside the seven (`AuthPreferencesTestsBase`, `FallbackAuthorizationTestsBase`, `UiHostHardeningTestsBase`, `AppHostBicepParityTestsBase`) are recorded with their ADC and Store subclasses, Store Catalog's own 412 test and Helpdesk's webhook-delivery registration are added, and the lockstep pin is 1.315.0; see the Revision (2026-11-23) below.
Revised 2026-12-05: MMCA.Helpdesk's UI host gains a booted-host test project that subclasses `SecurityHeadersTestsBase` and `UiHostHardeningTestsBase<Program, BoundedCircuitHandler>`, and the three consumer-host bases it does not adopt are recorded as not applicable in its architecture suite; the adoption inventory is corrected in place.
Revised 2026-12-06: graceful shutdown now also covers both consumer UI web hosts through an overridable default factory, the decorator base gains a `UsesQueryCaching` switch that Helpdesk and a second MMCA.Common subclass set, ADC and Store add the composed-pipeline fact and three hosts add a 409 problem-details test, Helpdesk subclasses the tenancy fitness base, `ServiceHostTestFactory` exposes the OpenAPI document, and the lockstep pin is 1.338.0; see the Revision (2026-12-06) below.
Revised 2026-12-08: MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.341.0; see the Revision (2026-12-08) below.
Revised 2026-12-18: MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.346.0, the graceful-shutdown inventory names the MMCA.Common UI gallery host as a fifth subclass, and the Trade-offs bullet on coarse assertions names the removed path, operation and response status code the baseline diff also reports; see the Revision (2026-12-18) below.
Revised 2026-12-26: `GracefulShutdownTestsBase` also fails when a hosted service ignores the stop signal, and an opt-out from the consumer layer guard needs an entry with its reason; see the Revision (2026-12-26) below.
Revised 2026-12-28 (MMCA.Common v1.359.0): the SQL Server fixture points the databases of the tenants at its own; see the Revision (2026-12-28) below.
Revised 2027-01-01: MMCA.Helpdesk now has seven test projects, including an integration tier that boots its API on SQL Server in an advisory CI job, and its reasons for not adopting the remaining bases are corrected; the decorator bullet names the framework's own `TryDecorateWith` and every registration helper that checks the seal (`AddApplication` does not), the graceful-shutdown bullet states the drain assertion, and the gateway readiness gate is stated as it is asserted; see the Revision (2027-01-01) below.

## Context
ADR-015 turned the architecture invariants into build-gating tests, and drew its own boundary
explicitly: the fitness suite asserts "**structure / registration**, not runtime behavior"
(`015-architecture-fitness-functions.md`). NetArchTest can prove a controller lives in the right
assembly and that an outbound client *wires* resilience. It cannot prove that a booted host answers a
bad page number with an RFC 9457 problem document, emits HSTS on a liveness probe, drains within a
bounded stop, serves the OpenAPI document it claims to serve, answers two API versions, or nests the
ADR-014 decorators in the documented order. Those are runtime contracts of the framework, and every
one of them is only true if the consuming host wired it correctly: the framework ships the middleware,
the controller base, and the decorator registrations, but the host composes them.

The gap is visible in the ADR set. ADR-046 names exactly one of these checks (a "shared
fitness contract" for versioning, one Decision bullet at `046-http-api-versioning.md`), and ADR-013 defines the RFC 9457
edge contract that another one guards, but neither decides the layer itself. The runtime-conformance
tier has been referenced repeatedly and never recorded on its own.

## Decision
Ship the runtime conformance suites in the **`MMCA.Common.Testing`** package as abstract behavioral
bases that each consuming host subclasses, and run every one of them against a host that was actually
booted.

- **Seven contract bases, one per runtime contract**, all sitting under
  `Source/Hosting/MMCA.Common.Testing/Conformance/` in namespace `MMCA.Common.Testing.Conformance`, so
  every bare `TestsBase.cs` name below resolves inside that folder; the fixtures they boot through sit
  beside it in `Fixtures/`. `ProblemDetailsContractTestsBase<TFixture>`
  (`Source/Hosting/MMCA.Common.Testing/Conformance/ProblemDetailsContractTestsBase.cs`) asserts the two
  error-shaping paths, ASP.NET Core model validation (400, `application/problem+json` with
  `type`/`traceId`/`errors`, `ProblemDetailsContractTestsBase.cs`) and the framework's
  `HandleFailure` Result mapping (404, `ProblemDetailsContractTestsBase.cs`), against the shared
  shape check `AssertProblemDetailsShapeAsync` (`ProblemDetailsContractTestsBase.cs`).
  `OpenApiContractTestsBase<TFixture>` (`OpenApiContractTestsBase.cs`) asserts the live
  `/openapi/v1.json` document is OpenAPI 3.x and still describes the pinned public resources
  (`OpenApiContractTestsBase.cs`).
  `ServiceInfoVersioningContractTestsBase<TFixture>` (`ServiceInfoVersioningContractTestsBase.cs`)
  drives `/ServiceInfo` at `api-version: 1.0` and `2.0` and checks the deprecated/supported reporting
  headers (`ServiceInfoVersioningContractTestsBase.cs`). `SecurityHeadersTestsBase`
  (`SecurityHeadersTestsBase.cs`) probes `/alive` and pins six response headers, including
  `Content-Security-Policy: frame-ancestors 'none'` and an HSTS `max-age`
  (`SecurityHeadersTestsBase.cs`). `GracefulShutdownTestsBase<TEntryPoint>`
  (`GracefulShutdownTestsBase.cs`) calls a real `IHost.StopAsync` under a bounded token and asserts
  that every hosted service drained before the limit and that `ApplicationStopping` and
  `ApplicationStopped` fired (`GracefulShutdownTestsBase.cs`). `MmcaGatewayHardeningTestsBase<TEntryPoint>` (`MmcaGatewayHardeningTestsBase.cs`) drives a
  booted gateway through eight edge gates: the per-client-IP rate limiter and its bypass list, the
  tighter named policy on the credential route, a correlation id generated when the caller supplies
  none and echoed when it does, one health check per downstream service that is reported on `/health`
  but kept out of readiness and liveness (tagged `optional`, never `live`), the active health-probe
  state of every cluster, and partitioning by the forwarded client IP rather than the proxy IP
  (`MmcaGatewayHardeningTestsBase.cs`).
  The probe gate is switchable: by default every cluster must carry an enabled active probe on the
  liveness path, and a host that overrides `ActiveHealthChecksExpected` to `false`
  (`MmcaGatewayHardeningTestsBase.cs`) gets the inverse assertion, that no cluster carries an
  enabled active probe (`MmcaGatewayHardeningTestsBase.cs`).
  `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>`
  (`DecoratorPipelineOrderTestsBase.cs`) asserts the ADR-014 nesting.
- **The host is really booted; nothing is inferred from registrations.** Three of the six booted-host
  suites (problem details, OpenAPI, versioning) reach the host through `IIntegrationTestFixture`
  (`Source/Hosting/MMCA.Common.Testing/Fixtures/IIntegrationTestFixture.cs`) and
  `IntegrationTestBase<TFixture>` (`Fixtures/IntegrationTestBase.cs`), whose `Client` comes from the
  fixture's `WebApplicationFactory`. The other three take a factory directly: security headers through
  its own abstract `CreateClient()` (`SecurityHeadersTestsBase.cs`), gateway hardening through a
  factory the subclass supplies (`MmcaGatewayHardeningTestsBase.cs`), and graceful shutdown
  through a virtual `CreateFactory()` that defaults to a Production-pinned factory over the entry
  point and that a subclass overrides only when its host needs its own factory
  (`GracefulShutdownTestsBase.cs`). Two boot paths ship. Service hosts use
  `SqlServerIntegrationTestFixtureBase<TEntryPoint>` (`Fixtures/SqlServerIntegrationTestFixtureBase.cs`):
  it creates a GUID-named throwaway SQL Server database, pushes `ASPNETCORE_ENVIRONMENT=Testing`, the
  connection string and the host's data-source overrides as process environment variables *before*
  the host is built (`SqlServerIntegrationTestFixtureBase.cs`), lets the host's own
  `DatabaseInitStrategy=Migrate` apply the schema when the first client forces the build
  (`SqlServerIntegrationTestFixtureBase.cs`), resets data between tests with Respawn
  (`SqlServerIntegrationTestFixtureBase.cs`), and drops the database on disposal
  (`DisposeAsync` at `SqlServerIntegrationTestFixtureBase.cs`, the drop). Database-free hosts use
  `ProductionHostApplicationFactory<TEntryPoint>` (`Fixtures/ProductionHostApplicationFactory.cs`),
  which pins `UseEnvironment("Production")` (`ProductionHostApplicationFactory.cs`) so the
  production-only branches (restrictive CORS, HSTS emission) are the ones under test, and captures the
  started `IHost` (`ProductionHostApplicationFactory.cs`) because `StopAsync` is not reachable
  through the `WebApplicationFactory` surface.
- **The consumer supplies its host and its host-specific facts, nothing else.** The abstract surface
  is deliberately small: two probe requests for problem details
  (`ProblemDetailsContractTestsBase.cs`), a route-count floor and a pinned resource list for
  OpenAPI (`OpenApiContractTestsBase.cs`), a client factory for security headers
  (`SecurityHeadersTestsBase.cs`), a service-collection configurator for the decorator pipeline
  (`DecoratorPipelineOrderTestsBase.cs`) plus the `UsesQueryCaching` switch that must match the
  host's caching opt-in (`DecoratorPipelineOrderTestsBase.cs`, default `false`), the booted factory
  plus the host's own route-table facts
  (the permit limit, a limited path, the downstream service names) for gateway hardening
  (`MmcaGatewayHardeningTestsBase.cs`), plus the optional
  `ActiveHealthChecksExpected` switch (`MmcaGatewayHardeningTestsBase.cs`), for versioning nothing
  beyond the fixture, and for graceful shutdown nothing beyond the entry point unless the host needs
  its own factory. The two Gateway shutdown subclasses are one-line declarations with no body
  (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GracefulShutdownTests.cs`, `MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GracefulShutdownTests.cs`), and so is the ADC
  versioning subclass (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ApiVersioningTests.cs`);
  the two UI web host shutdown subclasses carry one override, `CreateFactory()`, returning their
  Production-pinned UI host factory
  (`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs`).
- **The decorator suite is the one non-HTTP conformance check, and it inspects the object graph, not
  the registration list.** It builds a `ServiceCollection`, runs the repo's own real registration
  sequence through the subclass, resolves the closed handler interface from the built provider, then
  walks outermost to innermost by reading each decorator's private inner-handler field
  (`DecoratorPipelineOrderTestsBase.cs`) and compares the names against the ADR-014 order
  (`DecoratorPipelineOrderTestsBase.cs`), in which the caching pair is expected only when
  `UsesQueryCaching` is true. That is what makes it a runtime check: each
  call to the framework's own `TryDecorateWith`
  (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`) wraps the
  registration as it stands, so the last decorator applied is the outermost, and a regression in the
  decorator registration order changes the constructed pipeline while every registration still exists. A
  module scan that runs after the decorators no longer does so silently: `AddApplicationDecorators()`
  seals the collection, and a framework registration helper that checks the seal throws when called after it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`: the seal marker, `IsPipelineSealed`, `SealPipeline`, `ThrowIfPipelineSealed`; the seal
  call). The helpers that check it are `AddApplicationDecorators`, `AddQueryCaching` and
  `AddMmcaApplicationPipeline`,
  `ScanModuleApplicationServices` at `DependencyInjection.ModuleScanning.cs`, `AddEntityCrud`,
  `AddEntityRestore`, `AddEntityUpdateVerb` and `AddEntityUpdate` at `DependencyInjection.Crud.cs`, and
  `AddNotificationApplicationServices` at `Notifications/DependencyInjection.cs`.
  `AddApplication()` does not check it, although it registers one command handler of its own (the
  push-installation cleanup), so it has to run before the decorators, as `AddMmcaApplicationPipeline`
  does. Like that call, a raw handler registration made outside those helpers is not checked at registration; the
  `VerifyDecoratorPipeline()` fitness check (`DependencyInjection.cs`) reports it instead. All
  three consumer subclasses compose the sequence through the sealing `AddMmcaApplicationPipeline(...)`
  (`DependencyInjection.cs`).
- **The live document is the oracle; a committed baseline is an opt-in breaking-change diff.** By
  default the OpenAPI guard reads no checked-in file (`OpenApiContractTestsBase.cs`), so a new
  controller can never leave a stale snapshot behind, and those assertions are deliberately coarse:
  a path-count floor plus presence (not exact casing) of the pinned resources
  (`OpenApiContractTestsBase.cs`). A subclass that overrides `BaselineDocumentPath`
  (`OpenApiContractTestsBase.cs`, default `null`) also runs
  `OpenApiDocument_HasNoBreakingChangesAgainstTheBaseline` (`OpenApiContractTestsBase.cs`),
  which diffs the live document against that committed baseline with `OpenApiBreakingChangeDetector`
  (`OpenApiContractTestsBase.cs`, `OpenApiBreakingChangeDetector.cs`) and fails only on a
  breaking change. Refreshing it is deliberate: setting `MMCA_UPDATE_OPENAPI_BASELINE=1`
  (`OpenApiContractTestsBase.cs`) rewrites the file and fails the run, so a
  regenerating run never passes. All seven OpenAPI subclasses opt in to an
  `openapi-baseline.json` beside the test file
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/OpenApiContractTests.cs`).
  The committed `openapi/<host>.json` documents that MMCA.ADC and MMCA.Store diff in CI (ADR-046) are a
  separate, build-time check owned by each consumer, not an input to this suite.
- **Hosts extend the base where they have more to prove.** ADC Conference and Store Catalog each add
  a 412 stale-precondition test on top of the inherited 400/404 facts, reusing the inherited shape
  assertion: ADC drives two editors through the same `If-Match` tag
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ProblemDetailsContractTests.cs`), and Store does the same over a category rename
  (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs`). Three more hosts add a 409 conflict test, `Conflict_409_HasProblemDetailsShape`, over the
  same shape assertion: ADC Engagement
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs`),
  ADC Identity
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`)
  and Store Identity
  (`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`).

Adoption today is real but **partial, and uneven per suite**. The OpenAPI and problem-details guards are
the two with full coverage of the extracted REST hosts. OpenAPI covers all four ADC services
(`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.ADC.Engagement.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.ADC.Identity.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.ADC.Notification.IntegrationTests/Contract/OpenApiContractTests.cs`) and all three Store
services (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.Store.Identity.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.Store.Sales.IntegrationTests/Contract/OpenApiContractTests.cs`). The problem-details guard
covers all three Store services
(`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs`, `MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`, `MMCA.Store.Sales.IntegrationTests/Contract/ProblemDetailsContractTests.cs`) and, since
2026-08-13, all four
ADC services (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ProblemDetailsContractTests.cs`, `MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs`, `MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`, `MMCA.ADC.Notification.IntegrationTests/Contract/ProblemDetailsContractTests.cs`): **ADC
Notification gained the missing subclass**, merged to `main` on 2026-08-13, so every REST host in
both consumers is now guarded for this one contract. The versioning contract is subclassed once per
repo, on ADC Conference (`ApiVersioningTests.cs`) and Store Catalog
(`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ApiVersioningTests.cs`),
which is enough to keep the machinery exercised but leaves the other five REST hosts unguarded. The
security-headers suite is subclassed on **all five browser-facing hosts**: the two Gateway hosts
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/SecurityHeadersTests.cs`, `MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/SecurityHeadersTests.cs`), the two consumer UI web
hosts (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/SecurityHeadersTests.cs`, `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SecurityHeadersTests.cs`) and the Helpdesk UI host
(`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/SecurityHeadersTests.cs`), each over a Production-pinned factory:
`StorefrontHostApplicationFactory`,
`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/ConferenceUiHostApplicationFactory.cs` and
`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/HelpdeskUiHostApplicationFactory.cs`. Graceful
shutdown is subclassed on five hosts: the two Gateways and the two consumer UI web hosts (the four
`GracefulShutdownTests` above), and MMCA.Common's own UI gallery host
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/Lifetime/GalleryGracefulShutdownTests.cs`);
no REST service host asserts it, and MMCA.Helpdesk records it as not
adopted because it boots the API, which initializes its database first
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`). The
gateway-hardening suite is
subclassed on both Gateway hosts and nowhere else, which is its whole addressable surface: it asserts
the shared gateway kit's edge behavior, and only a gateway adopts that kit
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs`). Each subclass states
its own route-table facts, turns the active-probe expectation off
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs`), so on both gateways
the probe gate asserts that no cluster carries an enabled active probe, and supplies a
Production-pinned factory with a recording forwarder standing in for `IHttpForwarder`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs`). The decorator suite is
subclassed once per consumer repo and is, with the security-headers suite, one of the two of the seven
that all three of them run: ADC and Store both
against the Identity module's `ChangePreferencesCommand` / `GetUserPreferencesQuery` pair
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`),
each adding `ComposedPipeline_LeavesNoHandlerUndecorated` on top of the inherited facts (ADC, Store), and MMCA.Helpdesk against a real Tickets pair, described below.
MMCA.Common ships no host, but it runs two of the seven as collected subclasses. Graceful shutdown
runs over its UI gallery, a test host booted Production-pinned through the base's default factory
(`GalleryGracefulShutdownTests` above), in the UI E2E job of its own CI
(`MMCA.Common/.github/workflows/ci.yml`). The decorator suite runs twice: a synthetic `PingCommand`/`PingQuery` pair driven through the framework's
own registration sequence, once without and once with the caching opt-in
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`, `DecoratorPipelineOrderWithQueryCachingTests`). The same
folder holds two more collected subclasses, both of bases outside the seven: the ADR-079 edge-pipeline
check (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MiddlewarePipelineOrderTests.cs`) and
the tenancy fitness check (`TenantResolutionConformanceTests.cs`). For the seven themselves, its
other conformance tests are self-tests of the bases, not adoption: the OpenAPI baseline gate runs
through a private stub-fixture subclass
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiContractTestsBaseBaselineTests.cs`),
the graceful-shutdown base is run through a private `Gate` subclass over a host that drains and one whose
service ignores the stop signal
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/GracefulShutdownTestsBaseTests.cs`),
and the gateway-hardening base is checked for shape over an abstract sample
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MmcaGatewayHardeningTestsBaseTests.cs`).
The folder's remaining files are self-tests of the pieces outside the seven: the tenancy fitness base
is exercised through its one private `Probe` subclass, instantiated with different settings
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/TenantResolutionTestsBaseTests.cs`),
and the breaking-change detector behind the OpenAPI baseline gate has its own unit tests
(`OpenApiBreakingChangeDetectorTests.cs`, `OpenApiBreakingChangeDetectorParameterTests.cs`, `OpenApiBreakingChangeDetectorCompositionTests.cs`, `OpenApiBreakingChangeDetectorSharedResponseTests.cs`).
The folder also holds the self-tests of the four consumer-host bases recorded below:
`ConsumerHostConformanceBasesShapeTests.cs`, `UiHost/FallbackAuthorizationTestsBaseTests.cs`, and under `ServiceDiscovery/` the parity-base tests
(`AppHostBicepParityTestsBaseTests.cs`, with private `Probe` and `LocatorProbe` subclasses), the edge-parser tests (`AppHostBicepEdgeParserTests.cs`) and their shared
samples (`ServiceDiscoverySamples.cs`).

**Four consumer-host bases ship beside the seven and are not counted among them.** They sit in
sub-folders of the same `Conformance` folder, in namespaces
`MMCA.Common.Testing.Conformance.{Identity,UiHost,ServiceDiscovery}`:
`AuthPreferencesTestsBase<TFixture>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/Identity/AuthPreferencesTestsBase.cs`),
a booted-host contract for the Identity preferences endpoints that derives `IntegrationTestBase`;
`FallbackAuthorizationTestsBase<TEntryPoint>` (`UiHost/FallbackAuthorizationTestsBase.cs`) and
`UiHostHardeningTestsBase<TEntryPoint, TCircuitCeiling>` (`UiHost/UiHostHardeningTestsBase.cs`)
over a UI web host factory; and `AppHostBicepParityTestsBase`
(`ServiceDiscovery/AppHostBicepParityTestsBase.cs`), which reads the AppHost and Bicep files as
text through the internal `AppHostBicepEdgeParser` (`ServiceDiscovery/AppHostBicepEdgeParser.cs`)
and never boots the AppHost (`AppHostBicepParityTestsBase.cs`). ADC and Store subclass all four:
`AuthPreferencesTests`
(`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Attendee/AuthPreferencesTests.cs`, `MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Auth/AuthPreferencesTests.cs`),
`FallbackAuthorizationTests`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/FallbackAuthorizationTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/FallbackAuthorizationTests.cs`),
`UiHostHardeningTests` over `BoundedCircuitHandler`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiHostHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/UiHostHardeningTests.cs`) and
`AppHostBicepParityTests`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/AppHostBicepParityTests.cs`). MMCA.Helpdesk
subclasses one of them, `UiHostHardeningTestsBase<Program, BoundedCircuitHandler>` over its UI host
(`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/UiHostHardeningTests.cs`), and records the other three as not applicable in its
architecture suite's not-adopted block: `AuthPreferencesTestsBase` needs the per-user preference
endpoints, which its Identity module does not have (its `AuthController` covers accounts and sessions);
the parity base needs a Gateway and `infra/` Bicep the monolith does not ship; and
`FallbackAuthorizationTestsBase` pins a fallback authorization policy, which its UI host does not
register although it does register session-cookie authentication
(`AddSignIn` in `MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Hosting/SignInHosting.cs`)
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).

**MMCA.Helpdesk adopts two of them, the decorator suite and the security-headers suite**, having
adopted none of them when this record was written. The security-headers subclass sits with the UI
host's booted-host tier, described at the end of this paragraph. Its architecture-test project now references `MMCA.Common.Testing` alongside the
structural package
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MMCA.Helpdesk.Architecture.Tests.csproj`)
and subclasses `DecoratorPipelineOrderTestsBase` against a real Tickets pair: the framework's generic
`UpdateEntityCommand<Ticket, TicketUpdateRequest, TicketIdentifierType>`, closed over the Ticket
aggregate by the seed's own `AddEntityCrud` wiring, and the module's hand-written `GetTicketByIdQuery`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`). The seed opts in to query caching, so the subclass sets `UsesQueryCaching` to `true`, and its `ConfigureServices` calls `AddQueryCaching()` before running the seed's own
registration sequence through the composed `AddMmcaApplicationPipeline(...)`: `AddApplication()`, the
Tickets module registration and the host's webhook delivery registration, then
`AddApplicationDecorators()` last, with the collection sealed afterwards. Like the ADC and Store
subclasses it adds one fact of its own on top of the two inherited ones,
`ComposedPipeline_LeavesNoHandlerUndecorated`. Three files in that
project import the `MMCA.Common.Testing.Conformance` namespace, and only one of them belongs to this
record: that decorator subclass. The second, `MiddlewarePipelineOrderTests.cs`, is a
one-line subclass of `MiddlewarePipelineOrderTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MiddlewarePipelineOrderTests.cs`)
guarding the ADR-079 shared HTTP edge-pipeline order, and the third subclasses the no-host tenancy
fitness base `TenantResolutionTestsBase`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs`); neither is one of the seven contract bases above.
The package reference the domain-test project
carries (`MMCA.Helpdesk/Tests/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain.Tests/MMCA.Helpdesk.Tickets.Domain.Tests.csproj`)
is still unused. The seed's test projects are the domain and application suites of its Tickets and
Identity modules, an integration tier described below, the architecture suite, which carries both tiers (the ADR-015 structural bases from the separate
`MMCA.Common.Testing.Architecture` package, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/GlobalUsings.cs`, and from
`MMCA.Common.Testing` the decorator suite plus the ADR-079 edge-pipeline and tenancy fitness bases), and
`MMCA.Helpdesk.UI.Web.Tests`, a booted-host tier over the Production-pinned UI host that subclasses
`SecurityHeadersTestsBase` and `UiHostHardeningTestsBase` (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/SecurityHeadersTests.cs`, `MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/UiHostHardeningTests.cs`). The other five booted-host bases (problem details, OpenAPI,
versioning, graceful shutdown, gateway hardening) have no Helpdesk subclass: the first four boot the
API, which needs a database the required test run does not have, and the monolith ships no Gateway, each
recorded in the not-adopted block (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).
The integration tier does have one: `HelpdeskIntegrationTestFixture`
(`MMCA.Helpdesk/Tests/Integration/MMCA.Helpdesk.Integration.Tests/Infrastructure/HelpdeskIntegrationTestFixture.cs`)
boots the API through `SqlServerIntegrationTestFixtureBase<Program>`. It sits in its own solution,
`MMCA.Helpdesk.Integration.slnx`, and runs in the advisory `integration-tests` CI job against a SQL Server
service container (`MMCA.Helpdesk/.github/workflows/ci.yml`), and no class in it subclasses a conformance
base.

## Rationale
- **Runtime conformance is the half ADR-015 excluded.** Structural rules answer "is the code shaped
  correctly"; these suites answer "does the composed host behave correctly". A host that registers
  everything the framework asks for can still drop a security header in a middleware reorder, wedge a
  rolling deploy with a hosted service that will not drain, or silently invert the decorator pipeline.
  None of that is reachable by reflection over assemblies.
- **The failure this catches does not announce itself in production.** A non-draining host looks
  healthy until a deploy waits out its termination grace period; a missing HSTS header looks healthy
  until an audit; a reordered decorator pipeline looks healthy until a validation runs inside a
  transaction that should never have opened.
- **Write the body once, subclass thin.** Same lever as ADR-015: the assertions live in the package,
  so a new invariant reaches every consumer that already subclassed the base. The gateway shutdown
  subclasses are single lines with no body, which is the intended cost of adoption.
- **Booting the host is what makes it honest.** Pinning `Production` exercises the branches a default
  `Development` boot skips, and a throwaway migrated database means the schema under test is the one
  the host's own init strategy produced, not a fixture's guess.
- **A live document beats a snapshot as this suite's oracle.** Asserting against the served OpenAPI
  document removes the class of failure where the guard passes because the snapshot was regenerated
  along with the regression. The opt-in baseline narrows that failure to a reviewed commit rather than
  removing it: the baseline is only the comparison point for a breaking-change diff of the live
  document, and a refresh run always fails (`OpenApiContractTestsBase.cs`), so a CI run can
  never regenerate it and pass. A PR that commits a regenerated `openapi-baseline.json` together with
  a breaking change does pass the gate on its next run; the baseline diff in that PR is what review
  has to catch. The consumers' committed documents (ADR-046) do not reopen that failure either:
  the build regenerates them and CI fails on any uncommitted difference, so a regenerated contract
  arrives as a reviewable diff in the PR that changed it rather than as a silent pass.

## Trade-offs
- **Opt-in per host, exactly like ADR-015.** The framework ships the suites; a host gets the gate only
  once someone writes the subclass. That is the same audit-the-inventory caveat, and the adoption
  inventory above is the current answer to it, not a claim of completeness.
- **Coverage is uneven by suite.** Graceful shutdown covers the two Gateways, the two consumer UI
  web hosts and the MMCA.Common UI gallery but no REST service host, versioning
  is one host per repo, and Helpdesk has the decorator and security-headers suites. Problem details and OpenAPI are the two
  suites subclassed on every REST host in both consumers (ADC Notification closed the last
  problem-details gap on 2026-08-13).
  Security headers is complete over the hosts it addresses rather than over all of them: both Gateway
  hosts and all three UI web hosts subclass it, which is every host that serves a browser, and the seven
  extracted REST services (four ADC, three Store) are reached through a gateway that stamps the headers for them.
  Gateway hardening is Gateway-only by construction rather than by omission: it asserts the shared
  gateway kit, so a service host has nothing for it to check. Every remaining hole is an unguarded host
  for that contract, not a decision that the contract does not apply.
- **Some of the suites need a real SQL Server.** The three fixture-driven suites (problem details,
  OpenAPI, versioning) live in the per-service integration tier and cannot run in a database-free test
  pass; the three factory-driven suites (security headers, graceful shutdown, gateway hardening, over
  Gateway and UI web hosts with no DbContext and no broker) and the decorator suite run in the fast
  tier. That splits the runtime gate across two CI
  jobs with different prerequisites.
- **The default assertions are coarse by construction.** `MinimumPathCount` is a floor,
  `CorePublicResources` checks presence rather than exact casing or schema
  (`OpenApiContractTestsBase.cs`), and the problem-details base checks shape (`status`,
  `title`, a diagnostic extension) rather than message content. On their own these catch wholesale
  regressions, not subtle ones. The opt-in baseline diff is what reaches the subtle OpenAPI changes (a
  newly required request property, a removed response property, a type change, a removed enum value, a removed parameter, a parameter newly required, a new required parameter, a changed parameter
  type, a removed request body, a new required request body, a removed request media type:
  `OpenApiBreakingChangeDetector.cs`). It also reports the wholesale ones: a removed
  path or operation and a removed response status code. All seven OpenAPI subclasses opt
  in; a host that does not override `BaselineDocumentPath` gets only the coarse checks, and the
  problem-details shape check has no such diff.
- **The decorator check reads private fields.** Unwrapping the chain depends on each decorator holding
  its inner handler in a field that implements the same closed interface
  (`DecoratorPipelineOrderTestsBase.cs`); a decorator that stored it differently would silently
  end the walk early rather than fail loudly.
- **A new contract base only reaches consumers at the next lockstep bump.** The suites ship inside the
  package set, so adding one is a framework release plus a consumer sweep (ADR-016), not a local edit
  in the repo that needs the guard.

## Revision (2026-09-10)

**The security-headers suite reaches both UI web hosts, so the adoption inventory above is no longer
Gateway-only for it.** ADC added `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests`, whose
`SecurityHeadersTests.cs` is the one-line subclass and whose
`ConferenceUiHostApplicationFactory.cs` derives the framework's
`ProductionHostApplicationFactory<Program>` so the host boots on the environment that emits HSTS. The
project is listed in `MMCA.ADC/MMCA.ADC.CI.slnf`, the no-database tier, matching where Store's
equivalent sits (`MMCA.Store/MMCA.Store.CI.slnf`): adoption here means running on every pull
request, not merely existing.

That project also carries two ADC-local hardening tests over the same factory, which are not
framework-suite subclasses and are counted as neither: `UiRateLimitingTests.cs` (burst shedding at
the configured window, exempt paths, per-IP partitioning, and the shipped values) and
`BoundedCircuitHandlerTests.cs` (the active-circuit ceiling, permit release, and the retention
limits). They belong to ADR-088's own-host hardening rather than to this record, and they are noted
here only so the inventory above is not read as the whole content of that test project.

## Revision (2026-09-22): the layer rules also ship as compile-time targets

The runtime suites above judge compiled assemblies, which places the first failure in the architecture
test tier. `MMCA.Common.Shared` now also packs `buildTransitive/MMCA.Common.Shared.targets`
(source `MMCA.Common/Source/Build/MMCA.Common.Shared.targets`, packed from
`MMCA.Common/Source/Core/MMCA.Common.Shared/MMCA.Common.Shared.csproj`), which NuGet imports into every
project that takes any MMCA.Common package, directly or through a project reference, with no opt-in.
It keys on the `{App}.{Module}.{Layer}` suffix (`.Shared`, `.Domain`, `.Application`,
`.Infrastructure`, `.API`, `.UI`) and judges only the references a project declares itself: a
forbidden `ProjectReference` fails with `MMCA0001` and a forbidden `PackageReference` with `MMCA0002`
at `ResolveProjectReferences`, before compilation, on the developer's machine.

The rule set is the reference-level mirror of `ArchitectureRules.Purity`, `.Transport` and `.Modules`
and deliberately never exceeds it. The reference inventory of MMCA.ADC, MMCA.Store and MMCA.Helpdesk
was checked against it before it shipped, and all three pass. A project opts out with
`<MmcaLayerEnforcement>false</MmcaLayerEnforcement>` and an entry with the reason in `AllowedLayerEnforcementOptOuts` (ADR-015); the opt-out is per
project on purpose, so a whole repository cannot switch the rule off silently. The `package-consumption`
job in `MMCA.Common/.github/workflows/ci.yml` builds one valid probe and two violating probes against
the packed feed and asserts both error codes fire, so a file silently missing from the package cannot
pass. Consumers receive the targets on the next lockstep version bump (ADR-016); nothing in a consumer
changes until then.

## Revision (2026-09-25): committed OpenAPI documents, and page-test bases in Testing.UI

**The live-document guard now sits beside a committed document in both consumers.** MMCA.ADC and
MMCA.Store each write `Source/Services/<host>/openapi/<host>.json` at build time, commit it, and fail
CI on an uncommitted difference (ADR-046, Revision 2026-09-25). This suite is unchanged:
`OpenApiContractTestsBase` still reads no committed file (`OpenApiContractTestsBase.cs`) and still
asserts the served document against a floor and a pinned resource list. The two checks
answer different questions: the runtime base asks whether a booted host serves a usable contract, and
the consumer's build-time gate asks whether the contract changed without review.

**Shared page-test bases for the framework's identity pages ship in `MMCA.Common.Testing.UI`.** They
are bUnit component bases, not runtime conformance suites, and are not counted among the seven above,
but they follow the same write-once, subclass-thin lever (ADR-015):
`ConfirmEmailPageTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/ConfirmEmailPageTestsBase.cs`) pins the
anonymous `/confirm-email` page (a complete link redeemed exactly once, an incomplete one landing on
manual entry, a refusal keeping the form, a resend reporting the same thing either way);
`RoleAdminListPageTestsBase<TPage>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/RoleAdminListPageTestsBase.cs`) and
`RoleAdminEditPageTestsBase<TPage>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/RoleAdminEditPageTestsBase.cs`) pin the
consumer's own half of the ADR-116 role roster and role editor pages. Both consumers run all three
through one-line sealed subclasses in their Identity UI test projects: MMCA.ADC
(`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/ConfirmEmailTests.cs`, `Pages/Roles/RoleListTests.cs`, `Pages/Roles/RoleEditTests.cs`) and MMCA.Store
(`MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/Pages/Users/ConfirmEmail/ConfirmEmailTests.cs`, `Pages/Roles/RoleListTests.cs`, `Pages/Roles/RoleEditTests.cs`). Base and test counts for the
package are owned by `MMCA.Common/FACTS.md`.

## Revision (2026-10-01)

No decision or rationale changed; the seven bases still ship in `MMCA.Common.Testing` and are
subclassed as inventoried above. Three statements are corrected. **The gateway probe gate is
switchable.** `MmcaGatewayHardeningTestsBase` exposes `ActiveHealthChecksExpected`
(`MmcaGatewayHardeningTestsBase.cs`, default `true`); when a host sets it to `false` the gate
asserts that no cluster carries an enabled active probe (`MmcaGatewayHardeningTestsBase.cs`).
Both gateway subclasses set it to `false`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs`), so the Decision bullet
now describes the gate as the probe state of every cluster rather than an active probe on every
cluster. **Two suites, not one, cover every REST host:** OpenAPI and problem details are both
subclassed on all seven extracted REST services (four ADC, three Store), which the Context adoption
paragraph and the Trade-offs now say consistently. **The page-test subclasses recorded in the
2026-09-25 Revision are not all one-line:** only Store's `ConfirmEmailTests.cs` has no body; ADC's
`ConfirmEmailTests.cs` and `RoleListTests.cs` carry a constructor plus overrides, and Store's
`RoleListTests.cs` and `RoleEditTests.cs` carry the overrides the role-admin bases require.
The layer targets recorded in the 2026-09-22 Revision are already in every consumer: MMCA.ADC,
MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.216.0
(`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`). Citations refreshed: the gateway-hardening test methods,
the ADC Conference 412 test, the seven problem-details subclasses, the gateway subclasses and the
Store recording forwarder, the decorator subclasses (now under `Cqrs/`), and the ADR-015 and ADR-046
cross-references.

## Revision (2026-10-06)

- **The lockstep pin has moved; the claim it supports has not.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
  pin `MMCA.Common.Shared` 1.232.0 now, not the 1.216.0 the 2026-10-01 Revision recorded
  (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`,
  `MMCA.Helpdesk/Directory.Packages.props`), so every consumer still carries the compile-time layer targets.
- **The Status block now names the 2026-09-10 and 2026-10-01 Revisions**, which existed as body
  sections but were missing from it.
- **ADC's local rate-limiting test moved:** the class recorded at `UiRateLimitingTests.cs` in the
  2026-09-10 Revision is now declared at
  `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiRateLimitingTests.cs`; `BoundedCircuitHandlerTests.cs`
  is unchanged.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and
the subclass inventory above stand. Only the lockstep pin moved.

1. **The lockstep pin is now 1.233.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.233.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.232.0 the 2026-10-06 Revision recorded. The pin carries the compile-time layer targets only into
   a package-mode build, because they arrive through the package's `buildTransitive` folder
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/MMCA.Common.Shared.csproj`). ADC and Store build in
   package mode. Helpdesk does not by default: its committed `local.props` sets `UseLocalMMCA=true`
   (`MMCA.Helpdesk/local.props`) and its CI builds in local-source mode
   (`MMCA.Helpdesk/.github/workflows/ci.yml`). That mode swaps in
   `MMCA.Common.LocalSource.targets` (`MMCA.Helpdesk/Directory.Build.targets`), which does not
   import `MMCA.Common.Shared.targets`. For Helpdesk the pin therefore covers only a package-mode
   build (a generated app, or a clone with `local.props` deleted).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and are subclassed as inventoried above. What moved is the OpenAPI guard's reach, the
decorator registration it protects and the pin.

1. **The OpenAPI base carries an opt-in baseline diff, and every OpenAPI subclass opts in.**
   Overriding `BaselineDocumentPath`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/OpenApiContractTestsBase.cs`)
   enables `OpenApiDocument_HasNoBreakingChangesAgainstTheBaseline`, which compares the live
   document with the committed baseline through `OpenApiBreakingChangeDetector.Detect` (`OpenApiBreakingChangeDetector.cs`) and fails only on a breaking change; setting
   `MMCA_UPDATE_OPENAPI_BASELINE` to `1` rewrites the baseline and fails the run.
   All four ADC and all three Store subclasses return an `openapi-baseline.json` beside the test file
   (for example
   `MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs`, `MMCA.Store/Tests/Integration/MMCA.Store.Sales.IntegrationTests/Contract/OpenApiContractTests.cs`).
   The Decision bullet formerly headed "No committed snapshot in the runtime guard" and the matching
   Rationale bullet now say so, the Rationale stating that the baseline narrows the regenerated-snapshot
   failure to a reviewed commit rather than removing it, and the Trade-offs bullet on coarse
   assertions now scopes "coarse" to the default checks, since the opted-in diff catches a newly
   required request property, a removed response property or a type change
   (`OpenApiBreakingChangeDetector.cs`); the 2026-09-25 statement that the base "still reads no committed file"
   holds only for its default path.
2. **The decorator pipeline is sealed.** `AddApplicationDecorators()` marks the collection, and a
   later `ScanModuleApplicationServices`, `AddEntityCrud`, `AddEntityUpdateVerb`, `AddEntityUpdate`
   or a second pipeline call throws
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, `DependencyInjection.ModuleScanning.cs`, `DependencyInjection.Crud.cs`); a
   raw handler registration outside those helpers is caught by `VerifyDecoratorPipeline()`
   (`DependencyInjection.cs`) rather than at registration. The ADC, Store and
   Helpdesk subclasses register through `AddMmcaApplicationPipeline(...)`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`),
   so the runtime walk now guards a regression in the decorator registration order rather than a late
   module scan, which fails at registration instead. The Decision bullet and the Helpdesk paragraph
   are updated.
3. **The `Conformance` folder holds more than the seven bases and the ADR-079 base.** It also ships
   `TenantResolutionTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs`), a
   fitness base that builds no host and sends no request, subclassed only by MMCA.Common's own
   `Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/TenantResolutionConformanceTests.cs` and by
   no ADC, Store or Helpdesk test, plus the breaking-change detector and its two result types
   (`OpenApiBreakingChangeDetector.cs`, `OpenApiBreakingChange.cs`, `OpenApiBreakingChangeKind.cs`).
   None of them is counted among the seven; the Related entry names them.
4. **MMCA.Common's own conformance tests are stated precisely.** The decorator suite remains the one
   base of the seven it runs as a collected subclass; it also runs two collected subclasses of bases
   outside the seven, `MiddlewarePipelineOrderTests`
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MiddlewarePipelineOrderTests.cs`) and
   `TenantResolutionConformanceTests` (`TenantResolutionConformanceTests.cs`). The OpenAPI baseline
   gate and the gateway-hardening base are exercised as self-tests through a private stub subclass and
   an abstract sample
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiContractTestsBaseBaselineTests.cs`, `MmcaGatewayHardeningTestsBaseTests.cs`).
5. **The lockstep pin is now 1.250.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.250.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.233.0 the 2026-10-07 Revision recorded.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and the
subclass inventory above stand. The lockstep pin moved.

1. **The lockstep pin is now 1.261.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.261.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.250.0 the 2026-10-21 Revision recorded, so every consumer still carries the compile-time layer
   targets in a package-mode build.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and
the subclass inventory above stand. The lockstep pin moved, and the inventory of MMCA.Common's own
conformance tests now names every file in that folder.

1. **The lockstep pin is now 1.265.1.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.265.1 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.261.0 the 2026-10-26 Revision recorded, so every consumer still carries the compile-time layer
   targets in a package-mode build.
2. **MMCA.Common's conformance self-tests are listed in full.** Beyond the OpenAPI baseline stub and
   the gateway-hardening sample, the `Tests/Hosting/MMCA.Common.Testing.Tests/Conformance` folder holds
   `TenantResolutionTestsBaseTests` (`TenantResolutionTestsBaseTests.cs`, with its private `Probe`
   subclass), a self-test of the no-host tenancy base, and two unit-test classes for the
   breaking-change detector (`OpenApiBreakingChangeDetectorTests.cs`, `OpenApiBreakingChangeDetectorParameterTests.cs`). None of them is adoption, and none tests one
   of the seven bases directly; the adoption inventory in the Decision section now names them.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-12): a service-host test factory, a fake-swap helper, and two convention bases

The seven contract bases and their subclass inventory above are unchanged. The packaged test tier
gains two helpers in `MMCA.Common.Testing`, and the structural package gains two convention bases.
None of the four is counted among the seven.

- **`ServiceHostTestFactory<TProgram>`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs`) is a
  `WebApplicationFactory` base whose sealed `ConfigureWebHost` applies the test defaults in a
  fixed order: the `Testing` environment, `RequireHttpsMetadata` set to `false`, then the `ConfigureHost` hook, then one test-services callback that
  re-points the `Bearer` scheme at the committed test key when `Audience` is set,
  neutralizes the global rate limiter under `RateLimiterPartitionName` (default
  `integration-tests`) and last calls `ConfigureTestServices`, so a
  fake registered there wins over the host's own registration. It never overrides `CreateHost` and
  touches no environment variable.
- **`ReplaceWithFake`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/ServiceCollectionFakeExtensions.cs`) removes every unkeyed registration of a service and adds the fake, by default with
  the lifetime of the last registration, with an explicit lifetime, or as a singleton
  instance; keyed registrations are left alone. When the host never registered the
  service it throws `InvalidOperationException` naming the fake as stale and leaves the collection
  unchanged.
- **`CacheInvalidationConventionTestsBase`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CacheInvalidationConventionTestsBase.cs`)
  asserts that every `ICacheInvalidating` type in the mapped Application assemblies implements
  `ICacheInvalidating<TEntity>` with no `CachePrefix` of its own, or is allow-listed.
  Subclassed by MMCA.ADC
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/CacheInvalidationConventionTests.cs`),
  MMCA.Store
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Caching/CacheInvalidationConventionTests.cs`)
  and MMCA.Helpdesk
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Caching/HelpdeskCacheInvalidationConventionTests.cs`),
  and by the framework's own architecture tests
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/Caching/CommonCacheInvalidationConventionTests.cs`).
- **`ProcessTimeoutConventionTestsBase`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/ProcessManagers/ProcessTimeoutConventionTestsBase.cs`)
  asserts that every concrete `IProcessTimeoutCommand<T>` declares a stable `[InternalCommandName]`
  and is handled by exactly one `ProcessTimeoutHandlerBase` subclass, for the process-manager
  primitive of [ADR-143](143-process-manager-primitive.md). Among consumers, subclassed by MMCA.Store only
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/ProcessTimeoutConventionTests.cs`);
  the framework's self-test subclasses it privately
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/ProcessManagers/ProcessTimeoutConventionFixtureTests.cs`).

The two convention bases are structural (ADR-015), not runtime suites; they are recorded here because
they were added in the same pass as the two helpers.

The same pass added a dependency-outage base to the AppHost test tier, `DependencyOutageTestBase<TFixture>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`). It
belongs to that tier, so it is recorded in [ADR-117](117-apphost-integration-test-base.md), not here.

## Revision (2026-11-23)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and their subclass inventory is unchanged. What moved is the set of bases beside them,
two subclass details and the pin.

1. **Four consumer-host bases ship beside the seven.** `AuthPreferencesTestsBase<TFixture>`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/Identity/AuthPreferencesTestsBase.cs`),
   `FallbackAuthorizationTestsBase<TEntryPoint>` (`UiHost/FallbackAuthorizationTestsBase.cs`),
   `UiHostHardeningTestsBase<TEntryPoint, TCircuitCeiling>` (`UiHost/UiHostHardeningTestsBase.cs`)
   and `AppHostBicepParityTestsBase` (`ServiceDiscovery/AppHostBicepParityTestsBase.cs`, text-only), plus the internal `AppHostBicepEdgeParser` (`ServiceDiscovery/AppHostBicepEdgeParser.cs`).
   `AuthPreferencesTestsBase` boots a host like the six, but it guards an Identity module endpoint
   rather than a framework edge contract, so it is listed beside the seven rather than counted among
   them. ADC and Store subclass all four (for example
   `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiHostHardeningTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/AppHostBicepParityTests.cs`); Helpdesk
   subclasses none. The Decision adoption section and the Related entry now name them.
2. **MMCA.Common's conformance self-tests include the new bases' tests.**
   `ConsumerHostConformanceBasesShapeTests.cs`, `ServiceDiscovery/AppHostBicepParityTestsBaseTests.cs`
   (private `Probe`, `LocatorProbe`), `ServiceDiscovery/AppHostBicepEdgeParserTests.cs`
   and `ServiceDiscovery/ServiceDiscoverySamples.cs` join the inventory the 2026-10-28 Revision
   listed in full.
3. **Store Catalog adds its own 412 test.** `PreconditionFailed_412_HasProblemDetailsShape`
   (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs`)
   reuses the inherited shape assertion, so the "hosts extend the base" bullet names both
   consumers.
4. **The Helpdesk decorator subclass registers webhook delivery inside the pipeline and adds a fact.**
   Its `AddMmcaApplicationPipeline(...)` call also runs `.AddWebhookDelivery()`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`),
   and `ComposedPipeline_LeavesNoHandlerUndecorated` checks the whole handler set on top of
   the two inherited facts.
5. **The lockstep pin is now 1.315.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.315.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.265.1 the 2026-10-28 Revision recorded.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and every earlier subclass still exists. What moved is graceful-shutdown adoption, the
decorator base's caching switch, a few subclass additions, one factory default and the pin.

1. **Graceful shutdown is no longer Gateway-only.** Both consumer UI web hosts subclass
   `GracefulShutdownTestsBase<Program>` and override `CreateFactory()` with their Production-pinned UI
   host factory (`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs`, `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs`); the two
   Gateway subclasses stay bodiless. The base's `CreateFactory()` is virtual with a default
   Production-pinned factory
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/GracefulShutdownTestsBase.cs`), so
   a subclass supplies a factory only when its host needs one. No REST service host subclasses it,
   and MMCA.Helpdesk records it as not adopted
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`). The
   Decision bullets, the adoption paragraph and the coverage and SQL Server Trade-offs now say so.
2. **The decorator base carries a caching switch.** `UsesQueryCaching` (default `false`,
   `DecoratorPipelineOrderTestsBase.cs`) adds the caching pair to the expected command and query chains and
   must match the host's `AddQueryCaching()` opt-in, which is itself sealed
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). MMCA.Helpdesk sets it to `true`
   and calls `AddQueryCaching()` before its pipeline
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs`), and
   MMCA.Common runs a second collected subclass with caching on, `DecoratorPipelineOrderWithQueryCachingTests`
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`).
3. **ADC and Store add the composed-pipeline fact.** Both consumer decorator subclasses now carry
   `ComposedPipeline_LeavesNoHandlerUndecorated`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`),
   so it is no longer Helpdesk-only.
4. **Three more hosts extend the problem-details base** with `Conflict_409_HasProblemDetailsShape`:
   ADC Engagement
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs`),
   ADC Identity
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`)
   and Store Identity
   (`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs`).
5. **MMCA.Helpdesk subclasses the tenancy fitness base.** `TenantResolutionTests : TenantResolutionTestsBase`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs`)
   is a third file in that project importing the `Conformance` namespace, so the 2026-10-21
   statement that no consumer subclasses `TenantResolutionTestsBase` no longer holds; the Helpdesk
   paragraph and the Related entry now say so. ADC and Store still do not subclass it.
6. **`ServiceHostTestFactory` also exposes the OpenAPI document.** Between `RequireHttpsMetadata`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs`) and the
   `ConfigureHost` hook it sets `OpenApi:ExposeOutsideDevelopment` to `true`, so a `Testing`-environment host
   maps its OpenAPI document; the fixed order the 2026-11-12 Revision records is otherwise unchanged.
7. **The MMCA.Common self-test inventory gains two files**: the detector's composition tests
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiBreakingChangeDetectorCompositionTests.cs`)
   and the fallback-authorization base's self-test (`UiHost/FallbackAuthorizationTestsBaseTests.cs`).
   The detector's documented breaking-change list (`OpenApiBreakingChangeDetector.cs`) now also
   names removed enum values, parameters, request bodies and media types, new required parameters
   and request bodies, and changed parameter types; the Trade-offs bullet lists every documented
   kind.
8. **The lockstep pin is now 1.338.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.338.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), not the
   1.315.0 the 2026-11-23 Revision recorded.
9. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)

Re-verified against current source. The decision stands: the seven contract bases, the subclass
inventory and the `ServiceHostTestFactory` order recorded above are unchanged. Only the lockstep pin
moved.

1. **The lockstep pin is now 1.341.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.341.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), replacing
   the 1.338.0 the 2026-12-06 Revision and Status sentence record.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

Re-verified against current source. The decision stands: the seven contract bases and the four consumer-host
bases recorded above are unchanged. What moved is the lockstep pin, the graceful-shutdown inventory (one more
subclass, in MMCA.Common), one incomplete Trade-offs list and the shape of three ADC page-test subclasses.

1. **The lockstep pin is now 1.346.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.346.0 (`MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`), replacing
   the 1.341.0 the 2026-12-08 Revision and Status sentence record.
2. **The breaking-change list in the Trade-offs is complete.** The detector also reports a removed
   path or operation and a removed response status code
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/OpenApiBreakingChangeDetector.cs`, `OpenApiBreakingChangeKind.cs`), which the bullet omitted although the 2026-12-06
   Revision says it lists every documented kind.
3. **ADC's identity page-test subclasses carry no constructor.** `ConfirmEmailTests` has a single
   `Email` override
   (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/ConfirmEmailTests.cs`). `RoleListTests` (`Pages/Roles/RoleListTests.cs`) and `RoleEditTests`
   (`Pages/Roles/RoleEditTests.cs`) carry the overrides the role-admin bases require, and each adds
   one fact of its own on the localized role names (`RoleListTests.cs`, `RoleEditTests.cs`).
   This supersedes the 2026-10-01 statement that the first two carry a constructor plus overrides.
4. **MMCA.Common runs the graceful-shutdown suite over its UI gallery host.**
   `GalleryGracefulShutdownTests : GracefulShutdownTestsBase<Program>`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/Lifetime/GalleryGracefulShutdownTests.cs`)
   is a bodiless sealed subclass, present since v1.339.0, that boots the gallery Production-pinned
   through the base's default factory and runs in the UI E2E job
   (`MMCA.Common/.github/workflows/ci.yml`). Graceful shutdown therefore has five subclassed
   hosts, and the decorator suite is no longer the only one of the seven MMCA.Common runs as a
   collected subclass; the adoption paragraph and the coverage Trade-off now say so.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-26)
`GracefulShutdownTestsBase` also fails when a hosted service ignores the stop signal (Common v1.357.0). The
host logs that case and returns from `IHost.StopAsync` normally, so the lifetime events alone did not show
it. A consumer's failing service has to pass its stopping token on.

From MMCA.Common v1.359.0, an opt-out from the consumer layer guard also needs an entry with its
reason in `AllowedLayerEnforcementOptOuts`, and one in a shared file is refused: see
[ADR-015](015-architecture-fitness-functions.md), Revision (2026-12-26).

## Revision (2026-12-28)
`SqlServerIntegrationTestFixtureBase` now also covers a tenant with a SQL Server database of its own
([ADR-073](073-multi-tenancy-model.md)). It points each such setting at the throwaway database of the same source
(`SqlServerIntegrationTestFixtureBase.Databases.cs`, `PushTenantDataSourceOverrides`), so a test run never opens the
database the settings name. All tenants then share one set of tables, and only the tenant filter separates their rows,
which is what a tenancy test has to prove. A value set in `ConfigureTestEnvironment` wins.

## Revision (2027-01-01)

Re-verified against current source. The decision stands: the seven contract bases, the four
consumer-host bases and their consumer subclasses are unchanged. What changed is MMCA.Helpdesk's test
tiers and sign-in, and several statements in the Decision section are corrected or completed.

1. **MMCA.Helpdesk has an integration tier and an Identity module.** Its test projects now include the
   Identity domain and application suites and `MMCA.Helpdesk.Integration.Tests`, whose
   `HelpdeskIntegrationTestFixture` derives `SqlServerIntegrationTestFixtureBase<Program>`
   (`MMCA.Helpdesk/Tests/Integration/MMCA.Helpdesk.Integration.Tests/Infrastructure/HelpdeskIntegrationTestFixture.cs`).
   The tier runs in the advisory `integration-tests` job (`MMCA.Helpdesk/.github/workflows/ci.yml`), so
   "no database" describes only the required test run. None of the bases Helpdesk records as not
   adopted gained a subclass.
2. **Two of Helpdesk's not-applicable reasons are corrected.** `AuthPreferencesTestsBase` waits on
   per-user preference endpoints, not on an Identity module, and `FallbackAuthorizationTestsBase` waits on
   a fallback authorization policy: the UI host registers authentication through `AddSignIn`
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Hosting/SignInHosting.cs`).
3. **Two of the seven are run by all three consumers**: the decorator suite and the security-headers
   suite. MMCA.ADC and MMCA.Store subclass all seven; MMCA.Helpdesk subclasses only these two.
4. **The decorators are applied by the framework's own `TryDecorateWith`**
   (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`), not by Scrutor. The
   order rule is the same: the last decorator applied is the outermost.
5. **The sealed-helper list is complete.** `AddEntityRestore`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs`) and
   `AddNotificationApplicationServices`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) also throw
   once the pipeline is sealed. `AddApplication`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`) registers a command handler
   without checking the seal, so the Decision no longer says that every helper throws.
6. **The gateway's downstream checks are kept out of readiness.**
   `Health_ReportsADownstreamCheckPerService_OutsideReadiness` (`MmcaGatewayHardeningTestsBase.cs`)
   requires one check per downstream service, tagged `optional` and never `live`, with an `Unhealthy`
   failure status so `/health` still reports the outage.
7. **The MMCA.Common self-test inventory gains two files**: `GracefulShutdownTestsBaseTests.cs`, which
   proves the base fails on a service that ignores the stop signal, and
   `OpenApiBreakingChangeDetectorSharedResponseTests.cs`, which covers responses referenced from
   `components`.
8. **The pin and one path have moved.** As of 2027-01-01 MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.364.0 (each repo's `Directory.Packages.props`), and the ADC class the
   2026-11-12 Revision records is at
   `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/Caching/CacheInvalidationConventionTests.cs`.
9. **The graceful-shutdown bullet and the Status block catch up with the Revision (2026-12-26).** The
   Decision now states that `GracefulShutdownTestsBase` also asserts that every hosted service drained
   before the limit, and the Status block has a line for that revision.

## Related
ADR-015 (the structural / registration fitness layer this complements; its stated non-goal, "not
runtime behavior", is exactly this ADR's scope, and the two tiers ship as two separate packages),
ADR-014 (the decorator execution order `DecoratorPipelineOrderTestsBase` proves at runtime), ADR-013
(the RFC 9457 ProblemDetails edge contract `ProblemDetailsContractTestsBase` guards), ADR-046 (HTTP
API versioning, whose "shared fitness contract" is one of these bases), ADR-079 (the shared HTTP edge
pipeline, whose own order-checking base ships beside these in the same `Conformance` folder but is not
one of these seven; the folder also holds the no-host tenancy fitness base `TenantResolutionTestsBase`, `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs`, which
MMCA.Common's own tests and MMCA.Helpdesk's architecture suite subclass, and the `OpenApiBreakingChangeDetector` the OpenAPI baseline gate uses, with its `OpenApiBreakingChange` and `OpenApiBreakingChangeKind` result types; its `Identity`, `UiHost` and `ServiceDiscovery` sub-folders hold the four consumer-host bases
`AuthPreferencesTestsBase`, `FallbackAuthorizationTestsBase`, `UiHostHardeningTestsBase` and `AppHostBicepParityTestsBase`, also outside the seven),
ADR-016 (lockstep versioning:
a new conformance base reaches consumers only through a release and a full sweep). Package inventory
for the framework lives in `MMCA.Common/FACTS.md`.
