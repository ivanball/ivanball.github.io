# ADR-098: Aspire for Orchestration, Not for Testing or Production Dashboards

## Status
Accepted (2026-08-28). Revised 2026-08-31: the sanctioned nightly AppHost smoke test is implemented, and every
citation below is re-verified against current source. Revised 2026-09-10: the bounded exception is now a
framework tier rather than a one-repo test. `Aspire.Hosting.Testing` is pinned in three repos, both consumers
own an AppHost smoke project, and each of them subclasses the shared `AppHostFixtureBase` from
`MMCA.Common.Testing.Aspire` (ADR-117) instead of calling `DistributedApplicationTestingBuilder` directly, so
the canonical implementation is Common's, not any one app's. Revised 2026-10-01: the per-PR framework AppHost
test job and the extra telemetry cuts are recorded. Revised 2026-10-06: the ADC AppHost's broker is described
as selectable (RabbitMQ or the Service Bus emulator) rather than RabbitMQ only. Revised 2026-10-07: the
consumer AppHost smoke projects and their nightly job are removed, so the bounded exception is MMCA.Common's
blocking framework tier alone (see Revision below). Revised 2026-10-26: the App Insights export path is named
as MMCA.Common.Azure's `AddAzureMonitorExporter` rather than a bare `UseAzureMonitor` call. Amended
2026-11-12: Context inventories the shared AppHost helpers (`WithMmcaServiceInfrastructure`, `WithUiLinks`,
`WithIssuer` and the two E2E render-mode switches) and their adopters. Revised 2026-11-23: MMCA.ADC's opt-in
AppHost outage tier is recorded as a non-gating extension of the bounded exception, service endpoints are
described as internal rather than external, Store is added as an adopter of `WithUiLinks` and `WithIssuer`,
the cross-service freshness deploy gate is named, `AddAzureMonitorExporter` is cited in
`MMCA.Common.Azure.Startup` (type-forwarded by `MMCA.Common.Azure`). Records two standing divergences from the
default .NET Aspire path as decisions rather than as gaps. Both parts describe what the four repos already do,
with the single bounded exception recorded in Decision 1, and the value of writing them down is that a reader
(or a new module author) stops treating each absence as an oversight to be closed. Revised 2026-12-02
(MMCA.Common v1.329.0): `MMCA.Common.Azure` no longer type-forwards `AzureMonitorExporterExtensions`
(`MMCA.Common/CHANGELOG.md`); Decision 2 cites the package reference instead, and the Revision (2026-11-23)
item 5 stays as recorded. Revised 2026-12-08: the `apphost-testing` job is recorded as a required MMCA.Common
merge check whose sample AppHost also runs a container outage scenario, the ADC cross-service tier is recorded
as a required pull-request check as well as a weeknight run. Revised 2026-12-18: the alert windows behind the
300-second metric export interval are recorded as fifteen minutes or longer rather than five, the note that
the `apphost-testing` job's comment is stale is removed because that comment now states the required check.
Revised 2027-01-01: the ADC outage tier is recorded as also
asserting that Identity's outbox fills during a broker outage and drains after it, the ADC cross-service tier
as four services on five host instances with a Redis backplane, and the first Trade-off names the static
source-text checks that gate parts of each AppHost's wiring and the required ADC check that compiles its
AppHost and the outage tier without running them.

## Context
Aspire is used on exactly two surfaces here.

**Orchestration.** Each app has an AppHost that composes the local stack from one file: ADC's
provisions a persistent SQL Server container, one database per service, Redis and a message broker
(RabbitMQ by default, or the Azure Service Bus emulator when `ADC_BROKER=servicebus`), then the four
services, the Gateway and the Blazor UI
(`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, SQL, the four databases, Redis, the broker selection with the `AddSelectedBroker` call); `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`
is the same shape over its three services. Service discovery and health-based startup ordering come from Aspire's resource
model rather than from hand-written wiring.

The repeated per-resource wiring is a set of `MMCA.Common.Aspire.Hosting` helpers:

- `WithMmcaServiceInfrastructure`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`)
  gives a service its own database through `WithSQLServerDataSource` (reference, wait and `DataSources__{logicalName}__SQLServerConnectionString`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`, body), a
  reference to the cache, the selected broker, waits on the cache and the mail server, and the
  liveness probe its explicit `ServiceEndpointProfile` selects (ADR-012)
  (`ServiceInfrastructureExtensions.cs`, the liveness-only note). The service's
  endpoints stay internal: only the gateway and UI helpers mark endpoints external, and a host that
  needs a service reachable directly chains `WithExternalHttpEndpoints()` itself. It
  references no project resource, so cross-service edges stay in each AppHost. Adopters:
  every service resource in both AppHosts
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`; `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`).
- `WithUiLinks`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/IdentityLinkExtensions.cs`) sets the
  Identity resource's OAuth UI base URL and its password-reset, email-confirmation and sign-in links
  from the UI's `https` endpoint, adding no reference and no wait; both AppHosts adopt it
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`).
- `WithIssuer` (`IdentityLinkExtensions.cs`) sets the Identity resource's `Jwt__Issuer` to the
  gateway's `https` endpoint; both AppHosts adopt it
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`).
- `WithE2eForceServer` and `WithE2eForceWebAssembly` (`Extensions.cs`) forward the E2E
  render-mode switches to the UI resource; [ADR-056](056-blazor-render-mode-strategy.md) describes them.

**Service defaults.** Every host calls `AddServiceDefaults`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`), which wires OpenTelemetry, the
default health checks, warm-up readiness (ADR-025), service discovery and the Polly HTTP defaults
(ADR-009), with `MapDefaultEndpoints`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`) adding `/health`,
the live-only `/alive` and the readiness probe `/health/ready` that ACA
ingress holds traffic behind.

Aspire offers two further things this workspace does **not** adopt, and both read from the outside
like an unfinished adoption:

1. `DistributedApplicationTestingBuilder` (the `Aspire.Hosting.Testing` package), which boots the
   whole app model in a test process. No per-service or cross-service integration tier uses it.
   The only project that references it directly is the framework's own AppHost testing package, the
   bounded exception Decision 1 sanctions. That package has its own per-PR test project over a
   sample AppHost, taking it by `ProjectReference` rather than a direct package reference
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests/MMCA.Common.Testing.Aspire.AppHostTests.csproj`, run by the blocking `apphost-testing` job at `MMCA.Common/.github/workflows/ci.yml`, the
   blocking note, the `MMCA_APPHOST_TESTS` opt-in, set, and a
   required merge check per `MMCA.Common/AGENTS.md`). The
   package is pinned in MMCA.Common only (`MMCA.Common/Directory.Packages.props`) and referenced
   by `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/MMCA.Common.Testing.Aspire.csproj`,
   which owns the only `DistributedApplicationTestingBuilder.CreateAsync` call in the workspace
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Fixtures/AppHostFixtureBase.Generic.cs`).
   One consumer takes that package: MMCA.ADC's opt-in AppHost outage tier
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/MMCA.ADC.AppHost.OutageTests.csproj`),
   whose fixture subclasses the shared base
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcOutageAppHostFixture.cs`) and so
   reaches the testing builder only through it (Decision 1 records where that tier sits).
2. The Azure Container Apps Aspire dashboard, the hosted version of the local dashboard, for looking
   at a deployed environment. No ACA dashboard resource or property exists in ADC's infrastructure.

Neither the bounded use nor the outright absence is an accident, but until this record neither had a
written basis, which is exactly how an incidental gap and a deliberate choice become
indistinguishable.

## Decision

### 1. Integration testing stays `WebApplicationFactory` plus Testcontainers

The per-service and cross-service tiers keep their shape, and `DistributedApplicationTestingBuilder`
stays out of them (the AppHost tiers that do reach it are the bounded exception recorded below).

- **Per-service tier: one in-process host, real SQL, mocked cross-service edges.** Seven fixtures
  subclass the framework's `SqlServerIntegrationTestFixtureBase<TEntryPoint>`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/SqlServerIntegrationTestFixtureBase.cs`): four
  in ADC (`Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestFixture.cs`, and the Conference / Engagement / Notification siblings) and three in Store
  (Catalog, Identity, Sales).
- **Cross-service tier: several real hosts, a real broker, real containers.** ADC's `CrossServiceFixture`
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs`)
  extends the shared `CrossServiceFixtureBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/CrossServiceFixtureBase.cs`). Its
  `BootHostsAsync` boots four services as five host instances (Identity, Engagement, Conference and
  two Notification replicas), each service on its own database, against Testcontainers SQL Server and
  RabbitMQ plus a Redis container that is the replicas' SignalR backplane
  (`MMCA.ADC.CrossService.IntegrationTests.csproj`). It exercises the outbox to broker to
  consumer round-trip, a genuine Conference to Engagement gRPC read and the hub fan-out between the
  two replicas. Store has the same kind of tier over two hosts, Catalog and Sales
  (`MMCA.Store/Tests/Integration/MMCA.Store.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs`).
- **The deferral is already on the record and stays.** The rework plan that produced these tiers
  states it in one line: Aspire's testing builder is deferred to the Playwright E2E lane, as too
  heavy for the integration tier and overlapping E2E
  (`Website/docs-src/guides/adc-IntegrationTestReworkPlan.md`).

Two properties of the hosts make the choice load-bearing rather than a preference.

**Hosts snapshot their configuration at configure time.** Each host reads its connection string,
`MessageBus` provider and JWT settings from `builder.Configuration` **before** `builder.Build()`,
which is before a `WebApplicationFactory`'s `ConfigureAppConfiguration` deltas apply, so in-memory
config injected through the factory arrives too late and **process environment variables are the only
override channel these hosts honour** (`CrossServiceFixtureBase.cs`, the same contract stated on
the per-service base at `SqlServerIntegrationTestFixtureBase.cs`). The consequence is
concrete: the one genuinely per-host key is the connection string, so hosts must be booted strictly
sequentially with the environment mutated between boots (`CrossServiceFixtureBase.cs`). A
harness that owns the app model has to own that channel too, and the fixtures that already own it are
the ones being replaced.

**The AppHost is not a local test dependency.** `dotnet run` on the AppHost stalls in a
non-interactive shell on a developer box and has to be launched interactively
(`MMCA.ADC/AGENTS.md`). In CI, where Docker is available, it does come up, and that is precisely
the E2E lane (`MMCA.ADC/.github/workflows/e2e.yml`). So an app-model integration tier would be a
CI-only tier duplicating the coverage of a CI-only tier that already exists, while removing the fast
loop the current fixtures give.

**One sanctioned exception is allowed, and it is bounded on purpose:** an AppHost test tier that
brings an app model up and probes the composition, kept out of every consumer's gating path. Its job
is to catch a broken AppHost composition without turning the app model into an integration-test
harness.

ADR-117 turns that exception into a framework tier, which is what keeps it bounded. The boot, the
readiness budget and the opt-in gate live once in `MMCA.Common.Testing.Aspire`
(`AppHostFixtureBase.cs`, the generic subclass a consumer names its AppHost through at
`AppHostFixtureBase.Generic.cs`, the assertion base at `AppHostTestBase.cs`), and the tier runs
per pull request in MMCA.Common over a sample AppHost, in the `apphost-testing` job, which is blocking
(no `continue-on-error` in the file; `MMCA.Common/.github/workflows/ci.yml`, the blocking note) and one of the required merge checks on MMCA.Common's `main` (`MMCA.Common/AGENTS.md`, where branch protection is named as the authority). The job sets the framework's
`MMCA_APPHOST_TESTS` opt-in (`ci.yml`); without it the fixture never boots an
orchestrator and every test skips with that reason, which is what a developer machine gets. The
sample AppHost carries two scenarios: a default one that needs no container runtime, and an outage
scenario (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests/SampleOutageTests.cs`, over ADR-117's `DependencyOutageTestBase`) that stops and restarts a SQL Server and a RabbitMQ
container and asserts the sample service's probe answers, which is why the job needs Docker and a
40-minute budget (`ci.yml`). Beyond the probes, the broker case parks one outbox
row during the outage and asserts it pending and then drained after recovery (`SampleOutageTests.cs`), and a stop-and-start case asserts the orchestrator's resource states, stopped
then healthy. Both scenarios compose the sample AppHost, not an app's, and assert
composition, probe answers and the framework's own dependency-outage behavior (the outbox drain the
framework ships), not an app's behavioural coverage, so the required check stays inside the bounded
exception: it gates MMCA.Common's own merges and no consumer's. Neither
consumer carries an AppHost smoke project: each consumer's real AppHost composition is booted by its
`e2e.yml` on every E2E run, including the deploy's chromium `e2e-gate` (`MMCA.ADC/AGENTS.md`, `MMCA.Store/AGENTS.md`, the ADC launch at `MMCA.ADC/.github/workflows/e2e.yml` in the step, the Store launch at `MMCA.Store/.github/workflows/e2e.yml` in the step).

The exception also covers one consumer tier, kept on the same terms. MMCA.ADC's AppHost outage tier
subclasses the shared base over the real ADC AppHost
(`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcOutageAppHostFixture.cs`, its
`IDistributedApplicationTestingBuilder` configuration), runs on throwaway session-lifetime
containers, stops Redis and RabbitMQ in two separate tests
(`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcDependencyOutageTests.cs`), and asserts
what Notification's `/health`, `/health/ready` and `/alive` answer while each is down, and that
`/health` and `/health/ready` answer 200 again after it returns, through ADR-117's `DependencyOutageTestBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`). The
broker test also registers one attendee through the Gateway during the outage, expects a 201, and has
the base assert that Identity's outbox holds a pending row and then drains after the broker returns. It
runs from `MMCA.ADC/.github/workflows/apphost-tests.yml` (dispatch, a weekly Tuesday
schedule, path-filtered pull requests) and is not a required check, not in
`deploy.needs` and not a freshness input; `MMCA.ADC/AGENTS.md` states the same. This
record reads it as an extension, not a reversal: it asserts only how the composed stack behaves under a
dependency outage (probe answers and the outbox holding, then draining, one event), which neither the
per-service tier (one host, no orchestrator) nor the E2E lane (a healthy stack) owns. The registration
is the means of parking an event, not coverage of the registration feature, and no gating path runs the
tier. The required `integration-tests` check does compile it, and the ADC AppHost it references, on every
code pull request (`MMCA.ADC/.github/workflows/deploy.yml`, the "Compile out-of-filter test projects"
step), so a compile break in either blocks the merge. Store has no such tier.

What stays out is the scope, not the assertion count: an app-model tier that starts carrying
behavioural coverage the per-service and E2E tiers already own is a reversal of this record, not an
extension of it.

### 2. Production observability is workspace-based App Insights, not the ACA Aspire dashboard

- **The sink is workspace-based Application Insights**, backed by the existing Log Analytics
  workspace, with telemetry landing in the workspace tables under its PerGB2018 pricing and retention
  (`MMCA.ADC/infra/main.bicep`, the workspace binding); hosts export to it through
  `MMCA.Common.Azure`'s `AddAzureMonitorExporter` (it lives in the `MMCA.Common.Azure.Startup`
  project under the same namespace, which `MMCA.Common.Azure` references at
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`), called after
  `AddServiceDefaults` and wrapping `UseAzureMonitor`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`, the
  ordering guard with its throw, `UseAzureMonitor`), whenever the
  injected connection string is present (`main.bicep`, the injected
  `APPLICATIONINSIGHTS_CONNECTION_STRING` entry).
- **The stream is deliberately thinned, and each cut is priced in the template.** Head-based trace
  sampling keeps 25% (`Telemetry__TracesSampleRatio` = `0.25`); the OpenTelemetry logging
  provider ships `Warning` and above while Serilog still writes `Information` to container stdout; the Gateway's YARP per-request `Information` lines are floored to `Warning`; the two highest-volume instrument groups (`http.client.*` gauges and the `dotnet.*`
  runtime instruments, measured at about 65% of AppMetrics ingestion) are switched off; the whole ASP.NET Core meter family (measured at 73% of workspace ingestion over
  2026-09-22..28, read by no alert) is dropped; Live Metrics is disabled
  (`AzureMonitor__EnableLiveMetrics` = `false`); and the metric export interval is
  stretched from the 60-second default to 300 seconds, cutting roughly 80% of the remaining
  datapoints while the alert windows, none shorter than fifteen minutes, keep the same
  signal.
- **What an operator actually reads is alerts and a workbook, not a live console.** SLO rules ship as
  code (`main.bicep`, and the Gateway availability alert over the web test, all wired to the unconditional action group, its comment), and a
  saved Azure Monitor workbook visualizes the same SLOs per service, which is the
  deployed-environment view (ADR-062, ADR-041).
- **The ACA Aspire dashboard is not provisioned**, and that is the decision rather than a to-do. It is
  ephemeral (no retention behind it), full fidelity (it would be looking at the very stream this
  template thins), and it has no alert or saved-query surface, so it cannot be the thing that pages
  anyone. It stays what it is here: the development-time console the AppHost opens.

## Rationale
- **Test at the boundary that ships.** A service is deployed as its own container app
  (`MMCA.ADC/infra/main.bicep`), configured entirely through
  environment variables. `WebApplicationFactory` plus an environment-variable override channel is a
  closer model of that than an app model the deployment does not use: production topology comes from
  Bicep (`MMCA.ADC/.github/workflows/deploy.yml`), not from the AppHost.
- **The cheapest tier that could have failed.** The per-service tier needs no Docker at all, because
  `AddBrokerMessaging` returns early on the default `InProcess` provider, which is what an absent
  `MessageBus` section resolves to
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, the missing-section
  fallback and the early return, over the `InProcess` default on
  `Messaging/MessageBusSettings.cs`), and only the
  genuinely cross-process flows pay for containers, in a separate workflow outside the deploy chain
  that gates the merge: it runs on every pull request to `main`, where its `cross-service` and
  `servicebus-emulator-smoke` checks are required, and again on weeknights
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, the explanation, the
  required-check note, the pull-request trigger, the cron). The
  deploy waits on no Testcontainers run, but its `cross-service-freshness` step fails a deploy when
  the latest successful run is stale. Booting the whole app model to assert a validation
  error would invert that.
- **Two absences with one cause.** Both parts of this record decline an Aspire feature whose value is
  highest during development and lowest in the lane it would be added to: the testing builder
  duplicates the E2E lane, and the dashboard duplicates a workbook while undoing a cost decision.
- **Cost is the binding observability constraint at this size.** The thinning above is rubric section
  31 work with measured numbers attached, and a full-fidelity dashboard component is the one addition
  that would make those measurements moot.

## Trade-offs
- **Nothing in a gating path below the E2E lane boots a consumer AppHost.** Static tests in each app's
  `CI.slnf` read its `Program.cs` as text and cover parts of the wiring: `AppHostBicepParityTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/ServiceDiscovery/AppHostBicepParityTestsBase.cs`,
  subclassed in both Gateway test projects) keeps the service references in step with the Bicep
  template, and a few assertions pin named calls (`BackgroundHopDeploymentTests` in both apps,
  `HostCompositionTests` in Store). ADC's required `integration-tests` check also compiles its AppHost,
  through the outage-tier project, so wiring that does not compile fails there; Store's required checks
  do not build its AppHost. Any other bad reference or missing environment injection is caught
  by the E2E gate or by a developer, and the E2E gate is ui-scoped and can legitimately skip (ADR-092 records the same
  property for the vitals budget). The framework tier proves the shared base against a sample
  AppHost, not an app's composition. ADC's opt-in outage tier does boot the real ADC AppHost, so a
  composition that cannot start turns that workflow red, but it is not required and gates no deploy;
  Store has no equivalent. Whether a consumer's AppHost starts is therefore
  proven for gating purposes only by the E2E runs
  (scheduled, dispatched and on UI deploys) that boot each consumer's AppHost.
- **The environment-variable channel is global and order-sensitive.** Hosts must boot strictly
  sequentially and every pushed variable has to be restored on disposal
  (`SqlServerIntegrationTestFixtureBase.cs`, the restore on disposal, `CrossServiceFixtureBase.cs`), which is
  fragile in a way an in-memory configuration source would not be. It is the price of the hosts
  reading configuration at configure time, and it is paid in test infrastructure rather than in
  production code.
- **Sampling means a reported request may have no trace.** At 0.25, three of four traces are dropped
  at the head, so an operator investigating a specific user report will often find the request counted
  and not traced (`main.bicep`).
- **The `Warning` floor moves `Information` logs off the queryable path.** They exist in container
  stdout only, so the correlation-id story (ADR-041) is complete only for what the floor
  admits.
- **A 300-second export interval delays metric-driven signal.** No alert rule evaluates a
  window shorter than fifteen minutes (the default at `main.bicep` and the fixed values), so each window holds several export intervals and the design holds, but a metric change
  is not visible in near real time.
- **Neither absence is enforced.** Nothing fails a build if a project adds `Aspire.Hosting.Testing` or
  a dashboard resource: unlike the pins of ADR-016 or the fitness rules of ADR-015, this record is a
  convention, and its only guard is review.
- **Store carries the same posture, and Decision 2's numbers are cited from ADC's template.** The
  knobs match: Store's own bicep sets the same `Telemetry__TracesSampleRatio` of `0.25`
  (`MMCA.Store/infra/main.bicep`), the same `Logging__OpenTelemetry__LogLevel__Default` floor, the same YARP log floor, the same two instrument toggles, the
  same ASP.NET Core meter drop, the same Live Metrics switch-off and the same
  `OTEL_METRIC_EXPORT_INTERVAL`. Only the resource inventory differs, because Store deploys three services rather than
  four, so a reader after an exact line should read Store's template rather than translate ADC's.

## Revision (2026-10-01)
No decision or rationale changed. Two statements were incomplete and are corrected in place. First, the
framework's AppHost testing package is also exercised per PR in MMCA.Common, by the `continue-on-error`
`apphost-testing` job (`MMCA.Common/.github/workflows/ci.yml`, opt-in) over a test project that takes
`MMCA.Common.Testing.Aspire` by `ProjectReference` (`MMCA.Common.Testing.Aspire.AppHostTests.csproj`); it
composes a sample AppHost, not an app's, so it stays inside the bounded exception. Second, the telemetry
thinning in both templates now also floors YARP logs to `Warning`, drops the ASP.NET Core meter family and
disables Live Metrics (`MMCA.ADC/infra/main.bicep`; Store `main.bicep`), which strengthens the cost argument
against a full-fidelity dashboard. The health endpoints are now in `Extensions.Health.cs`,
`AddBrokerMessaging` in `DependencyInjection.Messaging.cs`, and the headless-hang note in
`MMCA.ADC/AGENTS.md`.

## Revision (2026-10-06)
No decision or rationale changed.
- Context said the ADC AppHost provisions "the RabbitMQ broker". The broker is selected at startup:
  RabbitMQ by default, or the Azure Service Bus emulator when `ADC_BROKER=servicebus`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, `AddSelectedBroker`).
- The code references in this ADR were re-checked against the source.
- Every other anchor in the live sections was re-verified against current source and re-pinned: the
  Common package pin, `AppHostFixtureBase`, `CrossServiceFixtureBase`, the AppHost SQL / database /
  Redis lines, `AddBrokerMessaging`, every ADC bicep anchor (App Insights, the seven thinning knobs,
  SLO rules, availability alert, action group, workbook, the four container apps) and the deploy
  step that applies the Bicep template.

## Revision (2026-10-07)
- The consumer AppHost smoke projects and the nightly `apphost-smoke` job in each
  `cross-service-tests.yml` are removed, together with the consumers' `Aspire.Hosting.Testing` pins;
  the package is pinned in MMCA.Common only (`MMCA.Common/Directory.Packages.props`). Each
  consumer's AppHost composition is exercised instead by `e2e.yml`, which boots the real AppHost on
  every E2E run (`MMCA.ADC/AGENTS.md`, `MMCA.Store/AGENTS.md`).
- MMCA.Common's `apphost-testing` job is blocking (no `continue-on-error`) but not a required merge
  check (`MMCA.Common/.github/workflows/ci.yml`), and it remains where the AppHost test base is
  exercised.
- Context item 1, the bounded exception in Decision 1 and the first Trade-off are restated for that
  state. The exception stays bounded to one framework tier over a sample AppHost; the orchestration
  and observability decisions are unchanged.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or trade-off changed: the package is still pinned
in MMCA.Common only (no `Aspire.Hosting.Testing` pin in ADC, Store or Helpdesk), the `apphost-testing` job is
still blocking (no `continue-on-error` in the file) and not a required merge check, and Store's seven thinning
values still match ADC's.
1. The code references in this ADR were re-checked against the source. The unconditional action group is
   unchanged.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or trade-off changed: the package is still pinned
in MMCA.Common only, the `apphost-testing` job is still blocking (no `continue-on-error` in the file) and not
a required merge check, the ACA dashboard is still absent, and Store's seven thinning cuts (eight settings,
the http.client and runtime metric toggles being one cut) still match ADC's. One description moved.
1. Decision 2 said hosts export to App Insights through `UseAzureMonitor`. They call
   `MMCA.Common.Azure`'s `AddAzureMonitorExporter`, which must run after `AddServiceDefaults` and
   wraps `UseAzureMonitor`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureMonitorExporterExtensions.cs`); the bicep comment names the same call (`MMCA.ADC/infra/main.bicep`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or trade-off changed: the `apphost-testing` job is
still blocking (no `continue-on-error` in the file) and not a required merge check, neither consumer carries
an AppHost smoke project, the rework plan still defers the testing builder to the Playwright E2E lane, and the
four ADC services are still separate container apps.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The orchestration and observability decisions are unchanged:
`Aspire.Hosting.Testing` is still pinned in MMCA.Common only and referenced directly only by
`MMCA.Common.Testing.Aspire`, the `apphost-testing` job is still blocking (no `continue-on-error` in the file)
and not a required merge check, neither consumer carries an AppHost smoke project, the ACA dashboard is still
absent, and Store's thinning values still match ADC's. One consumer tier, one helper description, one adopter
list, one gate description and one source path moved.
1. MMCA.ADC adds an opt-in AppHost outage tier that subclasses the shared base over the real ADC
   AppHost (`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcOutageAppHostFixture.cs`), takes `MMCA.Common.Testing.Aspire` as a package (`MMCA.ADC.AppHost.OutageTests.csproj`)
   and runs from `MMCA.ADC/.github/workflows/apphost-tests.yml` outside
   every gate, as ADR-117 already records. Context item 1, the bounded exception in
   Decision 1 and the first Trade-off are restated: the tier is an extension of the exception, not a
   reversal, because it asserts only probe answers under a dependency outage
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`)
   and gates nothing. Store has no such tier: no Store project or props file references
   `MMCA.Common.Testing.Aspire` or `Aspire.Hosting.Testing`.
2. Context said `WithMmcaServiceInfrastructure` gives a service external HTTP endpoints. The
   service's endpoints stay internal; only the gateway and UI helpers mark endpoints external
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`).
3. Context said ADC alone adopts `WithUiLinks` and `WithIssuer`. Store adopts both
   (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`).
4. Rationale said the cross-service tier runs on a nightly rather than in the deploy chain. It runs
   on weeknights (`MMCA.ADC/.github/workflows/cross-service-tests.yml`) and, while no deploy waits
   on it, its recency is a deploy precondition through `cross-service-freshness`.
5. Decision 2 cited `AzureMonitorExporterExtensions.cs` under `MMCA.Common.Azure`. The file lives in
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`, in the `MMCA.Common.Azure` namespace and type-forwarded by `MMCA.Common.Azure`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/TypeForwards.cs`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision, rationale or trade-off changed: `Aspire.Hosting.Testing` is
still pinned in MMCA.Common only and referenced directly only by `MMCA.Common.Testing.Aspire`, the
`apphost-testing` job is still blocking (no `continue-on-error` in the file) and not a required merge check,
the seven per-service fixtures still subclass the shared base, and every ADC and Store thinning value still
reads `0.25`, `Warning`, `Warning`, `true`, `true`, `true`, `false` and `300000`.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The orchestration and observability decisions are unchanged:
`Aspire.Hosting.Testing` is still pinned in MMCA.Common only (no pin in ADC, Store or Helpdesk), the
`apphost-testing` job is still blocking (no `continue-on-error` in the file), the ACA dashboard is still
absent, and every ADC and Store thinning value still reads as the 2026-12-06 revision lists. Two statements
moved. The "not a required merge check" wording inside the earlier revisions is superseded by the live
sections.
1. Decision 1 said the `apphost-testing` job is not a required merge check (Context item 1 cited
   only the job and its blocking note). It is one of MMCA.Common's required checks,
   `AppHost integration (Aspire.Hosting.Testing)` (`MMCA.Common/AGENTS.md`, which name
   branch protection as the authority); v1.339.0 added it to the required-checks lists in
   `CONTRIBUTING.md` and `AGENTS.md` (`MMCA.Common/CHANGELOG.md`). The job's own comment still
   says otherwise (`MMCA.Common/.github/workflows/ci.yml`) and is stale. Decision 1 now also
   records the sample AppHost's outage scenario
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests/SampleOutageTests.cs`),
   which stops and restarts a SQL Server and a RabbitMQ container, so the job needs Docker and a
   40-minute budget (`ci.yml`). Besides probe answers it asserts an outbox row
   pending during a broker outage and drained after recovery (`SampleOutageTests.cs`) and the orchestrator's stopped-then-healthy resource states. The exception
   stays bounded: both scenarios compose the sample AppHost and exercise the framework's own
   dependency-outage behavior, not an app's, and the check gates MMCA.Common's merges, no
   consumer's. The first Trade-off holds as written.
2. Rationale said the ADC cross-service tier runs on a weeknight schedule. It also runs on every pull
   request to `main`, where `cross-service` and `servicebus-emulator-smoke` are required checks
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml`); the weeknight cron and the `cross-service-freshness` deploy gate remain, and no deploy waits on
   the workflow.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The orchestration and observability decisions are unchanged:
`Aspire.Hosting.Testing` is still pinned in MMCA.Common only, the `apphost-testing` job is still blocking and
a required MMCA.Common merge check, and every ADC thinning value still reads as the 2026-12-06 revision lists.
Two statements moved.
1. Decision 2 and the export-interval Trade-off said the alert rules use five-minute windows. No alert
   rule in ADC's template uses a window shorter than fifteen minutes: the SLO rules default to
   `PT15M` for frequency and window (`MMCA.ADC/infra/main.bicep`), the scheduled-query rules,
   which include the outbox and internal-command metric rules, set `PT15M`, and so does the Gateway availability alert; the AI token ceiling and the log ingestion cap use longer ones. The conclusion holds, because a
   fifteen-minute window spans three 300-second export intervals. The template's own comment still
   says five minutes and is stale.
2. Decision 1 no longer says the `apphost-testing` job's comment is stale. The comment now reads
   "BLOCKING and a required merge check" (`MMCA.Common/.github/workflows/ci.yml`), which agrees
   with `MMCA.Common/AGENTS.md`; this supersedes that remark in item 1 of the
   2026-12-08 revision.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The orchestration and observability decisions are unchanged, and the
bounded exception keeps its scope. Four descriptions were incomplete and are corrected in place.
1. Decision 1 said MMCA.ADC's AppHost outage tier asserts only probe answers. Its broker test also
   registers an attendee through the Gateway while RabbitMQ is down (`RegisterOneAttendeeAsync` in
   `MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcDependencyOutageTests.cs`), and the shared
   base asserts a pending row in Identity's outbox during the outage and a drained outbox after recovery
   (`RunOutageAsync` in
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`). The tier
   stays an extension of the exception because every assertion concerns outage behavior and no gate
   runs it; this supersedes the "only probe answers" reason in item 1 of the 2026-11-23 revision. The
   Redis and RabbitMQ outages are separate tests with no fixed order. `/alive` is asserted before and
   during an outage; recovery asserts `/health` and `/health/ready` only.
2. Decision 1 described the cross-service tier as three hosts on SQL Server and RabbitMQ. ADC's
   `CrossServiceFixture.BootHostsAsync` boots Identity, Engagement, Conference and two Notification
   replicas over four databases, with a Redis container as the SignalR backplane
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs`).
   Store's fixture boots two hosts, Catalog and Sales
   (`MMCA.Store/Tests/Integration/MMCA.Store.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs`).
3. The first Trade-off said nothing in a gating path below the E2E lane tests a consumer AppHost's own
   wiring. Nothing there boots one, but static tests in each app's `CI.slnf` read its `Program.cs`:
   `AppHostBicepParityTests` (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs`,
   `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/AppHostBicepParityTests.cs`),
   `BackgroundHopDeploymentTests`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs`,
   `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Deployment/BackgroundHopDeploymentTests.cs`)
   and `HostCompositionTests`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Hosting/HostCompositionTests.cs`).
4. Decision 1 and the first Trade-off did not say that a required ADC check compiles the outage tier.
   The "Compile out-of-filter test projects" step of `integration-tests`
   (`MMCA.ADC/.github/workflows/deploy.yml`) builds `MMCA.ADC.AppHost.OutageTests.csproj`, which
   references the ADC AppHost, on every code pull request and runs nothing. The same step in
   `MMCA.Store/.github/workflows/deploy.yml` builds no project that references Store's AppHost.

## Related
[ADR-041](041-observability-and-telemetry.md) (the shared Aspire OpenTelemetry baseline and the
sampling / metric-toggle knobs this record's production half configures),
[ADR-062](062-slo-alerting-as-code.md) (the alert rules and the workbook that are the deployed-environment
view instead of a dashboard),
[ADR-025](025-startup-warmup-readiness.md) (the readiness gate `AddServiceDefaults` wires, which is
what makes health-based startup ordering meaningful),
[ADR-008](008-service-extraction-topology.md) (the four extracted hosts these tiers and this
orchestration exist to run),
[ADR-006](006-database-per-service.md) (why the fixtures provision one throwaway database per service
rather than one for the app),
[ADR-030](030-startup-sole-migrator.md) (each host applying its own migrations at boot, which is what
lets a fixture start against an empty database),
[ADR-081](081-cost-baseline-deploy-gate.md) (the cost posture the telemetry thinning belongs to),
[ADR-092](092-web-vitals-budget-gate.md) (the E2E lane this record defers app-model coverage to, and
the record of that lane's skip behavior),
[ADR-117](117-apphost-integration-test-base.md) (the framework AppHost fixture base, opt-in gate and
readiness budget that turn this record's bounded exception into a shared framework tier, plus the
`DependencyOutageTestBase` behind MMCA.Common's outage scenario and ADC's opt-in AppHost outage tier).
