# Testing Architecture & Solution Composition

> **Chapter scope note.** The group chapters (`group-01` through `group-29`) document the
> types of the codebase one by one, with the testing types in `group-29`. This chapter covers
> the **5,790** types that live in test projects from the other side, grouped by project purpose and foundational
> infrastructure, not written as one section per `[Fact]`. Individual test methods are cited only
> as worked examples. Cross-reference the group chapters for the production types being tested.
> The counts come from the Roslyn inventory (`00-inventory.md`), which scans
> `MMCA.Common/Source`, `MMCA.Common/Tests`, `MMCA.ADC/Source` and `MMCA.ADC/Tests` only.
> MMCA.Store and MMCA.Helpdesk test types are named in this chapter where
> they carry a decision, but they are not in those totals.

This chapter teaches the complete testing architecture of the MMCA workspace: how the solutions are
sliced, which CI filter sees which tests, how Microsoft Testing Platform differs from VSTest, the
shipped testing-infrastructure NuGet packages, the architecture fitness-function suites that act
as executable governance, the runtime conformance suites that check a really booted host (or, for the order and tenancy ones, its composed pipeline or settings), the
integration and E2E strategies, three worked examples, and the CI gates that decide which tier
blocks which merge or which deploy, including the freshness gates that block on a proof produced
elsewhere, the behavioral gate over the AI session scorer, and the two cross-repo gates that build a
different repo than the one being changed.

---

## 1. Solution composition and the test runner

### Solution files: slnx vs. slnf

The two deployed apps use the same two-file pattern. MMCA.Common and MMCA.Helpdesk ship no `.slnf`
CI subset; Helpdesk keeps its one SQL-gated project in a second `.slnx`:

| File | Purpose |
|---|---|
| `MMCA.Common.slnx` | Full human solution, 29 source projects + 25 test projects (`MMCA.Common/MMCA.Common.slnx`, no `.slnf`) |
| `MMCA.Helpdesk.slnx` | Full seed solution, six test projects, no database needed (no `.slnf`) |
| `MMCA.Helpdesk.Integration.slnx` | One project, `MMCA.Helpdesk.Integration.Tests`, which needs a SQL Server |
| `MMCA.ADC.slnx` | Full human solution, all source + all 32 in-solution test projects (`MMCA.ADC/MMCA.ADC.slnx`) |
| `MMCA.ADC.CI.slnf` | CI fast path, source + unit/architecture/UI/host tests only |
| `MMCA.ADC.Integration.slnf` | SQL-gated per-service integration tests only |
| `MMCA.Store.CI.slnf` / `MMCA.Store.Integration.slnf` | Store's pair, mirroring the ADC split |

`MMCA.ADC.CI.slnf` (`MMCA.ADC/MMCA.ADC.CI.slnf`) includes 36 source projects
and 25 test projects: every per-module unit and
UI suite across Identity, Conference, Engagement and Notification, the AI scoring evaluation suite
`MMCA.ADC.Conference.Scoring.Evaluation.Tests`, plus
`MMCA.ADC.Architecture.Tests`, `MMCA.ADC.Gateway.Tests`, `MMCA.ADC.Services.Tests` and
`MMCA.ADC.UI.Web.Tests`. It deliberately excludes:

- the four per-service integration projects (`MMCA.ADC.{Identity,Conference,Engagement,Notification}.IntegrationTests`)
- the two Testcontainers tiers (`MMCA.ADC.CrossService.IntegrationTests`, `MMCA.ADC.ServiceBusEmulator.IntegrationTests`)
- `Tests/E2E/MMCA.ADC.E2E.Tests`
- the Aspire `AppHost` and the MAUI `MMCA.ADC.UI` project
- `MMCA.ADC.AppHost.OutageTests`, which sits outside `MMCA.ADC.slnx` altogether

Why: the integration tests need a real SQL Server (the `ADC_TEST_SQL_BASE` connection string points
to a SQL Server container that the CI job starts with `docker run`), the Testcontainers tiers need a Docker daemon, and the E2E tests need
the full Aspire stack running. None of that is available in the fast build job, so each is gated by
its own job with its own prerequisites.

**Read the gating carefully, it is easy to state wrongly.** ADC's `integration-tests` job is
**pull-request-only** (`MMCA.ADC/.github/workflows/deploy.yml`, with the reasoning in the comment
above it) and is **not** in the `deploy` job's `needs` list. Its
sibling `build-and-test` is pull-request-only for the same stated reason. The
comment under the `needs` list spells it out: with strict branch protection
the PR validated the exact merge tree, so those jobs are required PR checks rather than push-time
deploy gates, and they are not re-run on the merge push. The required contexts are eleven:
`build-and-test`, `build-and-test-net10`, `supply-chain`, `integration-tests`, `coverage`,
`coverage-risk`, `wasm-payload-budget` and `static-security-scan` from `deploy.yml`, `gitleaks` from
`secret-scan.yml`, and `cross-service` plus `servicebus-emulator-smoke` from `cross-service-tests.yml`
(`MMCA.ADC/CONTRIBUTING.md`; a shorter list in the same file names only six of them).
`coverage` is required but report-only: it merges the tiers into one report and enforces no floor.
The floors run inside `build-and-test` and `integration-tests` (see Coverage
floors in section 7). `coverage-risk` is the ratchet that can fail on new untested code (same section).
`build-and-test-net10` (which sets `MmcaNet: net10.0`)
repeats the build and the `CI.slnf` tests on the permanent .NET 10 line from its own lock files
(`MMCA.ADC/CONTRIBUTING.md`). The integration tier and the E2E runs execute
on `net11.0` only, a gap ADR-141 records as an open item. The same job omits the EF model-drift gate
because both lines share one set of migrations, which the default line checks once
(`Website/docs-src/adr/141-two-framework-lines-from-one-tree.md`).

What actually blocks the deploy is `supply-chain`, `cost-guard`, the `freshness` job with its **four**
steps (`dr-freshness`, `load-freshness`, `cross-service-freshness`, `cross-browser-freshness`),
`foundation`, `build-images`, and two conditional gates: the chromium `e2e-gate` on a UI diff and
`ai-eval-gate`, the paid live judge of the AI session scorer, on a scoring-code diff
(`MMCA.ADC/.github/workflows/deploy.yml`). A backend-only
deploy that touches no scoring code runs no test job on the push, and that is safe by construction: the PR's `build-and-test` is the
test gate, because branch protection enforces admins and requires an up-to-date branch, so the PR run
covers the exact tree that merges and no post-merge job re-runs those tiers (the workflow's own
comments state this). The post-deploy smoke gate is the post-rollout
backstop behind it.
[Rubric §17, DevOps & Deployment]: §17 assesses how consistently CI/CD enforces quality gates; the
two-filter pattern is how the build stays fast on every push while the SQL-dependent tier still has
to be green before a PR can merge at all, and branch protection that binds admins too is how "no production deploy
without test execution" survives both of those optimizations.

**MMCA.Store has the same shape minus `ai-eval-gate`.** Its `deploy` job needs
`[changes, supply-chain, cost-guard, freshness, e2e-gate, foundation, build-images]`
(`MMCA.Store/.github/workflows/deploy.yml`), and its PR `build-and-test` is the test gate under the
same branch protection.

`MMCA.ADC.Integration.slnf` (`MMCA.ADC/MMCA.ADC.Integration.slnf`) contains exactly four
projects, one per service host: Identity, Conference, Engagement and Notification. These are the
per-service `WebApplicationFactory` integration tests. The comment above the integration folder in
`MMCA.ADC/MMCA.ADC.slnx` records where this tier and the two Docker tiers run, and that
the AppHost outage tier sits outside the solution.
`MMCA.Store.Integration.slnf` is the same shape over Catalog, Sales and
Identity (`MMCA.Store/MMCA.Store.Integration.slnf`).

`MMCA.Common.slnx` holds the framework's source projects (the published package list itself is owned
by `MMCA.Common/FACTS.md`): the meta package `MMCA.Common`, eight
Core (`.AI`, `.AI.Anthropic`, `.AI.OpenAI`, `.Shared`, `.Domain`, `.Application`, `.Infrastructure`, `.Passkeys`), five Presentation (`.API`, `.Mcp`, `.Grpc`, `.UI`, `.UI.Web`), and
fifteen Hosting (`.Aspire`, `.Aspire.Hosting`, `.Aws`, `.Azure`, `.Azure.Startup`, `.Gateway`, `.Gcp`, `.ServiceHost`, `.Testing`, `.Testing.Architecture`, `.AI.Testing`, `.Testing.Aspire`, `.Testing.Azure`, `.Testing.E2E`, `.Testing.UI`), plus **twenty-five** test projects. The MAUI package, `MMCA.Common.UI.Maui`, sits **outside the
`.slnx`** on purpose: its MAUI target frameworks (Android, iOS, Mac Catalyst and Windows) cannot build
on the ubuntu runners the solution's CI uses, so it is built and packed by a dedicated windows job
(`build-maui` in `MMCA.Common/.github/workflows/ci.yml`, rationale in the comment above the job, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Twelve test
projects are **also intentionally absent from the `.slnx`** (each runs from its own job in the same
`ci.yml` unless the bullet says otherwise):

- `Tests/Presentation/MMCA.Common.UI.Gallery`, a backend-less Blazor host that renders the real
  sign-in, registration, role-administration and notification pages and a UI-primitives showcase; it
  exists solely to give Playwright something to hit, and has no job of its own: the browser suite
  below starts it in process.
- `Tests/Presentation/MMCA.Common.UI.E2E.Tests`, the axe-core + render-smoke suite that hits
  the Gallery.
- `Tests/Core/MMCA.Common.Infrastructure.Redis.Tests`, which runs `HybridCacheService`, the Redis
  counter store, the Redis fixed-window rate limiter and the live-delivery backplane against a
  real Redis via Testcontainers (so the unit loop needs no Docker).
- `Tests/Performance/MMCA.Common.Benchmarks`, the BenchmarkDotNet suite behind the ADR-060
  performance gate (see section 7).
- `Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests`, which runs the shipped
  `PostgreSQLDbContext` against a real PostgreSQL via Testcontainers, together with the built-in PostgreSql broker transport
  (the framework's own Npgsql transport), each suite on its own container.
- `Tests/Core/MMCA.Common.Infrastructure.SQLServer.Tests`, which runs the shipped
  `SQLServerDbContext` and `DbContextFactory` against a real SQL Server via Testcontainers.
- `Tests/Core/MMCA.Common.Infrastructure.RabbitMq.Tests`, which runs the shared broker conformance
  scenarios against the built-in RabbitMQ broker transport on a real RabbitMQ.
- `Tests/Hosting/MMCA.Common.Azure.ServiceBusEmulator.Tests`, which runs the native Service Bus
  transport of `MMCA.Common.Azure` against the official emulator through `ServiceBusEmulatorFixtureBase`.
- `Tests/Hosting/MMCA.Common.Aws.LocalStack.Tests`, which runs the `MMCA.Common.Aws` adapter against
  LocalStack: the S3-compatible store, the SQS/SNS broker transport, Secrets Manager configuration, the
  DataProtection key ring and SNS push.
- `Tests/Hosting/MMCA.Common.Gcp.Emulator.Tests`, which runs the `MMCA.Common.Gcp` adapter against
  fake-gcs-server (Cloud Storage and the DataProtection key ring) and the Firestore emulator (the FCM
  installation registry).
- `Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests`, which boots a sample AppHost through
  `Aspire.Hosting.Testing`; its two companion sample projects are out of the `.slnx` with it.
- `Tests/Performance/MMCA.Common.LoadTests`, the weekly load tier, which runs from its own workflow
  rather than from `ci.yml` (`MMCA.Common/.github/workflows/load-tests.yml`, section 7).

The exclusions are not all for the same reason, and the comments say which is which. The gallery pair
and the benchmark suite are out so `dotnet test --solution MMCA.Common.slnx` stays fast (no browser
install, no benchmark wall clock); the Redis, PostgreSQL, RabbitMQ, SQL Server,
AWS LocalStack, Google Cloud emulator, Azure Service Bus emulator and AppHost projects are out because they need a **Docker daemon** or a real orchestrator that the
fast unit loop must not require; and the load tier is out because a timing tier on shared runners is a trend
signal rather than a merge gate (`load-tests.yml`). Each runs in its own CI job or workflow,
built by csproj path, for example
`dotnet test --project Tests/Presentation/MMCA.Common.UI.E2E.Tests/MMCA.Common.UI.E2E.Tests.csproj`.
[Rubric §28, Front-End Testing & Quality]: §28 assesses whether UI components have automated
tests; the Gallery + E2E split is the mechanism that adds browser-level coverage without slowing
the primary test loop.

### Microsoft Testing Platform (MTP), not VSTest

All four repos share one `global.json`:

```json
{
  "sdk": {
    "version": "11.0.101",
    "rollForward": "latestFeature"
  },
  "test": {
    "runner": "Microsoft.Testing.Platform"
  }
}
```

(`MMCA.Common/global.json`, identical in `MMCA.ADC/global.json`, `MMCA.Store/global.json` and `MMCA.Helpdesk/global.json`)

The `test` section selects **MTP** as the test runner instead of the legacy VSTest runner. The practical
consequences:

1. **Exit code 8**, if a test project discovers zero tests MTP exits 8, not 0 (a run that stays below
   its floor exits 9). Every CI
   `dotnet test` call but one passes `--minimum-expected-tests` with a floor sized to the tier it runs, so
   a discovery regression is a visible failure rather than a silent skip. In MMCA.Common
   (`MMCA.Common/.github/workflows/ci.yml`) the floors are:

   | Tier | Floor |
   |---|---|
   | The whole solution, run once per target framework by the `build-and-test-tfm` matrix | `11250` |
   | Browser tier | `145` |
   | AppHost tier | `1` |
   | Cross-repo Helpdesk canary | `40` |
   | Redis | `36` |
   | PostgreSQL | `82` |
   | RabbitMQ | `20` |
   | SQL Server | `74` |
   | AWS LocalStack | `48` |
   | Google Cloud emulator | `28` |
   | Azure Service Bus emulator | `24` |

   The last seven are exact, not approximate. Each of those jobs runs its project on `net10.0` and `net11.0`
   in one run and the minimum counts both together, so the number is twice the project's test cases and a run
   that loses a whole framework fails.

   On the ADC side `deploy.yml` holds a solution-wide `6800` for the `CI.slnf` pass
   (the measured total rounded down, so a few deleted
   tests do not trip it while a breakage that drops a whole project does), `650`
   for the `Integration.slnf` pass and `1` for the
   `ai-eval-gate` replay step, whose comment states the reasoning in one line: a filter or discovery
   breakage that runs zero tests must fail here, not report a vacuous pass. The ADC AppHost outage tier carries the same `1`
   (`MMCA.ADC/.github/workflows/apphost-tests.yml`). The cross-service Testcontainers tiers hold floors equal to
   their measured counts (`11` and `3` in ADC, `MMCA.ADC/.github/workflows/cross-service-tests.yml`; `6` and `2` in Store, `MMCA.Store/.github/workflows/cross-service-tests.yml`), the
   full-stack E2E runs hold `223` in ADC (`MMCA.ADC/.github/workflows/e2e.yml`) and `165` in Store
   (`MMCA.Store/.github/workflows/e2e.yml`), each the measured total less the tests that can skip
   themselves at run time, and MMCA.Helpdesk's whole seed solution holds `235`
   (`MMCA.Helpdesk/.github/workflows/ci.yml`). Two MTP behaviours shape those numbers: a skipped
   test counts toward the floor (`MMCA.ADC/.github/workflows/e2e.yml`), and with the retry
   extension the floor is enforced on the first attempt only, because a retry re-runs just the failed
   tests (`MMCA.Store/.github/workflows/e2e.yml`). The one invocation deliberately
   without a floor is the paid live judge of `ai-eval-gate`: without `AI_API_KEY`
   (mapped from the `ANTHROPIC_API_KEY` repository secret) every case skips itself
   dynamically, and a zero-run there must not red a deploy on a repo whose secret is absent.

2. **Filter syntax differs.** You pass a `--` separator and then MTP's own filter flags:
   ```bash
   # Run a single test class
   dotnet test --project Tests/Modules/Identity/MMCA.ADC.Identity.Domain.Tests/MMCA.ADC.Identity.Domain.Tests.csproj \
     -- --filter-class "*UserTests*"

   # Run a single test method
   dotnet test --project Tests/Modules/Identity/MMCA.ADC.Identity.Domain.Tests/MMCA.ADC.Identity.Domain.Tests.csproj \
     -- --filter-method "*Create_WithValidData_ReturnsSuccess*"
   ```
   The flags are `--filter-class` and `--filter-method`; the VSTest form,
   `--filter "FullyQualifiedName~UserTests"`, is accepted too. Always target `--project <csproj>`, never
   a bare directory path. An unknown flag exits 5: the output names it (`Unknown option`), but it also
   says that zero tests ran, so read past the summary. A filter that matches nothing exits 8.

3. **Running compiled test binaries directly.** The integration tests need a reachable SQL Server. CI
   starts one as a container; on a developer machine without one they build but cannot run. The unit
   tests need nothing, and a compiled test binary is itself a runner, so you can start it directly:
   `./bin/Release/net10.0/MMCA.Common.Shared.Tests.exe`. Started this way it takes xUnit's own flags
   (`-class`, `-method`) and rejects `--filter-class`.
   [Rubric §33, Developer Experience & Inner Loop]: §33 assesses the friction of the local
   development cycle; self-running test binaries and the explicit `--minimum-expected-tests`
   guard both reduce "tests silently went away" surprises.

---

## 2. Test project layout

The inventory below is drawn from `00-inventory.md` (test-assembly counts) and the solution
files above. Counts are distinct types per project as reported by the Roslyn inventory scan, not
`[Fact]` counts.

### MMCA.Common, 4,213 test types across 25 in-solution projects + 216 across 12 out-of-solution

**Unit, Core layer**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Shared.Tests` | 75 | Unit tests for the Result pattern, `Error`, `ErrorType`, value objects, DTO contracts, supported cultures |
| `MMCA.Common.Domain.Tests` | 87 | Unit tests for entity hierarchy, aggregate root, domain events, specifications, soft-delete, PII redaction |
| `MMCA.Common.Application.Tests` | 671 | Unit tests for CQRS dispatcher, decorator pipeline, module loader, validators, query pipeline, the exportable-user-data handler base, tenant-scoped cache keys and the entity cache invalidator |
| `MMCA.Common.Infrastructure.Tests` | 1,047 | Unit/integration tests for EF base contexts, outbox processor, repository, caching, JWT generation, JWKS provider, data-source resolver, two-factor and email-confirmation token services, plus the `Scheduling/`, `Persistence/Tenancy/`, `Persistence/AuditTrail/`, `Persistence/InternalCommands/` and hybrid-cache subtrees |
| `MMCA.Common.Infrastructure.Tests.MigrationsFixture` | 1 | A single-type companion project that gives the infrastructure suite a real migrations assembly to point EF at |
| `MMCA.Common.AI.Tests` | 57 | The `MMCA.Common.AI` package's decorator chain over `IChatClient`: `BoundedChatClientTests`, `GuardrailChatClientTests`, `PromptTaggingChatClientTests`, `UsageRecordingChatClientTests`, `PromptContractTests`, `AiSettingsTests`, `AiProviderSelectionTests` and `AiServiceCollectionExtensionsTests`, plus four subtrees: `Providers/` (`AdapterFactoryTests`, `ProviderTagTests`), `Guardrails/` (request redaction, content policy, tool policy, streamed guardrails and their registration), `Evaluation/` (`ReplayChatClientTests`, `RecordedResponsesTests` and the reference golden-replay and prompt-contract suites) and `Text/` (`InvisibleTextTests`), driven by `StubChatClient`, `StubGuardrail` and `StubToolPolicy` in `Fixtures/` (`MMCA.Common/MMCA.Common.slnx`) |
| `MMCA.Common.Passkeys.Tests` | 13 | The tests of the `MMCA.Common.Passkeys` package (`MMCA.Common/MMCA.Common.slnx`) |

**Unit, Presentation layer**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.API.Tests` | 478 | Tests for `ApiControllerBase`, exception handlers, idempotency filter, the shared middleware pipeline of the service hosts, JWKS endpoint, session-cookie auth, CSV export and tenant resolution |
| `MMCA.Common.Mcp.Tests` | 13 | The tests of the `MMCA.Common.Mcp` package (`MMCA.Common/MMCA.Common.slnx`) |
| `MMCA.Common.Grpc.Tests` | 41 | Tests for `GrpcResultExceptionInterceptor`, `JwtForwardingClientInterceptor`, Result to `RpcException` mapping, the wire format and resilience handler (`GrpcWireFormatTests`, `ResilienceHandlerTests`, `ResilienceCircuitBreakerFaultInjectionTests`), and the service-token pair: `ServiceTokenClientInterceptorTests` plus the `Authentication/` subtree (provider, settings, client registration, default-scheme guard and the server-side authentication handler) |
| `MMCA.Common.UI.Tests` | 525 | bUnit component tests for shared Blazor components (login/register forms, nav, theming, notification pages and the notification bell's polling) |
| `MMCA.Common.UI.Web.Tests` | 70 | The Blazor Web host layer: `ServerTokenStorageService`, `BlazorCspPolicyProvider`, the client-config endpoint (`ClientConfig/ClientConfigEndpointTests`), the trusted-caller header (`Security/TrustedCaller*Tests`), the response compression of `UseMmcaBlazorWebPipeline` (`Hosting/BlazorWebCompressionTests`), the UI-host hardening kit (`Hardening/BoundedCircuitHandlerTests`, `Hardening/UiRateLimitingTests`) and the `SameOriginProxy/` and `Pwa/` subtrees |

**Hosting**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Aspire.Tests` | 72 | Tests for `AddServiceDefaults`, health-check registration, `OutboxPollFilterProcessor` telemetry suppression, the warmup readiness gate, metrics/trace-ratio toggles, security headers, the Kestrel endpoint extensions and the `Integrations/HostIntegrationTripwireTests` suite (the Key Vault and data-protection extension tests live in `MMCA.Common.Azure.Startup.Tests`, their siblings in the AWS and Google Cloud suites) |
| `MMCA.Common.Aspire.Hosting.Tests` | 18 | The AppHost-side resource builders the framework ships for consumer AppHosts |
| `MMCA.Common.Azure.Startup.Tests` | 9 | The Azure pieces a host needs before it starts: Key Vault configuration, the DataProtection key ring, the Azure Monitor exporter with its sampler and live metrics, and the package boundary (`AzureStartupPackageBoundaryTests`) |
| `MMCA.Common.ServiceHost.Tests` | 22 | The tests of the `MMCA.Common.ServiceHost` package (`MMCA.Common/MMCA.Common.slnx`) |
| `MMCA.Common.Gateway.Tests` | 24 | The shared YARP gateway kit: the route rate-limit policies, the cluster and active health-check defaults, the connect retry and the header transforms the two app gateways inherit |
| `MMCA.Common.Testing.Tests` | 97 | The framework dogfooding its own shipped test bases and helpers: `DecoratorPipelineOrderTests` and `MiddlewarePipelineOrderTests`, `MmcaGatewayHardeningTestsBaseTests`, `HandlerTestBaseTests`, `CrossServiceFixtureBaseTests`, `DependencyInjectionAssertTests`, `JwtTokenGeneratorTests`, `RateLimiterTestExtensionsTests`, `RecordingHttpForwarderTests` and `TestPollingTests`, plus `CrossServiceHostIsolationTests`, the OpenAPI breaking-change detector (`OpenApiBreakingChangeDetectorTests`, `OpenApiBreakingChangeDetectorParameterTests`, `OpenApiBreakingChangeDetectorCompositionTests`, `OpenApiBreakingChangeDetectorSharedResponseTests`, `OpenApiContractTestsBaseBaselineTests`) and the tenant-resolution conformance pair (`TenantResolutionConformanceTests`, `TenantResolutionTestsBaseTests`) |
| `MMCA.Common.Testing.Aspire.Tests` | 15 | The unit tier over the shipped `MMCA.Common.Testing.Aspire` package: `AppHostReadinessBudgetTests` and `AppHostResourceSelectionTests`, the three precondition gates (`AppHostEnvironmentGateTests`, `DockerAvailabilityTests`, `DeveloperCertificateAvailabilityTests`), `EphemeralRsaKeyPairTests`, `AppHostProbePathsTests` plus the two h2c probe suites, and the `Outages/` suites over the outage budget, commands, expectations and base |
| `MMCA.Common.Testing.Azure.Tests` | 6 | The container-free contract of the shipped `ServiceBusEmulatorFixtureBase`: the emulator image pin, the bounded-phase budgets, the admin-plane connection string, the transport host configuration, the not-started guards and the consumed-message recorder (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/Fixtures/ServiceBusEmulatorFixtureBaseTests.cs`), plus the check that the vendor-boundary rule flags a type naming this adapter (`CloudVendorRulesTests`) |
| `MMCA.Common.Testing.E2E.Tests` | 12 | The browser-free parts of the E2E package: the settings parse (millisecond timeouts read with the invariant culture, and zero, negative or non-finite values fall back to the default: `MMCA.Common/Tests/Hosting/MMCA.Common.Testing.E2E.Tests/Infrastructure/E2ETestConfigurationTests.cs`), the route recorder, snackbar dismissal, local pacing, the MailDev inbox reader and the installable-manifest rules |
| `MMCA.Common.Azure.Tests` | 36 | The Azure adapter package with no Azure resource: the Service Bus transport and emulator detection, Notification Hubs push and device registration, Blob storage, Entra authentication for PostgreSQL, SQL Server and Redis, and the vendor-boundary rules (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/Messaging/AzureServiceBusTransportTests.cs`) |
| `MMCA.Common.Aws.Tests` | 40 | The AWS adapter package with no AWS account: the SQS transport, S3 storage, SNS push and device registration, RDS IAM authentication, Secrets Manager configuration and the DataProtection key ring; the same surface runs against LocalStack in `MMCA.Common.Aws.LocalStack.Tests` (`MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/Messaging/AmazonSqsTransportTests.cs`) |
| `MMCA.Common.Gcp.Tests` | 33 | The Google Cloud adapter package with no project: Cloud Storage, the KMS-encrypted GCS key ring, FCM push and device registration, Secret Manager configuration, Cloud SQL IAM authentication and the telemetry token source; the emulator tier is `MMCA.Common.Gcp.Emulator.Tests` (`MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/Storage/GcsFileStorageServiceTests.cs`) |

**Architecture**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Architecture.Tests` | 751 | Thin subclasses of the shared bases plus the Common-only `*FitnessTests` family, alongside `CommonArchitectureMap` and the fake modules, drifted probes and fixtures the adversarial suites drive (see section 4) |

**Out-of-solution (each run by its own dedicated CI job or workflow)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.UI.Gallery` | 14 | Backend-less Blazor host; renders the real sign-in, registration, role-administration and notification pages and a primitives showcase for Playwright to hit |
| `MMCA.Common.UI.E2E.Tests` | 49 | Playwright axe-core WCAG 2.1 AA scans, render smoke, keyboard and focus indicators, dark mode, web vitals, pseudo-localization, the service worker and the phone layout against the Gallery |
| `MMCA.Common.Infrastructure.Redis.Tests` | 9 | `HybridCacheService` against a real Redis via Testcontainers (storage format fidelity and invalidation across instances, which a mocked `IDistributedCache` cannot show), plus the Redis counter store, the Redis fixed-window rate limiter and the live-delivery backplane |
| `MMCA.Common.Benchmarks` | 15 | BenchmarkDotNet hot-path suite behind the ADR-060 performance gate, including `CommandPipelineBenchmarks` over the decorator pipeline and the transactional save (section 7) |
| `MMCA.Common.Infrastructure.PostgreSQL.Tests` | 24 | `PostgreSQLPersistenceTests` drives the shipped `PostgreSQLDbContext` against a real PostgreSQL container, with its own `PgThing` fixture aggregate and events and a no-op dispatcher (including password-provider authentication through the configured data source), and `PostgreSqlBrokerTransportTests` runs the built-in PostgreSql broker transport against its own PostgreSQL container (header round trip, delayed redelivery, dead letters); other suites cover enumeration filters, the internal-command lane and lease renewal |
| `MMCA.Common.Testing.Aspire.AppHostTests` | 6 | `SampleAppHostFixture`, `SampleAppHostCollection` and `SampleAppHostTests`: a sample AppHost booted through the shipped `MMCA.Common.Testing.Aspire` fixtures, plus the outage scenario `SampleOutageAppHostFixture`, `SampleOutageCollection` and `SampleOutageTests` over `DependencyOutageTestBase` |
| `MMCA.Common.Infrastructure.SQLServer.Tests` | 35 | The shipped `SQLServerDbContext` and `DbContextFactory` against a real SQL Server container: session-scoped `SET IDENTITY_INSERT`, server-issued rowversions, the outbox row landing in the same `SaveChanges` as its aggregate, enumeration filters, owner-routed writes across two databases and webhooks |
| `MMCA.Common.Infrastructure.RabbitMq.Tests` | 10 | The built-in RabbitMQ broker transport against a real RabbitMQ container: fanout, delay-queue redelivery, the error queue, competing consumers and consumer cache eviction |
| `MMCA.Common.Azure.ServiceBusEmulator.Tests` | 10 | The native Service Bus transport of `MMCA.Common.Azure` against the official emulator through `ServiceBusEmulatorFixtureBase`: topology acceptance, subscription forwarding, scheduled redelivery and native dead-lettering |
| `MMCA.Common.Aws.LocalStack.Tests` | 19 | The `MMCA.Common.Aws` adapter against LocalStack over a shared `LocalStackFixture`: S3 file storage, the SQS/SNS broker transport, Secrets Manager configuration, the DataProtection key ring and SNS push |
| `MMCA.Common.Gcp.Emulator.Tests` | 7 | The `MMCA.Common.Gcp` adapter against fake-gcs-server (Cloud Storage file storage and the DataProtection key ring) and the Firestore emulator (the FCM installation registry, with `RecordingFcmMessagingClient` standing in for FCM, which has no emulator) |
| `MMCA.Common.LoadTests` | 18 | The weekly load tier: `OutboxThroughputLoadTests`, `PagedQueryLoadTests` and the `Support/` stack (`LoadStack`, `LoadEngine`, `LoadDatabaseServer`, `PagedQueryFixture`, `LoadItem`, `CountingMessageBus`, `LoadResults`), run once each on a temp-file SQLite database, a SQL Server container and a PostgreSQL container, by `load-tests.yml` rather than `ci.yml` (section 7) |

The totals below cover all 37 MMCA.Common test projects.
Every out-of-solution row runs from its own CI job (the Gallery inside the browser suite's job), or in
the load tier's case its own weekly workflow, and each is described in section 5 or section 7. Keeping them out of the `.slnx` is
deliberate: a tier that needs Docker, a valid development certificate or a wall-clock budget must
not be able to break or slow a plain `dotnet build` of the solution for an engineer who has none of
those.

### MMCA.ADC, 1,358 test types across 32 in-solution projects + 3 in one out-of-solution project

**Unit, per-module, per-layer (Identity module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Identity.Domain.Tests` | 12 | `User` aggregate factory methods, invariants, soft-delete |
| `MMCA.ADC.Identity.Application.Tests` | 42 | Handler and service tests for sign-in and external OAuth, email confirmation, password reset, sign-in links, avatar, preferences, user administration and account deletion, plus the GDPR export path with its per-module sections and the integration-event handlers |
| `MMCA.ADC.Identity.Shared.Tests` | 2 | The module's permission grants (`IdentityPermissionGrantsTests`, `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Shared.Tests/Authorization/IdentityPermissionGrantsTests.cs`) and the role display names (`RoleDisplayNamesTests`) |
| `MMCA.ADC.Identity.API.Tests` | 18 | Controller tests, the module contract and seeder, and the localized error resources |
| `MMCA.ADC.Identity.Infrastructure.Tests` | 12 | EF configuration, the refresh-session model gate, the module seeder and the avatar image processor |
| `MMCA.ADC.Identity.UI.Tests` | 34 | bUnit tests for the profile, users, roles, machine-client and sign-in-link pages, plus route authorization |

**Unit, per-module, per-layer (Conference module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Conference.Domain.Tests` | 42 | Event/Session/Speaker/Sponsor aggregate factories, invariants, domain events |
| `MMCA.ADC.Conference.Application.Tests` | 189 | Handler tests for the Conference controllers' use cases (bulk), including the `Sponsors/` create, update, public-filter and mapper tests, the `Partners/` and `SessionAssets/` subtrees, and the batch event question-answer handler and validator |
| `MMCA.ADC.Conference.Shared.Tests` | 8 | DTO tests (category, event, session, speaker), the current-event defaults and selector, and the Sessionize code format |
| `MMCA.ADC.Conference.API.Tests` | 40 | Controller registration, route tests, `SponsorsControllerTests`, `PartnersControllerTests`, `SessionAssetsControllerTests`, the split event and speaker controllers (`EventLifecycleControllerTests`, `SpeakerLinksControllerTests`, `SpeakerSessionsControllerTests`), `ConferencePermissionGrantsTests`, `EntityExportAuthorizationTests` and the MCP tool registration (`ConferenceMcpToolsTests`) |
| `MMCA.ADC.Conference.Infrastructure.Tests` | 14 | EF entity configuration, module seeding, the Sessionize API client and its settings, the AI session-scoring service, and the score-response guardrail and its registration (`SessionScoreResponseGuardrailTests`, `ConferenceAiGuardrailsRegistrationTests`) |
| `MMCA.ADC.Conference.Scoring.Evaluation.Tests` | 10 | The AI session scorer's behavioural suite: `GoldenReplayTests`, `PromptContractTests`, `SessionScoringPromptContractPinTests` and the opt-in `LiveJudgeTests` (in `CI.slnf`). Its 10 types are inside the 1,358 below; the gate that runs it is in section 7 |
| `MMCA.ADC.Conference.UI.Tests` | 194 | bUnit tests for session/speaker components and dashboards, the organizer pages (sponsors, partners, rooms, questions and others), the public pages and the UI services |

**Unit, per-module, per-layer (Engagement module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Engagement.Domain.Tests` | 14 | The bookmark, `LivePoll`, `SessionQuestion`, badge, `CheckIn`, ticket and erased-user entities, plus `PointsEntry` and the leaderboard opt-in |
| `MMCA.ADC.Engagement.Application.Tests` | 101 | Bookmark, feedback and live-layer handlers, plus the `CheckIns/` subtree (attendee, manual, room and sponsor-visit check-in, badge issue, attendance stats), the `Points/` subtree (awarder, leaderboard, my-points, organizer overview, and the domain/integration-event points handlers) and the `Tickets/` subtree |
| `MMCA.ADC.Engagement.Shared.Tests` | 7 | The badge payload, check-in scope names and settings, the points settings and subject keys, the ticket insight counts and the roster-import result |
| `MMCA.ADC.Engagement.API.Tests` | 18 | Controller surface (bookmarks, live polls and live-poll voting, session questions, check-ins, points, tickets and roster import), ticket-claim rate limiting and the module's permission grants |
| `MMCA.ADC.Engagement.Infrastructure.Tests` | 11 | EF configuration, the bookmark cache eviction and live-channel publish processors, and the TicketLeap roster parser |
| `MMCA.ADC.Engagement.UI.Tests` | 92 | bUnit tests for the conference-day live surfaces (Happening Now, session Live, presenter UI), the QR check-in pages, the points, feedback, ticket and bookmark pages, and `CurrentEventNotificationScopeProviderTests` |

**Unit, per-module (Notification module, API + Application only)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Notification.Application.Tests` | 4 | `AttendeeNotificationRecipientProviderTests`, `UserNotificationExportServiceTests` and `DependencyInjectionTests`, over a shared `Helpers/TestSupport` |
| `MMCA.ADC.Notification.API.Tests` | 1 | `NotificationModuleTests`, the module contract through `ModuleConformanceTestsBase<NotificationModule>` |

**Architecture**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Architecture.Tests` | 111 | Fitness-function classes plus `AdcArchitectureMap` and the `ServiceModels` fixture with its `OwnModel` contributors (see section 4) |

**Hosts and services**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Gateway.Tests` | 11 | YARP route map, the ADR-058 conformance subclasses `SecurityHeadersTests`, `GracefulShutdownTests` and `GatewayHardeningTests` against a Production-pinned Gateway boot, `AppHostBicepParityTests`, which reads the AppHost and the production Bicep as text (see section 4), plus the legal pages, the privacy page's contrast and `robots.txt` |
| `MMCA.ADC.Services.Tests` | 43 | The gRPC services and client adapters between the service hosts (exports, attendees, bookmarks, live channels, ticket invitations, verified users and participants), driven through a `FakeServerCallContext`, plus the broker consumers and their topology against the Bicep, the registration snapshots, output caching and the warmup tasks |
| `MMCA.ADC.UI.Web.Tests` | 12 | The Blazor Web head itself: `SecurityHeadersTests` and `UiRateLimitingTests` against a `ConferenceUiHostApplicationFactory`, plus `UiHostHardeningTests`, `GracefulShutdownTests`, `ForbiddenStatusPageTests`, `BoundedCircuitHandlerTests`, `FallbackAuthorizationTests`, `ClientConfigEndpointTests`, `SerilogBootstrapTests` and the same-origin API proxy suites (in `CI.slnf`) |

**Integration (per-service WebApplicationFactory, in `MMCA.ADC.Integration.slnf` only)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Identity.IntegrationTests` | 58 | Full HTTP tests of the Identity service host against real SQL Server; auth flows, OAuth challenges, attendee/organizer access, outbox fidelity |
| `MMCA.ADC.Conference.IntegrationTests` | 65 | Full HTTP tests of the Conference service host, plus its 409-conflict ProblemDetails extension and the versioning contract |
| `MMCA.ADC.Engagement.IntegrationTests` | 37 | Full HTTP tests of the Engagement service host, including the check-in authorization and scan, room-check-in and sponsor-visit round trips and the points award round trip |
| `MMCA.ADC.Notification.IntegrationTests` | 14 | Full HTTP tests of the Notification service host, including its problem-details and OpenAPI contract subclasses |

**Testcontainers tiers (in `MMCA.ADC.slnx` but in neither `.slnf`; need Docker)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.CrossService.IntegrationTests` | 13 | Boots the four REST hosts in one process (Notification as two replicas) against real SQL Server, RabbitMQ and Redis containers; exercises the genuine outbox to broker to consumer round-trip, the Conference to Engagement gRPC read and a hub push across the Redis backplane (`TwoReplicaHubFanOutTests`) |
| `MMCA.ADC.ServiceBusEmulator.IntegrationTests` | 3 | Service Bus transport smoke against the official Azure Service Bus emulator (broker parity), on the shipped `ServiceBusEmulatorFixtureBase` |

**E2E (in `MMCA.ADC.slnx` but excluded from both `.slnf` filters)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.E2E.Tests` | 126 | Playwright browser-automation tests across login, register, password reset, conference browsing, organizer management, bookmark and live flows, plus the 52-scan `AccessibilityTests` suite (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/AccessibilityTests.cs`, 52 `[Fact]` methods, each one `ScanAsync`/`ScanGridAsync` call); requires the Aspire stack running |

**Out-of-solution (opt-in, run only by `apphost-tests.yml`)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.AppHost.OutageTests` | 3 | Boots the real AppHost through Aspire's testing builder, stops Redis and then RabbitMQ, and asserts what Notification's health endpoints answer during and after each outage (`MMCA.ADC/.github/workflows/apphost-tests.yml`, section 5) |

### Test-type totals

- **MMCA.Common:** the 25 in-solution projects sum to 75 + 87 + 671 + 1,047 + 1 + 57 + 13 (Core) + 478 +
  13 + 41 + 525 + 70 (Presentation) + 72 + 18 + 24 + 40 + 36 + 9 + 33 + 22 + 97 + 15 + 6 + 12 (Hosting) +
  751 (architecture) = **4,213**; the 12 out-of-solution projects add 14 + 49 + 9 + 15 + 24 + 6 + 35 + 19 +
  7 + 18 + 10 + 10 = **216**, for **4,429**.
- **MMCA.ADC:** 120 (Identity) + 497 (Conference, incl. the 10-type scoring evaluation suite) + 243 (Engagement) + 5 (Notification) + 111
  (architecture) + 174 (four integration projects) + 16 (two Testcontainers tiers) + 11 (Gateway) + 43
  (Services) + 12 (UI.Web) + 126 (E2E) = **1,358** in the solution. The one out-of-solution project,
  `MMCA.ADC.AppHost.OutageTests` (3 types, run by `apphost-tests.yml`, section 5), brings MMCA.ADC to
  **1,361**.
- **Combined test projects: 5,790.** Separately, the six shipped testing packages contribute
  another **277** types (`MMCA.Common.Testing` 50, `.Testing.Architecture` 134, `.Testing.Aspire` 16, `.Testing.Azure` 2, `.Testing.E2E` 41, `.Testing.UI` 34; `00-inventory.md`): those are shipped product, not tests, which is why they are
  counted apart. The inventory also lists `MMCA.Common.AI.Testing` (10 types, `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/`), which ships beside the AI package rather
  than in this family and is not in the 277.

[Rubric §14, Testability & Test Strategy]: §14 assesses the breadth and meaningfulness of the
test suite across all layers; the project layout above, unit per layer, arch per repo,
integration per service, Testcontainers for the cross-service round-trip, E2E for browser flows,
demonstrates deliberate stratification rather than a single catch-all integration tier.

---

## 3. Shipped testing-infrastructure packages

MMCA.Common ships **six** of its thirty packages as general testing infrastructure that downstream
apps consume as NuGet references rather than writing their own harness (`MMCA.Common/FACTS.md`; a seventh, `MMCA.Common.AI.Testing`, is the language-model replay harness covered in
[group-27](group-27-common-ai-integration.md)):

- `MMCA.Common.Testing` (50 types), integration-test base, JWT generator, SQL fixture base, handler
  scaffold, entity builders, the `RegistrationGraphSnapshot` serializer that renders a service
  collection as one stable line per registration so two registration mechanisms can be compared by
  the graph they produce
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Registrations/RegistrationGraphSnapshot.cs`),
  and the runtime conformance bases (this section).
- `MMCA.Common.Testing.E2E` (41 types), Playwright fixtures, Blazor nav helpers, Identity,
  Preferences, Globalization, Accessibility and Pwa workflow bases, six page objects, the `AxeOptions` accessibility
  contract, the `AuthOutcomeRules` post-submit classifier, and a web-vitals collector plus its
  page extension (`WebVitalsCollector.cs`, `WebVitalsPageExtensions.cs`) (this section).
- `MMCA.Common.Testing.UI` (34 types), bUnit component-test base, MudBlazor provider harness, HTTP
  test doubles, an error-summary helper and a markup snapshot helper (this section; see the bUnit
  worked example in section 6).
- `MMCA.Common.Testing.Architecture` (134 types), the shared architecture fitness-function rule library (on its own metadata-based engine)
  plus 92 abstract test bases (covered in section 4, where each repo's `*.Architecture.Tests` consumes it).
- `MMCA.Common.Testing.Aspire` (16 types), the AppHost boot fixture, its readiness budget, the
  Docker/certificate/environment preconditions, the wiring probes and the dependency-outage test base
  (this section).
- `MMCA.Common.Testing.Azure` (2 types), chiefly `ServiceBusEmulatorFixtureBase`, the Azure Service Bus emulator
  fixture with its pinned 2.x emulator image
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs`),
  unit-tested by the in-solution `MMCA.Common.Testing.Azure.Tests` (this section).

### MMCA.Common.Testing

`MMCA.Common/Source/Hosting/MMCA.Common.Testing/`, 50 types, shipped as `MMCA.Common.Testing`.

#### `IIntegrationTestFixture`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/IIntegrationTestFixture.cs`

The shared contract between a `WebApplicationFactory` fixture and `IntegrationTestBase<TFixture>`.
Two members: `CreateClient()` returns an `HttpClient` configured for the test server, and
`ResetDatabaseAsync()` resets the database between tests. The doc comment
(`IIntegrationTestFixture.cs`) explicitly notes that fixtures for database-per-service hosts
must reset **every** relational source by enumerating `IEntityDataSourceRegistry` and
`IDataSourceResolver`, this is the database-per-microservice
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) implication for test
cleanup. `SqlServerIntegrationTestFixtureBase<TEntryPoint>` (below) does that work for the SQL Server
hosts: it opens a `SqlConnection` to its database, and to each per-source database when
`UseDatabasePerDataSource` is on, and calls `Respawner.ResetAsync`.

#### `IntegrationTestBase<TFixture>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/IntegrationTestBase.cs`

The abstract base class for per-service integration tests. Generic on `TFixture :
IIntegrationTestFixture`. Implements xUnit v3's `IAsyncLifetime`:

- `InitializeAsync()` calls `Fixture.ResetDatabaseAsync()` before each test, so tests always start
  from a clean database state.
- `DisposeAsync()` disposes the test `HttpClient` after each test.
- `SetBearerToken(string token)` writes a `Bearer` `Authorization` header onto `Client`.
- `ClearAuthentication()` removes it.
- `GetAsync<T>`, `PostAsync<T>`, `PutAsync<T>`, `PutAsync` (no body), `DeleteAsync`, typed HTTP
  helpers.
- `NextId()`, thread-safe `Interlocked.Increment` over a static counter starting at 1000, giving tests unique integer IDs without collisions under parallel execution.

Downstream projects extend this by adding role helpers. For example,
`IdentityIntegrationTestBase` (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestBase.cs`)
adds `AuthenticateAsOrganizer(userId)`, `AuthenticateAsAttendee(userId)`, and
`AuthenticateAsSpeaker(userId, speakerId)`, each calls
`SetBearerToken(JwtTokenGenerator.GenerateToken(...))`.

#### `SqlServerIntegrationTestFixtureBase<TEntryPoint>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/SqlServerIntegrationTestFixtureBase.cs`

The shared implementation of `IIntegrationTestFixture` for a service host backed by a throwaway SQL
Server database. It owns the whole lifecycle, so a consumer's fixture is only the host-specific
delta (see section 5 for the walkthrough). Two abstract members name the repo's conventions:
`SqlBaseEnvironmentVariable` (e.g. `ADC_TEST_SQL_BASE`) and `DatabaseNamePrefix`;
one abstract `CreateFactory()` supplies the `WebApplicationFactory`, and one virtual
`ConfigureTestEnvironment` pushes host-specific settings. The host runs in the `Testing` environment,
every declared `DataSources` entry is pointed at the throwaway database (or at one database per source
when `UseDatabasePerDataSource` is overridden to `true`), and because those settings travel through
process environment variables, fixtures boot one at a time behind a gate (`EnvironmentGateTimeout`, 30
minutes).

#### `ProductionHostApplicationFactory<TEntryPoint>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ProductionHostApplicationFactory.cs`

The database-free boot path. Its `CreateHost` override pins `UseEnvironment("Production")` so the tests exercise the branches a default `Development` boot skips (restrictive CORS,
HSTS emission), and it captures the started `IHost` in `StartedHost`
because `IHost.StopAsync` is not reachable through the `WebApplicationFactory` surface. That capture
is what makes the graceful-shutdown suite possible.

#### `HandlerTestBase<THandler>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/HandlerTestBase.cs`

A reusable Moq scaffold for command/query handler unit tests, so no test class repeats the
`Mock<IUnitOfWork>` plus `GetRepository` wiring plus `SaveChangesAsync` setup. The constructor
pre-configures `UnitOfWork` so that `SaveChangesAsync` returns 1; `Logger`
is a `NullLogger<THandler>`. Derived classes call `RegisterRepository<TEntity, TIdentifierType>()` or `RegisterReadRepository<TEntity, TIdentifierType>()` per aggregate the handler
touches.

#### The eight runtime conformance bases (ADR-058)

The bases above are plumbing. The eight below are the runtime-contract half of the fitness story:
the architecture rules can prove a controller lives in the right assembly, they cannot prove a booted host answers
a bad page number with an RFC 9457 problem document. All but two run against a host that was
**actually booted**
([ADR-058](https://ivanball.github.io/docs/adr/058-runtime-conformance-suites-as-a-package.html)).

| Base | File | What it asserts |
|---|---|---|
| `ProblemDetailsContractTestsBase<TFixture>` | `ProblemDetailsContractTestsBase.cs` | Two error-shaping paths: ASP.NET Core model validation (400, `application/problem+json` with `type`/`traceId`/`errors`) and the framework's `HandleFailure` Result mapping (404), each driven by an abstract probe the subclass supplies |
| `OpenApiContractTestsBase<TFixture>` | `OpenApiContractTestsBase.cs` | The live `/openapi/v1.json` document describes the pinned `CorePublicResources` and stays above a `MinimumPathCount` floor. A subclass that sets `BaselineDocumentPath` also compares it with a committed baseline through `OpenApiBreakingChangeDetector`, and `MMCA_UPDATE_OPENAPI_BASELINE=1` refreshes that baseline; all seven ADC and Store subclasses set it |
| `ServiceInfoVersioningContractTestsBase<TFixture>` | `ServiceInfoVersioningContractTestsBase.cs` | `/ServiceInfo` served at both `api-version: 1.0` (deprecated) and `2.0`, with the `api-deprecated-versions` / `api-supported-versions` reporting headers |
| `SecurityHeadersTestsBase` | `SecurityHeadersTestsBase.cs` | Hardened response headers on the `ProbePath`, `/alive` by default, including `Content-Security-Policy: frame-ancestors 'none'` and an HSTS `max-age` |
| `GracefulShutdownTestsBase<TEntryPoint>` | `GracefulShutdownTestsBase.cs` | A real `IHost.StopAsync` under a bounded 20-second budget (`ShutdownTimeoutSeconds`) fires `ApplicationStopping` then `ApplicationStopped` |
| `MmcaGatewayHardeningTestsBase<TEntryPoint>` | `MmcaGatewayHardeningTestsBase.cs` | Eight gateway gates against a real Production boot: per-route throttling, a tighter named policy, bypassed paths, correlation-id generation and echo, a health check per downstream service that is tagged `optional` so it stays out of readiness, active `/alive` probing on or off for every cluster as `ActiveHealthChecksExpected` says (on by default; the ADC and Store gateways both expect it off), and rate-limit partitioning by the **forwarded** client IP rather than the proxy IP |
| `MiddlewarePipelineOrderTestsBase` | `MiddlewarePipelineOrderTestsBase.cs` | The 19-step edge pipeline runs in exactly the documented order, outermost first (`ExpectedStepNames`), and `Build()`'s load-bearing order checks pass |
| `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>` | `DecoratorPipelineOrderTestsBase.cs` | The ADR-014 nesting of the command and the query pipeline, read off the constructed object graph via each decorator's private inner-handler field, not off the registration list |

Two of them are worth reading for the shape of the problem they solve. `MiddlewarePipelineOrderTestsBase`
builds no `WebApplication` at all: the steps are pure data until they are applied, so it runs in the
fast unit tier with no database and no host. Its value
is that several positions are load-bearing (forwarded headers before the HTTPS redirect,
authentication immediately before tenant resolution, authentication before the
rate limiter per ADR-019, authentication before the soft-deleted-user filter and the view-as guard,
and routing before the view-as guard). `Build()` refuses a reorder that breaks one while the host
starts, because at runtime it would look like a configuration bug: a tenant that
never resolves, a per-user rate cap that never engages. The list it compares against is the framework's own 19-step default,
declared once as data. `MmcaGatewayHardeningTestsBase` goes the other way and needs the real
host, but it drives it through `TestServer.SendAsync` rather than an `HttpClient`, because the
limiter partitions on `Connection.RemoteIpAddress`, which a `TestServer` request leaves null; the kit
deliberately fails open on an unresolvable IP, so a client-driven test could never observe a 429. Each of its rate-limit tests uses its own RFC 5737 TEST-NET-3 client IP so the shared host gives
every one a fresh window.

Three of the eight (problem details, OpenAPI and ServiceInfo) reach the host through
`IIntegrationTestFixture`. The security-headers base takes a bare `CreateClient()`, the
graceful-shutdown base boots a `ProductionHostApplicationFactory`, the gateway-hardening base takes a
`WebApplicationFactory`, and the decorator and middleware bases need no host at all.

The same `Conformance/` folder holds five more bases, each for a narrower contract:

| Base | What it asserts | Subclassed in |
|---|---|---|
| `TenantResolutionTestsBase` | A host's tenant settings, with no host started: header resolution is an explicit opt-in, the claim is tried before the header, and the health probes are excluded | Helpdesk, MMCA.Common |
| `AuthPreferencesTestsBase` | The culture and theme preference endpoints: round trip, partial update, per-user values, refusal of bad values and of anonymous reads | ADC and Store Identity |
| `FallbackAuthorizationTestsBase` | Every endpoint of a Blazor UI host declares an authorization decision or sits under an exempt prefix, and the public paths stay reachable | ADC and Store UI.Web |
| `UiHostHardeningTestsBase` | A Blazor UI host registers the active-circuit ceiling and the edge rate limiter (ADR-088) | ADC, Store and Helpdesk UI hosts |
| `AppHostBicepParityTestsBase` | The AppHost and the production Bicep wire the same service references | ADC and Store gateway tests |

**Adoption is near-complete on the REST hosts for the contract suites, and uneven elsewhere.** This is
the honest inventory of the eight:

- **OpenAPI and ProblemDetails** both cover **all four** ADC services and **all three** Store
  services (for example
  `MMCA.ADC/Tests/Integration/MMCA.ADC.Notification.IntegrationTests/Contract/ProblemDetailsContractTests.cs`).
  ADC Conference extends the base with a 409 stale-`RowVersion` conflict test of its own.
- **ServiceInfo versioning** is subclassed once per repo, on ADC Conference
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ApiVersioningTests.cs`)
  and Store Catalog. That keeps the versioning machinery exercised but leaves the other five ADC
  and Store REST hosts unguarded.
- **Security headers and graceful shutdown** are subclassed on the ADC and Store Gateway hosts
  (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/SecurityHeadersTests.cs`, `GracefulShutdownTests.cs`)
  and on their Blazor Web hosts. Helpdesk's UI host adopts the security-headers base, and
  MMCA.Common's Gallery adopts the graceful-shutdown base (`GalleryGracefulShutdownTests`). No backend
  service host asserts either of them.
- **Gateway hardening** is subclassed on the two Gateway hosts only (`GatewayHardeningTests.cs`).
- **Decorator order and middleware order** are subclassed in **all four repos**: ADC and Store from
  their architecture suites (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs`, `Api/MiddlewarePipelineOrderTests.cs`), Helpdesk from its own, and MMCA.Common dogfooding both against a synthetic
  `PingCommand`/`PingQuery` pair and the framework's own default pipeline
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs`, `MiddlewarePipelineOrderTests.cs`).
- **MMCA.Helpdesk adopts three of the eight**: the two host-free order gates and the security headers.

Each unguarded host is a gap in the record, not a decision that the contract does not apply to it.

#### `JwtTokenGenerator`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/JwtTokenGenerator.cs`

A static class that mints RS256 JWT tokens for test consumption. Key design decisions visible in
the source:

- **RS256 matches production.** The generator uses `RSA.Create()` + `ImportFromPem` + `RsaSecurityKey`, matching the algorithm configured by `AddCommonAuthentication` in the real host.
  Integration tests therefore exercise the actual JWKS/RS256 validation path, not a relaxed HMAC
  shortcut. [Rubric §11, Security]: §11 assesses how well the test suite validates the security
  model; using the same algorithm in tests as in production is a direct embodiment.
- **Committed RSA-3072 keypair, documented as insecure.** `DefaultPublicKeyPem` and
  `DefaultPrivateKeyPem` are embedded in the source and committed to the public repo. The
  class doc explicitly warns that the embedded RSA keypair is insecure by design and exists solely to
  make integration tests deterministic without a per-run key-generation step, and that no production
  deployment may be configured with it.
- **`DefaultKeyId = "mmca-test-key"`** and `DefaultIssuer`, the `kid` and issuer
  that test host appsettings expose via `Jwks:KeyId`, so `RsaJwksProvider` publishes a JWKS entry with
  the same `kid` and the middleware's key resolution succeeds.
- `GenerateToken(audience, userId, role, additionalClaims?, privateKeyPem?, issuer?, keyId?)` exports the RSA parameters before disposal, creates `RsaSecurityKey`, and writes **`NameIdentifier` and `Role`** into a token that expires after one hour. There is no
  separate `user_id` claim, and the comment above the
  list says why: `NameIdentifier` is what the JWT bearer handler produces for a real
  token's `sub` under its default inbound mapping, so a test token carrying it reaches every reader
  the same way a production one does, and two claims for one identity can disagree.
- `ConfigureInProcessTokenValidation(options, audience)` is the companion that points a
  host's `JwtBearerOptions` at the same committed key, for suites that boot a host in-process rather
  than fetching a JWKS document over HTTP.

#### `EntityBuilderBase<TBuilder, TEntity>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Builders/EntityBuilderBase.cs`

A fluent-builder generic base for test entity construction. Subclasses configure sensible defaults
(so tests only set the property under test) and implement the abstract `Build()`, which
calls the domain factory method and throws on a `Failure` result. This keeps test arrange code
readable without exposing EF's parameterless constructor. [Rubric §14, Testability]: builder
patterns are a classic indicator of testability investment; the shared base means every downstream
module gets fluent builders "for free" by subclassing.

#### The cross-service, gateway and polling helpers

More shipped types close out the package, most of them for the tiers above the unit loop:

- `CrossServiceFixtureBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/CrossServiceFixtureBase.cs`)
  and its `CrossServiceDataSource` record are the scaffolding for the cross-service
  real-broker tier: several service hosts booted in **one** process against a real Testcontainers SQL
  Server and a real Testcontainers RabbitMQ. The class remarks record the load-bearing
  constraint: each host reads its connection string, message-bus provider and JWT settings from
  configuration at configure-time, before `builder.Build()` and therefore before a
  `WebApplicationFactory` config delta could apply, so **process environment variables are the only
  override channel** (`SetEnvironmentVariable`) and the hosts must be booted strictly
  sequentially, re-pointing the connection string between boots (`SetHostConnectionString`).
  ADC's `CrossServiceFixture`
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs`)
  and Store's fixture subclass it, each carrying only the app-specific parts.
- `ServiceBusEmulatorFixtureBase` is the equivalent scaffold for the Azure Service Bus emulator tier,
  so the broker-parity smoke does not re-implement container lifecycle either. It ships in the separate
  `MMCA.Common.Testing.Azure` package, not in `MMCA.Common.Testing`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs`).
- `RecordingHttpForwarder` is the `IHttpForwarder` double a gateway conformance subclass swaps in, so
  a proxied route answers immediately instead of trying to reach a service-discovery name that
  resolves to nothing in-process, and it echoes the chosen destination, cluster and activity timeout into
  response headers so a test can read them; and
  `RateLimiterTestExtensions` supplies `NeutralizeGlobalRateLimiter`, the escape hatch an integration
  fixture uses when a suite must issue more requests from one IP than production would allow.
- `DependencyInjectionAssert` asserts the fluent-registration
  contract: `ReturnsSameCollection` proves a registration extension hands back the very
  `IServiceCollection` it was given. An extension that returns a different collection silently drops
  every registration chained after it, and nothing else catches that because the dropped services are
  simply absent.
- `TestPolling.PollUntilAsync` is the poll-with-timeout helper for
  eventually-consistent assertions, defaulting to a 60-second budget and a 500ms interval. It returns
  the **last probed value** either way, so a timeout fails on the test's real assertion message
  rather than on a bare timeout.
- The `Support/` folder also holds in-memory doubles (`InMemoryRefreshSessionStore`,
  `InMemoryViewAsGrantStore`, `InMemoryQueryableExecutor`), and `ScopedCaptureCheck` beside the
  registration snapshot finds singletons that capture a scoped service.

### MMCA.Common.Testing.E2E

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/`, 41 types, shipped as
`MMCA.Common.Testing.E2E`. [Rubric §28, Front-End Testing & Quality]: §28 assesses whether UI
components have browser-level automated coverage; this package is the shared foundation for that
coverage.

#### `E2ETestConfiguration`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/E2ETestConfiguration.cs`

All E2E configuration is environment-variable driven. Properties:

| Variable | Default | Effect |
|---|---|---|
| `E2E_BASE_URL` | `https://localhost:7108` | Target app URL (overridden per downstream project) |
| `E2E_API_BASE_URL` | unset | The API entry point; a journey that can read the backend's own answer uses it, and relies on the UI alone without it |
| `E2E_HEADLESS` | `true` (absent = headless) | Set `false` to watch tests visually |
| `E2E_TIMEOUT` | `30_000` ms | Per-action Playwright timeout |
| `E2E_AUTH_TIMEOUT` | inherits `E2E_TIMEOUT` | The post-auth wait, tunable apart because login is the slowest step and spikes on a contended runner |
| `E2E_AUTH_GRACE` | `15_000` ms | Grace window in which a transient error alert during a successful `forceLoad` is not treated as a failure |
| `E2E_SLOWMO` | `0` ms | Delay between Playwright actions (for visual debugging) |
| `E2E_BROWSER` | `chromium` | Engine: `chromium`, `firefox`, or `webkit`; unknown values fall back to Chromium |
| `E2E_TRACE` | unset | A file path that receives a full-speed Playwright trace, or a directory, where a trace is written only for each test that failed |
| `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` | `admin@localhost` / `Admin123!` | Seeded admin credentials |
| `E2E_CUSTOMER_EMAIL` / `E2E_CUSTOMER_PASSWORD` | `user@localhost` / `User123!` | Seeded user credentials |

The millisecond values are read with the invariant culture, and a value that does not parse or falls
below its minimum is replaced by the default.

Downstream projects supply app-specific defaults via `[ModuleInitializer]` on the `Default*`
setters (for example `DefaultBaseUrl`). Environment variables always take precedence.
[Rubric §22, Responsive & Cross-Browser]: `E2E_BROWSER` is the mechanism for running the same suite
against all three browser engines in CI.

#### `PlaywrightFixture` + `E2ETestCollection`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/PlaywrightFixture.cs`

`PlaywrightFixture` is an xUnit v3 `IAsyncLifetime` collection fixture. `InitializeAsync()`
creates a `IPlaywright` instance, then resolves the browser type from `E2ETestConfiguration.Browser`
via a switch on the upper-cased value: `"FIREFOX"` to `Playwright.Firefox`,
`"WEBKIT"` to `Playwright.Webkit`, any other value to `Playwright.Chromium`. The comment above the
switch calls out the rubric §22 cross-browser intent explicitly. `DisposeAsync` disposes browser and playwright in order, and it null-guards both: a
failed `InitializeAsync` (no browser binaries, a launch timeout) leaves them null despite the `null!`
declarations, and a `NullReferenceException` from disposal would replace the real launch error in
the run output. `E2ETestCollection` is the xUnit `[CollectionDefinition]` that wires the
fixture to all classes decorated with `[Collection(E2ETestCollection.Name)]`.

#### `E2ETestBase`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/E2ETestBase.cs`

The abstract base all E2E test classes inherit from. Decorates itself `[Collection(E2ETestCollection.Name)]` so it receives the `PlaywrightFixture` singleton. `InitializeAsync()` creates a
fresh `IBrowserContext` (with `IgnoreHTTPSErrors: true` for local dev TLS), sets `DefaultTimeout`
from config, optionally starts a trace, and opens a new `IPage` per test. `DisposeAsync()`
stops any trace, closes the page and disposes the context, guaranteeing test isolation at the
browser-session level.

Key methods:

- `LoginAsync(email, password)`: when a "Logout" button is showing, it first clears the session from
  **both** token stores (localStorage for WASM/MAUI hosts and the HttpOnly session cookie for the
  Blazor Server host; clearing only localStorage would leave the next login authenticated as the wrong
  user). It navigates to `/login`, fills email and password via `FillFieldAsync`, clicks "Sign in to
  your account", settles the result through `WaitForAuthResultAsync`, waits for the page to be
  interactive, and accepts the terms prompt when the subclass turns on `AcceptsTermsAfterSignIn`.
- `WaitForAuthResultAsync(authPagePath, operation)` races **three** signals with
  `Task.WhenAny`: the `forceLoad` URL change away from the auth page, the
  logout button appearing, and an error alert appearing. The URL change is the
  interactivity-independent success signal, which matters because under Blazor Server prerender on a
  contended runner the interactive "Logout" button can hydrate long after a successful login.
  The losing tasks are explicitly observed so their timeouts do not surface as unobserved-task
  failures in an unrelated test.
- **The verdict is a pure function, not inline branching.** The three observed booleans go through
  `AuthOutcomeRules.Classify` (defined in
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AuthOutcomeRules.cs`), which
  returns one of three outcomes (`AuthOutcome`): `Succeeded`, `ErrorShown`,
  `Silent`. Navigation away or a visible logout control wins outright, so an error alert flashed on
  the way out is not a failure. Pulling the classification out of the
  browser code is what makes the three-way decision unit-testable without Playwright.
- **`Silent` is the case the design exists for, and it fails the test.** Both non-success outcomes get the
  grace window once (`AuthSucceededWithinGraceAsync`), because a slow
  Server-mode success can still be finishing when all three waits time out. After that, `ErrorShown`
  throws with the alert text and `Silent` throws naming the elapsed budget and the
  current URL. A submit that produces neither a navigation nor a rendered error (a
  500 that renders nothing, a dropped request, a JS exception mid-submit) would otherwise look like a
  success, because the still-rendered auth page satisfies the caller's follow-up interactivity wait, and
  the real failure would surface much later as an unrelated assertion.
- `LoginAsAdminAsync()` / `LoginAsUserAsync()` delegate to `LoginAsync` with
  credentials from `E2ETestConfiguration`.
- `RegisterNewUserAsync(firstName?, lastName?)`, synthesizes a unique email, fills the
  registration form (including the terms box when it is shown), submits, and settles through the same
  three-signal wait. When the app holds the account until its email is confirmed, it reads the
  confirmation link from the MailDev inbox (`MailDevInbox`) and completes the step.
- `WaitForInteractiveOrReloadAsync()`, waits for interactivity after a post-auth
  `forceLoad` and, if that fails, **reloads once** and waits again rather than re-waiting on the
  same stalled boot. It catches `TimeoutException` as well as `PlaywrightException`, because
  Playwright's timeout derives from `System.TimeoutException` and a narrower catch would skip the
  retry entirely.
- `NavigateAndWaitAsync(path)` and `FillFieldAsync(ILocator, string)`, which
  delegates to `PageExtensions.FillAndVerifyAsync`, the shared Blazor re-hydration guard (see below).
- `UniqueId()`, eight-char GUID fragment for unique test data.
- `ScanGridAsync()` and `ScanAsync()`, the two accessibility entry points.
  `ScanAsync` waits for any loading bar to clear then asserts the strict `AxeOptions.Wcag21Aa`; `ScanGridAsync` additionally waits for a seeded data row then asserts with
  the one recorded exception, `AxeOptions.Wcag21AaExceptMudPagerCombobox`. **Which helper
  a page uses is the declaration of which rule set applies to it.**

#### `AxeOptions`, the named WCAG 2.1 AA contract (ADR-063)
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AxeOptions.cs`

"Run axe" is not a contract: axe ships advisory best-practice rules alongside the WCAG rule sets, so
two repos running the same tool with different options measure different things. `AxeOptions` makes
the target a shipped, versioned symbol
([ADR-063](https://ivanball.github.io/docs/adr/063-accessibility-conformance-gate.html)).

- `Wcag21Aa` pins every scan to a `RunOnly` tag list of exactly `wcag2a`, `wcag2aa`,
  `wcag21a`, `wcag21aa`: levels A and AA across WCAG 2.0 and 2.1. axe's best-practice
  rules are deliberately out of scope, which is what makes the gate blockable: every
  failure is a real conformance violation, never an advisory finding.
- `Wcag21AaExceptMudPagerCombobox` carries the same four tags and disables a
  single rule, `aria-input-field-name`. It is the **only** recorded exception, and it
  exists for pages whose sole combobox is MudBlazor's own `MudTablePager` "rows per page" select:
  MudBlazor 9.6.0 mirrored combobox semantics onto the MudSelect presenter but gives the pager's
  select no accessible name, and `MudTablePager` exposes no `Label`/`aria-label` parameter, so it is
  not fixable from app markup. Every other WCAG 2.1 AA rule still runs on those pages.
  The trade-off is real: the rule is disabled for the whole page scan, not just the pager node, so
  the "use only where the sole combobox is a pager" convention is enforced by review, not by the
  compiler.

Writing the exception as a second named constant rather than a suppression flag forces the caller to
say which contract it is scanning under, and keeps the justification attached to the thing excepted.

#### `PageExtensions`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/PageExtensions.cs`

C# `extension(IPage page)` and `extension(ILocator locator)` blocks that
isolate Blazor InteractiveAuto rendering quirks:

- `WaitForBlazorAsync(timeout)`, polls `window.Blazor?._internal` until truthy
  (the runtime is ready), then waits for the `data-mmca-interactive` marker that `MmcaThemeProviders`
  stamps once the page is interactive, then lets one frame pass. Without this, event handlers are not
  attached and clicks/fills are silently ignored.
- `GotoAndWaitForBlazorAsync(path)`, combines `GotoAsync` + `WaitForLoadStateAsync(Load)`
  (not `NetworkIdle`, Blazor's SignalR WebSocket keeps a persistent connection open, so
  `NetworkIdle` is never reached) + `WaitForBlazorAsync`.
- `BlazorNavigateAsync(path)`, uses `Blazor.navigateTo` for client-side SPA
  navigation (avoids a full page reload), then polls `window.location.pathname` rather
  than calling `WaitForURLAsync`, whose default `WaitUntil=Load` hangs on a same-document navigation
  and leaves the page perpetually "navigating", blocking later actions.
- `GotoProtectedAsync(path)`, the auth-protected variant: SSR cannot read JWTs from
  localStorage, so a full page load to an `[Authorize]` page redirects to `/login`. This ensures the
  runtime is available (loading a public page first if needed) and re-routes via `"/"` so the target path always triggers a fresh component lifecycle.
- `WaitForPageAndBlazorAsync()`, waits for `Load` state plus a short timed settle; use
  after link/button clicks that trigger full-page navigation. It does not assert that the page is
  interactive.
- Three grid helpers close the gap between "the request finished" and "the DOM settled" on the
  MudBlazor data grids every list page uses: `SearchAndWaitForRowAsync`,
  `ConfirmDeleteAsync` and `WaitForGridToSettleAsync`. A server-side grid
  re-renders after its own fetch, so asserting immediately after a click reads the pre-fetch rows.
- `FillAndVerifyAsync(value, timeout)`, fills a form field then asserts
  `ToHaveValueAsync` with Playwright's built-in retry. If the pre-render value was wiped by
  re-hydration (a common Blazor InteractiveAuto timing bug), it falls back to `PressSequentiallyAsync`
  and re-asserts. This is the single shared fill helper for the whole E2E layer.
- `ClickAndVerifyAsync(expected, timeout)`, the submit-side counterpart: a click that
  lands before the runtime wires `@onclick` is silently ignored, so this clicks, waits a slice of the
  timeout for the visible effect, and re-asserts interactivity before retrying, up to three clicks.
  An effect slower than one slice (a third of the timeout) is clicked again, so a submit that must not
  run twice needs a larger timeout.
- `ClickAndWaitForUrlAsync(page, urlPattern)`, the navigation-side counterpart, for
  in-cell grid links (clicking the row itself lands on cell padding between the inline anchors and
  does nothing).
- `DismissSnackbarsAsync()`, clears the toasts that would cover the next control.
- `AssertNoAccessibilityViolationsAsync(options?)`, waits up to two seconds for CSS transitions to
  finish, runs `page.RunAxe()` from
  `Deque.AxeCore.Playwright`, collects violations, and throws `AccessibilityViolationException` if any are found. The message carries each rule's impact, id, help text, node count and
  the offending markup compacted to one line per node, so a red gate points at the
  element rather than at a dashboard. [Rubric §21, Accessibility]: §21 assesses whether the app meets
  WCAG 2.1 AA; this extension method is the single enforcement point.

The file also carries one documented analyzer suppression worth knowing about before you edit it: CA1708 fires falsely when one static class holds multiple `extension(T)` blocks.

#### `AccessibilityViolationException`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AccessibilityViolationException.cs`

A typed exception thrown by `AssertNoAccessibilityViolationsAsync`. Giving axe-core violations
their own exception type means test runners display the violation summary in the failure message
without requiring the test author to parse raw JSON.

#### `WebVitalsCollector`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/WebVitalsCollector.cs`

Collects Core Web Vitals from a live page so a budget can be asserted in the browser tier.
MMCA.Common's `WebVitalsE2ETests` and the `WebVitalsTests` of ADC and Store consume it through the
`MeasureWebVitalsAsync` page extension. The collector treats largest contentful paint and layout shift as
Chromium-only (its comment says so) and leaves those fields at 0 when an engine reports neither.

#### Page objects
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/PageObjects/`

Six pre-built page-object models for the pages every downstream app shares: `LoginPage`,
`RegisterPage`, `ProfilePage`, `ForgotPasswordPage`, `ResetPasswordPage` and `RoleAdminPage`. The
sign-in, registration and forgot-password ones
encapsulate locators and the fill/submit sequence and use `FillAndVerifyAsync` internally;
`ProfilePage` exposes the name, address and change-password locators. Downstream projects extend by composition or inheritance.

#### Workflow base classes
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Workflows/`

Eleven abstract test bases: seven for the standard Identity workflows (`UserLoginTestsBase`,
`UserRegistrationTestsBase`, `ProfileManagementTestsBase`, `LogoutTestsBase`,
`AuthorizationTestsBase`, `PasswordResetTestsBase` and `AccountDeletionTestsBase`, all under `Workflows/Identity/`), one for user
preferences (`Workflows/Preferences/UserPreferencesTestsBase.cs`), one for pseudo-localization
(`Workflows/Globalization/PseudoLocalizationTestsBase.cs`), one for keyboard use
(`Workflows/Accessibility/KeyboardOperabilityTestsBase.cs`) and one for the installable web app
(`Workflows/Pwa/InstallableWebAppTestsBase.cs`). Each extends `E2ETestBase` and provides
concrete `[Fact]` methods that apply to any app using `MMCA.Common`'s UI, and the login,
register, profile and password-reset bases call
`AssertNoAccessibilityViolationsAsync(AxeOptions.Wcag21Aa)` once the page is interactive.
[Rubric §21, Accessibility]: in those four, axe-core is called **in the base**, not in the consumer, so an app that
adopts one cannot accidentally adopt it without the a11y scan. Opting out
is visible, because it means not subclassing the base. MMCA.Store subclasses all eleven. MMCA.ADC
subclasses all but one: its `ProfileManagementTests` derives from its own `AdcE2ETestBase`
(`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/Identity/ProfileManagementTests.cs`), because its
profile page supports the avatar photo, password change and account deletion but no name or address
editing. MMCA.Helpdesk has no E2E project at all.

### MMCA.Common.Testing.UI

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/`, 34 types, shipped as `MMCA.Common.Testing.UI`.
This is the bUnit half of the two-tier UI strategy, consumed by every `*.UI.Tests` project across the
repos.

- `BunitComponentTestBase` (`Infrastructure/BunitComponentTestBase.cs`) extends bUnit v2's
  `BunitContext` and, in its constructor, registers MudBlazor services, the
  vendor-neutral toast/confirm facades the pages inject, puts JSInterop in
  `Loose` mode (so MudBlazor components that probe JS during render do not throw), adds
  `AddAuthorizationCore` with the real `DefaultAuthorizationService` registered explicitly, because
  bUnit pre-registers a placeholder that throws, registers a **mutable** `AuthenticationStateProvider`,
  adds logging plus
  localization (so components that inject `IStringLocalizer<T>` render without per-test
  setup), registers the viewer time zone, the device-capability defaults and the public-link builder,
  and `TryAdd`s `TimeProvider.System` so a test that drives time deterministically
  can register a fake instead.
- The provider is mutable (`MutableAuthenticationStateProvider`) because it must serve both
  cascading-`AuthenticationState` consumers and pages that call `GetAuthenticationStateAsync()` on the
  injected service (class remarks). `RenderAs<TComponent>(principal, parameters)` sets the principal and renders with a matching cascading value;
  `RenderUnderTest<TComponent>` is the anonymous shortcut; `SetUser` changes the
  principal mid-test.
- `RenderMudProviders()` renders MudBlazor's popover, dialog and snackbar providers into the
  test's render root so a component that opens a `MudMessageBox` or raises a snackbar has somewhere to
  render, returning the handles as a `MudProviderHandles` record.
  `ConfigureDataGridListPageHost` is the shared arrange step for the grid-backed list pages.
- The supporting doubles and helpers are `TestPrincipal`, `MarkupSnapshot`,
  `BunitInteractionExtensions`, `ErrorSummaryExtensions`, `FieldErrorAccessibilityExtensions`, `HttpTestDoubles`,
  `CapturingHttpMessageHandler`, `StubTokenStorageService`, and `UiHttpServiceHarness`.
- Shared test bases cover what more than one app's UI repeats: `Pages/` (`DataGridListPageTestsBase`,
  `DetailPageLoadStateTestsBase`, and the email-confirmation, sign-in-link and role-administration
  pages), `Navigation/` (`NavigationContractTestsBase`, `NavItemGuardContractTestsBase`) and
  `Theming/` (`MudPaletteVariableTestsBase`).
- The class remarks record the version pin worth knowing: it is written against bUnit v2
  (the line compatible with xUnit v3 and Microsoft Testing Platform). If a restore ever resolves
  v1.x, this file changes, and so does `MudPaletteVariableTestsBase`, which creates a `BunitContext`
  of its own.

---

### MMCA.Common.Testing.Aspire

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/`, 16 types, shipped as
`MMCA.Common.Testing.Aspire`. Its package description (`MMCA.Common.Testing.Aspire.csproj`) states
the job exactly: a collection fixture that boots a real Aspire AppHost, waits for per-resource health,
and typed assertions for the framework wiring contracts, health, liveness, JWKS, h2c and data
sources. Four folders:

- **`Fixtures/`**: `AppHostFixtureBase` (`Fixtures/AppHostFixtureBase.cs`) and its generic form
  `AppHostFixtureBase<TAppHost>` (`Fixtures/AppHostFixtureBase.Generic.cs`), the per-class
  `AppHostTestBase<TFixture>` (`Fixtures/AppHostTestBase.cs`), and `AppHostReadinessBudget`
  (`Fixtures/AppHostReadinessBudget.cs`), the value of the fixture's overridable `Budget` property. It
  holds separate startup and readiness allowances, 5 minutes each by default.
- **`Preconditions/`**: `AppHostEnvironmentGate` (`Preconditions/AppHostEnvironmentGate.cs`) and
  `AppHostEnvironmentRequirement` (`Preconditions/AppHostEnvironmentRequirement.cs`),
  `DockerAvailability` (`Preconditions/DockerAvailability.cs`), `DeveloperCertificateAvailability`
  (`Preconditions/DeveloperCertificateAvailability.cs`) and `EphemeralRsaKeyPair`
  (`Preconditions/EphemeralRsaKeyPair.cs`). This folder is why the tier can be optional without
  being a silent no-op: the things a real-stack boot needs (a container runtime, an HTTPS
  development certificate, a signing keypair) are first-class types rather than a note in
  a README. The certificate check looks for a valid certificate, not for its trust.
- **`Probes/`**: `AppHostProbePaths` (`Probes/AppHostProbePaths.cs`) and `H2cProbe`
  (`Probes/H2cProbe.cs`), the endpoint contract a framework host is expected to satisfy and the
  cleartext HTTP/2 check, whose request is pinned to exactly HTTP/2 because a default `HttpClient`
  request does not prove it.
- **`Outages/`**: `DependencyOutageTestBase` stops one container of the running stack and asserts what a
  service's probes answer while it is down and after it is back. `DependencyOutageScenario`,
  `DependencyOutageKind`, `DependencyOutageBudget`, `OutageExpectation` and `OutageCommands` describe
  and drive one such run.

MMCA.Common consumes the package from both sides: `MMCA.Common.Testing.Aspire.Tests` (15 types,
in-solution) unit-tests the budget, preconditions, probes and outage types, and the out-of-solution
`MMCA.Common.Testing.Aspire.AppHostTests` (6 types) boots a sample AppHost through the fixtures in its
own CI job (`MMCA.Common/.github/workflows/ci.yml`, section 7).

[Rubric §33, Developer Experience]: §33 assesses how much harness an engineer has to build before
writing the test they actually wanted. Shipping the AppHost boot, the readiness wait and the
environment gates as a referenced package means a consumer AppHost gets a composition test by
subclassing two types, and the preconditions keep that test honest on a machine that cannot run it.

---

## 4. Architecture fitness tests, executable governance

[Rubric §34, Architecture Governance & Documentation]: §34 assesses whether architectural
decisions are documented, enforced, and kept honest over time; fitness functions are the "enforced"
axis. [Rubric §3, Clean Architecture]: §3 assesses whether the layering is real (code can't
reference upward) or aspirational (rules stated in a README but never enforced). The architecture
tests make the rules real.

The primer explains (`00-primer.md#architecture-enforcement-is-doubled-fitness-functions`) that
layer rules are enforced **twice**: at compile-time (the MSBuild `.targets` file) and at runtime
(the package's own rule engine). This section covers the runtime half.

### `ArchitectureTypes`, the mechanism

The engine works on compiled assemblies, not source, and needs no third-party package.
`ArchitectureTypes.InAssembly(assembly)` reads the assembly from its file through
`System.Reflection.Metadata` without loading it
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs`), and a rule
reads as `ArchitectureTypes.InAssembly(assembly).ShouldNot().HaveDependencyOnAny(namespacePrefix)`.
The condition returns an `ArchitectureRuleResult` directly, with an `IsSuccessful` flag and the
`FailingTypeNames` (nested types spelled `Outer+Inner`). Dependency
names match whole dot-separated segments, so an entry ending in a dot matches nothing,
and a type's dependencies include the types its method bodies name,
lambdas and async state machines included.
The shared `ArchitectureAssert.NoViolations(result, reason)` method converts a failure
into an xUnit assertion failure whose message includes the reason string and the offending type
names, so a developer adding a forbidden reference sees exactly which type broke the rule and why.

**The rule bodies live once, in a shipped package.** `MMCA.Common.Testing.Architecture` holds the
reusable rule library, **71 `ArchitectureRules.*` partial-class files** filed by area under
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/`:

| Area | Rule files |
|---|---|
| `Api/` | `Controllers`, `ForwardedJwt`, `McpToolAccess`, `PermissionCoverage` |
| `Contracts/` | `Contracts`, `ErrorCatalog`, `Events`, `IntegrationEventPurity`, `InternalCommandPayloads`, `Protos`, `PublishedProtos`, `ServiceCalls`, `Upcasters`, `ValidationCodes` |
| `Cqrs/` | `CacheInvalidation`, `CancellationTokens`, `CommandValidators`, `CqrsContracts`, `DomainEventHandlerSaves`, `HandlerResults`, `Handlers`, `Idempotency`, `ProcessTimeouts`, `QueryHandlerRepositories`, `RequestAuthorization`, `Slices` |
| `Domain/` | `CascadeSoftDelete`, `ClockReads`, `DeleteBehavior`, `DomainThrows`, `Entities`, `Immutability`, `QueryFilters`, `SoftDelete`, `Specifications`, `StronglyTypedIds`, `Tenancy` |
| `Governance/` | `Anonymization`, `AuditedSecrets`, `Cryptography`, `FeatureFlags`, `FolderWidth`, `Governance`, `Naming`, `PiiInventory`, `PiiMarking`, `SourceFileLength`, `Substitutability`, `TestGaps`, `WebAssetsRestore` |
| `Layering/` | `Ai`, `CloudVendors`, `Cycles`, `LayerEnforcement`, `Layers`, `MapCompleteness`, `ModuleReferences`, `Modules`, `Purity`, `SharedEnums`, `Transport` |
| `Messaging/` | `OwnerRoutedMessaging` |
| `Observability/` | `LogLevels`, `LogTemplates` |
| `Ui/` | `AddedCultures`, `InlineStyles`, `LifetimeTokens`, `Localization`, `LocalizedText`, `Markup`, `PageHeadings` |

The package adds a `CallGraphIndex` for the rules that must follow a call chain rather than a type reference, and
**92 abstract `*TestsBase` classes** in `Bases/`, most of them parameterized by an `IArchitectureMap`. It
declares **231 test methods across those 92 bases**, and MMCA.Common's own build executes
**1,187** architecture tests: the methods of the bases its arch-tests subclass, plus its Common-only direct tests
(`MMCA.Common/FACTS.md`, which is generated from source and CI-gated, so it is the number to
quote rather than a hand count).

Each repo's `*.Architecture.Tests` project consumes the package and supplies its own map:
`CommonArchitectureMap` (MMCA.Common, every layer is a framework layer, one anchor type per layer),
`AdcArchitectureMap` (adds the per-module Identity/Conference/Engagement/Notification layers),
`StoreArchitectureMap` and `HelpdeskArchitectureMap`. A concrete test class is then a short sealed
subclass, e.g.:

```csharp
public sealed class LayerDependencyTests : LayerDependencyTestsBase
{
    protected override IArchitectureMap Map { get; } = new CommonArchitectureMap();
}
```

(The core of `MMCA.Common.Architecture.Tests/Layering/LayerDependencyTests.cs`, which adds two
service-host checks of its own.) The map's anchor types
(`CommonArchitectureMap.cs`, e.g. `typeof(Common.Domain.Entities.BaseEntity<>).Assembly`) mean the assembly path is always the one actually compiled into the test run, not a
hard-coded path. Because all four repos drive the same rule bodies, the architecture rules stay
identical across them and a fix to a rule propagates with the next package bump rather than needing a
hand-copy. `MMCA.Common.UI.Maui` is deliberately absent from the Common map
(`CommonArchitectureMap.cs` says why): its MAUI platform assemblies cannot load in the ubuntu-run
test process, so its layer boundary is enforced at compile time by
`EnforceUIMauiLayerBoundary` in `Source/Build/MMCA.Common.LayerEnforcement.targets` and the windows
`build-maui` job instead.

The walkthroughs below describe **what each rule enforces** (and the count of facts it produces);
the rule *implementations* live in the shared package's `ArchitectureRules.*` + `*TestsBase` files,
not in the per-repo test class.

### MMCA.Common.Architecture.Tests, 751 types

Located at `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/`, filed into most of the
rule library's per-area folders (`Api/`, `Contracts/`, `Cqrs/`, `Domain/`, `Governance/`,
`Layering/`, `Messaging/`, `Ui/`), plus `Engine/`, `Passkeys/`, `ProcessManagers/` and `Security/`, and
the fixture files the adversarial suites drive. Beside the test
classes sit `CommonArchitectureMap` and `GlobalUsings.cs`; most of the 751
inventoried types are fakes, drifted probes and fixtures, which is why the type count runs so
far ahead of the number of test classes. The project falls into two halves:

**Thin subclasses of a shared base.** Among them, by area:

- Layering: `LayerDependencyTests`, `DomainPurityTests`, `MicroserviceExtractionTests`,
  `NamespaceCycleTests`, `ServiceContractPurityTests`, `AiDependencyIsolationTests`,
  `CloudVendorIsolationTests`, plus the two conformance subclasses over fake modules
  (`FakeLeafModuleConformanceTests` and `FakeDependentModuleConformanceTests`, both in
  `ModuleConformanceTestsBaseTests.cs`).
- Domain: `AggregateConventionTests`, `EntityConventionTests`, `ImmutabilityTests`,
  `StronglyTypedIdConventionTests`, `ConcurrencyConventionTests`, `SoftDeleteEnforcementTests`,
  `CascadeSoftDeleteConventionTests`, `DeleteBehaviorConventionTests`, `ClockReadTests`.
- Contracts and CQRS: `EventVersioningConventionTests`, `ContractImplementationTests`,
  `IntegrationEventPayloadPurityTests`, `CqrsContractTests`, `ValidationErrorCodeTests`,
  `HandlerResultConventionTests`, `IdempotencyConventionTests`, `CancellationTokenConventionTests`,
  `RawQueryableConventionTests`, `RawSqlConventionTests`, `QueryHandlerReadRepositoryTests`,
  `SliceCohesionTests`, `RequestAuthorizationDeclarationTests`.
- Api and Ui: `AnonymousEndpointTests`, `PermissionCoverageTests`, `UIArchitectureConventionTests`,
  `StateManagementConventionTests`, `LocalizationResourceTests`, `LocalizedTextConventionTests`,
  `PageHeadingTests`, `InlineStyleTests`, `LifetimeTokenConventionTests`.
- Governance: `PiiConventionTests`, `AuditedSecretConventionTests`, `CryptographyUsageTests`,
  `DependencyVersionTests`, `FeatureFlagLifecycleTests`, `FolderWidthTests`, `SourceFileLengthTests`,
  `PerMessageLogLevelTests`, `CommonSubstitutabilityTests`, `WebAssetsRestoreTests`.

**Common-only direct tests that guard the rules themselves.**
This is the interesting half: a `*FitnessTests`, `*RuleTests` or `*TestsBaseTests` file exists wherever a mapped rule would otherwise
pass vacuously in a framework that ships no business module, or where the rule's own logic needs
adversarial coverage. The family includes `PiiErasureContractFitnessTests`, `SpecificationFitnessTests`,
`CancellationTokenFitnessTests`, `CascadeSoftDeleteFitnessTests`,
`CommandValidatorCoverageFitnessTests`, `DomainEventHandlerSaveFitnessTests`,
`DomainThrowFitnessTests`, `ErrorCatalogFitnessTests`, `EventScopeFitnessTests`,
`EventUpcasterFitnessTests`, `IdempotencyFitnessTests`, `NamespaceCycleFitnessTests`,
`PasswordHashingFitnessTests`, `ProtoContractFitnessTests`, `CqrsContractFitnessTests`,
`ValidationErrorCodeFitnessTests`, `SoftDeleteEnforcementFitnessTests` and
`SortableColumnFitnessTests`, alongside `FrameworkSanityTests`, `NavigationContractTests`,
`LayerDependencyOverrideTests`, `AnonymousEndpointTestsBaseTests`,
`IntegrationEventContractTestsBaseTests`, `ModuleIsolationTestsBaseTests`,
`ObservabilityConventionTestsBaseTests`, `ModuleConformanceTestsBaseTests`,
`PublicCachedReadScopeTestsBaseTests`, `EventEntityPayloadRuleTests`,
`InternalCommandEntityPayloadRuleTests`, `FrameworkMeterExportTests` and
`LogTemplateReservedNameTests`.

Four of them deserve naming, because they exist to stop a gate becoming a decoration:

- `PiiErasureContractFitnessTests` forces a representative `[Pii]`-carrying data subject through
  `PiiRedactor` and `IAnonymizable`: the redactor must recognize it, and `Anonymize()` must erase it
  and be safe to run twice. The mapped `PiiConventionTests` checks the framework's own entities;
  this test checks the machinery on a subject made for it.
- `SpecificationFitnessTests` tests the rule itself: it asserts
  `SpecificationsDoNotNavigateToOtherEntities` flags a navigating specification and does **not** flag
  a scalar one.
- `ObservabilityConventionTestsBaseTests` subclasses `ObservabilityConventionTestsBase` from a
  *different assembly* than the base, because the base must read the embedded IaC resources
  of the subclass's assembly. Resolving against the base's own assembly would be a silent break that
  the framework's own CI would never catch.
- `ModuleConformanceTestsBaseTests` is adversarial coverage
  for `ModuleConformanceTestsBase<TModule>`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleConformanceTestsBase.cs`),
  the base behind the consumer repos' `{X}ModuleTests` files. Its three facts assert name, dependencies and
  `RequiresDependencies`; the drift tests assert each check actually **fails** on the drift it claims to catch,
  driven by a `private` drifted subclass so xUnit does not collect its deliberately failing
  inherited facts as tests of their own. Another runs the base against a leaf module that overrides
  neither member, proving the base reaches `IModule`'s **default interface implementations** rather
  than members on the concrete type, which is the one thing that would break silently across the
  package boundary.

The other members follow the same two patterns. `CqrsContractTests`, `ValidationErrorCodeTests`
and `AuditedSecretConventionTests` are mapped subclasses
(`MMCA.Common.Architecture.Tests/Governance/Contracts/CqrsContractTests.cs`, `Governance/Contracts/ValidationErrorCodeTests.cs`, `Governance/Privacy/AuditedSecretConventionTests.cs`), and the first two have a self-test beside them,
because a framework with no business module could let them pass vacuously.
`CqrsContractFitnessTests` (`Governance/Contracts/CqrsContractFitnessTests.cs`) points a
subclass at this assembly, whose `CqrsContractFixtures` compile a synthetic internal command handled
with the wrong result type, and asserts that the rule fails and names both types while leaving the
agreeing command alone; `ValidationErrorCodeFitnessTests`
(`Governance/Contracts/ValidationErrorCodeFitnessTests.cs`) does the same for the validation
wire-code rule. `PublicCachedReadScopeTestsBaseTests` (`Api/PublicCachedReadScopeTestsBaseTests.cs`)
is adversarial coverage for `PublicCachedReadScopeTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PublicCachedReadScopeTestsBase.cs`):
a fixture controller that inherits `[PublicCachedReads]` and overrides `GetReadSpecificationAsync` must
fail, and one that scopes reads without the attribute must pass, driven by private
subclasses of the base. `EventEntityPayloadRuleTests` and `InternalCommandEntityPayloadRuleTests` (`Contracts/EventEntityPayloadRuleTests.cs`, `Contracts/InternalCommandEntityPayloadRuleTests.cs`) do the same for
`IntegrationEventPayloadsHoldNoEntities` and `InternalCommandPayloadsHoldNoEntities` over a
module-less `FixtureProbeMap` that scans every fixture in the test assembly.

`FrameworkMeterExportTests` (`Governance/Telemetry/FrameworkMeterExportTests.cs`) is a direct
Common-only gate: every meter a referenced `MMCA.Common.*` package publishes, found at run time as a
static `Meter` field or a `MeterName` constant, must appear in `FrameworkMeterNames`, because a
meter that `AddServiceDefaults` does not subscribe records into nothing and nothing else notices. A
second fact checks the reverse: the list names only meters that Common publishes.

[Rubric §13, Observability]: §13 assesses whether the system emits the telemetry needed to operate
it; this gate turns an unexported framework meter from a silent gap on a dashboard into a red build.

`LogTemplateReservedNameTests` (`Governance/Telemetry/LogTemplateReservedNameTests.cs`) guards the
same axis one level down, in the log store. `Microsoft.Extensions.Logging` stamps every entry with its
own `EventId`, so a `[LoggerMessage]` template that names `{EventId}` has its value overwritten and the
domain id never reaches the logs
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs`).
One fact runs the rule over the framework's own assemblies. The other points it at a fixture class and
asserts that a plain, a lower-case and a destructured `EventId` are all flagged while
`{ConferenceEventId}` and `{EventType}` are not. Every consumer inherits the same rule as a
fact of `NamingConventionTestsBase` (`Bases/Governance/NamingConventionTestsBase.cs`).

#### `LayerDependencyTests`
`MMCA.Common.Architecture.Tests/Layering/LayerDependencyTests.cs`

18 `[Fact]` methods from `LayerDependencyTestsBase`
(`MMCA.Common.Testing.Architecture/Bases/Layering/LayerDependencyTestsBase.cs`): two anti-vacuity guards
plus one per forbidden directed edge in the layer graph. The Common subclass adds its own check that
the compiled `MMCA.Common.ServiceHost` assembly references no UI, gateway, MCP, testing, AI or AppHost
package.

- `LayerMap_DeclaresEveryExpectedLayer` and `LayerMap_ModulesDeclareEveryExpectedLayer` (2 facts). These assert the map actually declares the required layers (`RequiredLayers`; `RequiredModuleLayers`) and that every declared module registers them too, so a
  map that quietly stopped covering an assembly cannot leave the rules below passing on nothing. A
  module with a deliberately different shape declares that in
  `ModuleRequiredLayerOverrides` rather than by being skipped.
- `Domain_ShouldNotDependOn_Application/Infrastructure/Api` (3 facts)
- `Application_ShouldNotDependOn_Infrastructure/Api` (2 facts)
- `Infrastructure_ShouldNotDependOn_Api` (1 fact)
- `Shared_ShouldNotDependOn_Domain/Application/Infrastructure/Api` (4 facts)
- `Ui_ShouldNotDependOn_Domain/Application/Infrastructure` (3 facts)
- `Grpc_ShouldNotDependOn_Domain/Application/Infrastructure` (3 facts; an optional layer, so a map with no Grpc assembly satisfies them vacuously)

The `Ui` and `Grpc` facts confirm the two deliberate exceptions to the standard stack (`UI` and `Grpc` depend
only on `Shared`) are honored in the other direction: `UI` and `Grpc` must not depend on Application,
Infrastructure, or Domain.

#### `DomainPurityTests`
`MMCA.Common.Architecture.Tests/Layering/DomainPurityTests.cs`

4 facts (`Bases/Layering/DomainPurityTestsBase.cs`). Two assert Domain and Shared contain no
reference to the forbidden framework list, which lives once in `ArchitectureRules.Purity.cs`:
`Microsoft.AspNetCore`, `Microsoft.EntityFrameworkCore`,
`Serilog`, `AutoMapper`, `Newtonsoft.Json`, `FluentValidation`, `Scrutor`, `MudBlazor`, `Polly`,
`StackExchange.Redis`. The other two assert Application depends on neither
`Microsoft.EntityFrameworkCore` nor `Microsoft.AspNetCore`. A repo extends the list rather than
replacing it: through `ExtraForbiddenDomainDependencies` on the base, ADC adds `RabbitMQ`
(`MMCA.ADC.Architecture.Tests/Layering/DomainPurityTests.cs`) and Store adds `RabbitMQ` and `Stripe`.
[Rubric §3, Clean Architecture]: this is the runtime enforcement that the domain is genuinely
framework-independent, not just convention.

#### `MicroserviceExtractionTests`
`MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`

One fact, `CoreLayers_ShouldNotDependOn_Transport`
(`Bases/Layering/MicroserviceExtractionTestsBase.cs`), enforcing the transport-isolation invariant for
microservice extraction ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)/[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)):
the broker clients the framework's own transports run on (`RabbitMQ.Client`,
`Azure.Messaging.ServiceBus`, `Amazon.SQS`, `Amazon.SimpleNotificationService`), `MassTransit`
(banned outright by [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)),
`Grpc` and `Google.Protobuf` (`Rules/Layering/ArchitectureRules.Transport.cs`) must never leak
into Domain, Application or Shared, so a module behaves identically in-process or extracted and the
split stays reversible. Core layers publish through `IEventBus` and their own interfaces instead, as
the failure message says.

The Common-only sanity checks the shared library does not generalize live in **`FrameworkSanityTests`**
(`MMCA.Common.Architecture.Tests/Governance/FrameworkSanityTests.cs`), not in `MicroserviceExtractionTests`.
Three facts (the `Grpc` layer rules live in `LayerDependencyTestsBase`):
`IMessageBus` lives in `Application`; `IJwksProvider` lives in
`Infrastructure`; and `ILiveChannelPublisher` lives in `Application`, so
application code stays transport-free. These pin the abstractions to their
correct layer so a future refactor cannot quietly move them. They are Common-only because MMCA.Common
is the one repo that defines those abstractions.

#### `PiiConventionTests`
`MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs`

5 facts (`Bases/Governance/PiiConventionTestsBase.cs`). The first,
`EntitiesWithPiiProperties_ShouldImplement_IAnonymizable`, says that any domain type bearing a
`[Pii]`-decorated property must
implement `IAnonymizable` ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)),
so it has an erasure path. In the framework it reads `RefreshSession`, whose device and network details
carry `[Pii]` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`). Two facts cover the
reverse direction: every anonymizable module entity needs a sample, and whatever `Anonymize()`
overwrites must carry `[Pii]`. The last two find the string members whose names say they hold personal
data (email, name, phone number, address), require a minimum number of them, and require `[Pii]` on each
one that is not allowlisted with a reason (`UnmarkedPersonalDataAllowList`).
`PiiErasureContractFitnessTests` beside it exercises the redactor's detection (`PiiRedactor.HasPii`) and
the erasure on a test subject.
[Rubric §30, Compliance, Privacy & Data Governance]: §30 assesses whether GDPR/CCPA erasure
obligations are structurally enforced; the pair is the structural gate plus the proof that erasure works.

#### `AggregateConventionTests`
`MMCA.Common.Architecture.Tests/Domain/AggregateConventionTests.cs`

4 facts checking DDD factory conventions (`Bases/Domain/AggregateConventionTestsBase.cs`). This
is the minimal aggregate base, for repos with no business modules; module-bearing repos use the
fuller `EntityConventionTestsBase` instead.

- `Domain_ShouldExpose_AggregateRoots`, asserts the filter finds at least one aggregate
  root, guarding against the whole class becoming vacuous.
- `AggregateRoots_ShouldHave_ResultReturningCreateFactory`, every aggregate root is built
  via a static `Create(...)` returning `Result<T>`, unless the subclass lists it in
  `AggregatesWithoutCreatePath` because the application never creates one.
- `AggregateRoots_ShouldHave_NoPublicConstructors`, the factory is the only way in.
- `DomainFactories_ShouldReturn_Result`, the same Result-returning convention holds for
  every domain and value-object `Create`.

[Rubric §4, Domain-Driven Design]: §4 assesses whether the domain model is authentic DDD; factory
method plus `Result<T>` return plus no public constructor is the DDD "a factory prevents invalid
entity construction" pattern, here enforced automatically rather than by review.

#### `DependencyVersionTests`
`MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs`

A subclass of `DependencyVersionTestsBase`, which holds one fact,
`MassTransit_MustNotBeReferenced` (`Bases/Governance/DependencyVersionTestsBase.cs`): it calls
`ArchitectureRules.NoPackageVersionWithPrefix("MassTransit", ...)`, which finds the repo's
`Directory.Packages.props` by walking up from the test output folder and fails on any
`PackageVersion` whose id starts with the prefix, matched case-insensitively
(`Rules/Governance/ArchitectureRules.Governance.cs`). The ban is the
[ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html) policy as an
executable rule: the broker transports are framework code over the vendor SDKs behind `IMessageBus`,
and v9 of the library needs a commercial license.

The Common subclass adds its own adversarial facts so the rule is known to bite and not to pass
vacuously: a `[Theory]` pins `MassTransit`, `MassTransit.RabbitMQ` and a
lower-cased `masstransit.azure.servicebus.core` into throwaway props files and expects a failure
naming each, and a clean file passes.

Every consumer subclasses the base as-is, which the base documents as intended because the ban holds
for every repo: MMCA.ADC
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs`),
MMCA.Store (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs`)
and MMCA.Helpdesk
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs`). [Rubric §32, Dependency &
Supply-Chain]: §32 assesses whether dependency versions are tracked, pinned, and protected against
accidental changes; this is the build-time gate that keeps a banned package family out.
(See the primer `00-primer.md#nuget-lock-files--pinned-audited-sources` for context.)

### MMCA.ADC.Architecture.Tests, 111 types

Located at `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/`: 111 inventoried types, the fitness-function classes
plus `AdcArchitectureMap` and the `ServiceModels` fixture with its `OwnModel` contributors (`Domain/DeleteBehaviorConventionTests.cs`). Like the Common project, most are thin subclasses of the shared
`*TestsBase` classes from `MMCA.Common.Testing.Architecture`, referenced as a NuGet package
(the project also references `MMCA.Common.Testing` for `DecoratorPipelineOrderTestsBase` and
`MiddlewarePipelineOrderTestsBase`, and `MMCA.Common.Testing.UI` for the navigation contract bases and
`MudPaletteVariableTestsBase`). Those that scan the assemblies supply
`AdcArchitectureMap`, which declares the five MMCA.Common framework
layers and then the module layers: seven each for Identity, Conference
and Engagement (the six module layers plus the service's `Contracts` assembly), and **four** for Notification (Application, Shared, API and `Contracts`), which owns no aggregate and no
persistence and therefore ships no Domain, Infrastructure or UI assembly.
`LayerDependencyTests` records that shape in its per-module required-layer override rather than
skipping the module, which keeps full enforcement on the other three. The rule bodies are shared;
only the map and the per-repo overrides differ.

The csproj also embeds seven files as resources, because five of the gates read them instead of
assemblies: the shared `ADCHome.razor.css` for the brand-token guard, `infra/main.bicep` for the SLO
alert-to-runbook, SQL audit and cost-tag guards (the first also reads `infra/OPERATIONS.md`), and the
four services' `appsettings.json` for the broker backpressure guard. Many other gates read repository
files straight from disk, starting at the root that `ArchitectureMapBase.FindRepoRoot` finds.

#### `LayerDependencyTests` (ADC)
`MMCA.ADC.Architecture.Tests/Layering/LayerDependencyTests.cs`

The same 18 facts as the Common subclass, but the map iterates every framework layer **and** every
declared module layer, so each rule runs once per assembly. The two anti-vacuity guards matter more
here: `LayerMap_ModulesDeclareEveryExpectedLayer` fails if a module in the map lacks one of its expected
layers, the three in the Notification override or the five defaults (Shared, Domain, Application,
Infrastructure and API) for every other module. A module missing from the map altogether is caught by
`ArchitectureMapCompletenessTests`.

#### `ModuleIsolationTests`
`MMCA.ADC.Architecture.Tests/Layering/ModuleIsolationTests.cs`

The cross-module boundary rules, the modular monolith's core governance: a module's Domain must not
depend on any other module's Domain, its Application not on another's Application, Infrastructure
not on another's Infrastructure, API not on another's API, and neither Domain nor Application may
reach into another module's Infrastructure. The seventh fact, `ModuleInternalLayers_ShouldNotReach_OtherModuleInternalLayers`,
closes the combinations the first six do not name. Cross-module communication is allowed only through
`*.Shared` (contract) layers and DI-injected interfaces. The "all other modules' namespaces at this
layer" list is generated dynamically by `ModuleIsolationTestsBase` / `ArchitectureRules.Modules` from
the modules declared in `AdcArchitectureMap`, so adding a module extends the rule with no edit here.

#### `MicroserviceExtractionTests` (ADC)
`MMCA.ADC.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`

The same single transport-isolation fact, applied across all ADC module layers. For Domain,
Application and Shared of every module, plus the framework's own Domain, Application and Shared layers, none of the
broker clients (`RabbitMQ.Client`, `Azure.Messaging.ServiceBus`, `Amazon.SQS`,
`Amazon.SimpleNotificationService`), the banned `MassTransit`, `Grpc` or `Google.Protobuf` may
appear (`Rules/Layering/ArchitectureRules.Transport.cs`). Transport belongs only in
Infrastructure, the vendor adapters, the `*.Service` hosts, and `*.Contracts` projects.
A matching detail worth knowing, recorded in the rule itself: it matches by namespace *prefix*, so `'Grpc'`
catches `Grpc.Core` / `Grpc.Net.*` / `Grpc.AspNetCore` but NOT the project's own `MMCA.Common.Grpc`
(which starts with `MMCA`), so the rule does not accidentally flag the framework's own transport
package.

#### `PiiConventionTests` (ADC)
`MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs`

The same rule as in the framework, here over the ADC modules and their real data subjects.
The base checks both directions: an entity with a `[Pii]`
property must implement `IAnonymizable`, and a text or value-object property that `Anonymize()` overwrites must carry
`[Pii]`. It proves the second on live objects, so the class supplies one filled-in sample per anonymizable type:
`User`, `Speaker`, `Ticket`, `TicketImportRun` and `LeaderboardOptIn`. On the Conference `Speaker` only
`Email` is marked, the contact address Organizers hold. The name properties stay unmarked and are recorded in
`UnmarkedPersonalDataAllowList` with the reason "public conference data, published on the site", next to
the venue addresses and the organizer contact address. `MinimumPersonalDataMembers => 16` keeps the
marking scan from passing on an empty set.

#### The remaining ADC classes

The first group is thin subclasses whose rule comes from the base; a few add an allowlist entry or an
anti-vacuity floor. The second group carries a per-repo override or a bespoke fact, which is where the
interesting decisions live. The third group lists the rest by folder.

| Class | Focus |
|---|---|
| `DomainPurityTests` | Framework-independence of all module Domain layers; adds `RabbitMQ` to the forbidden list |
| `HandlerConventionTests` | Handlers and validators live in Application, handlers inject neither other handlers nor are injected by services, an Application `*Service` takes at most eight constructor parameters, and event handlers are sealed |
| `ConcurrencyConventionTests` | No `*UpdateRequest` implements `IConcurrencyAware`: the concurrency token travels in the `If-Match` header, never in the body (ADR-035) |
| `EntityConventionTests` | Entities are sealed and live in Domain, aggregate roots have a `Create(...)` that returns a `Result` and no public constructor, properties have no public setter, and DTOs stay out of Domain and Infrastructure |
| `NamingConventionTests` | Handler/repo/service naming follows conventions, and no `[LoggerMessage]` template names the reserved `{EventId}` property |
| `EventConventionTests` | Integration events inherit `BaseIntegrationEvent`, declare a `SchemaVersion` and a unique `[EventName]`, live in a `*.IntegrationEvents` namespace of a Shared assembly, and carry no entity (ADR-010) |
| `ImmutabilityTests` | DTOs, events, commands, queries and value objects expose no public setter other than `init`, and value objects are sealed and live in Shared |
| `SharedLayerTests` | A Shared project depends on none of its module's internal layers, on no other module's Shared and not on EF Core, and its enums state explicit values |
| `SliceCohesionTests` | Each `Application/{Aggregate}/UseCases/{Operation}/` slice keeps its command/query, handler and validator in one namespace (§5) |
| `AnonymousEndpointTests` | Every `[AllowAnonymous]` endpoint is a declared, reviewed exception rather than an accident (§11) |
| `CascadeSoftDeleteConventionTests` | An aggregate root that owns auditable children deletes them in its own `Delete()`. `Speaker` is the one reviewed exemption (BR-70) |
| `ContractImplementationTests` / `ServiceContractPurityTests` | Implementations of `[ServiceContract]` interfaces are internal. Contract types never reach the producing service's inner layers and are never declared inside them, and every module Shared interface a `Contracts` adapter serves carries the marker |
| `DomainEventHandlerSaveTests` | A domain-event handler never saves, neither directly nor through a type it calls. `PointsAwarder` is the one allowed type |
| `DomainThrowTests` | Domain code returns `Result` failures rather than throwing |
| `ErrorCatalogTests` | An error code is produced by one owning type, unless it is on the shared list (`AllowedSharedCodes`), and starts with an allowed prefix (ADC uses its aggregate names) |
| `IdempotencyConventionTests` | Every POST action declares `[Idempotent]` or `[NonIdempotent("why")]` |
| `ProtoContractTests` | The field numbers and types of the eleven `.proto` files are frozen |
| `SoftDeleteEnforcementTests` | No code calls an EF member that erases rows, except the framework types the base lists |
| `SortableColumnConventionTests` | A grid column that offers sorting is a `PropertyColumn`, so the sort names a real property |
| `MicroserviceExtractionTests`, `LayerDependencyTests`, `ModuleIsolationTests`, `PiiConventionTests` | Covered above |
| `HandlerResultConventionTests` | Every handler's `TResult` is `Result` or `Result<T>`, turning the pipeline's runtime `ResultFailureFactory` constraint into a build-time gate |
| `FrameworkVersionConsistencyTests` | All `MMCA.Common.*` pins in `Directory.Packages.props` share one version: ADR-016 lockstep made executable, so a partial sweep reds at CI time |
| `SpecificationConventionTests` | No specification filters by navigating to another entity (which would not translate if that entity moved data source); kept on as a forward safeguard after the Cosmos/SQLite trial was reverted (ADR-018) |
| `StateManagementConventionTests` | The module UI assemblies carry no mutable static state (a static member is shared across every Blazor Server circuit) and stateful UI services stay scoped (§19) |
| `UIArchitectureConventionTests` | Every code-behind under `Source/` stays within 400 lines and every inline `@code` block within 120 (§18) |
| `MiddlewarePipelineOrderTests` | The edge-pipeline order base (ADR-079), subclassed with an empty body because ADC's service hosts all run the framework's own `UseCommonMiddlewarePipeline()`, through `UseMmcaServiceHostAsync` |
| `CqrsContractTests` | Every command or query that declares its result type through a contract marker is handled by a handler of the same kind returning exactly that type; the internal-command dispatcher resolves the handler only at run time, so a mismatch would otherwise surface only when the command is drained |
| `ValidationErrorCodeTests` | No validation error code a client receives is a FluentValidation default (a validator class name); it fails on a hand-written code ending in `Validator` or on a read of `ValidationFailure.ErrorCode` that forwards the raw code |
| `AuditedSecretConventionTests` | On every audited entity, a property of any visibility ending in `Hash`, `Secret`, `Token`, `Salt` or `Password` carries `[Sensitive]` or `[Pii]`, so the audit trail records the redaction placeholder instead of the value (§30) |
| `ControllerConventionTests` | Controllers are sealed, inherit a framework base (`ApiControllerBase`, `OAuthControllerBase` or `ServiceInfoControllerBase`), and touch neither Infrastructure nor EF Core. A read override does not restate public caching, and a `[SupportsIfMatch]` action does not restate its 412 and 428 responses. ADC needs no exemption |

| Class with a per-repo override | The decision it encodes |
|---|---|
| `IntegrationEventContractTests` | Freezes the cross-service async wire contract as literal signatures. Reshaping one without versioning it reds the build |
| `ConstructorDependencyCountTests` | Single-responsibility ceiling of **8** constructor parameters for an Application `*Service` (9 for controllers, 7 for handlers). The base also fails when the ceiling sits above the highest count in the code, so the number cannot carry spare room: it always states the real mark. When a service loses a dependency the ceiling must follow, which is what took it from 9 to 8 on 2026-12-04, when `IExternalLoginEmailVerifier` left `AuthenticationService` |
| `RawQueryableConventionTests` | Application code must not use the repository's raw `IQueryable` surfaces (EF-coupled handlers cannot move behind a gRPC boundary). `AllowedFiles` is an adoption ratchet of repo-relative paths pinning existing deliberate uses so only NEW code is blocked, and an entry that no longer matches a raw use fails as stale; the base's `ApplicationSourceDirectories()` default scans every declared module's Application project, so the thin Notification module is scanned under the same rule |
| `FormsConventionTests` | The Conference create forms derive from `CreatePageBase` and keep their `UnsavedChangesGuard`, dirty tracking, validated `MudForm` and per-form error summary (§24). Whether a field is required is read from the model. `MinimumCreateForms => 9` is the anti-vacuity floor, and the base has one more fact for the Identity Profile form, which does not match the `*Create.razor` glob |
| `LocalizedTextConventionTests` | No hard-coded user-visible literals in `.razor` and `.razor.cs`; `MinimumScannedFiles = 60` is the anti-vacuity floor |
| `TranslationCompletenessTests` | Every base `.resx` has a complete, non-empty `.es.resx` sibling (`RequiredCultures`); `MinimumBaseResources = 40` is the floor (§27, ADR-027) |
| `CommandValidatorCoverageTests` | Every handled, data-carrying command has a real validator or a reviewed `AllowedUnvalidatedCommands` entry, with a `MinimumCommands => 55` floor so a module dropping out of the map fails loudly rather than passing vacuously |
| `BrandColorTokenTests` | The shared `ADCHome` stylesheet sources the primary brand color from `var(--mmca-primary)`, not a re-hardcoded hex (§20). Reads the embedded CSS, not an assembly |
| `DataResidencyTests` | The data-residency statement in `PRIVACY.md` must match the region where PII is actually provisioned, extracted by `ExtractDeployedRegion` from `deploy.yml`. `ForbiddenResidencyClaims` blocks "central United States" and "West US 2", two regions the text must not name (§30) |
| `ObservabilityConventionTests` | Every provisioned SLO alert in `infra/main.bicep` keeps a matching, severity-correct section in `infra/OPERATIONS.md`, and no orphan runbook sections exist. It also requires a workbook or dashboard resource, and `MinimumAlertSpecs => 6` is its floor (§13) |
| `SqlAuditConventionTests` | Reads the embedded `infra/main.bicep`. The auditing policy must record audit-trail updates and deletes on every service database except `ADC_Notification`, the security-audit table list must hold only `StorageBlobLogs`, and the databases conference mode scales up must be exactly the service databases, so one added to `serviceDatabaseNames` alone cannot stay on the small tier under conference-day load |
| `DecoratorPipelineOrderTests` | The ADR-058 runtime conformance base, driven against the real `ChangePreferencesCommand` / `GetUserPreferencesQuery` pair through the Identity module's genuine registration sequence |
| `PublicCachedReadScopeTests` | A `[PublicCachedReads]` controller serves its base reads from one output-cache entry shared by every caller, so its read scope must never depend on who is asking. `ReviewedReadScopeOverrides` lists the eleven Conference controllers that scope by role only, so the shared entry only ever holds the public view, and `MinimumScannedControllers => 14` is the anti-vacuity floor for the fourteen such controllers |

| Folder | Class | What it holds |
|---|---|---|
| `Api/` | `AuditViewGrantTests` | The `audit:view` permission is granted to Organizer and not to an attendee |
| | `ForwardedJwtAudienceTests` | The three hosts that validate Identity's tokens all go through the call that requires a configured audience (ADR-004) |
| | `MachineClientParticipationTests`, `MachineClientsSwitchTests` | Every Engagement controller either refuses machine tokens or is listed with a reason, and machine clients ship switched off (ADR-140) |
| | `McpToolAccessDeclarationTests` | Every MCP tool states whether it is public or permissioned (ADR-138) |
| | `NavigationContractTests`, `NavItemGuardContractTests` | The Route Contract table in the published `adc-NavigationFlow.md` matches the pages and their guards, and no menu entry is looser than the page it opens (§25) |
| | `PermissionCoverageTests` | Every permission a controller, page, MCP tool or menu entry names is granted to at least one role |
| | `EntityReadScopeDeclarationTests` | Every entity controller declares who may read its rows |
| | `ServiceHostOpenApiCallTests` | Each of the four service hosts keeps its own `AddOpenApi()` line, which the XML-comment generator needs |
| `Contracts/` | `IntegrationEventPayloadPurityTests` | No integration-event property reaches a type from a Domain assembly (ADR-010) |
| | `RoomCheckInModeTests` | The Conference host ships with room-code enforcement off, because the store build of the mobile app sends no code |
| | `ServiceCallCycleTests` | The gRPC call graph between the four services gains no new cycle, and an allowed cycle that disappears must leave the list |
| `Cqrs/` | `CacheInvalidationConventionTests` | A command that evicts cached reads names its aggregate instead of writing a key prefix |
| | `CancellationTokenConventionTests` | Public async methods in Application and Infrastructure end with a `CancellationToken` |
| | `QueryHandlerReadRepositoryTests` | Query handlers never take the write repository |
| | `RawSqlConventionTests` | No call to `FromSqlRaw`, `SqlQueryRaw` or `ExecuteSqlRaw` |
| | `RequestAuthorizationDeclarationTests` | Every command and query requires a permission, carries `[AuthorizationNotRequired("reason")]` or is on the reviewed list (`ReviewedUndeclaredRequests`) |
| `Domain/` | `ClockReadTests` | Domain and Application take time as an input and never read the system clock |
| | `DeleteBehaviorConventionTests` | In the four finalized EF models, every cascading foreign key was chosen explicitly, and each model holds the tables of its committed migrations |
| | `StronglyTypedIdTests` | The shape rule for strongly typed ids (ADR-115); it has no subject in ADC, which uses identifier aliases |
| `Governance/` | `CostTagConventionTests` | Each of the six deployables and each service database carries a `service` cost tag |
| | `CryptographyUsageTests` | No ADC module holds a cryptographic key of its own |
| | `BackgroundHopDeploymentTests`, `WebAssetsRestoreTests` | The message-signing key reaches the four service apps, the anonymous per-address rate-limit window is off on them, and locked Blazor projects state `RequiresAspNetWebAssets` |
| | `MailRelaySettingsTests` | The mail relay's address, account and password reach Identity only in the template, `bootstrap-identities.ps1` grants the password to Identity alone, and `Smtp__EnableSsl` stays on every service (§11) |
| | `OriginRefusedAlertTests` | A refused origin raises its own alert on the first hit, and every entry of `scheduledQueryAlertSpecs` has a runbook section (§13) |
| | `LogIngestionCapParameterTests` | The description of the daily log ceiling in `infra/foundation.bicep` offers only values the parameter accepts |
| | `FeatureFlagLifecycleTests` | Every feature flag is declared permanent or temporary, and a temporary one fails after its removal date (ADR-031) |
| | `FolderWidthTests`, `SourceFileLengthTests` | Folder width, and 400 lines per source file with a baseline whose listed files may not grow |
| | `LegalDocumentConsistencyTests` | The terms page prints the terms version of Identity's settings, both copies of the privacy policy state one effective date, and the production legal links are public https addresses of the Gateway pages (§30) |
| | `MessageBusBackpressureTests` | Each service sets a positive prefetch count at least as large as its concurrency limit (§12) |
| | `SpanishAccentTests` | No Spanish resource ships a common word without its accent |
| | `SubstitutabilityTests` | No override throws `NotSupportedException` or `NotImplementedException` |
| | `HandlerTestCoverageTests`, `PageE2ECoverageTests`, `ManualCaseTraitTests` | Every handler is named by a test, every page route is named by a path in the Playwright suite or allowlisted, and the number of linked manual cases never drops (ADR-147) |
| `Layering/` | `AiDependencyIsolationTests` | No layer outside Infrastructure names a language-model SDK (§16) |
| | `ArchitectureMapCompletenessTests` | Every module project on disk is in `AdcArchitectureMap` |
| | `CrossModuleReferenceTests` | Every project reference between two modules is on a reviewed list |
| | `DependencyVersionTests` | A `MassTransit*` pin fails the build (ADR-118) |
| | `NamespaceCycleTests` | No namespace cycle beyond the accepted ones |
| `Privacy/` | `ErasedUserGuardCoverageTests` | Every caller of the check-in processor, plus the points awarder and the two ticket linkers themselves, uses the erased-account check |
| | `InvitationLifetimeTests` | Invitation links live 3 days, as `PRIVACY.md` states |
| | `MobileBackupTests`, `RegistrationAddressTests` | Android backup is off, and registration asks for no postal address |
| | `PiiInventoryTests` | The `[Pii]` properties and the inventory table in `PRIVACY.md` match in both directions (ADR-005) |
| `Ui/` | `HomeFocusRingTests`, `PageHeadingTests` | The home page's focus ring on dark bands, and exactly one level-one heading per page |
| | `ImageSizingTests`, `InlineStyleTests`, `MudPaletteVariableTests` | Two images shrink to a phone's width, no `.razor` file has an inline style, and every palette variable named exists (§20) |
| | `LifetimeTokenConventionTests` | Components never read `_cts.Token` directly, which throws after disposal |
| | `MauiHostShellTests`, `MobileHostParityTests` | The MAUI head's platform files, and the same production hostnames in every file that hardcodes them |

### The topology gate that reads the AppHost and the Bicep

Like several of the gates above, this one reads artifacts rather than assemblies. It
lives outside the architecture project, in the Gateway suite:
`AppHostBicepParityTests` (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs`), a thin subclass whose two facts live in MMCA.Common's `AppHostBicepParityTestsBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/ServiceDiscovery/AppHostBicepParityTestsBase.cs`).

The service-discovery topology is declared **twice** and nothing connects the two declarations. The
Aspire AppHost's `WithReference(peer)` calls inject `services__{peer}__{endpoint}__0` environment
variables for local development and the E2E stack; `infra/main.bicep` hand-writes the same variables
onto each production container app. So a new cross-service call wired in the AppHost boots locally,
passes every test, and then fails in production with an unresolvable service name, and the reverse
case (a Bicep entry for an edge that no longer exists) is dead configuration nobody notices.

Two facts close the loop in both directions:
`EveryAppHostServiceReference_HasAMatchingBicepServiceDiscoveryEntry` and
`EveryBicepServiceDiscoveryEntry_HasAMatchingAppHostReference`. Three details are worth
reading:

- **Both files are read as text, not executed.** The AppHost is a
  `DistributedApplication` that hangs when started headless, and Bicep is not executable in a test
  process at all. `AppHostBicepEdgeParser` reads `Source/Hosting/MMCA.ADC.AppHost/Program.cs`
  statement by statement, mapping each `AddDotnetProject("name", ...)` variable to its Aspire
  resource name and attributing every `WithReference` to the resource the statement
  is about, so both the chained and the standalone call forms are counted. The service arguments of
  `WithMmcaGateway` and the gateway argument of `WithMmcaUi` count as edges too. The parse
  is deliberately narrow so reformatting either file does not move the gate.
- **The exception list carries reasons, not just names.** `KnownAppHostOnlyEdges` holds the
  one UI edge (`ui->gateway`) that production deliberately does not wire as service discovery, and the remarks
  above it say why: the Blazor server head reaches only the gateway, through
  `Api__ApiEndpoint`, because one of its consumers is a SignalR `HubConnection` that builds its own
  message handler and never sees the service-discovery handler, while the WASM client needs the
  separately-configured browser-reachable `Api__WasmApiEndpoint`. The base class states the operating
  rule plainly: an unexplained entry is indistinguishable from the drift the test exists to catch.
  An entry with a blank reason fails the test.
- **The parse is guarded against becoming vacuous.** Each fact first asserts that the edge set it starts from is
  non-empty, on the grounds that an empty parse means the test stopped reading the file rather
  than that the file is clean.

[Rubric §17, DevOps & Deployment]: §17 assesses whether the deployment configuration is verified
rather than trusted; this is a unit-tier test that gates a production infrastructure fact, at no
Azure cost and no container start. [Rubric §13, Observability & Operability]: an unresolvable
service name is a production-only failure with a confusing signature, and this converts it into a
build-time one.

### The same rules in Store and Helpdesk

MMCA.Store's `MMCA.Store.Architecture.Tests` subclasses most of the same bases over `StoreArchitectureMap`,
and adds the same two order gates (`DecoratorPipelineOrderTests.cs`, `MiddlewarePipelineOrderTests.cs`). Store and Helpdesk also subclass `DependencyVersionTestsBase` and
`FrameworkVersionConsistencyTestsBase`, the same pair ADC adopts (Store:
`Layering/DependencyVersionTests.cs` and `Governance/FrameworkVersionConsistencyTests.cs`; Helpdesk:
`Governance/DependencyVersionTests.cs` and `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`).

MMCA.Helpdesk is the interesting case, because it is the reference app: its architecture
suite starts in **one file** of 27 subclasses, all but one over `HelpdeskArchitectureMap`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`), most of them
one line long, which is the intended cost of adoption made visible. The subclasses that need more than
that have a file of their own, beside it (`AnonymousEndpointTests`, `ContractImplementationTests`,
`ServiceContractPurityTests`, `DecoratorPipelineOrderTests`, `MiddlewarePipelineOrderTests` and a few
others) or in a topic folder (`Caching/`, `Cqrs/`, `Domain/`, `Governance/`, `Layering/`, `Security/` and more).

Two details in that file are worth reading. Several subclasses carry a short comment explaining why
the seed opts in even where the rule is vacuous today: `SpecificationConventionTests` is vacuous
because Tickets has no specifications, but keeps the reference app consistent and guards future ones, while `EventConventionTests` is explicitly non-vacuous because Tickets ships
`TicketOpenedIntegrationEvent`. And `CommandValidatorCoverageTests` sets `MinimumCommands => 6` against
7 real commands, with the reasoning that the floor should sit just below the true
count so a rename does not trip it while the module dropping out of the map still does.

The trailing comment is the part to read last: it gives a reason for most of the bases that are **not**
adopted. Some are legitimately inapplicable: `ConstructorDependencyCountTestsBase`
deliberately fails when it finds no Application `*Service`, and this seed's Application layer is
handlers-only. The comment names the trigger for adopting it (the moment an Application `*Service`
appears). Others are left out because the rule would fail in the seed or in a freshly
generated app. That distinction is the difference between an audited
inventory and an unexamined one.

### The compile-time layer rules the packages ship

The runtime rules above have a compile-time counterpart that ships inside the packages rather than in
a test project. `MMCA.Common.Shared` carries a `buildTransitive` targets file that gives any consumer
project named `{App}.{Module}.{Layer}` the layer rules at `ResolveProjectReferences`, with no opt-in
(source: `MMCA.Common/Source/Build/MMCA.Common.Shared.targets`): `MMCA0001` for a forbidden project reference and
`MMCA0002` for a forbidden package reference. The proof runs in `package-consumption`,
the job of Common's `ci.yml` that consumes the freshly packed local feed, in the step "Layer rules ship with the packages
(compile-time probes)". Each named step of that job calls one script,
`MMCA.Common/build/consumer-check/Invoke-ConsumerCheck.ps1`, one stage per step (`Pack`, `Scaffold`, `Build`, `Probes`). The reason is stated above the
first step: the script is the one implementation a contributor also runs locally, where
`pwsh build/consumer-check/Invoke-ConsumerCheck.ps1` runs all four stages, while one stage per CI step
keeps each step's name and log. A non-`All` stage refuses to run without a pinned
version, so every stage builds against the same packed nupkgs.
The `Probes` stage builds one positive probe and two negative ones,
and each negative probe must both fail and fail for its named code: `Assert-ProbeFails` stops the check
when the probe builds and again when its log lacks the expected code,
for `MMCA0002` on a domain probe that references the Infrastructure package and `MMCA0001`
on a domain probe that references an Application project. The negatives carry the weight: a
passing probe on its own would also pass if the targets file were silently missing from the package, so
only a build refused with the expected code proves the rules arrived.

---

## 5. Integration and E2E strategy

### Per-service integration tests (SQL-gated)

The four integration test projects (Identity, Conference, Engagement, Notification) each boot their
service in-process with `WebApplicationFactory<Program>`. **The lifecycle is not written per repo:**
it lives once in `SqlServerIntegrationTestFixtureBase<TEntryPoint>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/SqlServerIntegrationTestFixtureBase.cs`), and the
concrete fixture supplies only the host-specific delta. Reading the base is what tells you what a
test run actually does:

1. **Database naming.** The throwaway SQL Server database gets a GUID-embedded name,
   `{DatabaseNamePrefix}_{Guid:N}`, on the server given by the repo's
   `SqlBaseEnvironmentVariable`. If that variable is absent it defaults to
   `(localdb)\MSSQLLocalDB`. A fixture whose host reads several `DataSources` entries can set
   `UseDatabasePerDataSource` to give each entry a database of its own; the default is one shared database.
2. **Environment injection.** Before the host builds, `ASPNETCORE_ENVIRONMENT=Testing` and the
   connection string are pushed as **process environment variables**, then the
   subclass pushes its own. Process variables rather than `ConfigureAppConfiguration`
   because the host reads these at configure-time, before `WebApplicationFactory`'s
   `ConfigureServices` override runs. Pinning `Testing` also stops `appsettings.Development.json`,
   the settings of a local run, from loading.
   Only the **first** original value per key is recorded, so re-pushing a key cannot
   clobber the restore point, and every one is restored on disposal. Because the variables belong to the
   whole process, `ProcessEnvironmentGate` lets only one fixture run at a time.
3. **Schema migration.** Creating the first `HttpClient` forces `Program.cs` to run, which
   initializes the database with the host's own `DatabaseInitStrategy` setting, `Migrate` in all four
   services. That creates the database and applies the migrations, so the schema under test is the one production produces, not a fixture's
   guess.
4. **Per-test reset via Respawn.** `Respawner.CreateAsync` configures Respawn to delete
   all rows except `__EFMigrationsHistory`. Each test calls `ResetDatabaseAsync()` through `IntegrationTestBase.InitializeAsync()` before its body runs. This is faster
   than dropping and re-creating the database and handles foreign key cascades automatically.
5. **Disposal.** `SqlConnection.ClearAllPools()` releases pooled connections so the database is free
   to drop, then a `SET SINGLE_USER WITH ROLLBACK IMMEDIATE` + `DROP DATABASE` removes it. The fixture generates the GUID name, so it is never user input, which is why the CA2100
   suppression there is safe.

The Identity fixture is what is left after all that:
`IdentityIntegrationTestFixture` (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestFixture.cs`)
declares `ADC_TEST_SQL_BASE` and `ADC_IdentityIntegrationTest`, returns its
factory, and overrides `ConfigureTestEnvironment` with the Identity-specific
concerns (the base itself re-points every named SQL Server `DataSources` entry at the
throwaway database): the committed RS256
test keypair and `kid`, a fixed service-token signing key, the outbox switched on, JWKS publishing switched off, a lifted
registration throttle so the register tests can create several accounts from one IP, and dummy OAuth client credentials so the Google/GitHub challenge endpoints wire up
without any real provider call. It is left **non-sealed** so
`JwksEnabledIdentityFixture` can add the single JWKS-publishing delta.

The web-application factories derive from the framework's `ServiceHostTestFactory<TProgram>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ServiceHostTestFactory.cs`), which applies the
shared test defaults: the `Testing` environment, relaxed JWT metadata, the OpenAPI document mapped, and a
global rate limiter replaced by a no-op `integration-tests` partition, because a suite sends more requests
per minute than the real limit allows.

Cross-service gRPC edges are faked for isolation. The non-Identity factories set `Audience`, which
re-points the host's bearer scheme at the in-process test key, and each factory replaces gRPC clients
that would call other services with in-process fakes (the Identity one also fakes `IEmailSender`). Two clients
stay unreplaced: Identity's ticket-invitation client and Notification's event live-validation client. This keeps each integration suite testing only its own service's
behavior. [Rubric §14, Testability]: §14 awards credit for isolation, per-test DB reset plus
per-service `WebApplicationFactory` means each test is truly independent.

### Testcontainers tiers: where the fakes stop

The fakes above are the point of the per-service tier, and also its limit: nothing in it exercises a
real broker or a real cross-service call. Two Docker-dependent projects close that gap, both in
`MMCA.ADC.slnx` but in neither `.slnf`, so a full `dotnet test --solution MMCA.ADC.slnx` needs a
Docker daemon.

- `MMCA.ADC.CrossService.IntegrationTests` (13 types) boots the four service hosts in one process (Identity,
  Conference and Engagement once, Notification as two replicas)
  against real SQL Server, RabbitMQ and Redis containers and drives the genuine outbox to broker to
  consumer round-trip (the `UserRegistered` speaker auto-link, the `SpeakerLinked`/`Unlinked`
  back-link) plus the real Conference to Engagement gRPC read. The two Notification replicas prove that
  a hub push sent by one reaches a client connected to the other across the Redis backplane.
- `MMCA.ADC.ServiceBusEmulator.IntegrationTests` (3 types) smokes the Service Bus transport against the
  official Azure Service Bus emulator for broker parity.

Neither is in `deploy.needs`, so a deploy never waits on a Testcontainers run. Both run from their own
workflow, `cross-service-tests.yml`, as jobs `cross-service` and `servicebus-emulator-smoke`, on two
automatic triggers with two purposes (plus manual dispatch). On **every pull request to `main`** both are required checks, so a change that breaks the broker round-trip or
a cross-service gRPC read cannot merge; there is no path filter, because a workflow-level one would
leave a required check pending forever.
On a **weekday-nightly schedule** (06:00 UTC, Monday to Friday) they catch what no pull request
changes, such as a moved container image or an expired package, and their **recency** gates the deploy through
`cross-service-freshness`, a step of the `freshness` job in `MMCA.ADC/.github/workflows/deploy.yml`: the deploy fails when the newest
run that proved **both** tiers is more than 5 days old. Any completed run counts, whatever triggered it, but only when both
jobs succeeded in that same run rather than skipped (the shared `freshness-gate` action checks this). The emulator smoke is **authoritative** rather than advisory,
and the workflow comment records the standing rule: if it
goes red, fix it or dispatch a green run, do not re-add `continue-on-error` to unblock a deploy. The
window is 5 days because the nightly runs on weekdays only and skips a night with no new commits, so a
legitimate weekend or holiday gap does not red the gate. Both jobs also sit
behind a `should-run` guard that skips a scheduled night with no new
commits and always runs on any other event.
Each job runs with a floor equal to its measured count, `11` for the cross-service tier and `3` for the
emulator smoke, so a run that loses a test fails instead of
feeding `cross-service-freshness` a partial proof.
That is the general pattern for a tier too expensive to run per-deploy: gate
on the freshness of the evidence rather than on the run itself. MMCA.Store mirrors the scheduled half
with `MMCA.Store.CrossService.IntegrationTests` and `MMCA.Store.ServiceBusEmulator.IntegrationTests`
behind its own `cross-service-freshness` gate, with the same 5-day window and
floors of `6` and `2`. Store's workflow has no pull-request trigger.

The full Aspire composition is booted where it is exercised end to end: `e2e.yml` starts the consumer
AppHost for every Playwright run (the step first mints an ephemeral
3072-bit RSA signing pair for the Identity service, because outside Development the
framework refuses a key below `Jwt:MinimumRsaKeySizeBits`, default 3072), and the framework's own
AppHost tier, the blocking `apphost-testing` job in MMCA.Common's `ci.yml`, covers the shared
`Aspire.Hosting.Testing` base.
`cross-service-tests.yml` carries no AppHost job: its two test jobs are the two the freshness gate
requires.

### The AppHost outage tier (`apphost-tests.yml`)

`MMCA.ADC/.github/workflows/apphost-tests.yml` is the consumer-side counterpart of the framework's
`apphost-testing` job. Its single job, `apphost-outage`, runs on `ubuntu-latest` with a 45-minute budget and executes `MMCA.ADC.AppHost.OutageTests`.
That project boots the **real** ADC AppHost through Aspire's testing builder (SQL Server, Redis,
RabbitMQ, MailDev, the four services, the gateway and the UI) on session-lifetime, throwaway
containers, stops Redis in one test and RabbitMQ in the other, and asserts what Notification's `/health`, `/health/ready`
and `/alive` answer while each dependency is down and after it is back. The
assertions come from the shipped `DependencyOutageTestBase` in `MMCA.Common.Testing.Aspire`, the base
the framework's own sample outage scenario exercises in `apphost-testing`.
There is deliberately no SQL Server scenario: a restarted SQL Server container comes back empty and the
services migrate only at start, so the assertion would test the container, not the stack.

**When it runs.** On demand, weekly on Tuesdays at 07:00 UTC (placed off the Monday and Thursday E2E
nights), and on a pull request that touches the AppHost, anything under `Source/Services/`, the test
project itself or `Directory.Packages.props`. A newer push to the same ref cancels the older run, and the token is read-only.

**The steps, and why each exists.**

- **Free runner disk**: the stack's images plus the build fill the hosted
  runner's root volume, which kills the runner before any log uploads, so toolchains the job never uses
  are dropped first (the same reason `e2e.yml` gives).
- **Two runtimes**: `global.json` pins the .NET
  11 SDK and the 10.0 runtime is installed beside it, as in `e2e.yml`.
- **Dev certificate**: the job creates the HTTPS development certificate and tries to trust it, because
  the services launch on their `https` profile and the precondition gate skips every test when no valid
  development certificate is present. The gate does not check trust.
- **Aspire CLI, hash-pinned**: an Aspire 17 C# AppHost cannot build
  without the matching CLI on `PATH` (ASPIRE013), and the test project references the AppHost. No remote
  script is piped into a shell: the step uses MMCA.Common's shared `aspire-cli` composite action, which
  downloads the versioned release archive and refuses it unless its SHA-512 equals the pinned value. The
  action's defaults hold the version (17.0.0; it has to match the Aspire packages' release line, not their
  patch number) and the hash in one place. The same action installs the CLI in ADC's and Store's `e2e.yml`,
  in ADC's `deploy.yml` integration job, in MMCA.Common's own `consumer-source-build` and
  `apphost-testing` jobs, in the four MMCA.Helpdesk CI jobs that build an AppHost and in Helpdesk's
  `release-templates.yml`.
- **Run the tier**: a plain (not locked) restore matching the AppHost's in
  `e2e.yml`, the opt-in `MMCA_APPHOST_TESTS: '1'` that `AppHostEnvironmentGate` reads, and
  `--minimum-expected-tests 1`.

**Why it gates nothing.** The workflow is not a required check, not in `deploy.needs` and not a
freshness input, so a red run fails this workflow only. The project sits
outside `MMCA.ADC.slnx` and both solution filters, so the unit loop never builds it.
The `deploy.yml` integration job does compile it, so it cannot rot unnoticed. A missing precondition (opt-in unset,
no Docker, no development certificate) makes every test skip with the gate's reason, and the floor of `1`
keeps a run that discovered nothing red rather than a green no-op.

The three AppHost-booting layers divide the work this way: `e2e.yml` boots the AppHost to drive the
healthy path through a browser, MMCA.Common's `apphost-testing` proves the shared fixtures and the
outage base against a sample AppHost on every framework change, and `apphost-tests.yml` proves the same
outage base against ADC's real composition weekly and on every composition-touching PR.
[Rubric §29, Resilience & Business Continuity]: §29 assesses whether the system's behaviour under
dependency failure is designed and verified rather than assumed; this tier turns "what do the health
probes say while Redis or the broker is down, and do they recover" into an executed assertion against
the production composition.
[Rubric §32, Dependency & Supply-Chain]: §32 assesses how third-party artifacts enter the build; the
Aspire CLI is fetched by exact version and refused on a SHA-512 mismatch rather than installed by a piped
script.

### MMCA.Common unit-level infrastructure tests

`MMCA.Common.Infrastructure.Tests` (1,047 types) uses SQLite-backed `EnsureCreated` contexts for
tests that need a real EF pipeline, with `MMCA.Common.Infrastructure.Tests.MigrationsFixture` beside
it as the real migrations assembly that `MigrationApplyProofTests` applies to a SQLite file. SQLite avoids the SQL Server dependency
entirely, which is why `MMCA.Common` builds and tests without any SQL Server or Docker in the local
environment. The tradeoff is that SQLite does not support all SQL Server features (row-level locking,
certain index hints), but EF Core's cross-provider abstraction is sufficient for the behaviors being
tested (outbox persistence, repository queries, soft-delete filters). Where the shared cache itself
is the thing under test, a fake is not enough: only a server shows under which key each entry lands, that
an entry another cache writer left in its own format is a miss and not an error, and how far a prefix
invalidation reaches. `MMCA.Common.Infrastructure.Redis.Tests` therefore runs Redis
via Testcontainers, out of the slnx, in its own CI job,
which is a required merge check because the two-level cache is production-relevant to ADC and Store.
`rabbitmq-integration` is required too; the other Testcontainers and emulator tiers below stay advisory as contexts
of their own, although a red one removes its coverage from the required `coverage-risk` job and can turn
that check red (see Coverage floors in section 7).
The same argument has a second instance: `postgresql-integration` runs the shipped
`PostgreSQLDbContext` against a real PostgreSQL container because the SQL the framework **emits** is
what matters there, and a model assertion cannot express it (a partial-index predicate written the SQL
Server way, a soft-delete predicate comparing a boolean to `0`, or a non-UTC `DateTime` Kind all build
a valid EF model and are rejected by the server). The same job runs the built-in PostgreSQL broker
transport against that server. A third, `sqlserver-integration`,
runs the shipped `SQLServerDbContext` and `DbContextFactory` against a real SQL Server
because there the **session** state and server-generated values matter, and neither a mock nor SQLite
can express them: `SET IDENTITY_INSERT` holds only on the session that ran it, a rowversion is issued
by the server on every write, and the outbox row must reach the database in the same `SaveChanges` as
its aggregate. It is not a required check. Two more apply the same argument to the cloud adapter packages.
`aws-integration` runs `MMCA.Common.Aws` against LocalStack, because only a real
endpoint settles whether the S3 API accepts the requests the adapter builds (checksum posture,
path-style addressing) and whether the ambient `MMCA-*` headers survive SNS plus SQS, packed into one message attribute
under the 10-attribute cap. `gcp-integration` runs
`MMCA.Common.Gcp` against fake-gcs-server and the Firestore emulator, because only a real endpoint
settles whether a stale `IfGenerationMatch` key-ring write is rejected with 412 and whether the FCM
installation-ownership transaction lets exactly one of two racing claims win. Each
runs its project by path with a floor (`48` and `28`, exact over both frameworks), and neither is a
required check. Two broker tiers follow the same argument. `rabbitmq-integration` runs
the shared broker conformance scenarios against a real RabbitMQ, because only a broker settles that a
fanout exchange fans out, that a delay queue's message TTL dead-letters the copy back for redelivery
and that competing consumers each get a message once. `azure-integration`
runs the native Service Bus transport of `MMCA.Common.Azure` against the official
emulator through `ServiceBusEmulatorFixtureBase`, the base ADC and Store derive their broker-parity tiers
from, because only a real broker settles whether the management plane accepts the topology and whether a
dead-lettered message lands in the native dead-letter queue; its 25-minute budget
covers two cold image pulls, and it is not a required check. An eighth, `apphost-testing`, boots a sample AppHost through `Aspire.Hosting.Testing` to execute the one layer
nothing else runs, the AppHost wiring itself: the solution build never runs an AppHost and every
in-process tier boots hosts directly through `WebApplicationFactory`, so a renamed resource, an
unresolvable reference or a `WaitFor` cycle is invisible everywhere else. It is
**blocking** and a required merge check, even though it is the only tier that
starts a real orchestrator and the slowest thing in the repo per assertion. The
sample AppHost's default scenario declares two resources over one sample project, one with a SQLite
file and one on the Http2-only h2c profile, and needs no container runtime; its outage scenario
(`SampleOutageTests` over `DependencyOutageTestBase`) runs a SQL Server and a RabbitMQ container and
stops and starts them, so the job needs Docker, and the pulls plus the stop-start cycles are why its
budget is 40 minutes. Neither scenario needs a development certificate.
It opts in through `MMCA_APPHOST_TESTS` and runs with `--minimum-expected-tests 1`, which catches a run
that discovered nothing. Skipped tests count toward that floor, so it does not catch a tier whose
tests all skipped.

### E2E tests

`MMCA.ADC.E2E.Tests` (126 types) and `MMCA.Common.UI.E2E.Tests` (49 types) require either the
full Aspire stack (`dotnet run --project Source/Hosting/MMCA.ADC.AppHost`) or the Gallery
backend (`MMCA.Common.UI.Gallery`) respectively. The Aspire AppHost starts SQL Server, Redis,
RabbitMQ, MailDev, all four service hosts, the Gateway, and the UI; it cannot be launched
headlessly in a local background shell (it stalls at control-plane init), which is why the browser
tier is a CI concern and an interactive-terminal concern, never a background one. In CI, where Docker
is available, `e2e.yml` brings the stack up with `dotnet run` on the AppHost and the hang does not
occur.

That workflow is also where the cold-start hardening lives, and it is worth reading because cold start
is the dominant cause of red E2E runs. Two steps do the work: a **per-service**
readiness gate that waits until the UI's own `/health` returns 200 and Identity (the login path) and
Conference (the data path) each return 200 through the Gateway, so the suite never starts against a
half-warm backend; and a warm-up step that JITs every service's hot path before the timed suite,
including a **real admin login POST** that exercises the Identity DB user lookup, the password hash
and RS256 signing, which a UI-only warm-up does not touch. `E2E_TIMEOUT` is 45 seconds for the
residual first-navigation latency. The note beneath them is the kind of thing
worth keeping: a red run here is residual cold-start timeouts, not an a11y or product regression, so
do not "fix" it by disabling prerender.

When a run does go red, the evidence is in the processes' own logs, not the AppHost's. The
`Collect service logs` step runs on `failure()` (the same condition as the upload below, its only consumer) and sweeps the working tree, `$HOME` and `/tmp` for
every `MMCAADC*.txt` rolling Serilog file, then flattens them into `artifacts/service-logs/`. The glob covers the four services and the UI host (`MMCAADCUIWeb<date>.txt`),
and the UI host is in the sweep because it runs the Blazor Server circuit. The search
is that broad because the directory each process writes to depends on the working directory Aspire
launches it from, and it is needed at all because the AppHost orchestrator log carries only DCP and
dashboard chatter, never the services' own output. The bundle is uploaded only on
`failure()` with a 3-day retention (the upload step): a green run needs no offline triage, and each
browser's diagnostics bundle runs to roughly 350 MB.

The cross-browser matrix runs the same suite once per engine by varying `E2E_BROWSER`:
`chromium`, `firefox`, `webkit`. Phone widths are covered by responsive layout testing (grid to card at a
narrow viewport); this suite does not drive the MAUI app. [Rubric §22, Responsive & Cross-Browser/Device]: §22
assesses whether the browser support matrix is exercised; the `E2E_BROWSER` env var is the
mechanism.

**Where the engines actually run differs by repo, and the reason is cost.** The Gallery is
backend-less, so MMCA.Common runs all three engines on every PR and all three are required merge
checks. A full Aspire-stack leg costs roughly twenty to twenty-five minutes, so ADC and Store run
**chromium only** on the deploy path (an input of the reusable `e2e.yml`)
and lean on the Common matrix for engine coverage. Their firefox and webkit legs stay on a **Mon/Thu**
schedule, and the two crons are separate entries rather than one
`1,4` expression specifically so the matrix can branch on `github.event.schedule`: **Monday runs
firefox, Thursday runs webkit**. That costs half of running both engines on both nights
and still exercises each engine every week. A manual dispatch gets all three by default.
Section 7 has the gate wiring.

The nightly's skip-if-unchanged guard works per engine: it compares the head commit with the last run
in which tonight's engine passed, not with the newest successful run, because a non-chromium leg is
`continue-on-error` and its run concludes `success` either way. Store mirrors the guard. Both apps tee the test output to a log, and a report-only
`Report retried tests` step lists every test that failed at least one attempt in the step summary, so a
green run that passed only on retry still names its flaky tests.

[Rubric §21, Accessibility]: the `AssertNoAccessibilityViolationsAsync` call in the shipped workflow
bases, in each app's own `AccessibilityTests` (through `ScanAsync` and `ScanGridAsync` of `E2ETestBase`),
and in `MMCA.Common.UI.E2E.Tests` is the runtime
axe-core gate for WCAG 2.1 AA. Coverage beyond the shared bases is hand-maintained: nothing forces a
new page into `AccessibilityTests`. That suite holds 52 scans in ADC
(`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/AccessibilityTests.cs`) and 32 in Store
(`MMCA.Store/Tests/E2E/MMCA.Store.E2E.Tests/Workflows/AccessibilityTests.cs`), against
65 and 35 `@page` routes in the two apps' own source. A page can have more than one scan.

---

## 6. Worked examples

Three examples tie the infrastructure above to real test code.

### Example A, Architecture fitness function (`DependencyVersionTests`)

The fact and its reason live once in the shared base. Common's own subclass adds the
adversarial facts that prove the rule bites; ADC, Store and Helpdesk subclass it with an empty body:

```csharp
// MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs
public abstract class DependencyVersionTestsBase
{
    [Fact]
    public void MassTransit_MustNotBeReferenced() =>
        ArchitectureRules.NoPackageVersionWithPrefix(   // parses Directory.Packages.props
            "MassTransit",
            reason: "MassTransit is banned (ADR-118, Amendment 2026-11-23): the broker transports are "
                + "framework code over the vendor SDKs behind IMessageBus, and v9 of the library needs a "
                + "commercial license. Remove every MassTransit* PackageVersion.");
}

// MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs
public sealed class DependencyVersionTests : DependencyVersionTestsBase
{
    [Theory]
    [InlineData("MassTransit")]
    [InlineData("MassTransit.RabbitMQ")]
    [InlineData("masstransit.azure.servicebus.core")]
    public void NoPackageVersionWithPrefix_WhenABannedPackageIsPinned_Fails(string packageId)
    {
        var propsPath = WriteProps(("RabbitMQ.Client", "7.2.2"), (packageId, "8.5.12"));
        // ... the rule must throw, naming the offending id
    }
    // ...
}
```

**Why this test exists and what it protects.** The framework runs its own broker transports over
the vendor SDKs
([ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html), amended
2026-11-23), so MassTransit has no remaining role, and its v9 needs a commercial license. A
reintroduced `MassTransit*` pin would compile and pass every unit test, because the unit tier never starts a broker.
`DependencyVersionTests` makes it a
build-time failure: the shared rule parses `Directory.Packages.props` directly, not the compiled
assembly, and matches the prefix case-insensitively as NuGet ids are, so the failure happens in the
`build-and-test` legs before any project even references the package. The lower-cased
`masstransit.azure.servicebus.core` row in the `[Theory]` exists to pin that case-insensitivity.

This is the pattern of a fitness function: an executable rule that enforces a policy that cannot be
expressed as a type error. The Common subclass's throwaway-props facts are part of the design: a ban that
only ever runs against a clean file could pass vacuously forever, so the Common suite proves it
fails on a pinned id and passes on a clean one.
[Rubric §32, Dependency & Supply-Chain]: this is the highest-signal embodiment
of §32 in the codebase, a deliberate, documented dependency policy with an automated gate.

### Example B, Integration test base usage (`IdentityIntegrationTestBase`)

```csharp
// MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestBase.cs
[Collection(IdentityIntegrationTestCollection.Name)]
public abstract class IdentityIntegrationTestBase(IdentityIntegrationTestFixture fixture)
    : IntegrationTestBase<IdentityIntegrationTestFixture>(fixture)
{
    private const string Audience = "AtlDevConapi";

    protected void AuthenticateAsOrganizer(UserIdentifierType userId = 1)
        => SetBearerToken(JwtTokenGenerator.GenerateToken(Audience, userId, "Organizer"));
    // ...
}
```

A concrete test (`AttendeeAuthTests`, `AvatarTests`, etc.) inherits
`IdentityIntegrationTestBase`. The lifecycle is:

1. `IdentityIntegrationTestFixture` starts once per collection (an xUnit collection fixture), migrates
   the database, and creates the `Respawner`.
2. `IntegrationTestBase.InitializeAsync()` calls `Fixture.ResetDatabaseAsync()` before each test.
3. The test calls `AuthenticateAsAttendee(userId)` which calls `SetBearerToken(...)`,
   subsequent `Client.GetAsync(...)` / `PostAsync(...)` calls carry the `Bearer` header.
4. `IntegrationTestBase.DisposeAsync()` disposes `Client`.
5. After all tests run, `IdentityIntegrationTestFixture.DisposeAsync()` drops the throwaway
   database.

The test author writes only the business assertion. All boilerplate (token minting, HTTP client,
DB reset, teardown) is in the shared infrastructure. This is exactly why the shared package exists.
[Rubric §14, Testability]: the fixture isolation + shared infrastructure is a direct measure
of the §14 "integration test isolation" criterion.

### Example C, bUnit component test (`ProfileTests`)

```csharp
// MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/Profile/ProfileTests.cs
public sealed class ProfileTests : BunitTestBase
{
    public ProfileTests()
    {
        // Only the avatar read runs during initialization; the rest is exercised on button clicks.
        // Every Result-returning member needs an explicit setup: an unstubbed Task<Result> hands
        // back null, not a success.
        var users = new Mock<IUserUIService>();
        users
            .Setup(x => x.GetMyAvatarUrlAsync(It.IsAny<CancellationToken>()))
            .ReturnsAsync(Result.Success(string.Empty));

        Services.AddSingleton(users.Object);
        Services.AddSingleton(Mock.Of<IAuthUIService>());
    }

    [Fact]
    public void AvatarCard_FallbackAvatarCarriesAccessibleName()
    {
        // MudAvatar renders role="img"; axe role-img-alt (the deploy-gating Profile WCAG
        // scan) requires an accessible name even in the no-photo fallback state.
        var cut = RenderAs<ProfilePage>(UserWithId, _ => { });

        cut.WaitForAssertion(() =>
            cut.Find(".mud-avatar").GetAttribute("aria-label").Should().Be("Your profile photo"));
    }

    [Fact]
    public void WhenUserIdClaimMissing_RendersErrorState()
    {
        var cut = RenderAs<ProfilePage>(UserWithoutId, _ => { });

        cut.WaitForAssertion(() => cut.Markup.Should().Contain("Unable to load profile."));
    }
}
```

**Almost none of the harness is in this repo.** The repo-local `BunitTestBase`
(`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs`) inherits
`BunitComponentTestBase` from the shipped `MMCA.Common.Testing.UI` package and adds four registrations:
an HTTP client factory that answers every call with an empty success, a token store, `AccountUIService`
and `SignOutNavigator`. The profile page's shared "Download my data" and "Delete my account" buttons
need them. The device-capability defaults covering the
media picker the profile pages inject (the ADR-042/045 capability abstraction) come from the shared
base, which calls `Services.AddDeviceCapabilityDefaults()`.
Individual tests override them with recording mocks, last registration wins.

The rest of what the test uses comes from the shared base
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs`):
MudBlazor services, the UI facades, `JSInterop.Mode = JSRuntimeMode.Loose` (so MudBlazor's JS calls
do not throw), `AddAuthorizationCore` with the real authorization service, localization, and the **mutable**
`AuthenticationStateProvider` (the `MutableAuthenticationStateProvider` inner class) that
`ProfilePage` injects directly. `RenderAs<TComponent>(principal, parameters)` sets the
provider's principal, then renders the component with a cascading `AuthenticationState` wrapping the
same principal; `RenderUnderTest<TComponent>` is the anonymous shortcut. The provider is
mutable rather than a hardcoded-anonymous one precisely so it serves both consumers: components that
read the cascading `AuthenticationState` and pages that call `GetAuthenticationStateAsync()` on the
injected service.

The test constructs `UserWithId` (a principal carrying the `AuthClaimTypes.Subject` claim)
and `UserWithoutId` (a principal without it), then asserts two render states. The first
fact asserts the fallback avatar carries an accessible name, with a comment naming why: MudAvatar renders `role="img"`, and the deploy-gating Profile WCAG scan's
`role-img-alt` rule requires a name even in the no-photo state. The second asserts the
error state when the claim is missing. The constructor's comment explains the narrow
stubbing: only the avatar read runs during initialization, and the rest of the page's service calls
fire on button clicks, so no render-time test needs them. The first fact is the two tiers meeting: a
browser-tier a11y failure was cheaper to pin at the component tier. `cut.WaitForAssertion` is bUnit's
polling assertion, retrying until the assertion passes or a timeout elapses, handling Blazor's async
rendering cycle.

[Rubric §28, Front-End Testing & Quality]: bUnit tests the component's render logic in isolation
without a browser, giving fast feedback on UI states that are awkward to exercise in Playwright.
The combination of bUnit (fast, component-level) plus Playwright (slow, browser-level) is the two-tier
UI test strategy: bUnit for render-state logic, Playwright for user flows and accessibility.

---

## 7. The tiers and the gates that run them

A test tier only means something once you know what it blocks. This is the map.

| Tier | Prerequisite | Where it runs | What it blocks |
|---|---|---|---|
| Unit + architecture + bUnit | none | Common `build-and-test-tfm`, one leg each for net10.0 and net11.0, summed up by the required `build-and-test`; ADC/Store `build-and-test` over `CI.slnf`, plus ADC's `build-and-test-net10` | Merge, on every code PR |
| AI golden replay + prompt contract | none, no API key, no network | ADC `build-and-test` over `CI.slnf` (the tests carry no trait) | Merge, on every ADC code PR |
| AI live judge (paid model calls) | `AI_API_KEY` | ADC `ai-eval-gate`, only when the diff touches the scoring code | The deploy, on a scoring-code deploy |
| Unit + architecture, seed | none, no database | Helpdesk `build-and-test` over `MMCA.Helpdesk.slnx`, against MMCA.Common **source** | Merge, on Helpdesk PRs |
| Runtime conformance, host-free order gates | none | Same job as the unit tier, all four repos | Merge |
| Runtime conformance, Gateway trio | none (Production-pinned boot) | Same job as the unit tier | Merge |
| Topology parity (AppHost vs. Bicep) | none, text parse | ADC `MMCA.ADC.Gateway.Tests`, so the unit tier | Merge, through the PR's `build-and-test`, which is the deploy's test gate |
| Runtime conformance, HTTP suites | real SQL Server | ADC/Store `integration-tests` over `Integration.slnf` | Merge (PR-only required check), **not** the deploy |
| Testcontainers cross-service / broker | Docker | ADC `cross-service-tests.yml`, on every pull request and weekday-nightly | Merge: both jobs are required checks; and the deploy, indirectly, via `cross-service-freshness` |
| Real cache (Redis) | Docker | Common `redis-integration` | Merge: a required check |
| Real-engine persistence (PostgreSQL) | Docker | Common `postgresql-integration` | Nothing until it is added to branch protection; the job is written to be promotable |
| Real-engine persistence (SQL Server) | Docker | Common `sqlserver-integration` | Nothing until it is added to branch protection |
| Cloud adapters (AWS, Google Cloud) | Docker (LocalStack; fake-gcs-server plus the Firestore emulator) | Common `aws-integration`, `gcp-integration` | Nothing until added to branch protection |
| Real broker (RabbitMQ) | Docker | Common `rabbitmq-integration` | Merge: a required check |
| Native Service Bus transport | Docker (the official emulator) | Common `azure-integration` | Nothing until added to branch protection |
| AppHost orchestration | `MMCA_APPHOST_TESTS`, plus Docker for the outage scenario (no dev certificate) | Common `apphost-testing` | Merge: a required check |
| AppHost outage, real ADC composition | `MMCA_APPHOST_TESTS`, Docker and an HTTPS dev certificate | ADC `apphost-tests.yml`, weekly and on composition-touching PRs | Nothing |
| Browser (gallery) | Playwright, no backend | Common `ui-e2e`, three engines | Merge, all three engines |
| Browser (full stack) | full Aspire stack | ADC/Store `e2e-gate`, chromium only | The deploy, when the change is ui-scoped |
| Browser (full stack), firefox and webkit | full Aspire stack | ADC/Store `e2e.yml` on alternating weekly crons, one engine each | The deploy, indirectly, via `cross-browser-freshness` |
| Coverage risk ratchet (ADR-147) | the coverage files the unit and integration tiers upload | Common, ADC and Store `coverage-risk` | Merge, on new untested risk only |
| Benchmarks | none | Common `performance-smoke` | Merge |
| Load at volume (outbox drain, paged queries) | Docker for the SQL Server and PostgreSQL runs, nothing for SQLite | Common `load-tests.yml`, weekly cron plus manual dispatch | Nothing, deliberately: a trend signal, not a merge gate |
| Cross-repo consumer canary | ephemeral SQL Server | Common `consumer-source-build`, building Helpdesk against this PR's framework source | Merge, on MMCA.Common PRs |
| Package consumption | none | Common `package-consumption`, building a consumer from the freshly packed feed | Merge, on MMCA.Common PRs |
| Seed integration tier | real SQL Server | Helpdesk `integration-tests` | Nothing: advisory |
| Template generation smoke | none | Helpdesk `template-smoke`, package mode from nuget.org | Nothing by rule: a red run shows on the PR, but `build-and-test` is Helpdesk's only required check |
| Template canaries (PostgreSQL; two modules on SQL Server) | a database service container | Helpdesk `postgresql-canary`, `integration-canary` | Nothing: advisory |

### The accessibility gate (ADR-063)

MMCA.Common's `ui-e2e` job (`MMCA.Common/.github/workflows/ci.yml`) builds the out-of-slnx
gallery plus E2E project and runs the axe scans across a `chromium, firefox, webkit`
matrix, one engine per leg via `E2E_BROWSER`, with
`fail-fast: false` so each engine reports independently. **All three are required merge
checks**, three of the thirteen enumerated in `MMCA.Common/CONTRIBUTING.md`. No leg collects coverage: the `coverage` job reads only the unit tier.
`CONTRIBUTING.md` also names the live ruleset as authoritative over its own copy,
which is the right instinct for any list of gates.

Because all three legs are required, a leg that cannot install its browser blocks every merge, so the
install is hardened rather than left to the runner's defaults. The job's budget is 34 minutes.
The browser cache is keyed on the `Microsoft.Playwright` version read out of
`Directory.Packages.props`, since the browser builds are a
function of that version alone and a hash of the whole props file changed on every unrelated bump. The
engine's OS packages (for webkit, about 130 `.deb` files) are cached too, keyed on that version plus
the runner image, so a warm run installs offline. The install step carries its own
26-minute bound, reorders the runner's apt mirror list to put the fastest responder
first, because apt moves to the next mirror only on an error and never on a slow transfer,
and retries each half of the install three times under `timeout`, with the OS half
run as root so a timed-out `apt-get` dies with its process group instead of holding the dpkg lock
against the retry. [Rubric §29, Resilience & Business Continuity]: §29 assesses
whether a system degrades and recovers predictably; here the same thinking is applied to the delivery
pipeline, so a slow package mirror costs minutes on one leg instead of a red required check.

The deployed apps gate the deploy instead: ADC's `e2e-gate` (`MMCA.ADC/.github/workflows/deploy.yml`)
calls the reusable `e2e.yml` with `browsers: '["chromium"]'`, and the `deploy`
job waits on it. Store's is the same shape.

**The deploy gate is ui-scoped and may legitimately skip.** Both apps gate `e2e-gate` on a `ui` change
filter, and the `deploy` job's condition accepts
`success` **or** `skipped` for that need while requiring `success` from every unconditional one. ADC accepts
`skipped` for one more conditional need, `ai-eval-gate`. That asymmetry is deliberate: under default
`success()` semantics a legitimately skipped `e2e-gate` would cascade into a skipped deploy, and a
green run would ship nothing.

On both apps the cost of that fix is bounded by branch protection rather than by a second deploy gate.
Admins are enforced and an up-to-date branch is required, so the PR's `build-and-test` ran the unit,
architecture and bUnit tiers against the exact tree that merges, and a skipped `e2e-gate` does not mean
an untested deploy. What a backend-only deploy still
ships without is a **browser scan**: axe did not run on that commit, and the post-deploy smoke gate is
the backstop for anything the unit tier cannot see.

MMCA.Helpdesk adopts none of the browser tier: it pins the `MMCA.Common.Testing.E2E` version but no project references
it, and the repo has no E2E test project at all, so the seed shows a reader no worked example of
adopting the scan.

### The cross-engine freshness gate (rubric §22)

Keeping firefox and webkit off the deploy gate saves about 40 minutes per UI deploy, and on its own it
would leave a hole: the scheduled `e2e.yml` matrix is `fail-fast: false`
with `continue-on-error` on the non-chromium legs, so those legs could stay red for weeks without
blocking a single deploy.
`cross-browser-freshness`, a step of the `freshness` job,
closes it the way `cross-service-freshness` closes the broker one: it does not run
the engines, it refuses to deploy unless a recent run passed on **each** of them.

- **Never on a pull request.** The `freshness` job runs on a push or a manual dispatch that ships code, like every other freshness gate: a PR is not a rollout.
- **A 10-day window.** The two engines alternate on separate weekly crons
  (Monday firefox, Thursday webkit), so the window is a 7-day cadence plus slack for a skipped
  night (the nightly's should-run guard skips a night with no new commits) and for a manual re-run
  landing late.
- **The check is per job, not per run.** It walks completed `e2e.yml` runs newest first and takes
  the first one in which the job named `E2E (<engine>)` itself concluded `success`, regardless of
  the run's conclusion. The run conclusion is unusable in both directions: `continue-on-error` means
  an engine's red need not red the run, another job's red can red a run in which this engine passed,
  and the should-run guard can conclude a run `success` with every leg skipped. Each engine is
  resolved independently, because their proofs normally come from two different runs, and the older
  of the two decides the gate. The step hands this to MMCA.Common's shared `freshness-gate`
  composite action (`MMCA.Common/.github/actions/freshness-gate/action.yml`) in its `per-job` mode, which fails when either engine is
  missing or stale.
- **Break-glass is loud, not silent.** A `workflow_dispatch` skip requires a justification; without
  one the step fails rather than waving the deploy through, and with one it writes a warning and a
  step-summary entry. That logic lives
  in the shared action rather than in `deploy.yml`, so ADC and Store run one copy of it. The skip path exits `success`
  inside the step, which is why `deploy`'s condition can demand `success` from this need
  unconditionally.

[Rubric §22, Responsive & Cross-Browser]: §22 assesses whether the app is verified on more than one
rendering engine; this gate is what makes the nightly cross-engine matrix *enforced* coverage rather
than a report nobody reads, without putting two more browser legs on the per-deploy critical path.

### The AI scoring evaluation gate (TD-22)

The AI session scorer is the one place in this repo where behavior can change with **no code
change**: a prompt edit, a model deprecation or a provider-side contract change all move the numbers
an organizer uses to accept or decline talks, and an ordinary unit test
stays green through all three. `ai-eval-gate`, a job of `MMCA.ADC/.github/workflows/deploy.yml`, is the
behavioral check, and it is split into two tiers by cost.

**Tier 1, golden replay plus prompt contract, on every PR.** Its tests carry no trait, so
`build-and-test` runs them in its `CI.slnf` pass against the exact tree that merges; inside `ai-eval-gate` the replay step re-runs the evaluation project with
`--filter-not-trait "Category=AiEval.Live"` and a `--minimum-expected-tests 1` floor. No API key and no network: seven recorded proposals in
`Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/Golden/` are replayed through
the **real** `SessionScoringService`. The harness is the framework's: `GoldenReplayTests`
derives from `GoldenReplayTestsBase` and drives a `ReplayChatClient`,
and each case's recorded answer lives beside it as `Golden/<id>.response.json` in the `ChatResponse`
shape rather than in a provider's wire format, so a provider swap cannot invalidate the corpus.
Each case also records the hash of the prompt contract it was recorded against, and the base's
`EveryGoldenCase_WasRecordedAgainstTheCurrentContract` fails when that hash is not the current one, because
an answer recorded under another prompt or model proves nothing about the one that ships.
The replay client sits innermost under the **governed** chain the Conference host composes
(`AddConferenceAiGuardrails`, then `AddMmcaChatClient`), and each case first asserts that the
`GuardrailChatClient` really is in front of it: a composition that
quietly dropped the guardrail layer would otherwise satisfy every band assertion. Each case then pins both directions at once. What
goes **out**: exactly one model call, carrying the delimited envelope and the untrusted-input brief, asserted on the request itself because the service never throws for a
scoring failure and an unmet expectation would otherwise surface only as "Success was false". What comes **back**: the recorded response still parses, still
succeeds, lands inside the band the case declares, and reproduces the weighted overall re-derived
from the same recorded sub-scores. The `contact-details-in-bio` case is the standing proof that
request-side redaction reached the provider: the email addresses and phone numbers are gone from what
the model received while the speaker's public name survives. The base
gives each case a fresh replay client and collects failures rather than stopping at the first, so a
prompt edit reports every case it broke. Two more facts guard the
corpus itself: at least six unique cases with `injection-attempt`, `no-speakers` and
`contact-details-in-bio` all present, and a
recorded response beside every case, because a corpus that quietly shrank to one happy path would
keep the replay green while measuring nothing.

`PromptContractTests` is the versioning half. It renders the prompt for
one canonical proposal fixed in the test file rather than read from the corpus (so editing a golden
case cannot change what the hash covers), hashes it, and requires the hash recorded for the current
`PromptVersion` in `Golden/prompt-versions.json` to match. Both failure
modes are real and both fail loudly: a prompt edit without a version bump breaks the hash, and a
version bump without a recorded hash breaks the key lookup, each with the fix spelled out in the
assertion message. Two smaller facts pin the version string as a dated `yyyy-MM-dd.N` contract that
fits the `nvarchar(32)` column it is persisted into and pin both halves
of the assembled prompt: the reviewer brief, the anti-injection `UntrustedInputBrief` paragraph, the
`<session_proposal>` envelope, and the rule that an absent tagline is omitted rather than emitted
empty. A further fact pins the `SessionScoringContract` the service
hands the framework (its name, version, model and system prompt) to those same values, and another
requires the `Ai:Model` in the Conference host's real `appsettings.json` to be the model that contract names.
In the same file, `SessionScoringPromptContractPinTests` derives from the framework's
`PromptContractPinTestsBase` and pins the contract's own hash under a `session-scoring@<version>` key.

**Tier 2, the live judge, only when the scoring code changed.** `LiveJudgeTests`
has one theory with `[Trait("Category", "AiEval.Live")]` that makes real paid
calls to the configured provider for each golden proposal, asserting the overall lands in the case's
band. It composes the same governed `AddMmcaChatClient` chain as the host and names no vendor type.
An untraited fact beside it runs on every PR and checks that the configured `Ai:Provider` has its adapter
package referenced. The deploy
runs the judge only when `needs.changes.outputs.scoring == 'true'`, and that filter
is deliberately **narrow**: unlike `code` and `ui` it does not fail safe to true on an unrecognized
path, because a false positive here spends money on every unrelated deploy while the key-free tier
already runs on every PR. Five paths match: the scoring folder and `DependencyInjection.cs` of
`Conference.Infrastructure`, the `ScoreEventSessions` use case, the evaluation project itself and the
Conference host's `appsettings.json`.
The whole-diff fail-safe still applies one level up: when the push range cannot be determined the
classifier sets `scoring=true` along with everything else.
Without `AI_API_KEY` each case calls `Assert.Skip`,
reported as skipped and never as passed, which is why that step alone
carries no `--minimum-expected-tests` floor. The variable name is
provider-neutral to match the `Ai:ApiKey` configuration key, while the repository secret that feeds
it keeps its `ANTHROPIC_API_KEY` name because it holds an Anthropic credential.

Two choices are worth naming. The job itself runs only on a code deploy whose diff touches the
scoring code, because it exists for the paid judge: the key-free replay already ran on the PR, and
the job re-runs it first only as a cheap precondition for spending on the judge, so every other
deploy skips it and the `deploy` job accepts `skipped`; and
the live bands are wide on purpose, because a judge model is not deterministic and a flaky gate gets
ignored.
[Rubric §14, Testability & Test Strategy]: §14 assesses whether the suite meaningfully covers the
system's real behavior; a deterministic replay of recorded provider responses is how a
non-deterministic dependency becomes testable at all, and the corpus-shape fact is how the tier
avoids the vacuous-pass failure mode every golden suite has.
[Rubric §11, Security]: §11 assesses how the security model is validated; the injection-attempt case
and the `UntrustedInputBrief` assertion mean the prompt-injection defence is pinned by a test that
fails when the paragraph stops being emitted, not by a comment.

### The performance-regression gate (ADR-060)

Rubric §12 asks for hot-path efficiency that is measured, not assumed. The design problem is the
runner: CI runs on shared GitHub-hosted Ubuntu, where wall-clock timings move run to run by more than
most regressions worth catching, so an absolute latency assertion is either tight enough to red on a
noisy neighbour or loose enough never to fire
([ADR-060](https://ivanball.github.io/docs/adr/060-performance-regression-gate.html)). The answer
splits the baseline by measurement stability.

- **A dedicated job measures, then verifies.** `performance-smoke` (`MMCA.Common/.github/workflows/ci.yml`),
  named "Performance gate (BenchmarkDotNet Short + baseline verify)", runs the
  suite with `--filter "*" --job Short --exporters json --buildTimeout 600` and then runs `build/perfgate`
  over the exported artifacts. `--job Short` is 3 warmup plus 3 iterations, chosen to
  produce real measurements inside a bounded budget; `--filter "*"` is required because
  BenchmarkDotNet otherwise prompts for a selection and would hang the runner; and `--buildTimeout 600`
  replaces a 120-second default that is too short for the benchmark project's own build.
- **The baseline is a committed JSON file**, `Tests/Performance/perf-baseline.json`,
  not a stored previous run. A gate comparing against the previous run ratchets silently: every PR is
  only slightly worse than the last, and the sum is invisible. A committed number is a line a reviewer
  questions in the same PR as the code that spends it.
- **Allocations are gated absolutely**, because bytes per operation do not depend on how busy the
  runner is. Most of the ten ceilings carry roughly
  25% headroom over the measured value.
- **The write path has its own two ceilings.** `CommandPipelineBenchmarks`
  (`MMCA.Common/Tests/Performance/MMCA.Common.Benchmarks/CommandPipelineBenchmarks.cs`) composes the
  stack a host composes over in-memory SQLite. `CommandPipeline_NoOpHandler` holds a scope plus
  the default decorator pipeline around an empty handler to 5,000 bytes, and
  `CommandPipeline_SavesOneAggregate` holds one transactional load, change and save with its
  outbox row to 172,000. Its setup first proves that the save wrote both the
  aggregate and the outbox row, because a command that silently did less would pass any
  ceiling.
- **Latency is gated only as a ratio between two benchmarks in the same run.** Both run in the same
  job, on the same machine, under similar noise, so the machine cancels out of the quotient. The
  committed floor asks "does the cache still exist", which survives a noisy measurement, rather than
  "is the cache exactly this fast", which does not. **No absolute latency threshold exists anywhere in
  the gate.**
- **A missing measurement fails, it does not pass.** Every benchmark named by a rule must be present
  in the results or the verifier reports that the gate would be vacuous and fails. Zero exported
  artifacts is a failure rather than an empty pass, a benchmark that produced no measurement (its build
  timed out or the run crashed) is reported by name, and a benchmark with a ceiling that reports no allocation data fails
  with an instruction to keep `[MemoryDiagnoser]` on the suite. The two `JwtTokenInfoBenchmarks` are named by no rule,
  so their numbers are only printed. Vacuity is the failure mode a
  benchmark gate actually has: a renamed method or a filter selecting nothing would leave a gate that
  passes while measuring nothing, which is worse than no gate because it reads as evidence
  (the rules live in `MMCA.Common/build/perfgate`).

The job is a **required merge gate**, not advisory: it is one of the thirteen contexts listed in
`MMCA.Common/CONTRIBUTING.md`, which also names raising a ceiling to silence a red gate as
defeating it. That last part is enforced by review, not by the tool.

**This gate is MMCA.Common only.** The harness, the baseline and the verifier exist in that repo and
nowhere else. ADC and Store have no benchmark suite and no perfgate; their backend performance artifact is a
monthly k6 load test against deployed read endpoints (ADC's also loads the UI host's public pages) whose recency is gated by `load-freshness`
in `deploy.yml` (a 35-day window), not a pull-request gate. ADC also has a manual conference-day load test
that no gate reads. Helpdesk has neither a benchmark suite nor a load test.
Consumers inherit the framework's bounded hot paths through the released packages, not the gate over
their own code.

### The weekly load tier (`load-tests.yml`)

The benchmark gate answers "did a hot path regress", per pull request, without trusting wall-clock
time. It cannot answer "does the persistence stack hold up at realistic volume", which needs real
rows, a real background processor and real timings. MMCA.Common answers that second question in a
separate workflow, `MMCA.Common/.github/workflows/load-tests.yml`, over
`Tests/Performance/MMCA.Common.LoadTests` (18 types, `00-inventory.md`; the types are rolled up in
[`group-29-testing-infrastructure.md`](group-29-testing-infrastructure.md)).

- **Three scenarios, each a correctness assertion plus a timing bound**.
  `OutboxProcessor_Drains10000Messages_ExactlyOnce_AboveThroughputFloor` enqueues 10,000 messages
  in chunks of 500 and lets the **real** `OutboxProcessor`, resolved from `AddInfrastructure` as a
  hosted service, drain them, asserting exactly-once delivery and a per-engine throughput floor.
  `PagedQueries_At100000Rows_ReturnExactRows_WithinLatencyCeilings` reads from 100,000 seeded rows and bounds the median of a first page, a deep page and a
  filtered, sorted page, and `FiftyConcurrentPagedReads_AllSucceed_P95WithinShareOfSequentialTime`
  holds the p95 of 50 concurrent paged reads to a share of the time the same 50 reads take one after
  another in the same run.
- **One run per engine, each with its own thresholds.** The job is a matrix over `sqlite`,
  `sqlserver` and `postgresql` with `fail-fast: false`, so one engine's red never cancels the
  others' trend lines, and the matrix value reaches the tests as
  `MMCA_LOAD_ENGINE`. `LoadEngine` parses it (unset means SQLite, anything
  else unknown throws) and hands each scenario that engine's `LoadFloors`:

  | Engine | Outbox floor (msg/s) | First / deep / filtered page median (ms) | 50-read p95 / sequential time |
  |---|---|---|---|
  | SQLite | 500 | 30 / 45 / 65 | 0.40 |
  | SQL Server | 250 | 70 / 170 / 430 | 0.75 |
  | PostgreSQL | 800 | 40 / 225 / 80 | 0.75 |

  Each set carries the measurements it was derived
  from in the comment above it: the page ceilings sit at about 3x the worst
  measured run and the throughput floors at about a third of it, taken from 25 local runs for SQLite and from five runs (one local, four on the GitHub
  runner) for each server engine. The comment also records why
  a server engine is allowed to be slower than SQLite: it pays a network round trip per statement
  the in-process driver does not. One process measures one engine, so no engine's numbers share a
  CPU or a disk with another's.
- **The concurrent reads are bounded by a ratio, not by milliseconds.** Across three runner runs of each server engine, the
  p95 in milliseconds spread 1.8x while the ratio stayed within 0.47 to 0.54, because a slow runner slows
  both numbers. Reads that only queue behind each other score about 0.95,
  so even the server engines' 0.75 ceiling still fails a stack that has stopped serving reads in parallel. The test runs one
  unmeasured burst, times the 50 reads in sequence, then times the burst. It is the perfgate's idea applied to latency under load: let the
  machine cancel out of the quotient.
- **Why three engines, not one.** SQLite admits one writer at a time, so its outbox number cannot
  show the contention a server engine sees.
  The SQL Server and PostgreSQL runs drive the same scenarios through the shipped
  `SQLServerDbContext` and `PostgreSQLDbContext` against Testcontainers servers on the images the
  `sqlserver-integration` and `postgresql-integration` tiers of `ci.yml` use. The outbox scenario has a freshly named database of its own, and the two paged-read
  scenarios share a second one that is seeded once. Ubuntu runners ship a Docker daemon, so the server engines need no
  extra setup and the SQLite run starts no container.
- **SQLite runs on a temp file with connection pooling off.** `LoadStack` wires the framework's real
  `AddApplication` plus `AddInfrastructure` against the chosen engine;
  for SQLite it points them at a temp-file database with `Microsoft.Data.Sqlite` pooling off, with
  the flake rate that motivated it recorded in the comment above the setting, while the server
  engines keep their providers' default pooling, as a deployed host does.
- **Schedule plus manual dispatch, never a pull request.** The cron is Sunday 04:17 UTC, off-peak and
  off the top of the hour where scheduled runs queue up. The header states
  why it is neither in `ci.yml` nor a required check: the project sits
  outside `MMCA.Common.slnx`, so the solution-wide `dotnet test --solution` never discovers it, and a
  timing tier on shared runners is a trend signal, not a merge gate. It is ADR-060's refusal to gate
  on absolute latency applied from the other side: where absolute ceilings exist, they stay off the
  merge path.
- **The job keeps `ci.yml`'s posture.** Read-only `contents` permission, a
  non-cancelling concurrency group, a 30-minute timeout that bounds a hung
  processor, restore or container start against local runs of about 15 s (SQLite), 25 s
  (PostgreSQL) or 100 s (SQL Server) plus the build and image pull, a
  shallow checkout with `persist-credentials: false`, the same lock-file
  cache key as `ci.yml`, a `--locked-mode` restore
  and a build by csproj path, like the other out-of-solution tiers. The run
  step executes the self-hosted test executable directly with
  `MMCA_LOAD_RESULTS_DIR` pointing at the artifact folder.
- **A missing scenario fails.** Each scenario writes its JSON summary before asserting, and the
  "Verify every scenario reported" step requires exactly three of them, so a
  discovery or filter regression cannot pass as a no-op: the same anti-vacuity rule the perfgate and
  every `--minimum-expected-tests` floor enforce.
- **The results are kept as a trend.** The summaries upload on `always()` as one artifact per engine
  (`load-test-results-<engine>`), so a failing run still leaves its numbers, with a 90-day retention so runs can be compared over time.

[Rubric §12, Performance & Scalability]: §12 assesses whether performance is measured at realistic
volume rather than assumed; this tier measures the outbox drain and paged reads at production-like
row counts on a schedule, and keeps the absolute numbers it produces out of the merge path, where
runner noise would turn them into a flaky gate.

### The two cross-repo gates, and MMCA.Helpdesk's own CI

Two gates run a *different repo's* code than the one being changed, and both exist because a green
build in one repo has repeatedly proved nothing about the other.

**MMCA.Common's consumer canary** (`consumer-source-build`, `MMCA.Common/.github/workflows/ci.yml`, named "Consumer source build (Helpdesk)")
checks MMCA.Helpdesk out as a sibling and builds it against **this PR's** framework
source, so a breaking public-API change reds here rather than after a release plus a
lockstep sweep. Helpdesk is the right canary precisely because it is
minimal: no database and no GitHub Packages token, and its committed `local.props` already swaps the
`MMCA.Common.*` package references for project references into `../MMCA.Common/Source`. The job also
proves the framework's **migration** path end to end, starting an ephemeral SQL Server, applying the consumer's real EF migrations to it and then asserting the
migrations were recorded and the schema exists, and it runs the seed's suite with a
floor of `40`, far below the `235` that Helpdesk's own CI holds over the same solution:
the two floors are set independently. The same-name-branch resolution step described below has its Common-side
twin in this job.

**MMCA.Helpdesk's own `ci.yml`** is the other half of that pair. It runs
on pull requests and pushes to `main`. A `changes`
job classifies the changed paths, and the `build-and-test` job, the repo's only required check, checks MMCA.Common
out as a source companion, installs the Aspire CLI through the shared `aspire-cli` action and runs the whole seed solution with no database:
`dotnet test --solution MMCA.Helpdesk.slnx -c Release --no-build --minimum-expected-tests 235`. The floor is about 95 percent of the 248 tests measured across the four test projects,
rounded down, and it catches a project dropped from the solution or a partial discovery loss, which
MTP's exit 8 does not. The same job then runs an EF model-drift gate,
`dotnet ef migrations has-pending-model-changes` against the committed snapshot, which needs no
database. The header comment states the boundary the seed keeps: domain plus
architecture run headless here, and the Aspire round-trip is not run at all.

The step worth reading is **"Resolve MMCA.Common ref (same-name branch, else main)"**. Both
repos gate on the other's `main`, so a breaking framework change and its consumer adaptation would
deadlock each other: neither PR can go green alone. The convention resolves it without a bypass. Name
the adaptation branch here identically to the framework branch, and this step builds against that
branch instead of `main` (the branch name reaches the script through `env`, never through a
template substitution). No match means `main`, so the
normal case costs nothing.

Another job, `template-smoke`, is not redundant with the first, and the comment above it
says why in two numbered points. This repo **is** the source of the `MMCA.Templates`
`dotnet new` pack, so there is no second copy to drift; `build-and-test` builds in **local-source**
mode against MMCA.Common's `main`, while a generated app builds in **package** mode against a
released version from nuget.org, and a source-mode build can pass where a package-mode Release build
fails on an analyzer. The job therefore checks out no MMCA.Common at all (its one checkout is this repository), which is
exactly the credential-free public install path being proven, and runs `build/templates/smoke.ps1`. That script packs the template, installs it and generates five deliberately different apps.
It sweeps each generated tree for residual `Helpdesk` / `Ticket`
tokens before it restores, builds and tests the app, because `sourceName` and the symbol replacements run as separate passes and a token nested
inside another (`Ticket` inside `Tickets`) is where a rename silently half-applies.

Three more jobs are advisory (`continue-on-error`), stay out of branch protection and run only when the
`changes` job finds code. `integration-tests` boots the real API host against a SQL Server container
through `MMCA.Helpdesk.Integration.slnx`. `postgresql-canary` generates a
PostgreSQL app from the template and migrates it against a real server. `integration-canary` generates an app
with two modules and runs its integration tier against a real SQL Server.
[Rubric §33, Developer Experience & Inner Loop]: §33 assesses the friction of adopting and working in
the codebase; a template that generates an app which does not build is the highest-friction failure
this workspace can ship. `template-smoke` shows it on the pull request without being a required check, and
`release-templates.yml` runs the same script before it publishes the pack, which is where it blocks.

### Coverage floors

Coverage is enforced as floors inside the test jobs, not reported as a number, and every floor is
scoped so it measures the code it claims to measure. A job named `coverage` is not by itself a floor:
in ADC and Store the required `coverage` context is report-only, merging the tiers into one report
with no threshold step, and the floors below run in `build-and-test` and
`integration-tests`. MMCA.Common's `coverage` job is the one that carries a floor itself.

- **MMCA.Common:** the `coverage` job merges the unit reports of both framework legs
  with ReportGenerator and fails if the **unit tier drops below 68.3% line coverage**. It reads the
  unit tier only, because the gallery E2E tier would dilute the number, and it excludes
  generated code (`*.generated.cs` / `*.g.cs`) because source generators emit large uncovered files
  that otherwise tank the number: 45.3% raw versus 61.9% hand-written on the run that prompted the
  filter. The job itself runs `if: always()`, but its floor step runs only when
  `build-and-test` succeeded, so an upstream failure does
  not add a confusing secondary coverage failure.
- **MMCA.ADC:** two floors run inside `build-and-test`, both PR-only. The global unit-tier floor sits
  at **55.5%**, measured over **ADC's own code only**.
  The comment above it is the part worth reading: the raw cobertura also
  instruments the consumed framework assemblies (tested in their own repo, near 0% here), plus the
  service hosts and the protobuf-dominated contracts assemblies, and leaving them in deflated the
  number to something that measured nothing (26.8% raw, then 52.8% versus 62.5% filtered after the
  service-host assemblies appeared). The assembly filter is what makes the floor mean what it says,
  and it is one line: `+MMCA.ADC.*;-*.Tests;-MMCA.ADC.*.Service;-MMCA.ADC.*.Contracts`. A second, tighter floor gates **Application-layer branch coverage at 77.5%**
  over `+MMCA.ADC.*.Application` only, because the repo-wide
  average is dominated by UI, Infrastructure and generated code, and because the business decisions
  it wants to measure are branches rather than lines; the floor sits about two
  points under the 79.7% branch coverage measured on the full unit tier, so ordinary churn does not
  trip it while a real regression does. It carries its own
  anti-vacuity guard: if the filtered report covers fewer than four assemblies (Conference,
  Engagement, Identity, Notification) the step fails outright, on the grounds that a filter matching
  nothing would make the floor pass vacuously. A third floor runs in
  `integration-tests`: the integration tier's line coverage of the Infrastructure and API assemblies must stay
  at or above **42.5%**, with the same kind of guard at six assemblies.
- **MMCA.Store:** the same three floors. The unit-tier line floor sits at **51.6%**
  and Application-layer branch coverage at **72.8%**,
  both in `build-and-test`, and an Infrastructure plus API integration line floor
  of **33.0%** runs in `integration-tests`.
- **MMCA.Helpdesk has no coverage floor at all**, and that is consistent with what it is. The seed's
  job is to be readable and adoptable, so its CI asserts that the suite builds and runs
  above a test-count floor of `235` rather than holding a percentage a reader would have
  to maintain while learning the framework.

**The risk ratchet beside the floors (ADR-147).** A floor is an average, so a well-covered codebase can
absorb a new, complex, untested method without moving it. `coverage-risk` asks the per-method question
instead, and it is a required check in MMCA.Common, MMCA.ADC and
MMCA.Store:

- **New risk only, against a committed baseline.** It merges the unit and integration coverage and fails
  on a method above CRAP 30 that is missing from `.github/coverage-baselines/crap.txt`, or on a baselined
  method whose score rose by more than 0.5. Existing debt is recorded rather than forgiven, and it cannot grow unnoticed.
- **It is a separate job on purpose.** A job whose `needs` holds a red job is skipped unless it says
  `if: always()`, and a skipped required check posts green. MMCA.Common therefore keeps the integration tiers out of its
  `coverage` job's `needs`, so its line floor does not hang on that one condition. `coverage-risk` has to wait for those tiers and runs with
  `if: always()`, so a red tier shows up as missing coverage, which can turn this
  check red: fix or re-run the tier first.
- **ADC adds a second ratchet for entry points.** Its job is pull-request-only
  and also fails on a controller action, a gRPC service
  method or an integration-event handler that has 0% coverage in the **integration** report and is not in
  `entrypoints.txt`. The job recognizes a handler by the event names listed in its `entrypoint-classes` pattern, so a
  handler for a new event is not checked until its event name is added there. A unit test that calls a
  handler directly does not prove that a request can reach it. MMCA.Store runs the same two ratchets.

[Rubric §17, DevOps & Deployment]: the whole table above is §17's subject. A tier that runs and
blocks nothing is documentation; a tier that blocks something is a gate. The most instructive entry is
`cross-service`, which never runs on the deploy path and still blocks the deploy, through the age of its
last proof in the `freshness` job.

---

## Quick reference: rubric categories touched in this chapter

| Category | Where explained |
|---|---|
| §3 Clean Architecture (enforced) | §4 LayerDependencyTests, DomainPurityTests |
| §4 Domain-Driven Design | §4 AggregateConventionTests factory-method rules |
| §9 API Design & Contracts | §3 the ADR-058 ProblemDetails, OpenAPI and versioning bases |
| §11 Security (test RS256 keypair) | §3 JwtTokenGenerator design note; §3 SecurityHeadersTestsBase and MmcaGatewayHardeningTestsBase; §7 the prompt-contract test that pins the anti-injection brief |
| §12 Performance & Scalability | §7 the ADR-060 benchmark baseline gate and the weekly load tier |
| §13 Observability & Operability | §4 ObservabilityConventionTests alert-to-runbook pairing, and AppHostBicepParityTests turning an unresolvable service name into a test failure |
| §14 Testability & Test Strategy | §1 CI filter rationale, §2 project layout, §5 integration strategy, §7 the AI scoring evaluation gate, the coverage floors and the coverage risk ratchet |
| §17 DevOps & Deployment | §1 two-filter CI rationale and the complementary deploy gates, §4 the AppHost/Bicep topology parity gate, §7 the tier-to-gate map |
| §21 Accessibility (a11y) | §3 AxeOptions and AssertNoAccessibilityViolationsAsync, §5 E2E strategy, §7 the ADR-063 gate |
| §22 Responsive & Cross-Browser | §3 PlaywrightFixture engine selection, §5 the alternating-engine weekly schedule, §7 the cross-engine freshness gate |
| §28 Front-End Testing & Quality | §2 UI/E2E project layout, §3 Testing.E2E and Testing.UI packages, §6 bUnit example |
| §29 Resilience | §3 GracefulShutdownTestsBase, §5 the AppHost outage tier, §7 the hardened browser install |
| §30 Compliance, Privacy & Data Governance | §4 PiiConventionTests + PiiErasureContractFitnessTests, DataResidencyTests |
| §32 Dependency & Supply-Chain | §4 DependencyVersionTests, §6 Example A |
| §33 Developer Experience & Inner Loop | §1 MTP filter syntax, self-hosted test binaries; §7 the consumer canary, the same-name-branch convention that keeps it from deadlocking, and the template generation smoke |
| §34 Architecture Governance & Documentation | §4 overall fitness-function framing |

---

## Cross-links

- Primer: [`00-primer.md#5-the-solution--test-layout`](00-primer.md#5-the-solution--test-layout)
 , solution files, MTP runner, slnx-excluded projects
- Primer: [`00-primer.md#architecture-enforcement-is-doubled-fitness-functions`](00-primer.md#architecture-enforcement-is-doubled-fitness-functions)
 , compile-time + runtime double enforcement explained
- Devops/CI chapter: `devops-cicd.md`, CI job definitions, the `integration-tests` job that uses
  `MMCA.ADC.Integration.slnf`, the `ui-e2e` job that builds the Gallery + E2E tests by csproj path,
  and the deploy-side jobs (`foundation`, `build-images`, the smoke gate and rollback) that this
  chapter only names as the backstop behind the test tiers
- Type inventory: `00-inventory.md`, the per-assembly type counts this chapter's tables are drawn from
- ADRs:
  - [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html), outbox pattern the integration tests exercise
  - [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html), PiiConventionTests rationale
  - [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html), per-source DB reset in `IIntegrationTestFixture`
  - [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html), MicroserviceExtractionTests rationale
  - [ADR-015](https://ivanball.github.io/docs/adr/015-architecture-fitness-functions.html), the structural fitness tier of section 4, which stops explicitly at structure and registration
  - [ADR-058](https://ivanball.github.io/docs/adr/058-runtime-conformance-suites-as-a-package.html), the runtime conformance suites of section 3, which pick up where ADR-015 stops
  - [ADR-060](https://ivanball.github.io/docs/adr/060-performance-regression-gate.html), the benchmark baseline gate
  - [ADR-063](https://ivanball.github.io/docs/adr/063-accessibility-conformance-gate.html), WCAG 2.1 AA as a shipped test contract and CI gate
  - [ADR-147](https://ivanball.github.io/docs/adr/147-test-gaps-risk-ratchets-and-traceability.html), the coverage risk ratchet of section 7
