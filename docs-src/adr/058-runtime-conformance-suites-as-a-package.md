# ADR-058: Runtime Conformance Suites Shipped as a Package

## Status
Accepted (2026-07-28; revised 2026-08-14, 2026-08-18, 2026-08-23, and 2026-09-03).
Revised 2026-09-22 (the layer rules also ship as compile-time MSBuild targets inside MMCA.Common.Shared; see the Revision below).
Revised 2026-09-25 (the live-document OpenAPI guard is reconciled with the committed OpenAPI documents both consumers now gate at build time, and the MMCA.Common.Testing.UI page-test bases for the confirm-email and role-admin pages are recorded; see the Revision (2026-09-25) below).
Revised 2026-09-10 (the security-headers suite reaches both UI web hosts) and 2026-10-01 (the switchable gateway probe gate and the two full-coverage suites are stated consistently); see those Revisions below.
Revised 2026-10-06: the consumers' lockstep `MMCA.Common.Shared` pin is now 1.232.0 and this Status block lists every Revision section; see the Revision (2026-10-06) below.
Revised 2026-10-07: the consumers' lockstep `MMCA.Common.Shared` pin is now 1.233.0 and the ADC pin anchor moved to `Directory.Packages.props:101`; see the Revision (2026-10-07) below.
Revised 2026-10-21: the OpenAPI base gains an opt-in committed-baseline breaking-change diff that all seven OpenAPI subclasses adopt, the decorator pipeline is now sealed against late registration through the framework helpers, the lockstep pin is 1.250.0, and anchors are refreshed; see the Revision (2026-10-21) below.
Revised 2026-10-26: anchors refreshed after the v1.261.0 consumer sweep (the lockstep `MMCA.Common.Shared` pin is now 1.261.0 and the ADC pin anchor moved to `Directory.Packages.props:108`), with the `MiddlewarePipelineOrderTestsBase` and ADR-015 / ADR-046 cross-reference anchors re-pointed; see the Revision (2026-10-26) below.
Revised 2026-10-28: the lockstep `MMCA.Common.Shared` pin is now 1.265.1, and the inventory of MMCA.Common's own conformance self-tests names the tenancy-base and breaking-change-detector tests; see the Revision (2026-10-28) below.
Amended 2026-11-12: the test tier gains `ServiceHostTestFactory` and `ReplaceWithFake`, and the structural package gains the cache-invalidation and process-timeout convention bases; see the Revision (2026-11-12) below.
Revised 2026-11-23: four consumer-host bases outside the seven (`AuthPreferencesTestsBase`, `FallbackAuthorizationTestsBase`, `UiHostHardeningTestsBase`, `AppHostBicepParityTestsBase`) are recorded with their ADC and Store subclasses, Store Catalog's own 412 test and Helpdesk's webhook-delivery registration are added, the lockstep pin is 1.315.0, and anchors are refreshed; see the Revision (2026-11-23) below.
Revised 2026-12-05: MMCA.Helpdesk's UI host gains a booted-host test project that subclasses `SecurityHeadersTestsBase` and `UiHostHardeningTestsBase<Program, BoundedCircuitHandler>`, and the three consumer-host bases it does not adopt are recorded as not applicable in its architecture suite; the adoption inventory is corrected in place.
Revised 2026-12-06: graceful shutdown now also covers both consumer UI web hosts through an overridable default factory, the decorator base gains a `UsesQueryCaching` switch that Helpdesk and a second MMCA.Common subclass set, ADC and Store add the composed-pipeline fact and three hosts add a 409 problem-details test, Helpdesk subclasses the tenancy fitness base, `ServiceHostTestFactory` exposes the OpenAPI document, the lockstep pin is 1.338.0, and anchors are refreshed; see the Revision (2026-12-06) below.
Revised 2026-12-08: MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.341.0; see the Revision (2026-12-08) below.
Revised 2026-12-18: MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.346.0, the graceful-shutdown inventory names the MMCA.Common UI gallery host as a fifth subclass, the Trade-offs bullet on coarse assertions names the removed path, operation and response status code the baseline diff also reports, and anchors are refreshed; see the Revision (2026-12-18) below.

## Context
ADR-015 turned the architecture invariants into build-gating tests, and drew its own boundary
explicitly: the fitness suite asserts "**structure / registration**, not runtime behavior"
(`015-architecture-fitness-functions.md:175`). NetArchTest can prove a controller lives in the right
assembly and that an outbound client *wires* resilience. It cannot prove that a booted host answers a
bad page number with an RFC 9457 problem document, emits HSTS on a liveness probe, drains within a
bounded stop, serves the OpenAPI document it claims to serve, answers two API versions, or nests the
ADR-014 decorators in the documented order. Those are runtime contracts of the framework, and every
one of them is only true if the consuming host wired it correctly: the framework ships the middleware,
the controller base, and the decorator registrations, but the host composes them.

The gap is visible in the ADR set. ADR-046 names exactly one of these checks (a "shared
fitness contract" for versioning, one Decision bullet at `046-http-api-versioning.md:112`), and ADR-013 defines the RFC 9457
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
  (`Source/Hosting/MMCA.Common.Testing/Conformance/ProblemDetailsContractTestsBase.cs:21`) asserts the two
  error-shaping paths, ASP.NET Core model validation (400, `application/problem+json` with
  `type`/`traceId`/`errors`, `ProblemDetailsContractTestsBase.cs:30`) and the framework's
  `HandleFailure` Result mapping (404, `ProblemDetailsContractTestsBase.cs:42`), against the shared
  shape check `AssertProblemDetailsShapeAsync` (`ProblemDetailsContractTestsBase.cs:67`).
  `OpenApiContractTestsBase<TFixture>` (`OpenApiContractTestsBase.cs:32`) asserts the live
  `/openapi/v1.json` document is OpenAPI 3.x and still describes the pinned public resources
  (`OpenApiContractTestsBase.cs:83`, `OpenApiContractTestsBase.cs:98`).
  `ServiceInfoVersioningContractTestsBase<TFixture>` (`ServiceInfoVersioningContractTestsBase.cs:20`)
  drives `/ServiceInfo` at `api-version: 1.0` and `2.0` and checks the deprecated/supported reporting
  headers (`ServiceInfoVersioningContractTestsBase.cs:39`, `:55`). `SecurityHeadersTestsBase`
  (`SecurityHeadersTestsBase.cs:16`) probes `/alive` and pins six response headers, including
  `Content-Security-Policy: frame-ancestors 'none'` and an HSTS `max-age`
  (`SecurityHeadersTestsBase.cs:29-35`). `GracefulShutdownTestsBase<TEntryPoint>`
  (`GracefulShutdownTestsBase.cs:25`) calls a real `IHost.StopAsync` under a bounded token and asserts
  `ApplicationStopping` then `ApplicationStopped` fired (`GracefulShutdownTestsBase.cs:57`, `:59`,
  `:61`). `MmcaGatewayHardeningTestsBase<TEntryPoint>` (`MmcaGatewayHardeningTestsBase.cs:39`) drives a
  booted gateway through eight edge gates: the per-client-IP rate limiter and its bypass list, the
  tighter named policy on the credential route, a correlation id generated when the caller supplies
  none and echoed when it does, one readiness check per downstream service, the active health-probe
  state of every cluster, and partitioning by the forwarded client IP rather than the proxy IP
  (`MmcaGatewayHardeningTestsBase.cs:136`, `:158`, `:194`, `:221`, `:239`, `:256`, `:284`, `:327`).
  The probe gate is switchable: by default every cluster must carry an enabled active probe on the
  liveness path, and a host that overrides `ActiveHealthChecksExpected` to `false`
  (`MmcaGatewayHardeningTestsBase.cs:111`) gets the inverse assertion, that no cluster carries an
  enabled active probe (`MmcaGatewayHardeningTestsBase.cs:308-313`).
  `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>`
  (`DecoratorPipelineOrderTestsBase.cs:39`) asserts the ADR-014 nesting.
- **The host is really booted; nothing is inferred from registrations.** Three of the six booted-host
  suites (problem details, OpenAPI, versioning) reach the host through `IIntegrationTestFixture`
  (`Source/Hosting/MMCA.Common.Testing/Fixtures/IIntegrationTestFixture.cs:8`) and
  `IntegrationTestBase<TFixture>` (`Fixtures/IntegrationTestBase.cs:12`), whose `Client` comes from the
  fixture's `WebApplicationFactory`. The other three take a factory directly: security headers through
  its own abstract `CreateClient()` (`SecurityHeadersTestsBase.cs:42`), gateway hardening through a
  factory the subclass supplies (`MmcaGatewayHardeningTestsBase.cs:61`), and graceful shutdown
  through a virtual `CreateFactory()` that defaults to a Production-pinned factory over the entry
  point and that a subclass overrides only when its host needs its own factory
  (`GracefulShutdownTestsBase.cs:32`). Two boot paths ship. Service hosts use
  `SqlServerIntegrationTestFixtureBase<TEntryPoint>` (`Fixtures/SqlServerIntegrationTestFixtureBase.cs:41`):
  it creates a GUID-named throwaway SQL Server database, pushes `ASPNETCORE_ENVIRONMENT=Testing`, the
  connection string and the host's data-source overrides as process environment variables *before*
  the host is built (`SqlServerIntegrationTestFixtureBase.cs:91`, `:92`, `:93`), lets the host's own
  `DatabaseInitStrategy=Migrate` apply the schema when the first client forces the build
  (`SqlServerIntegrationTestFixtureBase.cs:106`), resets data between tests with Respawn
  (`SqlServerIntegrationTestFixtureBase.cs:112`, `:132`), and drops the database on disposal
  (`DisposeAsync` at `SqlServerIntegrationTestFixtureBase.cs:137`, the drop at `:226`). Database-free hosts use
  `ProductionHostApplicationFactory<TEntryPoint>` (`Fixtures/ProductionHostApplicationFactory.cs:23`),
  which pins `UseEnvironment("Production")` (`ProductionHostApplicationFactory.cs:37`) so the
  production-only branches (restrictive CORS, HSTS emission) are the ones under test, and captures the
  started `IHost` (`ProductionHostApplicationFactory.cs:30`) because `StopAsync` is not reachable
  through the `WebApplicationFactory` surface.
- **The consumer supplies its host and its host-specific facts, nothing else.** The abstract surface
  is deliberately small: two probe requests for problem details
  (`ProblemDetailsContractTestsBase.cs:54`, `:60`), a route-count floor and a pinned resource list for
  OpenAPI (`OpenApiContractTestsBase.cs:58`, `:71`), a client factory for security headers
  (`SecurityHeadersTestsBase.cs:42`), a service-collection configurator for the decorator pipeline
  (`DecoratorPipelineOrderTestsBase.cs:47`) plus the `UsesQueryCaching` switch that must match the
  host's caching opt-in (`DecoratorPipelineOrderTestsBase.cs:56`, default `false`), the booted factory
  plus the host's own route-table facts
  (the permit limit, a limited path, the downstream service names) for gateway hardening
  (`MmcaGatewayHardeningTestsBase.cs:61`, `:68`, `:71`, `:77`), plus the optional
  `ActiveHealthChecksExpected` switch (`MmcaGatewayHardeningTestsBase.cs:111`), for versioning nothing
  beyond the fixture, and for graceful shutdown nothing beyond the entry point unless the host needs
  its own factory. The two Gateway shutdown subclasses are one-line declarations with no body
  (`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GracefulShutdownTests.cs:9`,
  `MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GracefulShutdownTests.cs:9`), and so is the ADC
  versioning subclass (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ApiVersioningTests.cs:14`);
  the two UI web host shutdown subclasses carry one override, `CreateFactory()`, returning their
  Production-pinned UI host factory
  (`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14-16`,
  `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14-16`).
- **The decorator suite is the one non-HTTP conformance check, and it inspects the object graph, not
  the registration list.** It builds a `ServiceCollection`, runs the repo's own real registration
  sequence through the subclass, resolves the closed handler interface from the built provider, then
  walks outermost to innermost by reading each decorator's private inner-handler field
  (`DecoratorPipelineOrderTestsBase.cs:122`) and compares the names against the ADR-014 order
  (`DecoratorPipelineOrderTestsBase.cs:62`, `:78`), in which the caching pair is expected only when
  `UsesQueryCaching` is true. That is what makes it a runtime check: Scrutor
  `TryDecorate` applies decorators in reverse registration order, so a regression in the decorator
  registration order changes the constructed pipeline while every registration still exists. A
  module scan that runs after the decorators no longer does so silently: `AddApplicationDecorators()`
  seals the collection, and every framework registration helper called after it throws
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:368-428`: the seal marker
  `:372`, `IsPipelineSealed` `:391`, `SealPipeline` `:415`, `ThrowIfPipelineSealed` `:418-428`; the seal
  call `:195`), checked by `AddApplicationDecorators`, `AddQueryCaching` and
  `AddMmcaApplicationPipeline` at `:151`, `:229` and `:290`,
  `ScanModuleApplicationServices` at `DependencyInjection.ModuleScanning.cs:52`, and `AddEntityCrud`,
  `AddEntityUpdateVerb` and `AddEntityUpdate` at `DependencyInjection.Crud.cs:80`, `:142`, `:193`.
  A raw handler registration made outside those helpers is not checked at registration; the
  `VerifyDecoratorPipeline()` fitness check (`DependencyInjection.cs:325`) reports it instead. All
  three consumer subclasses compose the sequence through the sealing `AddMmcaApplicationPipeline(...)`
  (`DependencyInjection.cs:288`).
- **The live document is the oracle; a committed baseline is an opt-in breaking-change diff.** By
  default the OpenAPI guard reads no checked-in file (`OpenApiContractTestsBase.cs:15-17`), so a new
  controller can never leave a stale snapshot behind, and those assertions are deliberately coarse:
  a path-count floor plus presence (not exact casing) of the pinned resources
  (`OpenApiContractTestsBase.cs:106-114`). A subclass that overrides `BaselineDocumentPath`
  (`OpenApiContractTestsBase.cs:80`, default `null`) also runs
  `OpenApiDocument_HasNoBreakingChangesAgainstTheBaseline` (`OpenApiContractTestsBase.cs:118`),
  which diffs the live document against that committed baseline with `OpenApiBreakingChangeDetector`
  (`OpenApiContractTestsBase.cs:149`, `OpenApiBreakingChangeDetector.cs:47`) and fails only on a
  breaking change. Refreshing it is deliberate: setting `MMCA_UPDATE_OPENAPI_BASELINE=1`
  (`OpenApiContractTestsBase.cs:41`) rewrites the file and fails the run (`:129-140`), so a
  regenerating run never passes. All seven OpenAPI subclasses opt in to an
  `openapi-baseline.json` beside the test file
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs:29-32`,
  `MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/OpenApiContractTests.cs:31`).
  The committed `openapi/<host>.json` documents that MMCA.ADC and MMCA.Store diff in CI (ADR-046) are a
  separate, build-time check owned by each consumer, not an input to this suite.
- **Hosts extend the base where they have more to prove.** ADC Conference and Store Catalog each add
  a 412 stale-precondition test on top of the inherited 400/404 facts, reusing the inherited shape
  assertion: ADC drives two editors through the same `If-Match` tag
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ProblemDetailsContractTests.cs:41`,
  `:69`), and Store does the same over a category rename
  (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs:41`,
  `:58`). Three more hosts add a 409 conflict test, `Conflict_409_HasProblemDetailsShape`, over the
  same shape assertion: ADC Engagement
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs:41`),
  ADC Identity
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:39`)
  and Store Identity
  (`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:36`).

Adoption today is real but **partial, and uneven per suite**. The OpenAPI and problem-details guards are
the two with full coverage of the extracted REST hosts. OpenAPI covers all four ADC services
(`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs:15`,
`MMCA.ADC.Engagement.IntegrationTests/Contract/OpenApiContractTests.cs:15`,
`MMCA.ADC.Identity.IntegrationTests/Contract/OpenApiContractTests.cs:16`,
`MMCA.ADC.Notification.IntegrationTests/Contract/OpenApiContractTests.cs:17`) and all three Store
services (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/OpenApiContractTests.cs:16`,
`MMCA.Store.Identity.IntegrationTests/Contract/OpenApiContractTests.cs:16`,
`MMCA.Store.Sales.IntegrationTests/Contract/OpenApiContractTests.cs:16`). The problem-details guard
covers all three Store services
(`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs:21`,
`MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:16`,
`MMCA.Store.Sales.IntegrationTests/Contract/ProblemDetailsContractTests.cs:16`) and, since
2026-08-13, all four
ADC services (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ProblemDetailsContractTests.cs:21`,
`MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs:17`,
`MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:17`,
`MMCA.ADC.Notification.IntegrationTests/Contract/ProblemDetailsContractTests.cs:16`): **ADC
Notification gained the missing subclass**, merged to `main` on 2026-08-13, so every REST host in
both consumers is now guarded for this one contract. The versioning contract is subclassed once per
repo, on ADC Conference (`ApiVersioningTests.cs:14`) and Store Catalog
(`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ApiVersioningTests.cs:15`),
which is enough to keep the machinery exercised but leaves the other five REST hosts unguarded. The
security-headers suite is subclassed on **all five browser-facing hosts**: the two Gateway hosts
(`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/SecurityHeadersTests.cs:12`,
`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/SecurityHeadersTests.cs:12`), the two consumer UI web
hosts (`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/SecurityHeadersTests.cs:17-18`,
`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/SecurityHeadersTests.cs:17-18`) and the Helpdesk UI host
(`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/SecurityHeadersTests.cs:12-13`), each over a Production-pinned factory:
`StorefrontHostApplicationFactory`,
`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/ConferenceUiHostApplicationFactory.cs:17` and
`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/HelpdeskUiHostApplicationFactory.cs:12`. Graceful
shutdown is subclassed on five hosts: the two Gateways and the two consumer UI web hosts (the four
`GracefulShutdownTests` above), and MMCA.Common's own UI gallery host
(`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/Lifetime/GalleryGracefulShutdownTests.cs:14`);
no REST service host asserts it, and MMCA.Helpdesk records it as not
adopted because it boots the API, which initializes its database first
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:320-321`). The
gateway-hardening suite is
subclassed on both Gateway hosts and nowhere else, which is its whole addressable surface: it asserts
the shared gateway kit's edge behavior, and only a gateway adopts that kit
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:29`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs:34`). Each subclass states
its own route-table facts, turns the active-probe expectation off
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:90`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs:93`), so on both gateways
the probe gate asserts that no cluster carries an enabled active probe, and supplies a
Production-pinned factory with a recording forwarder standing in for `IHttpForwarder`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:104`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs:125`). The decorator suite is
subclassed once per consumer repo and is the one base all three of them run: ADC and Store both
against the Identity module's `ChangePreferencesCommand` / `GetUserPreferencesQuery` pair
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:32`,
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:32`),
each adding `ComposedPipeline_LeavesNoHandlerUndecorated` on top of the inherited facts (ADC `:58`,
Store `:60`), and MMCA.Helpdesk against a real Tickets pair, described below.
MMCA.Common ships no host, but it runs two of the seven as collected subclasses. Graceful shutdown
runs over its UI gallery, a test host booted Production-pinned through the base's default factory
(`GalleryGracefulShutdownTests` above), in the UI E2E job of its own CI
(`MMCA.Common/.github/workflows/ci.yml:531`). The decorator suite runs twice: a synthetic `PingCommand`/`PingQuery` pair driven through the framework's
own registration sequence, once without and once with the caching opt-in
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs:25`,
`DecoratorPipelineOrderWithQueryCachingTests` at `:75`). The same
folder holds two more collected subclasses, both of bases outside the seven: the ADR-079 edge-pipeline
check (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MiddlewarePipelineOrderTests.cs:12`) and
the tenancy fitness check (`TenantResolutionConformanceTests.cs:11`). For the seven themselves, its
other conformance tests are self-tests of the bases, not adoption: the OpenAPI baseline gate runs
through a private stub-fixture subclass
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiContractTestsBaseBaselineTests.cs:155-156`),
and the gateway-hardening base is checked for shape over an abstract sample
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MmcaGatewayHardeningTestsBaseTests.cs:21`, `:75`).
The folder's remaining files are self-tests of the pieces outside the seven: the tenancy fitness base
is exercised through its one private `Probe` subclass, instantiated with different settings
(`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/TenantResolutionTestsBaseTests.cs:15`, `:163`),
and the breaking-change detector behind the OpenAPI baseline gate has its own unit tests
(`OpenApiBreakingChangeDetectorTests.cs:14`, `OpenApiBreakingChangeDetectorParameterTests.cs:15`,
`OpenApiBreakingChangeDetectorCompositionTests.cs:14`).
The folder also holds the self-tests of the four consumer-host bases recorded below:
`ConsumerHostConformanceBasesShapeTests.cs:16`, `UiHost/FallbackAuthorizationTestsBaseTests.cs:13`, and under `ServiceDiscovery/` the parity-base tests
(`AppHostBicepParityTestsBaseTests.cs:14`, with private `Probe` and `LocatorProbe` subclasses at
`:132` and `:142`), the edge-parser tests (`AppHostBicepEdgeParserTests.cs:11`) and their shared
samples (`ServiceDiscoverySamples.cs:9`).

**Four consumer-host bases ship beside the seven and are not counted among them.** They sit in
sub-folders of the same `Conformance` folder, in namespaces
`MMCA.Common.Testing.Conformance.{Identity,UiHost,ServiceDiscovery}`:
`AuthPreferencesTestsBase<TFixture>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/Identity/AuthPreferencesTestsBase.cs:27`),
a booted-host contract for the Identity preferences endpoints that derives `IntegrationTestBase`;
`FallbackAuthorizationTestsBase<TEntryPoint>` (`UiHost/FallbackAuthorizationTestsBase.cs:39`) and
`UiHostHardeningTestsBase<TEntryPoint, TCircuitCeiling>` (`UiHost/UiHostHardeningTestsBase.cs:31`)
over a UI web host factory; and `AppHostBicepParityTestsBase`
(`ServiceDiscovery/AppHostBicepParityTestsBase.cs:31`), which reads the AppHost and Bicep files as
text through the internal `AppHostBicepEdgeParser` (`ServiceDiscovery/AppHostBicepEdgeParser.cs:13`)
and never boots the AppHost (`AppHostBicepParityTestsBase.cs:18`). ADC and Store subclass all four:
`AuthPreferencesTests`
(`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Attendee/AuthPreferencesTests.cs:17`,
`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Auth/AuthPreferencesTests.cs:15`),
`FallbackAuthorizationTests`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/FallbackAuthorizationTests.cs:29`,
`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/FallbackAuthorizationTests.cs:24`),
`UiHostHardeningTests` over `BoundedCircuitHandler`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiHostHardeningTests.cs:20`,
`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/UiHostHardeningTests.cs:22`) and
`AppHostBicepParityTests`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs:11`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/AppHostBicepParityTests.cs:11`). MMCA.Helpdesk
subclasses one of them, `UiHostHardeningTestsBase<Program, BoundedCircuitHandler>` over its UI host
(`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/UiHostHardeningTests.cs:21-22`), and records the other three as not applicable in its
architecture suite's not-adopted block: `AuthPreferencesTestsBase` and the parity base need the
Identity endpoints, a Gateway and `infra/` Bicep the monolith does not ship, and
`FallbackAuthorizationTestsBase` pins a fallback policy on a UI host that registers no authentication
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:321-327`).

**MMCA.Helpdesk adopts two of them, the decorator suite and the security-headers suite**, having
adopted none of them when this record was written. The security-headers subclass sits with the UI
host's booted-host tier, described at the end of this paragraph. Its architecture-test project now references `MMCA.Common.Testing` alongside the
structural package
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MMCA.Helpdesk.Architecture.Tests.csproj:25`)
and subclasses `DecoratorPipelineOrderTestsBase` against a real Tickets pair: the framework's generic
`UpdateEntityCommand<Ticket, TicketUpdateRequest, TicketIdentifierType>`, closed over the Ticket
aggregate by the seed's own `AddEntityCrud` wiring, and the module's hand-written `GetTicketByIdQuery`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs:38`,
`:40-43`). The seed opts in to query caching, so the subclass sets `UsesQueryCaching` to `true`
(`:46`), and its `ConfigureServices` calls `AddQueryCaching()` (`:63`) before running the seed's own
registration sequence through the composed `AddMmcaApplicationPipeline(...)`: `AddApplication()`, the
Tickets module registration and the host's webhook delivery registration (`:73-77`), then
`AddApplicationDecorators()` last, with the collection sealed afterwards. Like the ADC and Store
subclasses it adds one fact of its own on top of the two inherited ones,
`ComposedPipeline_LeavesNoHandlerUndecorated` (`:80-81`). Three files in that
project import the `MMCA.Common.Testing.Conformance` namespace, and only one of them belongs to this
record: that decorator subclass (`:12`). The second, `MiddlewarePipelineOrderTests.cs` (`:1`), is a
one-line subclass of `MiddlewarePipelineOrderTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:29`,
`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/MiddlewarePipelineOrderTests.cs:15`)
guarding the ADR-079 shared HTTP edge-pipeline order, and the third subclasses the no-host tenancy
fitness base `TenantResolutionTestsBase`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs:3`,
`:14`); neither is one of the seven contract bases above.
The package reference the domain-test project
carries (`MMCA.Helpdesk/Tests/Modules/Tickets/MMCA.Helpdesk.Tickets.Domain.Tests/MMCA.Helpdesk.Tickets.Domain.Tests.csproj:8`)
is still unused. The seed has four test projects: the Tickets domain and application suites, the
architecture suite, which carries both tiers (the ADR-015 structural bases from the separate
`MMCA.Common.Testing.Architecture` package,
`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/GlobalUsings.cs:3`, and from
`MMCA.Common.Testing` the decorator suite plus the ADR-079 edge-pipeline and tenancy fitness bases), and
`MMCA.Helpdesk.UI.Web.Tests`, a booted-host tier over the Production-pinned UI host that subclasses
`SecurityHeadersTestsBase` and `UiHostHardeningTestsBase` (`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/SecurityHeadersTests.cs:12-13`,
`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/UiHostHardeningTests.cs:21-22`). The other five booted-host bases (problem details, OpenAPI,
versioning, graceful shutdown, gateway hardening) have no Helpdesk subclass: the first four boot the
API through a database the test run does not have, and the monolith ships no Gateway, each recorded in
the not-adopted block (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:318-323`).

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
  document, and a refresh run always fails (`OpenApiContractTestsBase.cs:129-140`), so a CI run can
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
  (`OpenApiContractTestsBase.cs:106-114`), and the problem-details base checks shape (`status`,
  `title`, a diagnostic extension) rather than message content. On their own these catch wholesale
  regressions, not subtle ones. The opt-in baseline diff is what reaches the subtle OpenAPI changes (a
  newly required request property, a removed response property, a type change, a removed enum value,
  a removed parameter, a parameter newly required, a new required parameter, a changed parameter
  type, a removed request body, a new required request body, a removed request media type:
  `OpenApiBreakingChangeDetector.cs:6-13`, `:33-37`). It also reports the wholesale ones: a removed
  path or operation and a removed response status code (`:8-9`). All seven OpenAPI subclasses opt
  in; a host that does not override `BaselineDocumentPath` gets only the coarse checks, and the
  problem-details shape check has no such diff.
- **The decorator check reads private fields.** Unwrapping the chain depends on each decorator holding
  its inner handler in a field that implements the same closed interface
  (`DecoratorPipelineOrderTestsBase.cs:129-132`); a decorator that stored it differently would silently
  end the walk early rather than fail loudly.
- **A new contract base only reaches consumers at the next lockstep bump.** The suites ship inside the
  package set, so adding one is a framework release plus a consumer sweep (ADR-016), not a local edit
  in the repo that needs the guard.

## Revision (2026-09-10)

**The security-headers suite reaches both UI web hosts, so the adoption inventory above is no longer
Gateway-only for it.** ADC added `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests`, whose
`SecurityHeadersTests.cs:17-18` is the one-line subclass and whose
`ConferenceUiHostApplicationFactory.cs:17` derives the framework's
`ProductionHostApplicationFactory<Program>` so the host boots on the environment that emits HSTS. The
project is listed in `MMCA.ADC/MMCA.ADC.CI.slnf:61`, the no-database tier, matching where Store's
equivalent sits (`MMCA.Store/MMCA.Store.CI.slnf:55`): adoption here means running on every pull
request, not merely existing.

That project also carries two ADC-local hardening tests over the same factory, which are not
framework-suite subclasses and are counted as neither: `UiRateLimitingTests.cs:16` (burst shedding at
the configured window, exempt paths, per-IP partitioning, and the shipped values) and
`BoundedCircuitHandlerTests.cs:16` (the active-circuit ceiling, permit release, and the retention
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
`<MmcaLayerEnforcement>false</MmcaLayerEnforcement>` beside a comment saying why; the opt-out is per
project on purpose, so a whole repository cannot switch the rule off silently. The `package-consumption`
job in `MMCA.Common/.github/workflows/ci.yml` builds one valid probe and two violating probes against
the packed feed and asserts both error codes fire, so a file silently missing from the package cannot
pass. Consumers receive the targets on the next lockstep version bump (ADR-016); nothing in a consumer
changes until then.

## Revision (2026-09-25): committed OpenAPI documents, and page-test bases in Testing.UI

**The live-document guard now sits beside a committed document in both consumers.** MMCA.ADC and
MMCA.Store each write `Source/Services/<host>/openapi/<host>.json` at build time, commit it, and fail
CI on an uncommitted difference (ADR-046, Revision 2026-09-25). This suite is unchanged:
`OpenApiContractTestsBase` still reads no committed file (`OpenApiContractTestsBase.cs:16`) and still
asserts the served document against a floor and a pinned resource list (`:38`, `:51`). The two checks
answer different questions: the runtime base asks whether a booted host serves a usable contract, and
the consumer's build-time gate asks whether the contract changed without review.

**Shared page-test bases for the framework's identity pages ship in `MMCA.Common.Testing.UI`.** They
are bUnit component bases, not runtime conformance suites, and are not counted among the seven above,
but they follow the same write-once, subclass-thin lever (ADR-015):
`ConfirmEmailPageTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/ConfirmEmailPageTestsBase.cs:26`) pins the
anonymous `/confirm-email` page (a complete link redeemed exactly once, an incomplete one landing on
manual entry, a refusal keeping the form, a resend reporting the same thing either way);
`RoleAdminListPageTestsBase<TPage>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/RoleAdminListPageTestsBase.cs:21`) and
`RoleAdminEditPageTestsBase<TPage>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/RoleAdminEditPageTestsBase.cs:22`) pin the
consumer's own half of the ADR-116 role roster and role editor pages. Both consumers run all three
through one-line sealed subclasses in their Identity UI test projects: MMCA.ADC
(`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/ConfirmEmailTests.cs:11`,
`Pages/Roles/RoleListTests.cs:14`, `Pages/Roles/RoleEditTests.cs:16`) and MMCA.Store
(`MMCA.Store/Tests/Modules/Identity/MMCA.Store.Identity.UI.Tests/Pages/Users/ConfirmEmail/ConfirmEmailTests.cs:14`,
`Pages/Roles/RoleListTests.cs:13`, `Pages/Roles/RoleEditTests.cs:13`). Base and test counts for the
package are owned by `MMCA.Common/FACTS.md`.

## Revision (2026-10-01)

No decision or rationale changed; the seven bases still ship in `MMCA.Common.Testing` and are
subclassed as inventoried above. Three statements are corrected. **The gateway probe gate is
switchable.** `MmcaGatewayHardeningTestsBase` exposes `ActiveHealthChecksExpected`
(`MmcaGatewayHardeningTestsBase.cs:111`, default `true`); when a host sets it to `false` the gate
asserts that no cluster carries an enabled active probe (`MmcaGatewayHardeningTestsBase.cs:308-313`).
Both gateway subclasses set it to `false`
(`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GatewayHardeningTests.cs:89`,
`MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GatewayHardeningTests.cs:93`), so the Decision bullet
now describes the gate as the probe state of every cluster rather than an active probe on every
cluster. **Two suites, not one, cover every REST host:** OpenAPI and problem details are both
subclassed on all seven extracted REST services (four ADC, three Store), which the Context adoption
paragraph and the Trade-offs now say consistently. **The page-test subclasses recorded in the
2026-09-25 Revision are not all one-line:** only Store's `ConfirmEmailTests.cs:14` has no body; ADC's
`ConfirmEmailTests.cs:11` and `RoleListTests.cs:14` carry a constructor plus overrides, and Store's
`RoleListTests.cs:13` and `RoleEditTests.cs:13` carry the overrides the role-admin bases require.
The layer targets recorded in the 2026-09-22 Revision are already in every consumer: MMCA.ADC,
MMCA.Store and MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.216.0
(`MMCA.ADC/Directory.Packages.props:105`, `MMCA.Store/Directory.Packages.props:8`,
`MMCA.Helpdesk/Directory.Packages.props:84`). Citations refreshed: the gateway-hardening test methods,
the ADC Conference 412 test, the seven problem-details subclasses, the gateway subclasses and the
Store recording forwarder, the decorator subclasses (now under `Cqrs/`), and the ADR-015 and ADR-046
cross-references.

## Revision (2026-10-06)

- **The lockstep pin has moved; the claim it supports has not.** MMCA.ADC, MMCA.Store and
  MMCA.Helpdesk all pin `MMCA.Common.Shared` 1.232.0 now, not the 1.216.0 the 2026-10-01 Revision
  recorded, at the same lines (`MMCA.ADC/Directory.Packages.props:105`,
  `MMCA.Store/Directory.Packages.props:8`, `MMCA.Helpdesk/Directory.Packages.props:84`), so every
  consumer still carries the compile-time layer targets.
- **The Status block now names the 2026-09-10 and 2026-10-01 Revisions**, which existed as body
  sections but were missing from it.
- **ADC's local rate-limiting test moved:** the class recorded at `UiRateLimitingTests.cs:16` in the
  2026-09-10 Revision is now declared at
  `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiRateLimitingTests.cs:18`; `BoundedCircuitHandlerTests.cs:16`
  is unchanged.
- Anchors re-verified against current source. The `SqlServerIntegrationTestFixtureBase` citations in
  the Decision now point at the first client that forces the build and `Migrate` (`:89`), the
  Respawner creation and per-test reset (`:95`, `:115`), and the drop inside `DisposeAsync` (`:132`);
  the class (`:27`) and the two environment variables (`:75`, `:76`) were already current.

## Revision (2026-10-07)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and
the subclass inventory above stand. Only the lockstep pin moved.

1. **The lockstep pin is now 1.233.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.233.0 (`MMCA.ADC/Directory.Packages.props:101`,
   `MMCA.Store/Directory.Packages.props:8`, `MMCA.Helpdesk/Directory.Packages.props:84`), not the
   1.232.0 the 2026-10-06 Revision recorded. The pin carries the compile-time layer targets only into
   a package-mode build, because they arrive through the package's `buildTransitive` folder
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/MMCA.Common.Shared.csproj:18`). ADC and Store build in
   package mode. Helpdesk does not by default: its committed `local.props` sets `UseLocalMMCA=true`
   (`MMCA.Helpdesk/local.props:6`) and its CI builds in local-source mode
   (`MMCA.Helpdesk/.github/workflows/ci.yml:10`). That mode swaps in
   `MMCA.Common.LocalSource.targets` (`MMCA.Helpdesk/Directory.Build.targets:6`), which does not
   import `MMCA.Common.Shared.targets`. For Helpdesk the pin therefore covers only a package-mode
   build (a generated app, or a clone with `local.props` deleted).
2. Anchors re-verified against current source: the ADC `MMCA.Common.Shared` pin is at
   `MMCA.ADC/Directory.Packages.props:101` (the 2026-10-01 and 2026-10-06 Revisions cite `:105`, which
   now opens the `MMCA.Common.AI` block); the Store (`:8`) and Helpdesk (`:84`) pin lines are
   unchanged.

## Revision (2026-10-21)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and are subclassed as inventoried above. What moved is the OpenAPI guard's
reach, the decorator registration it protects, the pin, and the anchors.

1. **The OpenAPI base carries an opt-in baseline diff, and every OpenAPI subclass opts in.**
   Overriding `BaselineDocumentPath`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/OpenApiContractTestsBase.cs:80`)
   enables `OpenApiDocument_HasNoBreakingChangesAgainstTheBaseline` (`:118`), which compares the live
   document with the committed baseline through `OpenApiBreakingChangeDetector.Detect` (`:149`,
   `OpenApiBreakingChangeDetector.cs:44`) and fails only on a breaking change; setting
   `MMCA_UPDATE_OPENAPI_BASELINE` (`:41`) to `1` rewrites the baseline and fails the run (`:129-140`).
   All four ADC and all three Store subclasses return an `openapi-baseline.json` beside the test file
   (for example
   `MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/OpenApiContractTests.cs:29-32`,
   `MMCA.Store/Tests/Integration/MMCA.Store.Sales.IntegrationTests/Contract/OpenApiContractTests.cs:31`).
   The Decision bullet formerly headed "No committed snapshot in the runtime guard" and the matching
   Rationale bullet now say so, the Rationale stating that the baseline narrows the regenerated-snapshot
   failure to a reviewed commit rather than removing it, and the Trade-offs bullet on coarse
   assertions now scopes "coarse" to the default checks, since the opted-in diff catches a newly
   required request property, a removed response property or a type change
   (`OpenApiBreakingChangeDetector.cs:32-35`); the 2026-09-25 statement that the base "still reads no committed file"
   holds only for its default path.
2. **The decorator pipeline is sealed.** `AddApplicationDecorators()` marks the collection, and a
   later `ScanModuleApplicationServices`, `AddEntityCrud`, `AddEntityUpdateVerb`, `AddEntityUpdate`
   or a second pipeline call throws
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:310-319`, `:116`, `:209`,
   `DependencyInjection.ModuleScanning.cs:49`, `DependencyInjection.Crud.cs:80`, `:142`, `:193`); a
   raw handler registration outside those helpers is caught by `VerifyDecoratorPipeline()`
   (`DependencyInjection.cs:244`) rather than at registration. The ADC, Store and
   Helpdesk subclasses register through `AddMmcaApplicationPipeline(...)`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:50`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:52`,
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs:67-68`),
   so the runtime walk now guards a regression in the decorator registration order rather than a late
   module scan, which fails at registration instead. The Decision bullet and the Helpdesk paragraph
   are updated.
3. **The `Conformance` folder holds more than the seven bases and the ADR-079 base.** It also ships
   `TenantResolutionTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs:27`), a
   fitness base that builds no host and sends no request (`:24`), subclassed only by MMCA.Common's own
   `Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/TenantResolutionConformanceTests.cs:11` and by
   no ADC, Store or Helpdesk test, plus the breaking-change detector and its two result types
   (`OpenApiBreakingChangeDetector.cs:38`, `OpenApiBreakingChange.cs`, `OpenApiBreakingChangeKind.cs`).
   None of them is counted among the seven; the Related entry names them.
4. **MMCA.Common's own conformance tests are stated precisely.** The decorator suite remains the one
   base of the seven it runs as a collected subclass; it also runs two collected subclasses of bases
   outside the seven, `MiddlewarePipelineOrderTests`
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/MiddlewarePipelineOrderTests.cs:12`) and
   `TenantResolutionConformanceTests` (`TenantResolutionConformanceTests.cs:11`). The OpenAPI baseline
   gate and the gateway-hardening base are exercised as self-tests through a private stub subclass and
   an abstract sample
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiContractTestsBaseBaselineTests.cs:155-156`,
   `MmcaGatewayHardeningTestsBaseTests.cs:75`).
5. **The lockstep pin is now 1.250.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.250.0 (`MMCA.ADC/Directory.Packages.props:100`,
   `MMCA.Store/Directory.Packages.props:8`, `MMCA.Helpdesk/Directory.Packages.props:83`), not the
   1.233.0 the 2026-10-07 Revision recorded.
6. Anchors re-verified against current source: `OpenApiContractTestsBase` class `:32`, its two facts
   `:83` and `:98`, `MinimumPathCount` `:58`, `CorePublicResources` `:71`, the presence check
   `:106-114`; the OpenAPI subclasses at ADC Conference `:15`, Engagement `:15`, Identity `:16`,
   Notification `:17` and Store Catalog, Identity and Sales `:15`; the Helpdesk decorator subclass
   `:38` with its generic arguments `:40-43` (the `:13` namespace import and the ADC and Store `:29`
   classes are unchanged); and the cross-references `015-architecture-fitness-functions.md:95` and
   `046-http-api-versioning.md:99`.

## Revision (2026-10-26)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and
the subclass inventory above stand. The lockstep pin moved, and four anchors were re-pointed.

1. **The lockstep pin is now 1.261.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.261.0 (`MMCA.ADC/Directory.Packages.props:108`,
   `MMCA.Store/Directory.Packages.props:8`, `MMCA.Helpdesk/Directory.Packages.props:83`), not the
   1.250.0 the 2026-10-21 Revision recorded, so every consumer still carries the compile-time layer
   targets in a package-mode build.
2. Anchors re-verified against current source: the ADC `MMCA.Common.Shared` pin is at
   `MMCA.ADC/Directory.Packages.props:108` (the 2026-10-21 Revision cites `:100`); the Store (`:8`)
   and Helpdesk (`:83`) pin lines are unchanged; the `MiddlewarePipelineOrderTestsBase` class
   declaration in the Decision is at
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/MiddlewarePipelineOrderTestsBase.cs:31`
   (was `:29`; the pinned 1.261.0 contains the two added lines); and the Context cross-references are
   `015-architecture-fitness-functions.md:118` (was `:95`) and `046-http-api-versioning.md:100`
   (was `:99`).

## Revision (2026-10-28)

Re-verified against current source. No decision, rationale or adoption changed; the seven bases and
the subclass inventory above stand. The lockstep pin moved, and the inventory of MMCA.Common's own
conformance tests now names every file in that folder.

1. **The lockstep pin is now 1.265.1.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.265.1 (`MMCA.ADC/Directory.Packages.props:108`,
   `MMCA.Store/Directory.Packages.props:8`, `MMCA.Helpdesk/Directory.Packages.props:83`), not the
   1.261.0 the 2026-10-26 Revision recorded, so every consumer still carries the compile-time layer
   targets in a package-mode build.
2. **MMCA.Common's conformance self-tests are listed in full.** Beyond the OpenAPI baseline stub and
   the gateway-hardening sample, the `Tests/Hosting/MMCA.Common.Testing.Tests/Conformance` folder holds
   `TenantResolutionTestsBaseTests` (`TenantResolutionTestsBaseTests.cs:15`, with its private `Probe`
   subclass at `:163`), a self-test of the no-host tenancy base, and two unit-test classes for the
   breaking-change detector (`OpenApiBreakingChangeDetectorTests.cs:14`,
   `OpenApiBreakingChangeDetectorParameterTests.cs:15`). None of them is adoption, and none tests one
   of the seven bases directly; the adoption inventory in the Decision section now names them.
3. Anchors re-verified against current source: the three pin lines (`:108`, `:8`, `:83`) are
   unchanged from the 2026-10-26 Revision; the Decision's `MinimumPathCount` (`:58`) and
   `CorePublicResources` (`:71`) anchors in `OpenApiContractTestsBase.cs` are current, which
   supersedes the `:38` and `:51` the 2026-09-25 Revision cites (`:51` now declares
   `OpenApiDocumentPath`).

## Revision (2026-11-12): a service-host test factory, a fake-swap helper, and two convention bases

The seven contract bases and their subclass inventory above are unchanged. The packaged test tier
gains two helpers in `MMCA.Common.Testing`, and the structural package gains two convention bases.
None of the four is counted among the seven.

- **`ServiceHostTestFactory<TProgram>`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs:31`) is a
  `WebApplicationFactory` base whose sealed `ConfigureWebHost` (`:52`) applies the test defaults in a
  fixed order: the `Testing` environment (`:35`, `:81`), `RequireHttpsMetadata` set to `false`
  (`:82`), then the `ConfigureHost` hook (`:64`, `:84`), then one test-services callback that
  re-points the `Bearer` scheme at the committed test key when `Audience` is set (`:43`, `:90-95`),
  neutralizes the global rate limiter under `RateLimiterPartitionName` (default
  `integration-tests`, `:49`, `:97-100`) and last calls `ConfigureTestServices` (`:73`, `:102`), so a
  fake registered there wins over the host's own registration. It never overrides `CreateHost` and
  touches no environment variable (`:26-27`).
- **`ReplaceWithFake`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/ServiceCollectionFakeExtensions.cs:24`,
  `:44`, `:64`) removes every unkeyed registration of a service and adds the fake, by default with
  the lifetime of the last registration (`:28`), with an explicit lifetime, or as a singleton
  instance; keyed registrations are left alone (`:81`, `:97`). When the host never registered the
  service it throws `InvalidOperationException` naming the fake as stale and leaves the collection
  unchanged (`:87-89`).
- **`CacheInvalidationConventionTestsBase`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/CacheInvalidationConventionTestsBase.cs:20`)
  asserts that every `ICacheInvalidating` type in the mapped Application assemblies implements
  `ICacheInvalidating<TEntity>` with no `CachePrefix` of its own, or is allow-listed (`:10-12`).
  Subclassed by MMCA.ADC
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/CacheInvalidationConventionTests.cs:14`),
  MMCA.Store
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Caching/CacheInvalidationConventionTests.cs:17`)
  and MMCA.Helpdesk
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Caching/HelpdeskCacheInvalidationConventionTests.cs:11`),
  and by the framework's own architecture tests
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Cqrs/Caching/CommonCacheInvalidationConventionTests.cs:11`).
- **`ProcessTimeoutConventionTestsBase`**
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/ProcessManagers/ProcessTimeoutConventionTestsBase.cs:18`)
  asserts that every concrete `IProcessTimeoutCommand<T>` declares a stable `[InternalCommandName]`
  and is handled by exactly one `ProcessTimeoutHandlerBase` subclass (`:4-7`), for the process-manager
  primitive of [ADR-143](143-process-manager-primitive.md). Among consumers, subclassed by MMCA.Store only
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/ProcessTimeoutConventionTests.cs:14`);
  the framework's self-test subclasses it privately
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/ProcessManagers/ProcessTimeoutConventionFixtureTests.cs:126`,
  `:131`, `:136`).

The two convention bases are structural (ADR-015), not runtime suites; they are recorded here because
they were added in the same pass as the two helpers.

The same pass added a dependency-outage base to the AppHost test tier, `DependencyOutageTestBase<TFixture>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs:35`). It
belongs to that tier, so it is recorded in [ADR-117](117-apphost-integration-test-base.md), not here.

## Revision (2026-11-23)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and their subclass inventory is unchanged. What moved is the set of bases beside
them, two subclass details, the pin, and the anchors.

1. **Four consumer-host bases ship beside the seven.** `AuthPreferencesTestsBase<TFixture>`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/Identity/AuthPreferencesTestsBase.cs:27`),
   `FallbackAuthorizationTestsBase<TEntryPoint>` (`UiHost/FallbackAuthorizationTestsBase.cs:38`),
   `UiHostHardeningTestsBase<TEntryPoint, TCircuitCeiling>` (`UiHost/UiHostHardeningTestsBase.cs:31`)
   and `AppHostBicepParityTestsBase` (`ServiceDiscovery/AppHostBicepParityTestsBase.cs:30`, text-only,
   `:18`), plus the internal `AppHostBicepEdgeParser` (`ServiceDiscovery/AppHostBicepEdgeParser.cs:13`).
   `AuthPreferencesTestsBase` boots a host like the six, but it guards an Identity module endpoint
   rather than a framework edge contract, so it is listed beside the seven rather than counted among
   them. ADC and Store subclass all four (for example
   `MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/UiHostHardeningTests.cs:20`,
   `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/AppHostBicepParityTests.cs:11`); Helpdesk
   subclasses none. The Decision adoption section and the Related entry now name them.
2. **MMCA.Common's conformance self-tests include the new bases' tests.**
   `ConsumerHostConformanceBasesShapeTests.cs:16`, `ServiceDiscovery/AppHostBicepParityTestsBaseTests.cs:14`
   (private `Probe` `:132`, `LocatorProbe` `:142`), `ServiceDiscovery/AppHostBicepEdgeParserTests.cs:11`
   and `ServiceDiscovery/ServiceDiscoverySamples.cs:9` join the inventory the 2026-10-28 Revision
   listed in full.
3. **Store Catalog adds its own 412 test.** `PreconditionFailed_412_HasProblemDetailsShape`
   (`MMCA.Store/Tests/Integration/MMCA.Store.Catalog.IntegrationTests/Contract/ProblemDetailsContractTests.cs:41`)
   reuses the inherited shape assertion (`:58`), so the "hosts extend the base" bullet names both
   consumers.
4. **The Helpdesk decorator subclass registers webhook delivery inside the pipeline and adds a fact.**
   Its `AddMmcaApplicationPipeline(...)` call also runs `.AddWebhookDelivery()`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs:66-70`),
   and `ComposedPipeline_LeavesNoHandlerUndecorated` (`:73-74`) checks the whole handler set on top of
   the two inherited facts.
5. **The lockstep pin is now 1.315.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.315.0 (`MMCA.ADC/Directory.Packages.props:148`,
   `MMCA.Store/Directory.Packages.props:28`, `MMCA.Helpdesk/Directory.Packages.props:85`), not the
   1.265.1 the 2026-10-28 Revision recorded.
6. Anchors re-verified against current source: `ProblemDetailsContractTestsBase` class `:21`, its
   probes `:54` and `:60`, `AssertProblemDetailsShapeAsync` `:67` (the facts `:30` and `:42` are
   unchanged); `Fixtures/IntegrationTestBase.cs:12`; `DecoratorPipelineOrderTestsBase.cs` `UnwrapChain`
   `:106` and its field scan `:113-116`; the pipeline seal in
   `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:313-339`, with the checks in
   `AddApplicationDecorators` and `AddMmcaApplicationPipeline` at `:134` and `:228`, the seal call
   `:169`, `AddMmcaApplicationPipeline` `:226` and `VerifyDecoratorPipeline` `:263`; the ADC Conference
   412 test `:41` and `:69`; the gateway subclasses' `ActiveHealthChecksExpected` at ADC `:90` and Store
   `:93` and their forwarder replacement at ADC `:104` and Store `:125`; the Helpdesk decorator subclass
   `:37`, its generic arguments `:39-42` and its `Conformance` import `:12`; `MMCA.ADC/MMCA.ADC.CI.slnf:64`
   for the UI.Web tests project; ADC's local `UiRateLimitingTests.cs:19` and
   `BoundedCircuitHandlerTests.cs:16`, still plain `IClassFixture` tests rather than suite subclasses;
   Store's `Pages/Roles/RoleListTests.cs:14` and `RoleEditTests.cs:14`; and the Context
   cross-references `015-architecture-fitness-functions.md:128` and `046-http-api-versioning.md:109`.

## Revision (2026-12-06)

Re-verified against current source. The decision stands: the seven contract bases still ship in
`MMCA.Common.Testing` and every earlier subclass still exists. What moved is graceful-shutdown
adoption, the decorator base's caching switch, a few subclass additions, one factory default, the pin,
and the anchors.

1. **Graceful shutdown is no longer Gateway-only.** Both consumer UI web hosts subclass
   `GracefulShutdownTestsBase<Program>` and override `CreateFactory()` with their Production-pinned UI
   host factory (`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14-16`,
   `MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14-16`); the two
   Gateway subclasses stay bodiless. The base's `CreateFactory()` is virtual with a default
   Production-pinned factory
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/GracefulShutdownTestsBase.cs:32`), so
   a subclass supplies a factory only when its host needs one. No REST service host subclasses it,
   and MMCA.Helpdesk records it as not adopted
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:319`). The
   Decision bullets, the adoption paragraph and the coverage and SQL Server Trade-offs now say so.
2. **The decorator base carries a caching switch.** `UsesQueryCaching` (default `false`,
   `DecoratorPipelineOrderTestsBase.cs:56`) adds the caching pair to the expected command and query
   chains (`:62`, `:78`) and must match the host's `AddQueryCaching()` opt-in, which is itself sealed
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:227`, guard `:229`).
   MMCA.Helpdesk sets it to `true` and calls `AddQueryCaching()` before its pipeline
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs:46`,
   `:63`), and MMCA.Common runs a second collected subclass with caching on,
   `DecoratorPipelineOrderWithQueryCachingTests`
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs:75`).
3. **ADC and Store add the composed-pipeline fact.** Both consumer decorator subclasses now carry
   `ComposedPipeline_LeavesNoHandlerUndecorated`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:58`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:60`),
   so it is no longer Helpdesk-only.
4. **Three more hosts extend the problem-details base** with `Conflict_409_HasProblemDetailsShape`:
   ADC Engagement
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.Engagement.IntegrationTests/Contract/ProblemDetailsContractTests.cs:41`),
   ADC Identity
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:39`)
   and Store Identity
   (`MMCA.Store/Tests/Integration/MMCA.Store.Identity.IntegrationTests/Contract/ProblemDetailsContractTests.cs:36`).
5. **MMCA.Helpdesk subclasses the tenancy fitness base.** `TenantResolutionTests : TenantResolutionTestsBase`
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tenancy/TenantResolutionTests.cs:14`)
   is a third file in that project importing the `Conformance` namespace (`:3`), so the 2026-10-21
   statement that no consumer subclasses `TenantResolutionTestsBase` no longer holds; the Helpdesk
   paragraph and the Related entry now say so. ADC and Store still do not subclass it.
6. **`ServiceHostTestFactory` also exposes the OpenAPI document.** Between `RequireHttpsMetadata`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs:88`) and the
   `ConfigureHost` hook (`:91`) it sets `OpenApi:ExposeOutsideDevelopment` to `true` (`:89`, key at
   `:41`), so a `Testing`-environment host maps its OpenAPI document; the fixed order the 2026-11-12
   Revision records is otherwise unchanged.
7. **The MMCA.Common self-test inventory gains two files**: the detector's composition tests
   (`Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/OpenApiBreakingChangeDetectorCompositionTests.cs:14`)
   and the fallback-authorization base's self-test (`UiHost/FallbackAuthorizationTestsBaseTests.cs:13`).
   The detector's documented breaking-change list (`OpenApiBreakingChangeDetector.cs:6-13`) now also
   names removed enum values, parameters, request bodies and media types, new required parameters
   and request bodies, and changed parameter types; the Trade-offs bullet lists every documented
   kind.
8. **The lockstep pin is now 1.338.0.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk all pin
   `MMCA.Common.Shared` 1.338.0 (`MMCA.ADC/Directory.Packages.props:146`,
   `MMCA.Store/Directory.Packages.props:28`, `MMCA.Helpdesk/Directory.Packages.props:84`), not the
   1.315.0 the 2026-11-23 Revision recorded.
9. Anchors re-verified against current source: `DecoratorPipelineOrderTestsBase.cs` class `:39`,
   `ConfigureServices` `:47`, `UnwrapChain` `:122`, field scan `:129-132`; the pipeline seal in
   `DependencyInjection.cs:368-428` (marker `:372`, `IsPipelineSealed` `:391`, `SealPipeline` `:415`,
   `ThrowIfPipelineSealed` `:418-428`), the seal call `:195`, the guards in `AddApplicationDecorators`
   `:151` and `AddMmcaApplicationPipeline` `:290`, `AddMmcaApplicationPipeline` `:288`,
   `VerifyDecoratorPipeline` `:325`, and `DependencyInjection.ModuleScanning.cs:52`;
   `SqlServerIntegrationTestFixtureBase.cs` class `:41`, environment variables `:91-93`, first client
   `:106`, Respawner `:112` and `:132`, `DisposeAsync` `:137` with the drop at `:226`;
   `OpenApiBreakingChangeDetector.cs` class `:47`, `Detect` `:53`, direction text `:33-37`;
   `MiddlewarePipelineOrderTestsBase.cs:29` (the 2026-10-26 Revision cites `:31`);
   `UiHost/FallbackAuthorizationTestsBase.cs:39`; `ServiceDiscovery/AppHostBicepParityTestsBase.cs:31`;
   the ADC and Store decorator subclasses `:32`; MMCA.Common's `DecoratorPipelineOrderTests.cs:25`; the
   Helpdesk decorator subclass `:38`, generic arguments `:40-43`, pipeline call `:73-77`, fact
   `:80-81`, and its architecture csproj `MMCA.Common.Testing` reference `:25`; the Helpdesk not-adopted
   block `ArchitectureTests.cs:317-321` and `:320-326`; the Store OpenAPI subclasses `:16` and the Store
   Catalog baseline `:31`; and the Context cross-references `015-architecture-fitness-functions.md:160`
   and `046-http-api-versioning.md:112`.

## Revision (2026-12-08)

Re-verified against current source. The decision stands: the seven contract bases, the subclass
inventory and the `ServiceHostTestFactory` order recorded above are unchanged. Only the lockstep pin
moved.

1. **The lockstep pin is now 1.341.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.341.0 (`MMCA.ADC/Directory.Packages.props:146`,
   `MMCA.Store/Directory.Packages.props:28`, `MMCA.Helpdesk/Directory.Packages.props:84`), replacing
   the 1.338.0 the 2026-12-06 Revision and Status sentence record.
2. Anchors re-verified against current source: the three pin anchors above are unchanged in position
   (`Directory.Packages.props:146`, `:28`, `:84`).

## Revision (2026-12-18)

Re-verified against current source. The decision stands: the seven contract bases and the four
consumer-host bases recorded above are unchanged. What moved is the lockstep pin, the
graceful-shutdown inventory (one more subclass, in MMCA.Common), one incomplete Trade-offs list, the
shape of three ADC page-test subclasses, and anchors.

1. **The lockstep pin is now 1.346.0.** On merged `main`, MMCA.ADC, MMCA.Store and MMCA.Helpdesk all
   pin `MMCA.Common.Shared` 1.346.0 (`MMCA.ADC/Directory.Packages.props:146`,
   `MMCA.Store/Directory.Packages.props:28`, `MMCA.Helpdesk/Directory.Packages.props:84`), replacing
   the 1.341.0 the 2026-12-08 Revision and Status sentence record.
2. **The breaking-change list in the Trade-offs is complete.** The detector also reports a removed
   path or operation and a removed response status code
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/OpenApiBreakingChangeDetector.cs:8-9`,
   `OpenApiBreakingChangeKind.cs:7`, `:10`, `:13`), which the bullet omitted although the 2026-12-06
   Revision says it lists every documented kind.
3. **ADC's identity page-test subclasses carry no constructor.** `ConfirmEmailTests` has a single
   `Email` override
   (`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/ConfirmEmailTests.cs:10`,
   `:12`). `RoleListTests` (`Pages/Roles/RoleListTests.cs:17`) and `RoleEditTests`
   (`Pages/Roles/RoleEditTests.cs:19`) carry the overrides the role-admin bases require, and each adds
   one fact of its own on the localized role names (`RoleListTests.cs:31`, `RoleEditTests.cs:34`).
   This supersedes the 2026-10-01 statement that the first two carry a constructor plus overrides.
4. **MMCA.Common runs the graceful-shutdown suite over its UI gallery host.**
   `GalleryGracefulShutdownTests : GracefulShutdownTestsBase<Program>`
   (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.E2E.Tests/Lifetime/GalleryGracefulShutdownTests.cs:14`)
   is a bodiless sealed subclass, present since v1.339.0, that boots the gallery Production-pinned
   through the base's default factory and runs in the UI E2E job
   (`MMCA.Common/.github/workflows/ci.yml:531`). Graceful shutdown therefore has five subclassed
   hosts, and the decorator suite is no longer the only one of the seven MMCA.Common runs as a
   collected subclass; the adoption paragraph and the coverage Trade-off now say so.
5. Anchors re-verified against current source: the runtime-conformance part of the Helpdesk
   not-adopted block in
   `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs` is
   `:318-327` (the whole block is `:273-327`), with the five runtime bases at `:318-323`, graceful shutdown at `:320-321` and the
   three consumer-host bases at `:321-327` (the 2026-12-06 Revision cites `:317-321`, `:319` and
   `:320-326`); the Context cross-reference `015-architecture-fitness-functions.md:175` (was `:160`),
   with `046-http-api-versioning.md:112` unchanged; the cache-invalidation subclasses at
   `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/Caching/CacheInvalidationConventionTests.cs:17`
   (moved from `Cqrs/`) and
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Caching/CacheInvalidationConventionTests.cs:16`;
   the `buildTransitive` pack item at
   `MMCA.Common/Source/Core/MMCA.Common.Shared/MMCA.Common.Shared.csproj:14`; and, in
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs`, the class
   `:32`, `ConfigureWebHost` `:58`, the environment `:36` and `:87`, `ConfigureHost` `:70` and `:91`,
   `Audience` `:49` with the bearer re-point `:97-102`, `RateLimiterPartitionName` `:55` with the
   limiter neutralization `:104-107`, `ConfigureTestServices` `:79` and `:109`, and the
   no-`CreateHost` note `:27-28`.

## Related
ADR-015 (the structural / registration fitness layer this complements; its stated non-goal, "not
runtime behavior", is exactly this ADR's scope, and the two tiers ship as two separate packages),
ADR-014 (the decorator execution order `DecoratorPipelineOrderTestsBase` proves at runtime), ADR-013
(the RFC 9457 ProblemDetails edge contract `ProblemDetailsContractTestsBase` guards), ADR-046 (HTTP
API versioning, whose "shared fitness contract" is one of these bases), ADR-079 (the shared HTTP edge
pipeline, whose own order-checking base ships beside these in the same `Conformance` folder but is not
one of these seven; the folder also holds the no-host tenancy fitness base `TenantResolutionTestsBase`,
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/TenantResolutionTestsBase.cs:27`, which
MMCA.Common's own tests and MMCA.Helpdesk's architecture suite subclass, and the `OpenApiBreakingChangeDetector` the OpenAPI baseline gate uses,
with its `OpenApiBreakingChange` and `OpenApiBreakingChangeKind` result types; its `Identity`,
`UiHost` and `ServiceDiscovery` sub-folders hold the four consumer-host bases
`AuthPreferencesTestsBase`, `FallbackAuthorizationTestsBase`, `UiHostHardeningTestsBase` and
`AppHostBicepParityTestsBase`, also outside the seven),
ADR-016 (lockstep versioning:
a new conformance base reaches consumers only through a release and a full sweep). Package inventory
for the framework lives in `MMCA.Common/FACTS.md`.
