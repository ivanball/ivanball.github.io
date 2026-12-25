# The test pyramid, not the ice-cream cone: 15,000 fast tests, zero Docker

> Series: MMCA.Common · Article #35 (deep-dive) · Pillar P4 · Group G25 · Rubric §14 ·
> Status: grounded in `MMCA.Common/AGENTS.md` (Build & Test and Testing sections),
> `Website/docs-src/governance/common-ArchitectureScorecard.md` (§14, §28),
> `Website/docs-src/adr/058-runtime-conformance-suites-as-a-package.md`,
> `Website/docs-src/adr/063-accessibility-conformance-gate.md`,
> `Website/docs-src/adr/117-apphost-integration-test-base.md`,
> `Website/docs-src/adr/147-test-gaps-risk-ratchets-and-traceability.md`,
> `MMCA.Common/.github/workflows/ci.yml` and its CI run 51640491030, `MMCA.Common/.github/actions/coverage-ratchet/action.yml`,
> `MMCA.Common/FACTS.md`, the `MMCA.Common.Testing*` sources, and
> `Website/docs-src/onboarding/group-29-testing-infrastructure.md`. No em dashes.

**Subtitle:** A suite you run constantly is worth more than a suite you run nervously. Here is how
MMCA.Common keeps more than 15,000 tests per framework leg fast enough to live in the inner loop, with
real-database integration coverage and no Docker in that loop.

---

There is a failure mode that almost every long-lived codebase drifts into, and it has a name: the
ice-cream cone. The pyramid is inverted. A thin layer of unit tests sits at the bottom, and the bulk of
the verification is a fat layer of slow, flaky, Docker-dependent end-to-end tests at the top. The suite
takes twenty minutes, fails intermittently for reasons nobody can reproduce, and developers stop running
it locally because the inner loop is too painful. The tests that were supposed to give you confidence
instead give you a reason to avoid them.

MMCA.Common deliberately builds the right shape. **About 12,700 `[Fact]`/`[Theory]` attributes, nearly
half of them in the Core tests,** form a correct, non-inverted pyramid, with a wide base that runs in
milliseconds and needs no database and no Docker. Expanded into theory data rows, each framework leg of
the CI unit run (`net11.0` and `net10.0`) executes about 16,700 tests (16,719 and 16,714 in the
`build-and-test` jobs of CI run 51640491030). That suite, and the architecture
behind it, is the single most-cited evidence in the framework's testability score: category 14 stands
at **maturity 4 / implementation 9**, carried by the enforced coverage floor and the size of the suite
behind it.

## Why the shape matters more than the count

The test-count number is not the point. The shape is. The rubric (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`,
category 14) describes a healthy pyramid as "many fast unit tests on domain/application, fewer
integration, few E2E," and leads its red flags with "Inverted pyramid (mostly slow E2E), flaky tests,
tests disabled/skipped without tracking."

The reason is the inner loop. A wide base of fast tests is one you run after every change, which means
defects surface in seconds, while you still have the context to fix them. A top-heavy suite is one you
run at the end, in CI, after you have moved on, which means defects surface as a red build an hour later
with no context. Speed is not a vanity metric. It is what determines whether the tests are part of how
you write code or a tax you pay at the end.

## The base: fast, pure, no infrastructure

The wide base of the MMCA.Common pyramid is pure unit tests with no I/O: domain entity factories and
invariants, value objects, the `Result`/`Error` primitives, CQRS handlers with mocked repositories,
FluentValidation validators, and DTO and request mappers. They run in-memory in milliseconds. The
whole reason this layer can be wide is the framework's design: Clean Architecture keeps the Domain framework-pure and the Application layer testable without infrastructure, so the
logic worth testing is reachable without booting a host or touching a database.

Two design choices keep this layer honest. First, time is injected: tests use `FakeTimeProvider` rather
than `DateTime.Now`, so time-dependent logic (audit stamping, outbox eligibility delays) is
deterministic instead of flaky. Second, there is no shared mutable infrastructure to coordinate, so the
tests are isolated and parallelizable by construction.

## The middle: real SQLite, two real databases, still no Docker

Above the base sit the persistence and EF-configuration tests, and this is where the "no Docker" claim
gets interesting. Rather than mock the ORM (which proves nothing about whether your EF model actually
builds) or spin up a SQL Server container (which is slow and adds a runtime dependency to the inner
loop), the framework exercises a **real EF Core stack against embedded SQLite.** That means real model
building: entity configurations, the outbox, repositories, and the multi-data-source resolver are
verified against a real database engine, just a fast embedded one.

The standout here is `MultiSourceSqliteIntegrationTests`, which validates the database-per-service
routing over **two real SQLite databases**, a throwaway GUID-named file per logical source under the
temp directory. It proves the framework's hardest data-architecture claims against actual databases
rather than a stub: entity routing through the unit of work, per-source outbox capture, the collapse of
two logical source names sharing one connection onto a single context, and cross-source navigation
population through `NavigationLoader`. The Data Architecture category, whose evidence list names the same
cross-source degrade convention, scores maturity 4 in the evaluation, and this tier does it all without a
container.

Above that tier, integration tests boot a whole service host through `WebApplicationFactory<Program>`
and hit it over HTTP with a real, resettable database. This is also where the framework's
**ship-the-test-base-as-a-package** decision pays off, which I will come back to.

## The cap, and an orthogonal tier

At the top of the pyramid are the component tests (bUnit, rendering Blazor components in isolation) and
the end-to-end tests (Playwright, driving a real browser). These are deliberately the *thinnest* layer,
the few broad journeys that justify their cost.

Sitting *outside* the pyramid entirely is a fourth, orthogonal tier: the architecture-fitness tests.
They assert structural rules over compiled assemblies (the layer-dependency, domain-purity, and
microservice-extraction rules) and need neither a database nor a browser. They are the cheapest,
fastest tier of all, pure reflection, and they catch a class of regression that no functional test
would.

## Shipped test packages: consumers do not re-invent the harness

Seven of the framework's thirty published NuGet packages are test *infrastructure*, not test code, and this is
how the pyramid stays consistent across three codebases instead of being rebuilt three times:

- `MMCA.Common.Testing`, the integration base: `IntegrationTestBase<TFixture>` supplies a configured
  `HttpClient`, bearer-token management, typed `GetAsync<T>`/`PostAsync<T>`/`PutAsync<T>`/`DeleteAsync`
  helpers, per-test database reset, and a thread-safe ID counter. `JwtTokenGenerator` signs RS256 tokens
  with an embedded dev keypair so tests exercise the same JWKS validation path production runs.
- `MMCA.Common.Testing.E2E`, the Playwright base: browser fixtures, Blazor-aware navigation helpers that
  handle the InteractiveAuto hydration race, Identity page objects, and abstract workflow bases for the
  Login, Register, Profile, Logout, password-reset, authorization and account-deletion journeys (four of
  which close with an axe-core WCAG 2.1 AA assertion), plus user-preferences, pseudo-localization and
  installable-web-app bases and `KeyboardOperabilityTestsBase`, a WCAG 2.1 keyboard gate (skip link,
  focus trap, Escape returning focus to the opener, visible focus) that ADC and Store each subclass once.
- `MMCA.Common.Testing.UI`, the bUnit base: `BunitComponentTestBase` registers MudBlazor's services,
  configures loose JSInterop, and wires real auth doubles so component tests resolve `<AuthorizeView>`
  cascades; the same package ships the `MarkupSnapshot` golden-markup helper, page-test bases for the
  framework's identity pages (`ConfirmEmailPageTestsBase`, `SignInLinkPageTestsBase`,
  `RoleAdminListPageTestsBase<TPage>`, `RoleAdminEditPageTestsBase<TPage>`), list-page and detail-page
  load-state bases (`DataGridListPageTestsBase`, `DetailPageLoadStateTestsBase`), and navigation contract
  bases (`NavigationContractTestsBase`, `NavItemGuardContractTestsBase`).
- `MMCA.Common.Testing.Aspire`, the AppHost base: `AppHostFixtureBase` boots a real AppHost once per
  test collection and waits on each resource's own readiness signal, while `AppHostTestBase<TFixture>`
  hands a test a client bound to a named resource plus typed health, readiness, JWKS, h2c and
  data-source assertions. `DependencyOutageTestBase<TFixture>` builds on the same fixture for
  dependency-outage scenarios.
- `MMCA.Common.Testing.Architecture`, the fitness-rule library: the architecture rules defined once and
  consumed by each repo's thin test suite.
- `MMCA.Common.Testing.Azure`, the Service Bus broker-parity base: `ServiceBusEmulatorFixtureBase` starts
  one warm, image-pinned Azure Service Bus emulator per test collection and owns the one transport host
  every test publishes through, the framework's own Azure Service Bus transport publishing through
  `IMessageBus`, with each startup phase wall-clock bounded so a hang names its phase.
- `MMCA.Common.AI.Testing`, the AI test harness: `ReplayChatClient`, `GoldenReplayTestsBase` and
  `PromptContractPinTestsBase`, keyed on a `PromptContract`'s normalized SHA-256 hash.

```csharp
// A downstream integration test: a few lines of fixture glue, then real HTTP calls.
public sealed class CatalogTests : IntegrationTestBase<CatalogFixture>
{
    public CatalogTests(CatalogFixture fixture) : base(fixture) { }

    [Fact]
    public async Task Get_returns_seeded_product()
    {
        var product = await GetAsync<ProductDto>("/api/products/1");
        product!.Name.Should().Be("Widget");
    }
    // HttpClient, auth token, typed helpers, and per-test DB reset all come from the base.
}
```

The rubric calls this out explicitly under category 14: "Shared test infrastructure (page objects,
fixtures, base classes) reused across consumers, not duplicated." ADC and Store write integration tests
with a few lines of fixture glue instead of re-deriving the HTTP, auth, and reset plumbing. One base
evolves, all consumers inherit the fix.

That first package carries more than an integration base, though. `MMCA.Common.Testing` also ships the
framework's **runtime conformance suites** (ADR-058): abstract contract bases that a consuming host
subclasses to prove it wired the framework correctly. ADR-058 is built around seven of them, one per
runtime contract.

- `ProblemDetailsContractTestsBase<TFixture>` asserts both error-shaping paths, ASP.NET Core model
  validation (400, `application/problem+json` carrying `type`, `traceId`, and `errors`) and the
  framework's `HandleFailure` Result mapping (404), against one shared
  `AssertProblemDetailsShapeAsync` check.
- `OpenApiContractTestsBase<TFixture>` asserts the served `/openapi/v1.json` is OpenAPI 3.x and still
  describes every public resource the host pinned, and, on a host that names a committed baseline,
  fails on any breaking change against it.
- `ServiceInfoVersioningContractTestsBase<TFixture>` drives `/ServiceInfo` at `api-version: 1.0` and
  then `2.0` and checks the deprecated and supported reporting headers.
- `SecurityHeadersTestsBase` probes `/alive` and pins six response headers, including
  `Content-Security-Policy: frame-ancestors 'none'` and an HSTS `max-age`.
- `GracefulShutdownTestsBase<TEntryPoint>` calls a real `IHost.StopAsync` under a bounded token and
  asserts `ApplicationStopping` then `ApplicationStopped` fired.
- `MmcaGatewayHardeningTestsBase<TEntryPoint>` drives a booted gateway through eight edge gates: the
  per-client-IP rate limiter and its bypass list, the tighter named policy on the credential route, a
  correlation id generated when the caller supplies none and echoed when it does, one readiness check
  per downstream service, the active health-probe state of every cluster, and partitioning by the
  forwarded client IP rather than the proxy IP. The probe gate is switchable: by default every cluster
  must carry an enabled active probe, and both consumer gateways override `ActiveHealthChecksExpected`
  to `false`, so on them it asserts that no cluster carries one.
- `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>` resolves the
  decorated handler out of a built provider and walks the constructed object graph, asserting the
  documented nesting order.

The same `Conformance` folder ships five host-level bases beyond those seven
(`AuthPreferencesTestsBase`, `FallbackAuthorizationTestsBase`, `UiHostHardeningTestsBase`,
`AppHostBicepParityTestsBase`, `TenantResolutionTestsBase`), plus the `MiddlewarePipelineOrderTestsBase`
that freezes the request pipeline's middleware order.

This is the boundary against the architecture-fitness tier from the section above. Those rules assert
structure and registration, and their ADR draws that line itself in its trade-offs: "The tests assert
**structure / registration**, not runtime behavior." Fitness functions check shape. These check
behavior, and nothing here is inferred from a registration list. Service hosts boot through
`SqlServerIntegrationTestFixtureBase<TEntryPoint>`, which creates a GUID-named throwaway SQL Server
database, lets the host's own migrate-on-start strategy apply the schema, resets data between tests
with Respawn, and drops the database on disposal. Database-free hosts boot through
`ProductionHostApplicationFactory<TEntryPoint>`: the two YARP gateways, and the UI web heads through
Production-pinned factories such as ADC's `ConferenceUiHostApplicationFactory`, which derives from it.
The base pins `UseEnvironment("Production")` so the production-only branches (restrictive CORS, HSTS
emission) are the ones actually under test, and captures the started `IHost`, because `StopAsync` is not reachable through the `WebApplicationFactory`
surface at all.

The cost of adopting one stays small, which is the point of writing the body once: a subclass supplies
two probe requests, or a path-count floor plus a pinned resource list, or a client factory. The two
gateway shutdown subclasses are single-line declarations with no body, and the two UI web head ones
override only `CreateFactory`. The OpenAPI base's default
assertions run against the live document rather than a checked-in file, so a new controller can never
leave a stale snapshot behind. A subclass that overrides `BaselineDocumentPath` also gets a
breaking-change diff: the live document is compared with a committed baseline by
`OpenApiBreakingChangeDetector`, and the test fails on a breaking change, never on an additive or
documentation-only one. Refreshing that baseline is a deliberate step (`MMCA_UPDATE_OPENAPI_BASELINE=1`
rewrites the file and fails the run, so a regenerating run never passes), and all seven OpenAPI
subclasses in ADC and Store opt in. Those consumers also commit each host's
`openapi/<host>.json` and fail CI on an uncommitted difference, but that is a separate build-time check
each consumer owns, asking whether the contract changed without review rather than whether a booted
host serves a usable one.

Adoption is partial, and that is worth reporting as an inventory rather than a clean sweep. The OpenAPI
guard and the problem-details guard both run on every extracted REST host: four ADC services and three
Store services. Versioning is subclassed once per repo (ADC Conference and Store Catalog), enough to keep
the machinery exercised and no more; Article 44 takes that one apart in detail. Security headers run on
five hosts: the two Gateways, the ADC and Store web heads, and the Helpdesk UI host. Graceful shutdown
runs on four, the two Gateways plus the ADC and Store web heads, and **no REST service host** asserts
that contract. And MMCA.Helpdesk, the minimal reference app, takes what fits a one-service seed: its
architecture suite subclasses `DecoratorPipelineOrderTestsBase`, `MiddlewarePipelineOrderTestsBase` and
`TenantResolutionTestsBase`, and its booted UI host runs `SecurityHeadersTestsBase` and
`UiHostHardeningTestsBase<Program, BoundedCircuitHandler>`, while the service-host HTTP contracts
(problem details, OpenAPI, versioning) stay with the two larger apps. Shipping a base is not the same as gating a host, and the inventory, not the
package list, is the honest answer to "is this contract actually guarded here."

## The AppHost tier: a compiled claim about the composition

There is one file the tiers above never execute: the AppHost. It is the only place that states how a
whole stack fits together, which project resources exist, which database each one owns, which broker they
share, where JWKS discovery points, and the `WaitFor` graph that orders the startup. A solution build
type-checks that file and never runs it, so a resource renamed on one side of a `WithReference` still
compiles. The in-process integration tier boots hosts directly through `WebApplicationFactory`, which is
the point of that tier and also means it never sees the orchestration. The E2E tier does boot a full
stack (ADC's E2E workflow brings the Aspire stack up in CI), but it asserts browser journeys rather than
the wiring contracts, and the deploy path runs it only for UI-affecting changes.
ADR-117 closes that gap as a package rather than a per-repo copy, exercised in the framework's own CI
over a sample AppHost as a required merge check. ADC also boots its real AppHost through the packaged base, in an opt-in outage
tier that derives `AppHostFixtureBase` and `DependencyOutageTestBase`, stops Redis and RabbitMQ one at a
time and asserts its Notification service's probes; that tier runs only when opted in and is neither a
required check nor a deploy gate.

`AppHostFixtureBase` is a collection fixture: it boots the real AppHost once through an
`IDistributedApplicationTestingBuilder`, starts it, waits for the resources to report ready, and hands the
running `DistributedApplication` to every test in the collection. The wait is the design point. "The
application started" only means the orchestrator launched the processes, so the fixture awaits each
resource's own health signal instead: resources that carry a health check are awaited healthy, resources
that carry none can only be awaited Running, and the fixture says which happened rather than pretending
the two are the same. Teardown stops and disposes the application and restores every environment variable
the fixture pushed, so one collection cannot leak key material into the next.

A missing precondition is a skip, not a failure, and that is what keeps the tier honest on a laptop.
`AppHostEnvironmentGate` reads the opt-in variable `MMCA_APPHOST_TESTS` and the default requirement is
that variable plus a container runtime, so the tier is off unless you ask for it; when something is
missing, `SkipReason` carries a sentence a human can act on and nothing is started. The fixture also mints
an ephemeral RS256 keypair into `E2E_JWT_*` when the environment has none, because an Identity resource
without key material answers every request including its liveness probe with a 500, never turns healthy,
and takes every `WaitFor` edge behind it down with it. That failure mode is in the record because it cost
an eight-day red nightly to diagnose.

`AppHostTestBase<TFixture>` then gives a test the two things only a running stack can hand it, an
`HttpClient` bound to a named resource and a resolved connection string, plus typed assertions over the
wiring contracts: `AssertHealthyAsync`, `AssertAliveAsync`, `AssertReadyAsync`, `AssertJwksAsync`,
`AssertH2cAsync`, and `AssertDataSourceAsync`, which checks that the AppHost injected the data-source
connection string the framework's multi-database resolver reads, a logical-name typo that no build and
no in-process tier can see. The probe paths are constants (`/health`, `/alive`, `/health/ready`,
`/.well-known/jwks.json`) mirrored from the framework's own, with a unit test cross-asserting each pair so
a rename cannot silently orphan a probe. One rule is written into the constant's own documentation: a
startup gate probes liveness, never readiness, because a readiness endpoint aggregates downstream checks
and gating startup on it can deadlock the dependency graph.

```csharp
// Illustrative: the consumer names the AppHost, the base owns boot, readiness, skip, and teardown.
public sealed class MyAppHostFixture : AppHostFixtureBase<Projects.MyApp_AppHost>
{
    protected override AppHostEnvironmentRequirement RequiredEnvironment =>
        AppHostEnvironmentRequirement.OptIn | AppHostEnvironmentRequirement.Docker;
}

public sealed class StackSmokeTests(MyAppHostFixture fixture) : AppHostTestBase<MyAppHostFixture>(fixture)
{
    [Fact]
    public async Task Identity_publishes_its_key_set()
    {
        if (!Fixture.IsAvailable)
        {
            Assert.Skip(Fixture.SkipReason!);
        }

        await AssertJwksAsync("identity");
    }
}
```

The skip is written as a branch on purpose. `Assert.SkipWhen` validates its reason before its
condition, and `SkipReason` is null exactly when the stack did start, so the one-line form throws on
every runner able to boot the AppHost; the base class documentation prescribes the branch.

## Accessibility as a shipped test contract

The E2E package carries one more contract, and it is the tier where a published standard turns into a
build failure instead of a review comment. ADR-063 records it: WCAG 2.1 AA ships as a named constant in
`MMCA.Common.Testing.E2E` rather than as a setting each repo retypes.

`AxeOptions.Wcag21Aa` pins every axe scan to exactly four tags, `wcag2a`, `wcag2aa`, `wcag21a`, and
`wcag21aa`: levels A and AA across WCAG 2.0 and 2.1. What is left out is the load-bearing part. axe's
"best-practice" rules are deliberately outside the target, and that exclusion is what makes the check
blockable rather than advisory. Best-practice findings are opinions, A and AA findings are a standard,
and a gate that can go red on an opinion gets demoted to a suggestion within a month.

A violation is a thrown failure, not a report. `AssertNoAccessibilityViolationsAsync` runs axe and
throws `AccessibilityViolationException` carrying each rule's impact, id, help text, and the offending
markup compacted to one line per node, so a red gate points at the element. The package's Identity
workflow bases call it themselves: `UserLoginTestsBase`, `UserRegistrationTestsBase`,
`ProfileManagementTestsBase`, and `PasswordResetTestsBase` each end their journey by asserting against
`AxeOptions.Wcag21Aa`, so an app that subclasses them inherits the scan without writing one. For its own
pages a consumer picks between two helpers on `E2ETestBase`, and the pick is the declaration of which rule
set applies: `ScanAsync` waits for any loading bar to clear and asserts the strict options, `ScanGridAsync`
waits for a seeded data row and asserts with the one recorded exception.

There is exactly one exception, and it exists as a second option value rather than a suppression flag.
`Wcag21AaExceptMudPagerCombobox` carries the same four tags and disables a single rule,
`aria-input-field-name`, for pages whose only combobox is MudBlazor's own `MudTablePager` "rows per
page" select, which gets no accessible name and exposes no `Label` parameter to fix it from app markup.
Every other WCAG 2.1 AA rule still runs on those pages. One named, scoped, recorded exception is the
honest shape here: the caller has to say which contract it is scanning under, and the cost is written
down rather than buried, because the rule is off for the whole page scan and not just for the pager
node.

Enforcement then differs per repo, and precision matters more than a slogan. MMCA.Common scans its own
backend-less gallery across chromium, firefox, and webkit, and all three are required merge checks. ADC
and Store run a chromium-only leg against the full Aspire stack as a deploy gate, and that gate is
scoped to UI changes, so a backend-only or infra-only deploy legitimately skips it: "deployed" does not
always mean "axe ran on this commit". Firefox and webkit run on separate weekly E2E runs instead, and a
cross-browser freshness gate fails a deploy when either engine has no successful run inside a 10-day
window, so cross-engine coverage is enforced by recency rather than per commit. MMCA.Helpdesk adopts
none of it. It pins the package version,
references it from no project, and has no E2E test project at all, so the seed demonstrates the layers
and not this contract.

## Runner and gate: xUnit v3, MTP, and a coverage floor

A detail that trips up people coming from older .NET projects: the suite runs on the **Microsoft Testing
Platform (MTP), not VSTest**, configured in `global.json`, with **xUnit v3**, AwesomeAssertions, and
Moq. To run one class or method you target the project and pass an MTP filter after `--`
(`-- --filter-class "*FooTests*"` or `-- --filter-method "*Pattern*"`). One sharp edge worth knowing: every test
project must contain at least one test or MTP exits with code 8. Each framework leg of the unit run also
floors at `--minimum-expected-tests 11250`, so a discovery or filter regression that leaves only part of
the suite discovered fails the job instead of passing green. Against the roughly 16,700 tests each leg
executes, the floor sits about 5,500 below: a regression that drops a large slice of
the suite fails, while one that drops fewer tests than that still clears it.

And the suite is a real gate, not a suggestion. CI collects coverage via `dotnet-coverage` (which wraps
the MTP run and returns its exit code, so a test failure still fails the build) and **enforces a
coverage floor**: the unit tier must stay at or above **68.3%** line coverage as a regression backstop,
gated on the unit tier alone rather than a gallery-diluted merged report. The unit tier measures
**90.4%** (the `coverage` job of the same CI run), so the floor sits about 22 points below the
suite it guards.

## The ratchet beside the floor: new risk only (ADR-147)

A line floor bounds volume. It says nothing about where untested complexity lands, and a new, branchy,
barely covered method can arrive while the total stays comfortably above 68.3%. ADR-147 adds a second
gate aimed at exactly that: one composite action, `coverage-ratchet`, shared by MMCA.Common, ADC and
Store, that reads Cobertura reports and fails on **new** risk only, measured against committed baselines.

It has two checks. `check: crap` scores each method's CRAP as `cx^2 * (1 - cov)^3 + cx` and fails when a
method missing from the baseline crosses the threshold (30 by default), or when a baselined method's
score rises past its recorded value. `check: entrypoints` fails when a method of an entry-point class
(matched by a regex over the class name, `Controller$` by default) has no line coverage in any report and
is not in its baseline. A stale baseline entry is a warning, never a failure, so improving coverage never
turns a build red and the baselines only shrink. The action fails closed: a missing or unreadable report,
a missing baseline, or zero matched methods is an error, not a pass.

MMCA.Common runs `check: crap` in its `coverage-risk` job, which merges the unit coverage of both
framework legs with the reports of the Testcontainers and emulator tiers and runs the action's own
self-test before the ratchet. Common has no API host of its own, so the entry-point check belongs to the
consumers: ADC and Store each run both checks in their own `coverage-risk` job, against the same action
pinned to a release commit.

`coverage-risk` is a **required** check in all three repos, so a red ratchet blocks the merge. It stays a
separate job, outside the required `coverage` job's `needs`, on purpose: a failed non-required integration
job in a required job's `needs` would skip that job, and a skipped required check posts green, silently
passing the line floor.

## Trade-offs, honestly

The shape is right, but the scorecard names real gaps and one is squarely in the testing story.

- **The UI tier's visual check is markup-deep, not pixel-deep.** The framework ships 46 reusable
  Blazor components in `MMCA.Common.UI`, some with real branching logic (`MobileInfiniteScrollList`,
  for one), and the pyramid carries a fast base layer *for the UI* under them: the
  `MMCA.Common.Testing.UI` bUnit base backs their component tests, a real-browser render-smoke gate
  runs in CI, and a render-snapshot regression tier diffs their markup against committed baselines.
  Category 28 (Front-End Testing) scores maturity 4 / implementation 9 on that evidence. The limit is
  what a snapshot compares: markup structure, not rendered pixels.
- **SQLite is not SQL Server.** The middle tier is fast precisely because it uses SQLite, which means
  SQL-Server-specific behavior (certain query translations, concurrency-token semantics) is validated
  in the inner loop only against an approximation. Common CI adds a SQL Server Testcontainers job that
  asserts row-version concurrency, identity insert and outbox-in-the-same-save against the real engine,
  but that is a container tier outside the fast run. The scorecard's Data Architecture row is candid about the surrounding
  shape: it holds maturity at 4 with implementation at 9, and ADR-018 records the non-SQL engines as
  deliberately latent, with no production entity on them. The trade buys a fast, Docker-free inner loop
  at the cost of needing the consumer apps and CI to cover the SQL-Server-specific paths.
- **The honest limits are mutation testing and the container tiers, not coverage.** The unit tier holds a **68.3%** line-coverage
  floor, enforced in CI, against a measured 90.4%. What holds category 14 below the top band starts with mutation testing: there is none
  on the Core tier, so a green suite proves the lines run, not that every assertion would catch a
  mutant. Two structural gaps sit beside it. The integration tier is only partly a merge gate: Redis,
  RabbitMQ, package consumption and the AppHost tier are required checks, while PostgreSQL, SQL Server,
  the AWS LocalStack, Google Cloud and Azure Service Bus emulator jobs and the Bicep validation run on
  pull requests without blocking a merge. And real-broker
  coverage is only partly gated: all four transports meet a live endpoint (the built-in PostgreSql
  transport against a real PostgreSQL, RabbitMQ against a real broker container, SQS/SNS against
  LocalStack, Azure Service Bus against its emulator), but only the RabbitMQ run is a required check, so
  the other three can go red without stopping a merge. Those are real limits, stated plainly.

None of these argue against the pyramid. They are the cost of keeping the base fast and honest about
what each tier actually proves.

## Apply this even without MMCA

The shape ports to any stack:

1. **Make the base fast enough to run on every save.** No Docker, no network, no shared database in the
   layer you run constantly. If your unit tests need a container, they are not unit tests.
2. **Use a real but embedded database for persistence tests.** A throwaway SQLite file (or your stack's
   equivalent) proves the ORM mapping actually builds without the cost of a container. Mocking the ORM
   proves nothing.
3. **Inject time and other ambient state.** A `FakeTimeProvider`-style swap point turns flaky time-dependent
   tests into deterministic ones.
4. **Ship your test harness, do not copy it.** If you have more than one service, put the fixtures, page
   objects, and base classes in a shared package so every consumer reuses one evolving harness.
5. **Gate it, then ratchet.** A modest coverage floor beats an aspirational target nobody enforces, and a
   committed baseline that only shrinks makes new code meet the bar without a big-bang cleanup of the old.

The rule of thumb is the title: build the pyramid, not the ice-cream cone. A suite you run constantly,
because it is fast and green, is worth more than a comprehensive suite you run nervously, because it is
slow and flaky.

---

**What we covered:** why the pyramid's shape matters more than its count, the fast no-Docker base
(pure unit tests plus `FakeTimeProvider`), the real-SQLite middle tier with two databases in
`MultiSourceSqliteIntegrationTests`, the thin bUnit/Playwright cap and the orthogonal fitness-test tier,
the seven shipped test packages that let consumers reuse the harness, the runtime conformance bases
that prove a really-booted host wired the framework's contracts (ADR-058) and their partial adoption, the
AppHost tier that compiles a claim about the composition itself (ADR-117), WCAG 2.1 AA shipped as a named
axe target with one recorded exception (ADR-063), the xUnit v3 / MTP runner and the CI coverage floor, the
new-risk coverage ratchet beside it (ADR-147), and the UI tier's honest limit: markup-deep snapshots
rather than pixel-deep rendering.

**Next in the series:** soft-delete vs the right to erasure, the GDPR conflict that was this
framework's lowest-scoring category, and the boundary that resolved it.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the Testing section of its
`AGENTS.md`, or `dotnet add package MMCA.Common.Testing` and reuse the integration base in your
own app.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 The Build & Test and Testing sections (`AGENTS.md`) are in the repo; the testability
  score (§14/§28) is the current number in `Website/docs-src/governance/common-ArchitectureScorecard.md`.

*Tags: .NET, Testing, C Sharp, Software Architecture, Test Automation*

*Notes: 2026-12-24: 16,719 (net11.0) and 16,714 (net10.0) tests and 90.4% unit line coverage in Common CI run
51640491030, against the 11,250 floor (`MMCA.Common/.github/workflows/ci.yml:193`); 12,720 `[Fact]`/`[Theory]` under
`MMCA.Common/Tests`, 5,783 in Core (`git grep`); `coverage-risk` is required in all three repos
(`ci.yml:664`, `MMCA.Common/CONTRIBUTING.md:217`, `MMCA.ADC/CONTRIBUTING.md:110`, `MMCA.Store/CONTRIBUTING.md:110`);
46 `.razor` files under `MMCA.Common.UI/Components`. Prior entry (this run, 2026-12-11, against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`), from the /update-medium audit findings
(run wf_8bed0277-173) plus source re-read in this apply pass; supersedes the 2026-11-25 ledger, which carried forward the 2026-10-29, 2026-10-22, 2026-10-08,
2026-10-02 and 2026-09-17 ones).
Changed this run, each re-read here unless marked "audit": suite size about 11,900 `[Fact]`/`[Theory]` attributes (audit: 11,883 in 1,425 files under
`MMCA.Common/Tests`, 5,454 of them under `Tests/Core`, 45.9%, so "nearly half" holds, by `git grep` at Common main `3e329abf`); executed count per
framework leg 15,444 (net11.0) and 15,441 (net10.0) in the `build-and-test` jobs of CI run 48659996745 (2026-12-10, audit via `gh run view`, jobs
149558225487 / 149558225511), which drives the title and subtitle "15,000" (`articles.js` entry 35 carries no count, so no card change). Unit floor
`--minimum-expected-tests 11250` per leg (`MMCA.Common/.github/workflows/ci.yml:193`, re-read; 15,441 - 11,250 = 4,191). Coverage floor 68.3%
(`ci.yml:641` comment, `awk -v m="68.3"` at `:659`, re-read), measured 90.0% by the `coverage` job of run 48659996745 (audit: "Unit line coverage 90.0%
meets the 68.3% floor", job 149563633202), gap about 22 points (prose and trade-off bullet). Conformance: the seven named bases are scoped to ADR-058's set
(`Website/docs-src/adr/058-runtime-conformance-suites-as-a-package.md:14` "four consumer-host bases outside the seven"); `MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/`
also holds `Identity/AuthPreferencesTestsBase.cs`, `UiHost/FallbackAuthorizationTestsBase.cs`, `UiHost/UiHostHardeningTestsBase.cs`,
`ServiceDiscovery/AppHostBicepParityTestsBase.cs`, `TenantResolutionTestsBase.cs` and `MiddlewarePipelineOrderTestsBase.cs` (Glob). Graceful shutdown on four
hosts: the gateways (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/GracefulShutdownTests.cs:9`, `MMCA.Store/Tests/Hosts/MMCA.Store.Gateway.Tests/GracefulShutdownTests.cs:9`,
single-line) and the UI web heads (`MMCA.ADC/Tests/Hosts/MMCA.ADC.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14`, `CreateFactory` override `:16`;
`MMCA.Store/Tests/Hosts/MMCA.Store.UI.Web.Tests/Lifetime/GracefulShutdownTests.cs:14`; ADR-058 `:16`). Security headers on five hosts: ADC Gateway
`SecurityHeadersTests.cs:13`, ADC UI.Web `:18`, Store Gateway `:13`, Store UI.Web `:18`, Helpdesk
`MMCA.Helpdesk/Tests/Hosts/UI/MMCA.Helpdesk.UI.Web.Tests/Hosting/SecurityHeadersTests.cs:13`. Helpdesk adoption: `UiHostHardeningTests.cs:22` (same
folder), Architecture.Tests `DecoratorPipelineOrderTests.cs:39`, `MiddlewarePipelineOrderTests.cs:15`, `Tenancy/TenantResolutionTests.cs:14`; ADR-058 `:15`.
Merge gates: `MMCA.Common/AGENTS.md` CI section lists 12 required contexts, including redis-integration, `RabbitMQ integration (Testcontainers)`,
`Package-mode consumer (pack + local feed)` and `AppHost integration (Aspire.Hosting.Testing)`, with postgresql, sqlserver, aws, gcp, azure integration and
sample-deployment-validate not required (re-read; audit `gh api` branch protection agrees); scorecard row 14 says "only partly a merge gate"
(`Website/docs-src/governance/common-ArchitectureScorecard.md:78`). So the trade-off bullet drops the AppHost gap and the "no required check runs any
transport" clause, and the AppHost section gains "as a required merge check". CI jobs (test command lines): Redis `ci.yml:1125` (job `:1070`), PostgreSQL
`:1185`, RabbitMQ `:1237` (job `:1197`), SQL Server `:1296`, LocalStack `:1356`, GCP `:1422`, Service Bus emulator `:1482`, AppHost `:1557` (job `:1494`);
PostgreSql transport tests `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSqlBrokerTransportTests.cs`. Common `coverage-risk`
job `ci.yml:661-704` ("NOT a required check" `:661`, promote after about ten green runs `:666`, needs `:669`, self-test `:678`, `check: crap` `:698`,
baseline `:704`); ADC `MMCA.ADC/.github/workflows/deploy.yml:1222` (NON-required comment), job `:1229`, pin `:1252` (`# v1.343.0`), crap `:1254`,
entrypoints `:1264`; Store `MMCA.Store/.github/workflows/deploy.yml:991`, job `:998`, crap `:1023`, entrypoints `:1033`. Header: CI run moves to 48659996745.
Carried forward from the 2026-11-25 ledger, not re-read in this pass: packages 30 published (`MMCA.Common/FACTS.md:20`), seven of them
test infrastructure, `MMCA.Common.AI.Testing` (`:37`) and `Testing`, `Testing.Architecture`, `Testing.Aspire`, `Testing.Azure`, `Testing.E2E`, `Testing.UI`
(`:46-51`). E2E bullet gains the account-deletion and installable-web-app bases
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Workflows/Identity/AccountDeletionTestsBase.cs`, `Workflows/Pwa/InstallableWebAppTestsBase.cs`, by
Glob); the four axe calls (audit: `UserLoginTestsBase.cs:82`, `UserRegistrationTestsBase.cs:106`, `ProfileManagementTestsBase.cs:203`,
`PasswordResetTestsBase.cs:88,99`) and the one keyboard subclass per app (audit: ADC `LiveModerationKeyboardTests.cs:24`, Store `CartDrawerKeyboardTests.cs:21`)
carry forward. UI bullet gains `SignInLinkPageTestsBase`, `DataGridListPageTestsBase`, `DetailPageLoadStateTestsBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Pages/`)
and `NavigationContractTestsBase`, `NavItemGuardContractTestsBase` (`Testing.UI/Navigation/`), by Glob. Aspire bullet gains
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`; the AppHost section names ADC's opt-in outage tier
(`MMCA.ADC/Tests/Integration/MMCA.ADC.AppHost.OutageTests/AdcOutageAppHostFixture.cs:17` derives `AppHostFixtureBase<Projects.MMCA_ADC_AppHost>`,
`AdcDependencyOutageTests.cs:23` derives `DependencyOutageTestBase<AdcOutageAppHostFixture>`; Redis and RabbitMQ stopped one at a time, Notification's probes,
`apphost-tests.yml`, not required, not a deploy gate per `MMCA.ADC/AGENTS.md` Testing section). Azure bullet: the fixture owns the framework's own Service
Bus transport host (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:24-25`, `AddAzureServiceBusTransport`
`:347`, `AddBrokerMessaging` `:350`, publishes through `IMessageBus` `:199`), class `:57`, pinned image `:64`, bounded phases `:127`, `:133`, `:136`
(`WaitAsync` at `:217`, `:243`, `:267`); MassTransit is banned (ADR-118, `MMCA.Common/AGENTS.md` Gotchas). Components: 44 `.razor` files under
`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components` (Glob); `MobileCardList` matches nothing in `MMCA.Common/Source` (Grep count 0, see ADR-146),
`Components/Lists/MobileInfiniteScrollList.razor` exists. ADR-147 section: `MMCA.Common/.github/actions/coverage-ratchet/action.yml:1-11` (two checks,
stale entries warn, fails closed), threshold default `:30-33`, entry-point regex default `:34-37`; ADR-147
`Website/docs-src/adr/147-test-gaps-risk-ratchets-and-traceability.md:28-32`, `:38-39`, `:42-44`, `:77`, `:90`.
Re-read this pass and unchanged: scorecard row 14 at 4/9 (`Website/docs-src/governance/common-ArchitectureScorecard.md:78`), evidence 2026-12-08 at
v1.341.0 (`:5`), Maturity 97.3% (319/328) `:9`, Implementation 85.1% (698/820) `:10`; ADR-015's structure/registration trade-off
(`Website/docs-src/adr/015-architecture-fitness-functions.md:170`); Helpdesk pins the `MMCA.Common.Testing*` packages at 1.344.0
(`MMCA.Helpdesk/Directory.Packages.props:93-96`); Production-pinned UI factory `ConferenceUiHostApplicationFactory` (ADC UI.Web `GracefulShutdownTests.cs:16`).
Carried forward, not re-read: categories 28 (row `:92`) and 8 (row `:72`) at 4/9; rubric quotes (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:430,433,440`);
`AppHostFixtureBase.cs:42` and `AppHostTestBase.cs:29`; the OpenAPI baseline, gateway probe gate, deploy-gate and freshness-window anchors of the
2026-10-29 ledger. The illustrative `CatalogTests`
snippet is composed for shape; the base type and helpers are real, and it null-forgives because `GetAsync<T>` returns `Task<T?>` (audit:
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/IntegrationTestBase.cs:50`).*

- Full series index: https://ivanball.github.io/writing.html
