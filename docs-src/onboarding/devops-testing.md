# Testing Architecture & Solution Composition

> **Chapter scope note.** The tier chapters (`tier-00` through the sweep) document every type
> in the production codebase one by one. Test types are the logged exception: this chapter covers
> the **5,261** types that live in test projects, grouped by project purpose and foundational
> infrastructure, not written as one section per `[Fact]`. Individual test methods are cited only
> as worked examples. Cross-reference the tier chapters for the production types being tested.
> The counts come from the Roslyn inventory (`00-inventory.md:24-160`), which scans
> `MMCA.Common/Source`, `MMCA.Common/Tests`, `MMCA.ADC/Source` and `MMCA.ADC/Tests` only
> (`00-inventory.md:3-4`): MMCA.Store and MMCA.Helpdesk test types are named in this chapter where
> they carry a decision, but they are not in those totals.

This chapter teaches the complete testing architecture of the MMCA workspace: how the solutions are
sliced, which CI filter sees which tests, how Microsoft Testing Platform differs from VSTest, the
shipped testing-infrastructure NuGet packages, the architecture fitness-function suites that act
as executable governance, the runtime conformance suites that check a really booted host, the
integration and E2E strategies, three worked examples, and the CI gates that decide which tier
blocks which merge or which deploy, including the freshness gates that block on a proof produced
elsewhere, the behavioral gate over the AI session scorer, and the two cross-repo gates that build a
different repo than the one being changed.

---

## 1. Solution composition and the test runner

### Solution files: slnx vs. slnf

The two deployed apps use the same two-file pattern; MMCA.Common and MMCA.Helpdesk ship a `.slnx`
only, because their solutions are already fast enough not to need a CI subset:

| File | Purpose |
|---|---|
| `MMCA.Common.slnx` | Full human solution, 25 source projects + 25 test projects (`MMCA.Common/MMCA.Common.slnx:49-79`, no `.slnf`) |
| `MMCA.Helpdesk.slnx` | Full seed solution, four test projects, no database needed (no `.slnf`) |
| `MMCA.ADC.slnx` | Full human solution, all source + all 32 in-solution test projects (`MMCA.ADC/MMCA.ADC.slnx:68-124`) |
| `MMCA.ADC.CI.slnf` | CI fast path, source + unit/architecture/UI/host tests only |
| `MMCA.ADC.Integration.slnf` | SQL-gated per-service integration tests only |
| `MMCA.Store.CI.slnf` / `MMCA.Store.Integration.slnf` | Store's pair, mirroring the ADC split |

`MMCA.ADC.CI.slnf` (`MMCA.ADC/MMCA.ADC.CI.slnf:1-68`) includes 36 source projects
(`MMCA.ADC.CI.slnf:5-40`) and 25 test projects (`MMCA.ADC.CI.slnf:41-65`): every per-module unit and
UI suite across Identity, Conference, Engagement and Notification, the AI scoring evaluation suite
`MMCA.ADC.Conference.Scoring.Evaluation.Tests` (`MMCA.ADC.CI.slnf:52`), plus
`MMCA.ADC.Architecture.Tests`, `MMCA.ADC.Gateway.Tests` and `MMCA.ADC.Services.Tests`
(`MMCA.ADC.CI.slnf:62-65`). It deliberately excludes:

- the four per-service integration projects (`MMCA.ADC.{Identity,Conference,Engagement,Notification}.IntegrationTests`)
- the two Testcontainers tiers (`MMCA.ADC.CrossService.IntegrationTests`, `MMCA.ADC.ServiceBusEmulator.IntegrationTests`)
- `Tests/E2E/MMCA.ADC.E2E.Tests`
- the Aspire `AppHost`, the MAUI `MMCA.ADC.UI` project, and the frozen combined migrations archive
- `MMCA.ADC.AppHost.OutageTests`, which sits outside `MMCA.ADC.slnx` altogether (`MMCA.ADC/MMCA.ADC.slnx:107-110`)

Why: the integration tests need a real SQL Server (the `ADC_TEST_SQL_BASE` connection string points
to a CI SQL service container), the Testcontainers tiers need a Docker daemon, and the E2E tests need
the full Aspire stack running. None of that is available in the fast build job, so each is gated by
its own job with its own prerequisites.

**Read the gating carefully, it is easy to state wrongly.** ADC's `integration-tests` job is
**pull-request-only** (`MMCA.ADC/.github/workflows/deploy.yml:1017`, with the reasoning at
`deploy.yml:1012-1016`) and is **not** in the `deploy` job's `needs` list (`deploy.yml:1729`). Its
sibling `build-and-test` is pull-request-only for the same stated reason (`deploy.yml:346-349`). The
comment under the `needs` list spells it out (`deploy.yml:1730-1732`): with strict branch protection
the PR validated the exact merge tree, so those jobs are required PR checks rather than push-time
deploy gates, and they are not re-run on the merge push. The required contexts are eleven:
`build-and-test`, `build-and-test-net10`, `supply-chain`, `integration-tests`, `coverage`,
`coverage-risk`, `wasm-payload-budget` and `static-security-scan` from `deploy.yml`, `gitleaks` from
`secret-scan.yml`, and `cross-service` plus `servicebus-emulator-smoke` from `cross-service-tests.yml`
(`MMCA.ADC/CONTRIBUTING.md:86-90`; the shorter list at `CONTRIBUTING.md:37-43` names only six of them).
`coverage` is required but report-only: it merges the tiers into one report and enforces no floor
(`deploy.yml:1182-1184`); the floors run inside `build-and-test` and `integration-tests` (see Coverage
floors in section 7). `coverage-risk` is the ratchet that can fail on new untested code (same section). `build-and-test-net10` (`deploy.yml:629`, `MmcaNet: net10.0` at `deploy.yml:635`)
repeats the build and the `CI.slnf` tests on the permanent .NET 10 line from its own lock files
(`deploy.yml:655-690`, `MMCA.ADC/CONTRIBUTING.md:39`). The integration tier and the E2E runs execute
on `net11.0` only, a gap ADR-141 records as an open item, together with the EF model-drift gate that `build-and-test-net10` omits
(`Website/docs-src/adr/141-two-framework-lines-from-one-tree.md:118-121`, `:184-187`).

What actually blocks the deploy is `supply-chain`, `cost-guard`, the `freshness` job with its **four**
steps (`dr-freshness`, `load-freshness`, `cross-service-freshness`, `cross-browser-freshness`),
`foundation`, `build-images`, and two conditional gates: the chromium `e2e-gate` on a UI diff and
`ai-eval-gate`, the paid live judge of the AI session scorer, on a scoring-code diff
(`MMCA.ADC/.github/workflows/deploy.yml:1729`, condition at `deploy.yml:1757-1768`). A backend-only
deploy runs no test job on the push, and that is safe by construction: the PR's `build-and-test` is the
test gate, because branch protection enforces admins and requires an up-to-date branch, so the PR run
covers the exact tree that merges and no post-merge job re-runs those tiers (`deploy.yml:1730-1732`,
and the `e2e-gate` comment at `deploy.yml:1312-1316`). The post-deploy smoke gate is the post-rollout
backstop behind it.
[Rubric §17, DevOps & Deployment]: §17 assesses how consistently CI/CD enforces quality gates; the
two-filter pattern is how the build stays fast on every push while the SQL-dependent tier still has
to be green before a PR can merge at all, and branch protection that binds admins too is how "no production deploy
without test execution" survives both of those optimizations.

**MMCA.Store has the same shape minus `ai-eval-gate`.** Its `deploy` job needs
`[changes, supply-chain, cost-guard, freshness, e2e-gate, foundation, build-images]`
(`MMCA.Store/.github/workflows/deploy.yml:1129`), and its PR `build-and-test` is the test gate under the
same branch protection.

`MMCA.ADC.Integration.slnf` (`MMCA.ADC/MMCA.ADC.Integration.slnf:5-8`) contains exactly four
projects, one per service host: Identity, Conference, Engagement and Notification. These are the
per-service `WebApplicationFactory` integration tests that replaced the combined
`MMCA.ADC.IntegrationTests` project, which has since been **deleted from disk**, not merely
excluded (as is `MMCA.ADC.WebAPI.Tests`, whose middleware coverage was consolidated upstream into
`MMCA.Common.API.Tests`); neither appears in the solution, whose comment above the integration folder
now records only where each remaining tier runs (`MMCA.ADC/MMCA.ADC.slnx:107-110`). `MMCA.Store.Integration.slnf` is the same shape over Catalog, Sales and
Identity (`MMCA.Store/MMCA.Store.Integration.slnf:5-7`).

`MMCA.Common.slnx` holds the framework's source projects (the published package list itself is owned
by `MMCA.Common/FACTS.md`): the meta package `MMCA.Common` (`MMCA.Common/MMCA.Common.slnx:11`), eight
Core (`.AI`, `.AI.Anthropic`, `.AI.OpenAI`, `.Shared`, `.Domain`, `.Application`, `.Infrastructure`,
`.Passkeys`, lines 14-21), five Presentation (`.API`, `.Mcp`, `.Grpc`, `.UI`, `.UI.Web`, lines 24-28), and
fifteen Hosting (`.Aspire`, `.Aspire.Hosting`, `.Aws`, `.Azure`, `.Azure.Startup`, `.Gateway`, `.Gcp`,
`.ServiceHost`, `.Testing`, `.Testing.Architecture`, `.AI.Testing`, `.Testing.Aspire`, `.Testing.Azure`,
`.Testing.E2E`, `.Testing.UI`, lines 31-45), plus **twenty-five** test projects (lines 49-79). The MAUI package, `MMCA.Common.UI.Maui`, sits **outside the
`.slnx`** on purpose: its four MAUI target frameworks cannot build on the ubuntu runners the
solution's CI uses, so it is built and packed by a dedicated windows job
(`MMCA.Common/.github/workflows/ci.yml:298`, rationale in the comment above the job,
`ci.yml:294`,
[ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)). Twelve test
projects are **also intentionally absent from the `.slnx`**:

- `Tests/Presentation/MMCA.Common.UI.Gallery`, a backend-less Blazor host that renders the real
  login and register pages, a UI-primitives showcase and the notification pages; it exists solely to
  give Playwright something to hit (`ci.yml:364-366`).
- `Tests/Presentation/MMCA.Common.UI.E2E.Tests`, the axe-core + render-smoke suite that hits
  the Gallery.
- `Tests/Core/MMCA.Common.Infrastructure.Redis.Tests`, which runs `DistributedCacheService` against a
  real Redis via Testcontainers (so the unit loop needs no Docker).
- `Tests/Performance/MMCA.Common.Benchmarks`, the BenchmarkDotNet suite behind the ADR-060
  performance gate (see section 7).
- `Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests`, which runs the shipped
  `PostgreSQLDbContext` against a real PostgreSQL via Testcontainers, together with the built-in PostgreSql broker transport
  (the framework's own Npgsql transport) over the same container (`ci.yml:1145-1148`, run step at `ci.yml:1185`).
- `Tests/Core/MMCA.Common.Infrastructure.SQLServer.Tests`, which runs the shipped
  `SQLServerDbContext` and `DbContextFactory` against a real SQL Server via Testcontainers
  (`ci.yml:1249`, run step at `ci.yml:1296`).
- `Tests/Core/MMCA.Common.Infrastructure.RabbitMq.Tests`, which runs the shared broker conformance
  scenarios against the built-in RabbitMQ broker transport on a real RabbitMQ (`ci.yml:1202-1207`, run
  step at `ci.yml:1237`).
- `Tests/Hosting/MMCA.Common.Azure.ServiceBusEmulator.Tests`, which runs the native Service Bus
  transport of `MMCA.Common.Azure` against the official emulator through `ServiceBusEmulatorFixtureBase`
  (`ci.yml:1441-1448`, run step at `ci.yml:1482`).
- `Tests/Hosting/MMCA.Common.Aws.LocalStack.Tests`, which runs the `MMCA.Common.Aws` adapter against
  LocalStack: the S3-compatible store, the SQS/SNS broker transport, Secrets Manager configuration, the
  DataProtection key ring and SNS push (`ci.yml:1308`, run step at `ci.yml:1356`).
- `Tests/Hosting/MMCA.Common.Gcp.Emulator.Tests`, which runs the `MMCA.Common.Gcp` adapter against
  fake-gcs-server (Cloud Storage and the DataProtection key ring) and the Firestore emulator (the FCM
  installation registry) (`ci.yml:1368`, run step at `ci.yml:1422`).
- `Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests`, which boots a sample AppHost through
  `Aspire.Hosting.Testing`; its two companion sample projects are out of the `.slnx` with it
  (`ci.yml:1555-1557`).
- `Tests/Performance/MMCA.Common.LoadTests`, the weekly load tier, which runs from its own workflow
  rather than from `ci.yml` (`MMCA.Common/.github/workflows/load-tests.yml:10-12`, section 7).

The exclusions are not all for the same reason, and the comments say which is which. The gallery pair
and the benchmark suite are out so `dotnet test --solution MMCA.Common.slnx` stays fast (no browser
install, no benchmark wall clock: `ci.yml:366-367` and `ci.yml:548`); the Redis, PostgreSQL, RabbitMQ, SQL Server,
AWS LocalStack, Google Cloud emulator, Azure Service Bus emulator and AppHost projects are out because they need a **Docker daemon** or a real orchestrator that the
fast unit loop must not require (`ci.yml:1114`, `ci.yml:1172`, `ci.yml:1286`,
`ci.yml:1345`, `ci.yml:1411`, `ci.yml:1555`), and the load tier is out because a timing tier on shared runners is a trend
signal rather than a merge gate (`load-tests.yml:10-12`). Each runs in its own CI job or workflow,
built by csproj path, for example
`dotnet test --project Tests/Presentation/MMCA.Common.UI.E2E.Tests/MMCA.Common.UI.E2E.Tests.csproj`
(`ci.yml:531`) and the Redis tier at `ci.yml:1125`.
[Rubric §28, Front-End Testing & Quality]: §28 assesses whether UI components have automated
tests; the Gallery + E2E split is the mechanism that adds browser-level coverage without slowing
the primary test loop.

### Microsoft Testing Platform (MTP), not VSTest

All four repos share one `global.json` structure:

```json
{
  "test": {
    "runner": "Microsoft.Testing.Platform"
  }
}
```

(`MMCA.Common/global.json:1-5`, identical in `MMCA.ADC/global.json`, `MMCA.Store/global.json` and
`MMCA.Helpdesk/global.json`)

This selects **MTP** as the test runner instead of the legacy VSTest runner. The practical
consequences:

1. **Exit code 8**, if a test project discovers zero tests MTP exits 8, not 0. Every CI
   `dotnet test` call passes `--minimum-expected-tests` with a floor sized to the tier it runs, so
   a discovery regression is a visible failure rather than a silent skip: `11250` for the whole
   MMCA.Common solution, run once per target framework by the `build-and-test-tfm` matrix
   (`MMCA.Common/.github/workflows/ci.yml:113-114`, `ci.yml:193`), `1` for the browser tier
   (`ci.yml:531`), `1` for the AppHost tier (`ci.yml:1557`), `40` for the cross-repo Helpdesk canary
   (`ci.yml:835`), a floor sized to each Testcontainers tier (`14` for Redis at
   `ci.yml:1125`, `20` for PostgreSQL at `ci.yml:1185`, `8` for RabbitMQ at `ci.yml:1237`, `5` for SQL Server
   at `ci.yml:1296`,
   `18` for AWS LocalStack at `ci.yml:1356`, `14` for the Google Cloud emulator at `ci.yml:1422` and `6`
   for the Azure Service Bus emulator at `ci.yml:1482`),
   and on the ADC side a solution-wide `6800` for the `CI.slnf` pass
   (`MMCA.ADC/.github/workflows/deploy.yml:507`: the measured total rounded down, so a few deleted
   tests do not trip it while a breakage that drops a whole project does, `deploy.yml:497-501`), `650`
   for the `Integration.slnf` pass (`deploy.yml:1139`) and `1` for the
   `ai-eval-gate` replay step, whose comment states the reasoning in one line: a filter or discovery
   breakage that runs zero tests must fail here, not report a vacuous pass (`deploy.yml:789-795`); the ADC AppHost outage tier carries the same `1`
   (`MMCA.ADC/.github/workflows/apphost-tests.yml:83`). The nightly Testcontainers tiers hold floors equal to
   their measured counts (`11` and `3` in ADC, `MMCA.ADC/.github/workflows/cross-service-tests.yml:135`,
   `:200`; `6` and `2` in Store, `MMCA.Store/.github/workflows/cross-service-tests.yml:135`, `:197`), the
   full-stack E2E runs hold `223` in ADC (`MMCA.ADC/.github/workflows/e2e.yml:488`) and `165` in Store
   (`MMCA.Store/.github/workflows/e2e.yml:511`), each the measured total less the tests that can skip
   themselves at run time, and MMCA.Helpdesk's whole seed solution holds `235`
   (`MMCA.Helpdesk/.github/workflows/ci.yml:151`). Two MTP behaviours shape those numbers: a skipped
   test counts toward the floor (`MMCA.ADC/.github/workflows/e2e.yml:466-468`), and with the retry
   extension the floor is enforced on the first attempt only, because a retry re-runs just the failed
   tests (`MMCA.Store/.github/workflows/e2e.yml:501-502`). The one invocation deliberately
   without a floor is the paid live judge of `ai-eval-gate` (`deploy.yml:797-805`): without `AI_API_KEY`
   (mapped from the `ANTHROPIC_API_KEY` repository secret, `deploy.yml:809`) every case skips itself
   dynamically, and a zero-run there must not red a deploy on a repo whose secret is absent
   (`deploy.yml:798-800`).

2. **Filter syntax differs.** You pass a `--` separator and then MTP's own filter flags:
   ```bash
   # Run a single test class
   dotnet test --project Tests/Modules/Identity/MMCA.ADC.Identity.Domain.Tests/MMCA.ADC.Identity.Domain.Tests.csproj \
     -- --filter-class "*UserTests*"

   # Run a single test method
   dotnet test --project Tests/Modules/Identity/MMCA.ADC.Identity.Domain.Tests/MMCA.ADC.Identity.Domain.Tests.csproj \
     -- --filter-method "*Create_WithValidData_ReturnsSuccess*"
   ```
   The flags are `--filter-class` and `--filter-method`, not the VSTest `--filter FullyQualifiedName~...`
   form. Always target `--project <csproj>`, never a bare directory path. Passing the wrong flag is a
   quiet failure mode: the run exits non-zero having discovered zero tests rather than telling you the
   filter was unrecognized.

3. **Running compiled test binaries directly.** Because the headless CI environment has no
   reachable SQL, integration tests build but cannot be run-verified via `dotnet test`. The
   workaround is to run the compiled `.Tests.exe` directly for unit tests:
   `./bin/Release/net10.0/MMCA.Common.Shared.Tests.exe`, the MTP binary is self-contained.
   [Rubric §33, Developer Experience & Inner Loop]: §33 assesses the friction of the local
   development cycle; MTP's self-hosted test binaries and the explicit `--minimum-expected-tests`
   guard both reduce "tests silently went away" surprises.

---

## 2. Test project layout

The inventory below is drawn from `00-inventory.md:24-160` (test-assembly counts) and the solution
files above. Counts are distinct types per project as reported by the Roslyn inventory scan, not
`[Fact]` counts.

### MMCA.Common, 3,764 test types across 25 in-solution projects + 178 across 12 out-of-solution

**Unit, Core layer**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Shared.Tests` | 74 | Unit tests for the Result pattern, `Error`, `ErrorType`, value objects, DTO contracts, supported cultures |
| `MMCA.Common.Domain.Tests` | 84 | Unit tests for entity hierarchy, aggregate root, domain events, specifications, soft-delete, PII redaction |
| `MMCA.Common.Application.Tests` | 624 | Unit tests for CQRS dispatcher, decorator pipeline, module loader, `IMessageBus`, validators, query pipeline, the exportable-user-data handler base, tenant-scoped cache keys and `ICacheService.GetOrCreate` |
| `MMCA.Common.Infrastructure.Tests` | 887 | Unit/integration tests for EF base contexts, outbox processor, repository, caching, JWT generation, JWKS provider, data-source resolver, two-factor and email-confirmation token services, plus the `Scheduling/`, `Persistence/Tenancy/`, `Persistence/AuditTrail/`, `Persistence/InternalCommands/` and hybrid-cache subtrees |
| `MMCA.Common.Infrastructure.Tests.MigrationsFixture` | 1 | A single-type companion project that gives the infrastructure suite a real migrations assembly to point EF at |
| `MMCA.Common.AI.Tests` | 54 | The `MMCA.Common.AI` package's decorator chain over `IChatClient`: `BoundedChatClientTests`, `GuardrailChatClientTests`, `PromptTaggingChatClientTests`, `UsageRecordingChatClientTests`, `PromptContractTests`, `AiSettingsTests`, `AiProviderSelectionTests` and `AiServiceCollectionExtensionsTests`, plus three subtrees: `Providers/` (`AdapterFactoryTests`, `ProviderTagTests`), `Guardrails/` (request redaction, content policy, tool policy, streamed guardrails and their registration) and `Evaluation/` (`ReplayChatClientTests`, `RecordedResponsesTests` and the reference golden-replay and prompt-contract suites), driven by a `StubChatClient`/`StubGuardrail` pair in `Fixtures/` (`MMCA.Common/MMCA.Common.slnx:49`) |
| `MMCA.Common.Passkeys.Tests` | 13 | The tests of the `MMCA.Common.Passkeys` package (`MMCA.Common/MMCA.Common.slnx:55`) |

**Unit, Presentation layer**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.API.Tests` | 429 | Tests for `ApiControllerBase`, exception handlers, idempotency filter, the shared middleware pipeline, JWKS endpoint (also the consolidated home of the ADC/Store middleware coverage), session-cookie auth, CSV export and tenant resolution |
| `MMCA.Common.Mcp.Tests` | 13 | The tests of the `MMCA.Common.Mcp` package (`MMCA.Common/MMCA.Common.slnx:59`) |
| `MMCA.Common.Grpc.Tests` | 39 | Tests for `GrpcResultExceptionInterceptor`, `JwtForwardingClientInterceptor`, Result to `RpcException` mapping, the wire format and resilience handler (`GrpcWireFormatTests`, `ResilienceHandlerTests`, `ResilienceCircuitBreakerFaultInjectionTests`), and the service-token pair: `ServiceTokenClientInterceptorTests` plus the `Authentication/` subtree (provider, settings, client registration, default-scheme guard and the server-side authentication handler) |
| `MMCA.Common.UI.Tests` | 484 | bUnit component tests for shared Blazor components (login/register forms, nav, theming, notification pages and the notification bell's polling) |
| `MMCA.Common.UI.Web.Tests` | 65 | The Blazor Web host layer: `ServerTokenStorageService`, `BlazorCspPolicyProvider`, `WebFormFactor`, the client-config endpoint (`ClientConfig/ClientConfigEndpointTests`), the trusted-caller header (`Security/TrustedCaller*Tests`), the response compression of `UseMmcaBlazorWebPipeline` (`Hosting/BlazorWebCompressionTests`) and the UI-host hardening kit (`Hardening/BoundedCircuitHandlerTests`, `Hardening/UiRateLimitingTests`) |

**Hosting**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Aspire.Tests` | 72 | Tests for `AddServiceDefaults`, health-check registration, `OutboxPollFilterProcessor` telemetry suppression, the warmup readiness gate, metrics/trace-ratio toggles, security headers, the Kestrel endpoint extensions and the `Integrations/HostIntegrationTripwireTests` suite (the Key Vault and data-protection extension tests live with the vendor adapters in `MMCA.Common.Azure.Tests` and its AWS and Google Cloud siblings) |
| `MMCA.Common.Aspire.Hosting.Tests` | 17 | The AppHost-side resource builders the framework ships for consumer AppHosts |
| `MMCA.Common.Azure.Startup.Tests` | 9 | The tests of the `MMCA.Common.Azure.Startup` package (`MMCA.Common/MMCA.Common.slnx:69`) |
| `MMCA.Common.ServiceHost.Tests` | 10 | The tests of the `MMCA.Common.ServiceHost` package (`MMCA.Common/MMCA.Common.slnx:72`) |
| `MMCA.Common.Gateway.Tests` | 24 | The shared YARP gateway kit: the rate-limit partitioning, correlation and downstream-readiness behavior the two app gateways inherit |
| `MMCA.Common.Testing.Tests` | 62 | The framework dogfooding its own shipped test bases and helpers: `DecoratorPipelineOrderTests` and `MiddlewarePipelineOrderTests`, `MmcaGatewayHardeningTestsBaseTests`, `HandlerTestBaseTests`, `CrossServiceFixtureBaseTests`, `DependencyInjectionAssertTests`, `JwtTokenGeneratorTests`, `RateLimiterTestExtensionsTests`, `RecordingHttpForwarderTests` and `TestPollingTests`, plus `CrossServiceHostIsolationTests`, the OpenAPI breaking-change detector (`OpenApiBreakingChangeDetectorTests`, `OpenApiBreakingChangeDetectorParameterTests`, `OpenApiContractTestsBaseBaselineTests`) and the tenant-resolution conformance pair (`TenantResolutionConformanceTests`, `TenantResolutionTestsBaseTests`) |
| `MMCA.Common.Testing.Aspire.Tests` | 15 | The unit tier over the shipped `MMCA.Common.Testing.Aspire` package: `AppHostReadinessBudgetTests`, the three precondition gates (`AppHostEnvironmentGateTests`, `DockerAvailabilityTests`, `DeveloperCertificateAvailabilityTests`), `EphemeralRsaKeyPairTests`, and `AppHostProbePathsTests` plus the two h2c probe suites (`MMCA.Common/MMCA.Common.slnx:73`) |
| `MMCA.Common.Testing.Azure.Tests` | 6 | The container-free contract of the shipped `ServiceBusEmulatorFixtureBase`: the emulator image pin, the bounded-phase budgets, the admin-plane connection string, the transport host configuration, the not-started guards and the consumed-message recorder (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/Fixtures/ServiceBusEmulatorFixtureBaseTests.cs:20`) |
| `MMCA.Common.Testing.E2E.Tests` | 12 | The E2E settings parse: millisecond timeouts read with the invariant culture, and zero, negative or non-finite values fall back to the default (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.E2E.Tests/Infrastructure/E2ETestConfigurationTests.cs:21`) |
| `MMCA.Common.Azure.Tests` | 34 | The Azure adapter package with no Azure resource: the Service Bus transport and emulator detection, Notification Hubs push and device registration, Blob storage, Key Vault configuration, the DataProtection key ring, the Monitor exporter, and the vendor-boundary rules (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/Messaging/AzureServiceBusTransportTests.cs:20`) |
| `MMCA.Common.Aws.Tests` | 40 | The AWS adapter package with no AWS account: the SQS transport, S3 storage, SNS push and device registration, RDS IAM authentication, Secrets Manager configuration and the DataProtection key ring; the same surface runs against LocalStack in `MMCA.Common.Aws.LocalStack.Tests` (`MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/Messaging/AmazonSqsTransportTests.cs:19`) |
| `MMCA.Common.Gcp.Tests` | 33 | The Google Cloud adapter package with no project: Cloud Storage, the KMS-encrypted GCS key ring, FCM push and device registration, Secret Manager configuration, Cloud SQL IAM authentication and the telemetry token source; the emulator tier is `MMCA.Common.Gcp.Emulator.Tests` (`MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/Storage/GcsFileStorageServiceTests.cs:25`) |

**Architecture**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.Architecture.Tests` | 663 | Thin subclasses of the shared bases plus the Common-only `*FitnessTests` family, alongside `CommonArchitectureMap` and the fake modules, drifted probes and fixtures the adversarial suites drive (see section 4) |

**Out-of-solution (each run by its own dedicated CI job or workflow)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.Common.UI.Gallery` | 14 | Backend-less Blazor host; renders the real login/register pages, a primitives showcase and the notification pages for Playwright to hit |
| `MMCA.Common.UI.E2E.Tests` | 45 | Playwright axe-core WCAG 2.1 AA scans, render smoke, dark mode, web vitals, pseudo-localization and mobile top row against the Gallery |
| `MMCA.Common.Infrastructure.Redis.Tests` | 5 | `DistributedCacheService` against a real Redis via Testcontainers (storage FORMAT fidelity: a mocked `IDistributedCache` cannot answer WRONGTYPE) |
| `MMCA.Common.Benchmarks` | 15 | BenchmarkDotNet hot-path suite behind the ADR-060 performance gate, including `CommandPipelineBenchmarks` over the decorator pipeline and the transactional save (section 7) |
| `MMCA.Common.Infrastructure.PostgreSQL.Tests` | 21 | `PostgreSQLPersistenceTests` drives the shipped `PostgreSQLDbContext` against a real PostgreSQL container, with its own `PgThing` fixture aggregate, events and a recording dispatcher, and `PostgreSqlBrokerTransportTests` runs the built-in PostgreSql broker transport over the same container (header round trip, delayed redelivery, shared data-source authentication) (`MMCA.Common/.github/workflows/ci.yml:1145-1148`) |
| `MMCA.Common.Testing.Aspire.AppHostTests` | 6 | `SampleAppHostFixture`, `SampleAppHostCollection` and `SampleAppHostTests`: a sample AppHost booted through the shipped `MMCA.Common.Testing.Aspire` fixtures, plus the outage scenario `SampleOutageAppHostFixture`, `SampleOutageCollection` and `SampleOutageTests` over `DependencyOutageTestBase` (`ci.yml:1508-1516`, run at `ci.yml:1557`) |
| `MMCA.Common.Infrastructure.SQLServer.Tests` | 16 | The shipped `SQLServerDbContext` and `DbContextFactory` against a real SQL Server container: session-scoped `SET IDENTITY_INSERT`, server-issued rowversions and the outbox row landing in the same `SaveChanges` as its aggregate (`ci.yml:1258-1260`) |
| `MMCA.Common.Infrastructure.RabbitMq.Tests` | 2 | The built-in RabbitMQ broker transport against a real RabbitMQ container: fanout, delay-queue redelivery, the error queue and competing consumers (`ci.yml:1202-1207`, run at `ci.yml:1237`) |
| `MMCA.Common.Azure.ServiceBusEmulator.Tests` | 10 | The native Service Bus transport of `MMCA.Common.Azure` against the official emulator through `ServiceBusEmulatorFixtureBase`: topology acceptance, subscription forwarding, scheduled redelivery and native dead-lettering (`ci.yml:1441-1448`, run at `ci.yml:1482`) |
| `MMCA.Common.Aws.LocalStack.Tests` | 19 | The `MMCA.Common.Aws` adapter against LocalStack over a shared `LocalStackFixture`: S3 file storage, the SQS/SNS broker transport, Secrets Manager configuration, the DataProtection key ring and SNS push (`ci.yml:1308`, floor at `ci.yml:1356`) |
| `MMCA.Common.Gcp.Emulator.Tests` | 7 | The `MMCA.Common.Gcp` adapter against fake-gcs-server (Cloud Storage file storage and the DataProtection key ring) and the Firestore emulator (the FCM installation registry, with `RecordingFcmMessagingClient` standing in for FCM, which has no emulator) (`ci.yml:1368`, floor at `ci.yml:1422`) |
| `MMCA.Common.LoadTests` | 18 | The weekly load tier: `OutboxThroughputLoadTests`, `PagedQueryLoadTests` and the `Support/` stack (`LoadStack`, `PagedQueryFixture`, `LoadItem`, `CountingMessageBus`, `LoadResults`) over a temp-file SQLite database, run by `load-tests.yml` rather than `ci.yml` (section 7) |

The current scan covers every row above, so the totals below cover all 37 MMCA.Common test projects.
Every out-of-solution row runs from its own CI job, or in the load tier's case its own weekly
workflow, and each is described in section 5 or section 7. Keeping them out of the `.slnx` is
deliberate: a tier that needs Docker, a trusted development certificate or a wall-clock budget must
not be able to break or slow a plain `dotnet build` of the solution for an engineer who has none of
those.

### MMCA.ADC, 1,316 test types across 32 in-solution projects + 3 in one out-of-solution project

**Unit, per-module, per-layer (Identity module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Identity.Domain.Tests` | 11 | `User` aggregate factory methods, invariants, soft-delete |
| `MMCA.ADC.Identity.Application.Tests` | 42 | Command/query handler tests for register, login, external OAuth, profile management, plus the GDPR export path and the per-module export sections |
| `MMCA.ADC.Identity.Shared.Tests` | 2 | The module's permission grants (`IdentityPermissionGrantsTests`, `MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.Shared.Tests/Authorization/IdentityPermissionGrantsTests.cs`) |
| `MMCA.ADC.Identity.API.Tests` | 18 | Controller helper tests, rate-limit bypass |
| `MMCA.ADC.Identity.Infrastructure.Tests` | 12 | Token service, JWKS provider, EF configuration, the refresh-session store |
| `MMCA.ADC.Identity.UI.Tests` | 30 | bUnit tests for `Profile`, login route authorization |

**Unit, per-module, per-layer (Conference module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Conference.Domain.Tests` | 38 | Event/Session/Speaker/Sponsor aggregate factories, invariants, domain events |
| `MMCA.ADC.Conference.Application.Tests` | 187 | Handler tests for the Conference controllers' use cases (bulk), including the `Sponsors/` create, update, public-filter and mapper tests, the `Partners/` and `SessionAssets/` subtrees, and the batch event question-answer handler and validator |
| `MMCA.ADC.Conference.Shared.Tests` | 8 | DTO tests (category, event, session, speaker), the current-event defaults and selector, the Sessionize code format and the disabled event-live validation service |
| `MMCA.ADC.Conference.API.Tests` | 40 | Controller registration, route tests, `SponsorsControllerTests`, `PartnersControllerTests`, `SessionAssetsControllerTests`, the split event and speaker controllers (`EventLifecycleControllerTests`, `SpeakerLinksControllerTests`, `SpeakerSessionsControllerTests`), `ConferencePermissionGrantsTests` and `EntityExportAuthorizationTests` |
| `MMCA.ADC.Conference.Infrastructure.Tests` | 14 | EF entity configuration, module seeding, the Sessionize import, the AI session-scoring services, the score-response guardrail and its registration (`SessionScoreResponseGuardrailTests`, `ConferenceAiGuardrailsRegistrationTests`) and the session-scores cache evictor |
| `MMCA.ADC.Conference.Scoring.Evaluation.Tests` | 10 | The AI session scorer's behavioural suite: `GoldenReplayTests`, `PromptContractTests` and the opt-in `LiveJudgeTests` (`MMCA.ADC/MMCA.ADC.slnx:77`, in `CI.slnf:52`). Its 10 types are inside the 1,316 below (`00-inventory.md`, current scan); the gate that runs it is in section 7 |
| `MMCA.ADC.Conference.UI.Tests` | 181 | bUnit tests for session/speaker components and dashboards, the sponsor create/detail pages and the public sponsor list |

**Unit, per-module, per-layer (Engagement module)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Engagement.Domain.Tests` | 14 | Bookmark, LivePoll and SessionQuestion aggregates, plus `CheckIn`, `PointsEntry` and the leaderboard opt-in |
| `MMCA.ADC.Engagement.Application.Tests` | 101 | Bookmark, feedback and live-layer handlers, plus the `CheckIns/` subtree (attendee, manual, room and sponsor-visit check-in, badge issue, attendance stats) and the `Points/` subtree (awarder, leaderboard, my-points, organizer overview, and the domain/integration-event points handlers) |
| `MMCA.ADC.Engagement.Shared.Tests` | 7 | The badge payload, check-in scope names and settings, the points settings and subject keys, and the disabled bookmark-count service (`DisabledBookmarkCountServiceTests`) |
| `MMCA.ADC.Engagement.API.Tests` | 18 | Controller surface (bookmarks, live polls and live-poll voting, session questions, check-ins, points) and the module's permission grants |
| `MMCA.ADC.Engagement.Infrastructure.Tests` | 11 | EF config |
| `MMCA.ADC.Engagement.UI.Tests` | 90 | bUnit tests for the conference-day live surfaces (Happening Now, session Live, presenter UI), the QR check-in pages, the points pages, and `CurrentEventNotificationScopeProviderTests` |

**Unit, per-module (Notification module, API + Application only)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Notification.Application.Tests` | 4 | `AttendeeNotificationRecipientProviderTests`, `UserNotificationExportServiceTests` and `DependencyInjectionTests`, over a shared `Helpers/TestSupport` |
| `MMCA.ADC.Notification.API.Tests` | 1 | `NotificationHub` surface |

**Architecture**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Architecture.Tests` | 101 | Fitness-function classes plus `AdcArchitectureMap` and the `ServiceModels` fixture (see section 4) |

**Hosts and services**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.Gateway.Tests` | 11 | YARP route map, the ADR-058 conformance subclasses `SecurityHeadersTests`, `GracefulShutdownTests` and `GatewayHardeningTests` against a Production-pinned Gateway boot, plus `AppHostBicepParityTests`, which reads the AppHost and the production Bicep as text (see section 4) |
| `MMCA.ADC.Services.Tests` | 37 | The gRPC export services and their adapters, with a `FakeServerCallContext` |
| `MMCA.ADC.UI.Web.Tests` | 12 | The Blazor Web head itself: `SecurityHeadersTests` and `UiRateLimitingTests` against a `ConferenceUiHostApplicationFactory`, plus `BoundedCircuitHandlerTests`, `FallbackAuthorizationTests`, `ClientConfigEndpointTests` and `SerilogBootstrapTests` (`MMCA.ADC/MMCA.ADC.slnx:105`, in `CI.slnf:64`) |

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
| `MMCA.ADC.CrossService.IntegrationTests` | 13 | Boots the three REST hosts in one process against real SQL Server + RabbitMQ containers; exercises the genuine outbox to broker to consumer round-trip and the Conference to Engagement gRPC read |
| `MMCA.ADC.ServiceBusEmulator.IntegrationTests` | 3 | Service Bus transport smoke against the official Azure Service Bus emulator (broker parity), on the shipped `ServiceBusEmulatorFixtureBase` |

**E2E (in `MMCA.ADC.slnx` but excluded from both `.slnf` filters)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.E2E.Tests` | 126 | Playwright browser-automation tests across login, register, password reset, conference browsing, organizer management, bookmark and live flows, plus the 52-scan `AccessibilityTests` suite (`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/AccessibilityTests.cs:29`, 52 `[Fact]` methods, each one `ScanAsync`/`ScanGridAsync` call); requires the Aspire stack running |

**Out-of-solution (opt-in, run only by `apphost-tests.yml`)**

| Project | Types | Purpose |
|---|---|---|
| `MMCA.ADC.AppHost.OutageTests` | 3 | Boots the real AppHost through Aspire's testing builder, stops Redis and then RabbitMQ, and asserts what Notification's health endpoints answer during and after each outage (`MMCA.ADC/.github/workflows/apphost-tests.yml:3-8`, section 5) |

### Test-type totals

- **MMCA.Common:** the 25 in-solution projects sum to 74 + 84 + 624 + 887 + 1 + 54 + 13 (Core) + 429 +
  13 + 39 + 484 + 65 (Presentation) + 72 + 17 + 24 + 40 + 34 + 9 + 33 + 10 + 62 + 15 + 6 + 12 (Hosting) +
  663 (architecture) = **3,764**; the 12 out-of-solution projects add 14 + 45 + 5 + 15 + 21 + 6 + 16 + 19 +
  7 + 18 + 2 + 10 = **178**, for **3,942**.
- **MMCA.ADC:** 115 (Identity) + 478 (Conference, incl. the 10-type scoring evaluation suite) + 241 (Engagement) + 5 (Notification) + 101
  (architecture) + 174 (four integration projects) + 16 (two Testcontainers tiers) + 11 (Gateway) + 37
  (Services) + 12 (UI.Web) + 126 (E2E) = **1,316** in the solution. The one out-of-solution project,
  `MMCA.ADC.AppHost.OutageTests` (3 types, run by `apphost-tests.yml`, section 5), brings MMCA.ADC to
  **1,319**.
- **Combined test projects: 5,261.** Separately, the six shipped testing packages contribute
  another **268** types (`MMCA.Common.Testing` 46, `.Testing.Architecture` 129, `.Testing.Aspire` 16,
  `.Testing.Azure` 2, `.Testing.E2E` 41, `.Testing.UI` 34; `00-inventory.md:141-152`): those are shipped product, not tests, which is why they are
  counted apart. The inventory also lists `MMCA.Common.AI.Testing` (10 types,
  `MMCA.Common/Source/Hosting/MMCA.Common.AI.Testing/`, `00-inventory.md:95`), which ships beside the AI package rather
  than in this family and is not in the 268.

[Rubric §14, Testability & Test Strategy]: §14 assesses the breadth and meaningfulness of the
test suite across all layers; the project layout above, unit per layer, arch per repo,
integration per service, Testcontainers for the cross-service round-trip, E2E for browser flows,
demonstrates deliberate stratification rather than a single catch-all integration tier.

---

## 3. Shipped testing-infrastructure packages

MMCA.Common ships **six** of its twenty-six packages as general testing infrastructure that downstream
apps consume as NuGet references rather than writing their own harness (`MMCA.Common/FACTS.md:19,41-46`;
a sixth, `MMCA.Common.AI.Testing`, is the language-model replay harness covered in
[group-27](group-27-common-ai-integration.md)):

- `MMCA.Common.Testing` (46 types), integration-test base, JWT generator, SQL fixture base, handler
  scaffold, entity builders, the `RegistrationGraphSnapshot` serializer that renders a service
  collection as one stable line per registration so two registration mechanisms can be compared by
  the graph they produce
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Registrations/RegistrationGraphSnapshot.cs:7-10,30`),
  and the eight runtime conformance bases (this section).
- `MMCA.Common.Testing.E2E` (41 types), Playwright fixtures, Blazor nav helpers, Identity,
  Preferences and Globalization workflow bases, five page objects, the `AxeOptions` accessibility
  contract, the `AuthOutcomeRules` post-submit classifier, and a web-vitals collector plus its
  page extension (`WebVitalsCollector.cs`, `WebVitalsPageExtensions.cs`) (this section).
- `MMCA.Common.Testing.UI` (34 types), bUnit component-test base, MudBlazor provider harness, HTTP
  test doubles, an error-summary helper and a markup snapshot helper (this section; see the bUnit
  worked example in section 6).
- `MMCA.Common.Testing.Architecture` (129 types), the shared architecture fitness-function rule library (on its own metadata-based engine)
  plus 53 abstract test bases (covered in section 4, where each repo's `*.Architecture.Tests` consumes it).
- `MMCA.Common.Testing.Aspire` (16 types), the AppHost boot fixture, its readiness budget, the
  Docker/certificate/environment preconditions and the wiring probes (this section).
- `MMCA.Common.Testing.Azure` (2 types), chiefly `ServiceBusEmulatorFixtureBase`, the Azure Service Bus emulator
  fixture with its pinned 2.x emulator image
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:54,61`),
  unit-tested by the in-solution `MMCA.Common.Testing.Azure.Tests` (this section).

### MMCA.Common.Testing

`MMCA.Common/Source/Hosting/MMCA.Common.Testing/`, 46 types, shipped as `MMCA.Common.Testing`.

#### `IIntegrationTestFixture`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/IIntegrationTestFixture.cs:8`

The shared contract between a `WebApplicationFactory` fixture and `IntegrationTestBase<TFixture>`.
Two members: `CreateClient()` (line 11) returns an `HttpClient` configured for the test server, and
`ResetDatabaseAsync()` (line 19) resets the database between tests. The doc comment
(`IIntegrationTestFixture.cs:13-18`) explicitly notes that fixtures for database-per-service hosts
must reset **every** relational source by enumerating `IEntityDataSourceRegistry` and
`IDataSourceResolver`, this is the database-per-microservice
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) implication for test
cleanup. Each concrete fixture implements this by opening a per-source `SqlConnection` and calling
`Respawner.ResetAsync`.

#### `IntegrationTestBase<TFixture>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/IntegrationTestBase.cs:12`

The abstract base class all integration test classes inherit from. Generic on `TFixture :
IIntegrationTestFixture`. Implements xUnit v3's `IAsyncLifetime`:

- `InitializeAsync()` calls `Fixture.ResetDatabaseAsync()` before each test, so tests always start
  from a clean database state (line 30).
- `DisposeAsync()` disposes the test `HttpClient` after each test (lines 33-38).
- `SetBearerToken(string token)` writes a `Bearer` `Authorization` header onto `Client`
  (lines 41-43).
- `ClearAuthentication()` removes it (lines 46-47).
- `GetAsync<T>`, `PostAsync<T>`, `PutAsync<T>`, `PutAsync` (no body), `DeleteAsync`, typed HTTP
  helpers (lines 50-71).
- `NextId()`, thread-safe `Interlocked.Increment` over a static counter starting at 1000
  (line 15), giving tests unique integer IDs without collisions under parallel execution (line 74).

Downstream projects extend this by adding role helpers. For example,
`IdentityIntegrationTestBase` (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestBase.cs:22`)
adds `AuthenticateAsOrganizer(userId)` (line 28), `AuthenticateAsAttendee(userId)` (line 32), and
`AuthenticateAsSpeaker(userId, speakerId)` (line 83), each calls
`SetBearerToken(JwtTokenGenerator.GenerateToken(...))`.

#### `SqlServerIntegrationTestFixtureBase<TEntryPoint>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/SqlServerIntegrationTestFixtureBase.cs:41`

The shared implementation of `IIntegrationTestFixture` for a service host backed by a throwaway SQL
Server database. It owns the whole lifecycle, so a consumer's fixture is only the host-specific
delta (see section 5 for the walkthrough). Two abstract members name the repo's conventions:
`SqlBaseEnvironmentVariable` (line 74, e.g. `ADC_TEST_SQL_BASE`) and `DatabaseNamePrefix` (line 77);
one abstract `CreateFactory()` (line 156) supplies the `WebApplicationFactory`, and one virtual
`ConfigureTestEnvironment` (line 165) pushes host-specific settings.

#### `ProductionHostApplicationFactory<TEntryPoint>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/ProductionHostApplicationFactory.cs:23`

The database-free boot path. Its `CreateHost` override (line 33) pins `UseEnvironment("Production")`
(line 37) so the tests exercise the branches a default `Development` boot skips (restrictive CORS,
HSTS emission), and it captures the started `IHost` in `StartedHost` (line 30, assigned at line 38)
because `IHost.StopAsync` is not reachable through the `WebApplicationFactory` surface. That capture
is what makes the graceful-shutdown suite possible.

#### `HandlerTestBase<THandler>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/HandlerTestBase.cs:38`

A reusable Moq scaffold for command/query handler unit tests, replacing the per-class copy-paste of
`Mock<IUnitOfWork>` plus `GetRepository` wiring plus `SaveChangesAsync` setup. `UnitOfWork` (line 45)
arrives with `SaveChangesAsync` pre-configured to return 1 (constructor, line 41); `Logger` (line 48)
is a `NullLogger<THandler>`. Derived classes call `RegisterRepository<TEntity, TIdentifierType>()`
(line 56) or `RegisterReadRepository<TEntity, TIdentifierType>()` (line 72) per aggregate the handler
touches.

#### The eight runtime conformance bases (ADR-058)

The bases above are plumbing. The eight below are the runtime-contract half of the fitness story:
the architecture rules can prove a controller lives in the right assembly, they cannot prove a booted host answers
a bad page number with an RFC 9457 problem document. All but one run against a host that was
**actually booted**
([ADR-058](https://ivanball.github.io/docs/adr/058-runtime-conformance-suites-as-a-package.html)).

| Base | File | What it asserts |
|---|---|---|
| `ProblemDetailsContractTestsBase<TFixture>` | `ProblemDetailsContractTestsBase.cs:21` | Both error-shaping paths: ASP.NET Core model validation (400, `application/problem+json` with `type`/`traceId`/`errors`, fact at line 29) and the framework's `HandleFailure` Result mapping (404, fact at line 41), each driven by an abstract probe the subclass supplies (lines 54, 60) |
| `OpenApiContractTestsBase<TFixture>` | `OpenApiContractTestsBase.cs:32` | The live `/openapi/v1.json` document (path at line 51) still describes the pinned `CorePublicResources` (line 71, fact at line 98) above a `MinimumPathCount` floor (line 58, asserted at line 94). No committed snapshot: a new controller can never leave a stale one behind |
| `ServiceInfoVersioningContractTestsBase<TFixture>` | `ServiceInfoVersioningContractTestsBase.cs:20` | `/ServiceInfo` served at both `api-version: 1.0` (deprecated, fact at line 28) and `2.0` (fact at line 44), with the `api-deprecated-versions` / `api-supported-versions` reporting headers |
| `SecurityHeadersTestsBase` | `SecurityHeadersTestsBase.cs:16` | Hardened response headers on the `ProbePath`, `/alive` by default (line 19, fact at line 21), including `Content-Security-Policy: frame-ancestors 'none'` and an HSTS `max-age` |
| `GracefulShutdownTestsBase<TEntryPoint>` | `GracefulShutdownTestsBase.cs:25` | A real `IHost.StopAsync` under a bounded 20-second budget (`ShutdownTimeoutSeconds`, line 29) fires `ApplicationStopping` then `ApplicationStopped` (fact at line 34) |
| `MmcaGatewayHardeningTestsBase<TEntryPoint>` | `MmcaGatewayHardeningTestsBase.cs:39` | Eight gateway gates against a real Production boot: per-route throttling (line 135), a tighter named policy (line 157), bypassed paths (line 193), correlation-id generation and echo (lines 220, 238), a readiness check per downstream service (line 255), an active `/alive` probe on every cluster (line 284), and rate-limit partitioning by the **forwarded** client IP rather than the proxy IP (line 327) |
| `MiddlewarePipelineOrderTestsBase` | `MiddlewarePipelineOrderTestsBase.cs:31` | The 18-step edge pipeline runs in exactly the documented order, outermost first (`ExpectedStepNames`, lines 40-61; fact at line 63), and `Build()`'s load-bearing adjacency checks still pass (fact at line 72) |
| `DecoratorPipelineOrderTestsBase<TCommand, TCommandResult, TQuery, TQueryResult>` | `DecoratorPipelineOrderTestsBase.cs:39` | The ADR-014 nesting, read off the constructed object graph via each decorator's private inner-handler field, not off the registration list (expected orders at lines 62 and 78, facts at 88 and 92) |

The two newest are worth reading for the shape of the problem they solve. `MiddlewarePipelineOrderTestsBase`
builds no `WebApplication` at all: the steps are pure data until they are applied, so it runs in the
fast unit tier with no database and no host (`MiddlewarePipelineOrderTestsBase.cs:27-28`). Its value
is that several adjacencies are load-bearing (pre-forwarded capture immediately before
`UseForwardedHeaders`, authentication immediately before tenant resolution, authentication before the
rate limiter per ADR-019, forwarded headers before the HTTPS redirect) and a reorder that breaks one
fails at runtime in ways that look like configuration bugs: a tenant that
never resolves, a per-user rate cap that never engages (lines 13-17, restated in the assertion's
because-reason at line 69). The list it compares against is the framework's own 18-step default,
declared once as data (`MiddlewarePipelineOrderTestsBase.cs:40-61`). `MmcaGatewayHardeningTestsBase` goes the other way and needs the real
host, but it drives it through `TestServer.SendAsync` rather than an `HttpClient`, because the
limiter partitions on `Connection.RemoteIpAddress`, which a `TestServer` request leaves null; the kit
deliberately fails open on an unresolvable IP, so a client-driven test could never observe a 429
(lines 24-27). Each of its tests uses its own RFC 5737 TEST-NET-3 client IP so the shared host gives
every one a fresh window (lines 28-29).

Five of the eight reach the host through `IIntegrationTestFixture`; the security-headers base takes a
bare `CreateClient()` (`SecurityHeadersTestsBase.cs:42`), the gateway-hardening base takes a
`WebApplicationFactory` (line 61), and the decorator and middleware bases need no host at all.

**Adoption is now near-complete on the REST hosts, and still uneven on the host-level gates.** This is
the honest inventory:

- **OpenAPI and ProblemDetails** both cover **all four** ADC services and **all three** Store
  services. ADC Notification, which previously had no problem-details subclass, now has one
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Notification.IntegrationTests/Contract/ProblemDetailsContractTests.cs:16`).
  ADC Conference extends the base with a 409 stale-`RowVersion` conflict test of its own.
- **ServiceInfo versioning** is subclassed once per repo, on ADC Conference
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.Conference.IntegrationTests/Contract/ApiVersioningTests.cs:15`)
  and Store Catalog. That keeps the versioning machinery exercised but leaves the other five REST
  hosts unguarded.
- **Security headers, graceful shutdown and gateway hardening** are subclassed **only on the two
  Gateway hosts** (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/SecurityHeadersTests.cs:12`,
  `GracefulShutdownTests.cs:9`, `GatewayHardeningTests.cs:29`, plus the Store trio). No service host
  asserts any of them today.
- **Decorator order and middleware order** are subclassed in **all four repos**: ADC and Store from
  their architecture suites (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DecoratorPipelineOrderTests.cs:32`,
  `MiddlewarePipelineOrderTests.cs:20`), Helpdesk from its own
  (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/DecoratorPipelineOrderTests.cs:38`,
  `MiddlewarePipelineOrderTests.cs:15`), and MMCA.Common dogfooding both against a synthetic
  `PingCommand`/`PingQuery` pair and the framework's own default pipeline
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Tests/Conformance/DecoratorPipelineOrderTests.cs:25`,
  `MiddlewarePipelineOrderTests.cs:12`).
- **MMCA.Helpdesk now adopts two of the eight.** The seed used to demonstrate only the structural
  tier; the two host-free order gates were the cheapest runtime bases to adopt, and it adopted them.
  The six that need a booted host it still does not.

Each unguarded host is a gap in the record, not a decision that the contract does not apply to it.

#### `JwtTokenGenerator`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Support/JwtTokenGenerator.cs:30`

A static class that mints RS256 JWT tokens for test consumption. Key design decisions visible in
the source:

- **RS256 matches production.** The generator uses `RSA.Create()` + `ImportFromPem` + `RsaSecurityKey`
  (lines 124-130), matching the algorithm configured by `AddCommonAuthentication` in the real host.
  Integration tests therefore exercise the actual JWKS/RS256 validation path, not a relaxed HMAC
  shortcut. [Rubric §11, Security]: §11 assesses how well the test suite validates the security
  model; using the same algorithm in tests as in production is a direct embodiment.
- **Committed keypair, documented as insecure.** `DefaultPublicKeyPem` (line 49) and
  `DefaultPrivateKeyPem` (line 68) are embedded in the source and committed to the public repo. The
  class doc explicitly warns that the embedded RSA keypair is insecure by design and exists solely to
  make integration tests deterministic without a per-run key-generation step, and that no production
  deployment may be configured with it.
- **`DefaultKeyId = "mmca-test-key"`** (line 41) and `DefaultIssuer` (line 33), the `kid` and issuer
  that test host appsettings expose via `Jwks:KeyId`, so `RsaJwksProvider` publishes a JWKS entry with
  the same `kid` and the middleware's key resolution succeeds.
- `GenerateToken(audience, userId, role, additionalClaims?, privateKeyPem?, issuer?, keyId?)`
  (line 112) exports the RSA parameters before disposal (line 127), creates `RsaSecurityKey`
  (line 130), and writes **`NameIdentifier` and `Role`** (lines 139-140). The duplicate custom
  `user_id` claim that used to ride alongside `NameIdentifier` is gone, and the comment above the
  list says why (lines 133-136): `NameIdentifier` is what the JWT bearer handler produces for a real
  token's `sub` under its default inbound mapping, so a test token carrying it reaches every reader
  the same way a production one does, and two claims for one identity can disagree.
- `ConfigureInProcessTokenValidation(options, audience)` (line 170) is the companion that points a
  host's `JwtBearerOptions` at the same committed key, for suites that boot a host in-process rather
  than fetching a JWKS document over HTTP.

#### `EntityBuilderBase<TBuilder, TEntity>`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Builders/EntityBuilderBase.cs:9`

A fluent-builder generic base for test entity construction. Subclasses configure sensible defaults
(so tests only set the property under test) and implement the abstract `Build()` (line 17), which
calls the domain factory method and throws on a `Failure` result. This keeps test arrange code
readable without exposing EF's parameterless constructor. [Rubric §14, Testability]: builder
patterns are a classic indicator of testability investment; the shared base means every downstream
module gets fluent builders "for free" by subclassing.

#### The cross-service, gateway and polling helpers

Five more shipped types close out the package, all of them for the tiers above the unit loop:

- `CrossServiceFixtureBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/CrossServiceFixtureBase.cs:47`)
  and its `CrossServiceDataSource` record (line 15) are the scaffolding for the cross-service
  real-broker tier: several service hosts booted in **one** process against a real Testcontainers SQL
  Server and a real Testcontainers RabbitMQ. The class remarks (lines 26-39) record the load-bearing
  constraint: each host reads its connection string, message-bus provider and JWT settings from
  configuration at configure-time, before `builder.Build()` and therefore before a
  `WebApplicationFactory` config delta could apply, so **process environment variables are the only
  override channel** (`SetEnvironmentVariable`, line 196) and the hosts must be booted strictly
  sequentially, re-pointing the connection string between boots (`SetHostConnectionString`, line 186).
  ADC's `CrossServiceFixture`
  (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/Infrastructure/CrossServiceFixture.cs:34`)
  is its one subclass, carrying only the ADC-specific parts.
- `ServiceBusEmulatorFixtureBase` is the equivalent scaffold for the Azure Service Bus emulator tier,
  so the broker-parity smoke does not re-implement container lifecycle either. It ships in the separate
  `MMCA.Common.Testing.Azure` package, not in `MMCA.Common.Testing`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:57`).
- `RecordingHttpForwarder` is the `IHttpForwarder` double a gateway conformance subclass swaps in, so
  a proxied route answers immediately instead of trying to reach a service-discovery name that
  resolves to nothing in-process (`MmcaGatewayHardeningTestsBase.cs:32-35`), and
  `RateLimiterTestExtensions` supplies `NeutralizeGlobalRateLimiter`, the escape hatch an integration
  fixture uses when a suite must issue more requests from one IP than production would allow.
- `DependencyInjectionAssert` (`DependencyInjectionAssert.cs:13`) asserts the fluent-registration
  contract: `ReturnsSameCollection` (line 21) proves a registration extension hands back the very
  `IServiceCollection` it was given. An extension that returns a different collection silently drops
  every registration chained after it, and nothing else catches that because the dropped services are
  simply absent (lines 6-12).
- `TestPolling.PollUntilAsync` (`TestPolling.cs:22`) is the poll-with-timeout helper for
  eventually-consistent assertions, defaulting to a 60-second budget and a 500ms interval. It returns
  the **last probed value** either way, so a timeout fails on the test's real assertion message
  rather than on a bare timeout.

### MMCA.Common.Testing.E2E

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/`, 41 types, shipped as
`MMCA.Common.Testing.E2E`. [Rubric §28, Front-End Testing & Quality]: §28 assesses whether UI
components have browser-level automated coverage; this package is the shared foundation for that
coverage.

#### `E2ETestConfiguration`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/E2ETestConfiguration.cs:8`

All E2E configuration is environment-variable driven. Properties:

| Variable | Default | Effect |
|---|---|---|
| `E2E_BASE_URL` | `https://localhost:7108` | Target app URL (overridden per downstream project), line 19 |
| `E2E_HEADLESS` | `true` (absent = headless) | Set `false` to watch tests visually, line 31 |
| `E2E_TIMEOUT` | `30_000` ms | Per-action Playwright timeout, line 34 |
| `E2E_AUTH_TIMEOUT` | inherits `E2E_TIMEOUT` | The post-auth wait, tunable apart because login is the slowest step and spikes on a contended runner, line 43 |
| `E2E_AUTH_GRACE` | `15_000` ms | Grace window in which a transient error alert during a successful `forceLoad` is not treated as a failure, line 54 |
| `E2E_SLOWMO` | `0` ms | Delay between Playwright actions (for visual debugging), line 61 |
| `E2E_BROWSER` | `chromium` | Engine: `chromium`, `firefox`, or `webkit`; unknown values fall back to Chromium, line 69 |
| `E2E_TRACE` | unset | A file path (or a directory, for per-failing-test traces) to capture a full-speed Playwright trace, line 79 |
| `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` | `admin@localhost` / `Admin123!` | Seeded admin credentials, lines 95, 98 |
| `E2E_CUSTOMER_EMAIL` / `E2E_CUSTOMER_PASSWORD` | `user@localhost` / `User123!` | Seeded user credentials, lines 107, 110 |

Downstream projects supply app-specific defaults via `[ModuleInitializer]` on the `Default*`
setters (for example `DefaultBaseUrl`, line 17). Environment variables always take precedence.
[Rubric §22, Responsive & Cross-Browser]: `E2E_BROWSER` is the mechanism for running the same suite
against all three browser engines in CI.

#### `PlaywrightFixture` + `E2ETestCollection`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/PlaywrightFixture.cs:6`

`PlaywrightFixture` is an xUnit v3 `IAsyncLifetime` collection fixture. `InitializeAsync()` (line 11)
creates a `IPlaywright` instance, then resolves the browser type from `E2ETestConfiguration.Browser`
via a switch on the upper-cased value (lines 17-22): `"FIREFOX"` to `Playwright.Firefox`,
`"WEBKIT"` to `Playwright.Webkit`, any other value to `Playwright.Chromium`. The comment above the
switch (lines 15-16) calls out the rubric §22 cross-browser intent explicitly. `DisposeAsync`
(line 31) disposes browser and playwright in order, and it null-guards both (lines 35-43) because a
failed `InitializeAsync` (no browser binaries, a launch timeout) leaves them null despite the `null!`
declarations, and the `NullReferenceException` from disposal then replaced the real launch error in
the run output. `E2ETestCollection` (line 48) is the xUnit `[CollectionDefinition]` that wires the
fixture to all classes decorated with `[Collection(E2ETestCollection.Name)]`.

#### `E2ETestBase`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/E2ETestBase.cs:9`

The abstract base all E2E test classes inherit from. Decorates itself `[Collection(E2ETestCollection.Name)]`
(line 9) so it receives the `PlaywrightFixture` singleton. `InitializeAsync()` (line 30) creates a
fresh `IBrowserContext` (with `IgnoreHTTPSErrors: true` for local dev TLS), sets `DefaultTimeout`
from config, optionally starts a trace, and opens a new `IPage` per test. `DisposeAsync()` (line 54)
stops any trace, closes the page and disposes the context, guaranteeing test isolation at the
browser-session level.

Key methods:

- `LoginAsync(email, password)` (line 112), clears any existing session from **both** token stores
  (localStorage for WASM/MAUI hosts and the HttpOnly session cookie for the Blazor Server host;
  clearing only localStorage would leave the next login authenticated as the wrong user), navigates
  to `/login`, fills email and password via `FillFieldAsync`, clicks "Sign in", then settles the
  result through `WaitForAuthResultAsync` (line 150).
- `WaitForAuthResultAsync(authPagePath, operation)` (line 511) races **three** signals with
  `Task.WhenAny` (line 525): the `forceLoad` URL change away from the auth page (line 516), the
  logout button appearing (line 520), and an error alert appearing (line 522). The URL change is the
  interactivity-independent success signal, which matters because under Blazor Server prerender on a
  contended runner the interactive "Sign out" button can hydrate long after a successful login
  (comment, lines 503-510). The losing tasks are explicitly observed (lines 527-531, helper at line
  595) so their timeouts do not surface as unobserved-task failures in an unrelated test.
- **The verdict is a pure function, not inline branching.** The three observed booleans go through
  `AuthOutcomeRules.Classify` (line 533, defined at
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AuthOutcomeRules.cs:38`), which
  returns one of three outcomes (`AuthOutcome`, `AuthOutcomeRules.cs:4`): `Succeeded`, `ErrorShown`,
  `Silent`. Navigation away or a visible logout control wins outright, so an error alert flashed on
  the way out is not a failure (`AuthOutcomeRules.cs:30-34`). Pulling the classification out of the
  browser code is what makes the four-way decision unit-testable without Playwright
  (`AuthOutcomeRules.cs:16-27`).
- **`Silent` is the case the design exists for, and it now fails.** Both non-success outcomes get the
  grace window once (`AuthSucceededWithinGraceAsync`, line 605, called at line 545), because a slow
  Server-mode success can still be finishing when all three waits time out. After that, `ErrorShown`
  throws with the alert text (lines 550-554) and `Silent` throws naming the elapsed budget and the
  current URL (lines 560-564). A submit that produces neither a navigation nor a rendered error (a
  500 that renders nothing, a dropped request, a JS exception mid-submit) used to let the wait return
  normally, and the caller's follow-up interactivity wait was already satisfied by the
  still-rendered auth page, so login and registration reported success on a sign-in that never
  happened and the real failure surfaced much later as an unrelated assertion (lines 556-559).
- `LoginAsAdminAsync()` (line 106) / `LoginAsUserAsync()` (line 109) delegate to `LoginAsync` with
  credentials from `E2ETestConfiguration`.
- `RegisterNewUserAsync(firstName?, lastName?)` (line 373), synthesizes a unique email, fills the
  registration form, submits, and settles through the same three-signal wait (line 433).
- `WaitForInteractiveOrReloadAsync()` (line 490), waits for interactivity after a post-auth
  `forceLoad` and, if that fails, **reloads once** and waits again rather than re-waiting on the
  same stalled boot. It catches `TimeoutException` as well as `PlaywrightException`, because
  Playwright's timeout derives from `System.TimeoutException` and the narrower catch skipped the
  retry entirely.
- `NavigateAndWaitAsync(path)` (line 625) and `FillFieldAsync(ILocator, string)` (line 633), which
  delegates to `PageExtensions.FillAndVerifyAsync`, the shared Blazor re-hydration guard (see below).
- `UniqueId()` (line 636), eight-char GUID fragment for unique test data.
- `ScanGridAsync()` (line 649) and `ScanAsync()` (line 659), the two accessibility entry points.
  `ScanAsync` waits for any loading bar to clear then asserts the strict `AxeOptions.Wcag21Aa`
  (line 662); `ScanGridAsync` additionally waits for a seeded data row (line 651) then asserts with
  the one recorded exception, `AxeOptions.Wcag21AaExceptMudPagerCombobox` (line 654). **Which helper
  a page uses is the declaration of which rule set applies to it.**

#### `AxeOptions`, the named WCAG 2.1 AA contract (ADR-063)
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AxeOptions.cs:9`

"Run axe" is not a contract: axe ships advisory best-practice rules alongside the WCAG rule sets, so
two repos running the same tool with different options measure different things. `AxeOptions` makes
the target a shipped, versioned symbol
([ADR-063](https://ivanball.github.io/docs/adr/063-accessibility-conformance-gate.html)).

- `Wcag21Aa` (line 17) pins every scan to a `RunOnly` tag list of exactly `wcag2a`, `wcag2aa`,
  `wcag21a`, `wcag21aa` (line 22): levels A and AA across WCAG 2.0 and 2.1. axe's best-practice
  rules are deliberately out of scope (lines 12-15), which is what makes the gate blockable: every
  failure is a real conformance violation, never an advisory finding.
- `Wcag21AaExceptMudPagerCombobox` (line 35) carries the same four tags (line 40) and disables a
  single rule, `aria-input-field-name` (line 44). It is the **only** recorded exception, and it
  exists for pages whose sole combobox is MudBlazor's own `MudTablePager` "rows per page" select:
  MudBlazor 9.6.0 mirrored combobox semantics onto the MudSelect presenter but gives the pager's
  select no accessible name, and `MudTablePager` exposes no `Label`/`aria-label` parameter, so it is
  not fixable from app markup (lines 26-33). Every other WCAG 2.1 AA rule still runs on those pages.
  The trade-off is real: the rule is disabled for the whole page scan, not just the pager node, so
  the "use only where the sole combobox is a pager" convention is enforced by review, not by the
  compiler (line 33).

Writing the exception as a second named constant rather than a suppression flag forces the caller to
say which contract it is scanning under, and keeps the justification attached to the thing excepted.

#### `PageExtensions`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/PageExtensions.cs:20`

C# preview `extension(IPage page)` (line 77) and `extension(ILocator locator)` (line 425) blocks that
isolate Blazor InteractiveAuto rendering quirks:

- `WaitForBlazorAsync(timeout)` (line 100), polls `window.Blazor?._internal` until truthy
  (the runtime is ready), then lets the render pipeline flush. Without this, event handlers are not
  attached and clicks/fills are silently ignored.
- `GotoAndWaitForBlazorAsync(path)` (line 118), combines `GotoAsync` + `WaitForLoadStateAsync(Load)`
  (not `NetworkIdle`, Blazor's SignalR WebSocket keeps a persistent connection open, so
  `NetworkIdle` is never reached) + `WaitForBlazorAsync` (line 124).
- `BlazorNavigateAsync(path)` (line 135), uses `Blazor.navigateTo` for client-side SPA
  navigation (avoids a full page reload), then polls `window.location.pathname` (line 159) rather
  than calling `WaitForURLAsync`, whose default `WaitUntil=Load` hangs on a same-document navigation
  and leaves the page perpetually "navigating", blocking later actions (lines 156-158).
- `GotoProtectedAsync(path)` (line 184), the auth-protected variant: SSR cannot read JWTs from
  localStorage, so a full page load to an `[Authorize]` page redirects to `/login`. This ensures the
  runtime is available (loading a public page first if needed, line 201) and re-routes via `"/"`
  (line 210) so the target path always triggers a fresh component lifecycle.
- `WaitForPageAndBlazorAsync()` (line 221), waits for `Load` state + render flush; use
  after link/button clicks that trigger full-page navigation.
- Three grid helpers close the gap between "the request finished" and "the DOM settled" on the
  MudBlazor data grids every list page uses: `SearchAndWaitForRowAsync` (line 256),
  `ConfirmDeleteAsync` (line 289) and `WaitForGridToSettleAsync` (line 316). A server-side grid
  re-renders after its own fetch, so asserting immediately after a click reads the pre-fetch rows.
- `FillAndVerifyAsync(value, timeout)` (line 437), fills a form field then asserts
  `ToHaveValueAsync` with Playwright's built-in retry. If the pre-render value was wiped by
  re-hydration (a common Blazor InteractiveAuto timing bug), it falls back to `PressSequentiallyAsync`
  and re-asserts. This is the single shared fill helper for the whole E2E layer.
- `ClickAndVerifyAsync(expected, timeout)` (line 471), the submit-side counterpart: a click that
  lands before the runtime wires `@onclick` is silently ignored, so this clicks, waits a slice of the
  timeout for the visible effect, and re-asserts interactivity before retrying (line 494). A
  genuinely applied click surfaces its effect within one slice, so there is no double submit.
- `ClickAndWaitForUrlAsync(page, urlPattern)` (line 514), the navigation-side counterpart, for
  in-cell grid links (clicking the row itself lands on cell padding between the inline anchors and
  does nothing).
- `AssertNoAccessibilityViolationsAsync(options?)` (line 381), runs `page.RunAxe()` from
  `Deque.AxeCore.Playwright`, collects violations, and throws `AccessibilityViolationException`
  (line 420) if any are found. The message carries each rule's impact, id, help text, node count and
  the offending markup compacted to one line per node (lines 410-418), so a red gate points at the
  element rather than at a dashboard. [Rubric §21, Accessibility]: §21 assesses whether the app meets
  WCAG 2.1 AA; this extension method is the single enforcement point.

The file also carries two documented analyzer suppressions worth knowing about before you edit it
(lines 16-20): CA1708 fires falsely when one static class holds multiple `extension(T)` blocks, and
IDE0051 in SDK 10.0.201+ does not track references that cross an extension-block boundary, so
private members consumed only from inside a block read as unused.

#### `AccessibilityViolationException`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/AccessibilityViolationException.cs:7`

A typed exception thrown by `AssertNoAccessibilityViolationsAsync`. Giving axe-core violations
their own exception type means test runners display the violation summary in the failure message
without requiring the test author to parse raw JSON.

#### `WebVitalsCollector`
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Infrastructure/WebVitalsCollector.cs`

Collects Core Web Vitals from a live page so a budget can be asserted in the browser tier;
MMCA.Common's `WebVitalsE2ETests` is its worked consumer.

#### Page objects
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/PageObjects/`

Five pre-built page-object models for the Identity pages every downstream app shares: `LoginPage`,
`RegisterPage`, `ProfilePage`, `ForgotPasswordPage` and `ResetPasswordPage`. The form-bearing ones
encapsulate locators and the fill/submit sequence and use `FillAndVerifyAsync` internally;
`ProfilePage` exposes profile-field locators and the "Change Password" / "Delete Account" button
locators. Downstream projects extend by composition or inheritance.

#### Workflow base classes
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.E2E/Workflows/`

Eight abstract test bases: six for the standard Identity workflows (`UserLoginTestsBase`,
`UserRegistrationTestsBase`, `ProfileManagementTestsBase`, `LogoutTestsBase`,
`AuthorizationTestsBase` and `PasswordResetTestsBase`, all under `Workflows/Identity/`), one for user
preferences (`Workflows/Preferences/UserPreferencesTestsBase.cs`) and one for pseudo-localization
(`Workflows/Globalization/PseudoLocalizationTestsBase.cs`). Each extends `E2ETestBase`, provides
concrete `[Fact]` methods that apply to any app using `MMCA.Common`'s Identity UI, and the login,
register, profile and password-reset bases call
`AssertNoAccessibilityViolationsAsync(AxeOptions.Wcag21Aa)` once the page is interactive
(`UserLoginTestsBase.cs:82`, `UserRegistrationTestsBase.cs:106`, `ProfileManagementTestsBase.cs:203`,
`PasswordResetTestsBase.cs:88,99`).
[Rubric §21, Accessibility]: axe-core is called **in the base**, not in the consumer, so an app that
adopts the Identity workflow tests cannot accidentally adopt them without the a11y scan. Opting out
is visible, because it means not subclassing the base: MMCA.ADC subclasses login, register, logout,
authorization and password reset but derives its `ProfileManagementTests` from `E2ETestBase` directly
(`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/Identity/ProfileManagementTests.cs:8`), because its
profile page supports only password change and account deletion, and MMCA.Helpdesk has no E2E project
at all.

### MMCA.Common.Testing.UI

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/`, 34 types, shipped as `MMCA.Common.Testing.UI`.
This is the bUnit half of the two-tier UI strategy, consumed by every `*.UI.Tests` project across the
repos.

- `BunitComponentTestBase` (`Infrastructure/BunitComponentTestBase.cs:38`) extends bUnit v2's
  `BunitContext` and, in its constructor (line 45), registers MudBlazor services (line 47), the
  vendor-neutral toast/confirm facades every migrated page injects (line 54), puts JSInterop in
  `Loose` mode (line 56, so MudBlazor components that probe JS during render do not throw), adds
  `AddAuthorizationCore` with the real `DefaultAuthorizationService` registered explicitly, because bUnit pre-registers a placeholder that throws (lines
  57-63), registers a **mutable** `AuthenticationStateProvider` (line 64), adds logging plus
  localization (lines 69-70, so components that inject `IStringLocalizer<T>` render without per-test
  setup), and `TryAdd`s `TimeProvider.System` (line 76) so a test that drives time deterministically
  can register a fake instead.
- The provider is mutable (`MutableAuthenticationStateProvider`, line 189) because it must serve both
  cascading-`AuthenticationState` consumers and pages that call `GetAuthenticationStateAsync()` on the
  injected service (class remarks, lines 26-28). `RenderAs<TComponent>(principal, parameters)`
  (line 157) sets the principal and renders with a matching cascading value;
  `RenderUnderTest<TComponent>` (line 151) is the anonymous shortcut; `SetUser` (line 148) changes the
  principal mid-test.
- `RenderMudProviders()` (line 175) renders MudBlazor's popover, dialog and snackbar providers into the
  test's render root so a component that opens a `MudMessageBox` or raises a snackbar has somewhere to
  render, returning the handles as a `MudProviderHandles` record (line 184).
  `ConfigureDataGridListPageHost` (line 111) is the shared arrange step for the grid-backed list pages.
- The remaining types are supporting doubles: `TestPrincipal`, `MarkupSnapshot`,
  `BunitInteractionExtensions`, `ErrorSummaryExtensions`, `HttpTestDoubles`,
  `CapturingHttpMessageHandler`, `StubTokenStorageService`, and `UiHttpServiceHarness`.
- The class remarks (lines 30-35) record the version pin worth knowing: it is written against bUnit v2
  (the line compatible with xUnit v3 and Microsoft Testing Platform), and if a restore ever resolves
  v1.x, this file is the only place that changes.

---

### MMCA.Common.Testing.Aspire

`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/`, 16 types, shipped as
`MMCA.Common.Testing.Aspire` (`MMCA.Common.Testing.Aspire.csproj:3`). Its package description states
the job exactly: a collection fixture that boots a real Aspire AppHost, waits for per-resource health,
and typed assertions for the framework wiring contracts, health, liveness, JWKS, h2c and data sources
(`MMCA.Common.Testing.Aspire.csproj:4`). Three folders:

- **`Fixtures/`**: `AppHostFixtureBase` (`Fixtures/AppHostFixtureBase.cs:42`) and its generic form
  `AppHostFixtureBase<TAppHost>` (`Fixtures/AppHostFixtureBase.Generic.cs:20`), the per-class
  `AppHostTestBase<TFixture>` (`Fixtures/AppHostTestBase.cs:29`), and `AppHostReadinessBudget`
  (`Fixtures/AppHostReadinessBudget.cs:16`), which makes the wait allowance a passed value rather
  than a timeout hard-coded inside the fixture.
- **`Preconditions/`**: `AppHostEnvironmentGate` (`Preconditions/AppHostEnvironmentGate.cs:9`) and
  `AppHostEnvironmentRequirement` (`Preconditions/AppHostEnvironmentRequirement.cs:10`),
  `DockerAvailability` (`Preconditions/DockerAvailability.cs:13`), `DeveloperCertificateAvailability`
  (`Preconditions/DeveloperCertificateAvailability.cs:22`) and `EphemeralRsaKeyPair`
  (`Preconditions/EphemeralRsaKeyPair.cs:20`). This folder is why the tier can be optional without
  being a silent no-op: the things a real-stack boot needs (a container runtime, a trusted
  development certificate, a signing keypair) are first-class checkable types rather than a note in
  a README.
- **`Probes/`**: `AppHostProbePaths` (`Probes/AppHostProbePaths.cs:15`) and `H2cProbe`
  (`Probes/H2cProbe.cs:25`), the endpoint contract a framework host is expected to satisfy and the
  cleartext HTTP/2 check an ordinary `HttpClient` cannot perform.

MMCA.Common consumes the package from both sides: `MMCA.Common.Testing.Aspire.Tests` (15 types,
in-solution) unit-tests the preconditions and probes, and the out-of-solution
`MMCA.Common.Testing.Aspire.AppHostTests` (6 types) boots a sample AppHost through the fixtures in its
own CI job (`MMCA.Common/.github/workflows/ci.yml:1494`, section 7).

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
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/ArchitectureTypes.cs:50`), and a rule
reads as `ArchitectureTypes.InAssembly(assembly).ShouldNot().HaveDependencyOnAny(namespacePrefix)`.
The condition returns an `ArchitectureRuleResult` directly, with an `IsSuccessful` flag and the
`FailingTypeNames` (nested types spelled `Outer+Inner`; `ArchitectureRuleResult.cs:4`). Dependency
names match whole dot-separated segments, so an entry ending in a dot matches nothing
(`ArchitectureTypes.cs:27-31`), and a type's dependencies include the types its method bodies name,
lambdas and async state machines included (`:31-34`).
The shared `ArchitectureAssert.NoViolations(result, reason)` method converts a failure
into an xUnit assertion failure whose message includes the reason string and the offending type
names, so a developer adding a forbidden reference sees exactly which type broke the rule and why.

**The rule bodies live once, in a shipped package.** `MMCA.Common.Testing.Architecture` holds the
reusable rule library, now **35 `ArchitectureRules.*` partial classes** filed by area under
`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/`: `Api/` (`Controllers`),
`Contracts/` (`Contracts`, `ErrorCatalog`, `Events`, `IntegrationEventPurity`, `Protos`, `Upcasters`),
`Cqrs/` (`CancellationTokens`, `CommandValidators`, `DomainEventHandlerSaves`, `Handlers`,
`HandlerResults`, `Idempotency`, `Slices`), `Domain/` (`CascadeSoftDelete`, `DeleteBehavior`,
`DomainThrows`, `Entities`, `Immutability`, `SoftDelete`, `Specifications`, `StronglyTypedIds`),
`Governance/` (`FeatureFlags`, `FolderWidth`, `Governance`, `Naming`), `Layering/` (`Ai`, `Cycles`,
`Layers`, `Modules`, `Purity`, `Transport`) and `Ui/` (`Localization`, `LocalizedText`, `Markup`),
plus a `CallGraphIndex` for the rules that must follow a call chain rather than a type reference, and
**53 abstract `*TestsBase` classes** in `Bases/`, all parameterized by an `IArchitectureMap`. The
package declares **136 test methods across those 53 bases**, and MMCA.Common's own build executes
**267** of them: the methods of the bases its arch-tests subclass, plus its Common-only direct tests
(`MMCA.Common/FACTS.md:48,51`, which is generated from source and CI-gated, so it is the number to
quote rather than a hand count).

Each repo's `*.Architecture.Tests` project consumes the package and supplies its own map:
`CommonArchitectureMap` (MMCA.Common, every layer is a framework layer, one anchor type per package),
`AdcArchitectureMap` (adds the per-module Identity/Conference/Engagement/Notification layers),
`StoreArchitectureMap` and `HelpdeskArchitectureMap`. A concrete test class is then a short sealed
subclass, e.g.:

```csharp
public sealed class LayerDependencyTests : LayerDependencyTestsBase
{
    protected override IArchitectureMap Map { get; } = new CommonArchitectureMap();
}
```

(`MMCA.Common.Architecture.Tests/Layering/LayerDependencyTests.cs:18-21`). The map's anchor types
(`CommonArchitectureMap.cs:21-27`, e.g. `typeof(Common.Domain.Entities.BaseEntity<>).Assembly` at
line 22) mean the assembly path is always the one actually compiled into the test run, not a
hard-coded path. Because all four repos drive the same rule bodies, the architecture rules stay
identical across them and a fix to a rule propagates with the next package bump rather than needing a
hand-copy. `MMCA.Common.UI.Maui` is deliberately absent from the Common map
(`CommonArchitectureMap.cs:9-13`): its four MAUI TFM assemblies cannot load in the ubuntu-run
`net10.0` test process, so its layer boundary is enforced at compile time by
`EnforceUIMauiLayerBoundary` in `Source/Build/MMCA.Common.LayerEnforcement.targets` and the windows
`build-maui` job instead.

The walkthroughs below describe **what each rule enforces** (and the count of facts it produces);
the rule *implementations* live in the shared package's `ArchitectureRules.*` + `*TestsBase` files,
not in the per-repo test class.

### MMCA.Common.Architecture.Tests, 663 types

Located at `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/`, filed into the same
per-area folders as the rule library (`Api/`, `Contracts/`, `Cqrs/`, `Domain/`, `Governance/`,
`Layering/`, `Ui/`) plus the `*Fixtures/` trees the adversarial suites drive. Beside the test
classes sit `CommonArchitectureMap`, `GlobalUsings.cs` and the fixture files; most of the 663
inventoried types are those fakes, drifted probes and fixtures, which is why the type count runs so
far ahead of the number of test classes. The project falls into two halves:

**Thin subclasses of a shared mapped base** (about half the files): `LayerDependencyTests`,
`DomainPurityTests`, `MicroserviceExtractionTests`, `PiiConventionTests`, `AggregateConventionTests`,
`DependencyVersionTests`, `EventVersioningConventionTests`, `SliceCohesionTests`,
`HandlerResultConventionTests`, `RawQueryableConventionTests`, `UIArchitectureConventionTests`,
`StateManagementConventionTests`, `LocalizationResourceTests`, `LocalizedTextConventionTests`,
`AnonymousEndpointTests`, `CancellationTokenConventionTests`, `CascadeSoftDeleteConventionTests`,
`ConcurrencyConventionTests`, `ContractImplementationTests`, `IdempotencyConventionTests`,
`NamespaceCycleTests`, `ServiceContractPurityTests`, `SoftDeleteEnforcementTests`, `CqrsContractTests`, `ValidationErrorCodeTests`,
`AuditedSecretConventionTests`, plus the two
conformance subclasses over fake modules (`FakeLeafModuleConformanceTests` and
`FakeDependentModuleConformanceTests`, `ModuleConformanceTestsBaseTests.cs:51,60`).

**Common-only direct tests that guard the rules themselves.** This is the half that has grown most,
and it is the interesting one: a `*FitnessTests` file exists wherever a mapped rule would otherwise
pass vacuously in a framework that ships no business module, or where the rule's own logic needed
adversarial coverage. The family is `PiiErasureContractFitnessTests`, `SpecificationFitnessTests`,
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
  `PiiRedactor` and `IAnonymizable` end to end, because the mapped `PiiConventionTests` scan is
  structurally vacuous in a framework that ships no data-subject entity.
- `SpecificationFitnessTests` tests the rule itself: it asserts
  `SpecificationsDoNotNavigateToOtherEntities` flags a navigating specification and does **not** flag
  a scalar one.
- `ObservabilityConventionTestsBaseTests` subclasses `ObservabilityConventionTestsBase` from a
  *different assembly* than the base (line 14), because the base must read the embedded IaC resources
  of the subclass's assembly. Resolving against the base's own assembly would be a silent break that
  the framework's own CI would never catch.
- `ModuleConformanceTestsBaseTests` (`ModuleConformanceTestsBaseTests.cs:86`) is adversarial coverage
  for `ModuleConformanceTestsBase<TModule>`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/ModuleConformanceTestsBase.cs:21`),
  the base the consumer repos' near-identical `{X}ModuleTests` files collapse into. Its four facts
  (lines 39, 45, 58, 64) assert name, dependencies, `RequiresDependencies` and disabled-stub
  registration; the drift tests assert each check actually **fails** on the drift it claims to catch,
  driven by a `private` drifted subclass (line 131) so xUnit does not collect its deliberately failing
  inherited facts as tests of their own. Another runs the base against a leaf module that overrides
  neither member, proving the base reaches `IModule`'s **default interface implementations** rather
  than members on the concrete type, which is the one thing that would break silently across the
  package boundary.

The newest members follow the same two patterns. `CqrsContractTests`, `ValidationErrorCodeTests`
and `AuditedSecretConventionTests` are mapped subclasses
(`MMCA.Common.Architecture.Tests/Governance/Contracts/CqrsContractTests.cs:11`,
`Governance/Contracts/ValidationErrorCodeTests.cs:10`,
`Governance/Privacy/AuditedSecretConventionTests.cs:14`), and the first two ship with a self-test,
because a framework with no business module would let them pass vacuously.
`CqrsContractFitnessTests` (`Governance/Contracts/CqrsContractFitnessTests.cs:13`) points a
subclass at this assembly, whose `CqrsContractFixtures` compile a synthetic internal command handled
with the wrong result type, and asserts that the rule fails and names both types while leaving the
agreeing command alone (lines 8-11); `ValidationErrorCodeFitnessTests`
(`Governance/Contracts/ValidationErrorCodeFitnessTests.cs:14`) does the same for the validation
wire-code rule. `PublicCachedReadScopeTestsBaseTests` (`Api/PublicCachedReadScopeTestsBaseTests.cs:20`)
is adversarial coverage for `PublicCachedReadScopeTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Api/PublicCachedReadScopeTestsBase.cs:3-10`):
fixture controllers that inherit `[PublicCachedReads]` and scope their reads through either hook must
fail, and one that scopes reads without the attribute must pass (lines 76-98), driven by private
drifted, reviewed, stale and empty-scan subclasses (lines 108-140). `EventEntityPayloadRuleTests`
and `InternalCommandEntityPayloadRuleTests` (`Contracts/EventEntityPayloadRuleTests.cs:15`,
`Contracts/InternalCommandEntityPayloadRuleTests.cs:16`) do the same for
`IntegrationEventPayloadsHoldNoEntities` and `InternalCommandPayloadsHoldNoEntities` over a
module-less `FixtureProbeMap` that scans every fixture in the test assembly.

`FrameworkMeterExportTests` (`Governance/Telemetry/FrameworkMeterExportTests.cs:15`) is a direct
Common-only gate: every meter a referenced `MMCA.Common.*` package publishes, found at run time as a
static `Meter` field or a `MeterName` constant, must appear in `FrameworkMeterNames`, because a
meter that `AddServiceDefaults` does not subscribe records into nothing and nothing else notices
(lines 7-13).

[Rubric §13, Observability]: §13 assesses whether the system emits the telemetry needed to operate
it; this gate turns an unexported framework meter from a silent gap on a dashboard into a red build.

`LogTemplateReservedNameTests` (`Governance/Telemetry/LogTemplateReservedNameTests.cs:13`) guards the
same axis one level down, in the log store. `Microsoft.Extensions.Logging` stamps every entry with its
own `EventId`, so a `[LoggerMessage]` template that names `{EventId}` has its value overwritten and the
domain id never reaches the logs
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs:7-14`).
One fact runs the rule over the framework's own assemblies. The other points it at a fixture class and
asserts that a plain, a lower-case and a destructured `EventId` are all flagged while
`{ConferenceEventId}` and `{EventType}` are not (lines 16-36). Every consumer inherits the same rule as a
fact of `NamingConventionTestsBase` (`Bases/Governance/NamingConventionTestsBase.cs:43-44`).

#### `LayerDependencyTests`
`MMCA.Common.Architecture.Tests/Layering/LayerDependencyTests.cs:18`

18 `[Fact]` methods from `LayerDependencyTestsBase`
(`MMCA.Common.Testing.Architecture/Bases/Layering/LayerDependencyTestsBase.cs:52-106`): two anti-vacuity guards
plus one per forbidden directed edge in the layer graph.

- `LayerMap_DeclaresEveryExpectedLayer` and `LayerMap_ModulesDeclareEveryExpectedLayer` (2 facts,
  lines 53 and 56). These assert the map actually declares the required layers (`RequiredLayers`,
  line 16; `RequiredModuleLayers`, line 27) and that every declared module registers them too, so a
  map that quietly stopped covering an assembly cannot leave the rules below passing on nothing. A
  module with a deliberately different shape declares that in
  `ModuleRequiredLayerOverrides` (line 49) rather than by being skipped.
- `Domain_ShouldNotDependOn_Application/Infrastructure/Api` (3 facts, lines 60-66)
- `Application_ShouldNotDependOn_Infrastructure/Api` (2 facts, lines 69-72)
- `Infrastructure_ShouldNotDependOn_Api` (1 fact, line 75)
- `Shared_ShouldNotDependOn_Domain/Application/Infrastructure/Api` (4 facts, lines 78-87)
- `Ui_ShouldNotDependOn_Domain/Application/Infrastructure` (3 facts, lines 90-96)
- `Grpc_ShouldNotDependOn_Domain/Application/Infrastructure` (3 facts, lines 98-106; an optional layer, so a map with no Grpc assembly satisfies them vacuously)

The `Ui` and `Grpc` facts confirm the two deliberate exceptions to the standard stack (`UI` and `Grpc` depend
only on `Shared`) are honored in the other direction: `UI` and `Grpc` must not depend on Application,
Infrastructure, or Domain.

#### `DomainPurityTests`
`MMCA.Common.Architecture.Tests/Layering/DomainPurityTests.cs:9`

4 facts (`Bases/Layering/DomainPurityTestsBase.cs:15,18,21,24`). Two assert Domain and Shared contain no
reference to the forbidden framework list, which lives once in `ArchitectureRules.Purity`
(`ArchitectureRules.Purity.cs:9-22`): `Microsoft.AspNetCore`, `Microsoft.EntityFrameworkCore`,
`Serilog`, `AutoMapper`, `Newtonsoft.Json`, `FluentValidation`, `Scrutor`, `MudBlazor`, `Polly`,
`Stripe`, `StackExchange.Redis`. The other two assert Application depends on neither
`Microsoft.EntityFrameworkCore` nor `Microsoft.AspNetCore`. A repo extends the list rather than
replacing it: `ExtraForbiddenDomainDependencies` (base line 12) is how ADC adds `RabbitMQ`
(`MMCA.ADC.Architecture.Tests/Layering/DomainPurityTests.cs:3`).
[Rubric §3, Clean Architecture]: this is the runtime enforcement that the domain is genuinely
framework-independent, not just convention.

#### `MicroserviceExtractionTests`
`MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs:12`

One fact, `CoreLayers_ShouldNotDependOn_Transport`
(`Bases/Layering/MicroserviceExtractionTestsBase.cs:13-14`), enforcing the transport-isolation invariant for
microservice extraction ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)/[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)):
the broker clients the framework's own transports run on (`RabbitMQ.Client`,
`Azure.Messaging.ServiceBus`, `Amazon.SQS`, `Amazon.SimpleNotificationService`), `MassTransit`
(banned outright by [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)),
`Grpc` and `Google.Protobuf` (`Rules/Layering/ArchitectureRules.Transport.cs:14-23`) must never leak
into Domain, Application or Shared, so a module behaves identically in-process or extracted and the
split stays reversible. Core layers publish through `IEventBus` and their own interfaces instead (the
failure message at lines 37-39).

The Common-only sanity checks the shared library does not generalize live in **`FrameworkSanityTests`**
(`MMCA.Common.Architecture.Tests/Governance/FrameworkSanityTests.cs:13`), not in `MicroserviceExtractionTests`.
Three facts (lines 19-31; the `Grpc` layer rules live in `LayerDependencyTestsBase`):
`IMessageBus` lives in `Application` (line 20); `IJwksProvider` lives in
`Infrastructure` (line 25); and `ILiveChannelPublisher` lives in `Application` (line 30), so
application code stays transport-free. These pin the abstractions and the transport package to their
correct layer so a future refactor cannot quietly move them. They are Common-only because MMCA.Common
is the one repo that owns the `MMCA.Common.Grpc` transport package and defines those abstractions
(`FrameworkSanityTests.cs:9-11`).

#### `PiiConventionTests`
`MMCA.Common.Architecture.Tests/Governance/PiiConventionTests.cs:26`

5 facts, the first being `EntitiesWithPiiProperties_ShouldImplement_IAnonymizable`
(`Bases/Governance/PiiConventionTestsBase.cs:84-85`): any domain entity bearing a `[Pii]`-decorated property must
implement `IAnonymizable` ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)),
so it has an erasure path. The scan passes vacuously in the framework (MMCA.Common's Domain ships no
data-subject type) and fails the build the moment one is added without an erasure path. That vacuity
is exactly why `PiiErasureContractFitnessTests` exists beside it.
[Rubric §30, Compliance, Privacy & Data Governance]: §30 assesses whether GDPR/CCPA erasure
obligations are structurally enforced; the pair is the structural gate plus its non-vacuous proof.

#### `AggregateConventionTests`
`MMCA.Common.Architecture.Tests/Domain/AggregateConventionTests.cs:9`

4 facts checking DDD factory conventions (`Bases/Domain/AggregateConventionTestsBase.cs:17,20,23,26`). This
is the minimal aggregate base, for repos with no business modules; module-bearing repos use the
fuller `EntityConventionTestsBase` instead.

- `Domain_ShouldExpose_AggregateRoots` (line 17), asserts the filter finds at least one aggregate
  root, guarding against the whole class becoming vacuous.
- `AggregateRoots_ShouldHave_ResultReturningCreateFactory` (line 20), every aggregate root is built
  via a static `Create(...)` returning `Result<T>`.
- `AggregateRoots_ShouldHave_NoPublicConstructors` (line 23), the factory is the only way in.
- `DomainFactories_ShouldReturn_Result` (line 26), the same Result-returning convention holds for
  every domain and value-object `Create`.

[Rubric §4, Domain-Driven Design]: §4 assesses whether the domain model is authentic DDD; factory
method plus `Result<T>` return plus no public constructor is the DDD "a factory prevents invalid
entity construction" pattern, here enforced automatically rather than by review.

#### `DependencyVersionTests`
`MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs:10`

A subclass of `DependencyVersionTestsBase`, which holds one fact,
`MassTransit_MustNotBeReferenced` (`Bases/Governance/DependencyVersionTestsBase.cs:12-19`): it calls
`ArchitectureRules.NoPackageVersionWithPrefix("MassTransit", ...)`, which finds the repo's
`Directory.Packages.props` by walking up from the test output folder and fails on any
`PackageVersion` whose id starts with the prefix, matched case-insensitively
(`Rules/Governance/ArchitectureRules.Governance.cs:61-98`). The ban is the
[ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html) policy as an
executable rule: the broker transports are framework code over the vendor SDKs behind `IMessageBus`,
and v9 of the library needs a commercial license (the reason string, lines 16-18).

The Common subclass adds its own adversarial facts so the rule is known to bite and not to pass
vacuously (class doc, lines 5-9): a `[Theory]` pins `MassTransit`, `MassTransit.RabbitMQ` and a
lower-cased `masstransit.azure.servicebus.core` into throwaway props files and expects a failure
naming each (lines 12-29), and a clean file passes (lines 31-45). The older version-ceiling
rule `ArchitectureRules.PinnedPackageMajorBelow` was removed in v1.328.0 (it had no caller left
after the MassTransit exit), so a banned package family uses `NoPackageVersionWithPrefix`.

Every consumer subclasses the base as-is, which the base documents as intended because the ban holds
for every repo (base doc, line 8): MMCA.ADC
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs:10`),
MMCA.Store (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs:10`)
and MMCA.Helpdesk
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs`). [Rubric §32, Dependency &
Supply-Chain]: §32 assesses whether dependency versions are tracked, pinned, and protected against
accidental bumps; this is the build-time gate for the most dangerous version upgrades in the codebase.
(See the primer `00-primer.md#nuget-lock-files--pinned-audited-sources` for context.)

### MMCA.ADC.Architecture.Tests, 101 types

Located at `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/`: 101 inventoried types, the fitness-function classes
plus `AdcArchitectureMap` and the `ServiceModels` fixture (`Domain/DeleteBehaviorConventionTests.cs:70`). Like the Common project, most are thin subclasses of the shared
`*TestsBase` classes from `MMCA.Common.Testing.Architecture`, referenced as a NuGet package
(`MMCA.ADC.Architecture.Tests.csproj:59`; the project also references `MMCA.Common.Testing` at line
61 for `DecoratorPipelineOrderTestsBase` and `MiddlewarePipelineOrderTestsBase`). Each supplies
`AdcArchitectureMap` (`AdcArchitectureMap.cs:14`), which declares the five MMCA.Common framework
layers (lines 21-25) and then the module layers: six each for Identity (28-33), Conference (36-41)
and Engagement (44-49), and **three** for Notification (52-54), which owns no aggregate and no
persistence and therefore ships no Domain, Infrastructure or UI assembly (type comment, lines 8-11).
`LayerDependencyTests` records that shape in its per-module required-layer override rather than
skipping the module, which keeps full enforcement on the other three. The rule bodies are shared;
only the map and the per-repo overrides differ.

The csproj also embeds seven files as resources (`MMCA.ADC.Architecture.Tests.csproj:15-45`), because
three of the gates read artifacts rather than assemblies: the shared `ADCHome.razor.css` for the
brand-token guard (lines 16-21), `infra/main.bicep` plus `infra/OPERATIONS.md` for the SLO
alert-to-runbook pairing guard (lines 22-30), and the four services' `appsettings.json` for the broker backpressure guard (lines 31-45).

#### `LayerDependencyTests` (ADC)
`MMCA.ADC.Architecture.Tests/Layering/LayerDependencyTests.cs:3`

The same 18 facts as the Common subclass, but the map iterates every framework layer **and** every
declared module layer, so each rule runs once per assembly. The two anti-vacuity guards matter more
here: `LayerMap_ModulesDeclareEveryExpectedLayer` fails if a module stops declaring one of the layers
its override says it has, which is what stops a new module silently escaping the dependency rules.

#### `ModuleIsolationTests`
`MMCA.ADC.Architecture.Tests/Layering/ModuleIsolationTests.cs:3`

The cross-module boundary rules, the modular monolith's core governance: a module's Domain must not
depend on any other module's Domain, its Application not on another's Application, Infrastructure
not on another's Infrastructure, API not on another's API, and neither Domain nor Application may
reach into another module's Infrastructure. Cross-module communication is allowed only through
`*.Shared` (contract) layers and DI-injected interfaces. The "all other modules' namespaces at this
layer" list is generated dynamically by `ModuleIsolationTestsBase` / `ArchitectureRules.Modules` from
the modules declared in `AdcArchitectureMap`, so adding a module extends the rule with no edit here.

#### `MicroserviceExtractionTests` (ADC)
`MMCA.ADC.Architecture.Tests/Layering/MicroserviceExtractionTests.cs:3`

The same single transport-isolation fact, applied across all ADC module layers. For Domain,
Application and Shared of every module, plus the Common Domain/Application layers, none of the
broker clients (`RabbitMQ.Client`, `Azure.Messaging.ServiceBus`, `Amazon.SQS`,
`Amazon.SimpleNotificationService`), the banned `MassTransit`, `Grpc` or `Google.Protobuf` may
appear (`Rules/Layering/ArchitectureRules.Transport.cs:14-23`). Transport belongs only in
Infrastructure, the vendor adapters, the `*.Service` hosts, and `*.Contracts` projects (lines 9-11).
A matching detail worth knowing, recorded in the rule itself (lines 11-12): it matches by namespace *prefix*, so `'Grpc'`
catches `Grpc.Core` / `Grpc.Net.*` / `Grpc.AspNetCore` but NOT the project's own `MMCA.Common.Grpc`
(which starts with `MMCA`), so the rule does not accidentally flag the framework's own transport
package.

#### `PiiConventionTests` (ADC)
`MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs:22`

The same rule, but the ADC map makes it non-vacuous: the Identity `User` aggregate is PII-bearing, so
the `[Pii]` to `IAnonymizable` check actually has a subject. The Conference `Speaker` is deliberately
not marked, because speaker names and emails are public agenda content sourced from Sessionize, not
app-user PII subject to the privacy policy's erasure right.

#### The remaining ADC classes

The first group is bare subclasses, one line of map and nothing else. The second group carries a
per-repo override, which is where the interesting decisions live.

| Class | Focus |
|---|---|
| `DomainPurityTests` | Framework-independence of all module Domain layers; adds `RabbitMQ` to the forbidden list (line 9) |
| `HandlerConventionTests` | Command/query handlers implement the right interface |
| `ConcurrencyConventionTests` | Every `*UpdateRequest` implements `IConcurrencyAware` (the ADR-035 optimistic-concurrency round-trip) |
| `EntityConventionTests` | Entities inherit the correct base class and use `Create(...)` factories |
| `NamingConventionTests` | Handler/repo/service naming follows conventions, and no `[LoggerMessage]` template names the reserved `{EventId}` property |
| `EventConventionTests` | Integration events inherit `BaseIntegrationEvent`, declare a `SchemaVersion`, live in a `*.IntegrationEvents` namespace (ADR-010) |
| `ImmutabilityTests` | DTOs, events and value objects are immutable (records, no public setters) |
| `SharedLayerTests` | Shared projects contain only DTOs, enums, identifier aliases |
| `SliceCohesionTests` | Each `Application/{Aggregate}/UseCases/{Operation}/` slice keeps its command/query, handler and validator in one namespace (§5) |
| `AnonymousEndpointTests` | Every `[AllowAnonymous]` endpoint is a declared, reviewed exception rather than an accident (§11) |
| `CascadeSoftDeleteConventionTests` | Soft-deleting a parent cascades to the children the model says it owns |
| `ContractImplementationTests` / `ServiceContractPurityTests` | The gRPC service contracts and their implementations stay on the right side of the transport boundary |
| `DomainEventHandlerSaveTests` | A domain-event handler does not call `SaveChangesAsync` inside the dispatching transaction |
| `DomainThrowTests` | Domain code returns `Result` failures rather than throwing |
| `ErrorCatalogTests` | Error codes come from the shared catalog, not ad-hoc strings |
| `IdempotencyConventionTests` | Every POST action declares `[Idempotent]` or `[NonIdempotent("why")]` |
| `ProtoContractTests` | The `.proto` contracts keep their field numbering and reserved ranges |
| `SoftDeleteEnforcementTests` | Queries and deletes go through the soft-delete path, never a hard delete |
| `SortableColumnConventionTests` | Every grid column advertised as sortable maps to a real orderable property |
| `MicroserviceExtractionTests`, `LayerDependencyTests`, `ModuleIsolationTests`, `PiiConventionTests` | Covered above |
| `HandlerResultConventionTests` | Every handler's `TResult` is `Result` or `Result<T>`, turning the pipeline's runtime `ResultFailureFactory` constraint into a build-time gate |
| `FrameworkVersionConsistencyTests` | All `MMCA.Common.*` pins in `Directory.Packages.props` share one version: ADR-016 lockstep made executable, so a partial sweep reds at CI time |
| `SpecificationConventionTests` | No specification filters by navigating to another entity (which would not translate if that entity moved data source); kept on as a forward safeguard after the Cosmos/SQLite trial was reverted (ADR-018) |
| `StateManagementConventionTests` | The module UI assemblies carry no mutable static state (a static member is shared across every Blazor Server circuit) and stateful UI services stay scoped (§19) |
| `UIArchitectureConventionTests` | Every code-behind under `Source/` stays within the line cap and inline `@code` blocks stay small (§18) |
| `MiddlewarePipelineOrderTests` | The ADR-058 edge-pipeline order base, subclassed with an empty body because ADC's hosts call the zero-argument `UseCommonMiddlewarePipeline()` overload (line 10) |
| `CqrsContractTests` | Every command or query that declares its result type through a contract marker is handled by a handler of the same kind returning exactly that type; the internal-command dispatcher resolves the handler only at run time, so a mismatch would otherwise surface only when the command is drained (`Contracts/CqrsContractTests.cs:4-11`) |
| `ValidationErrorCodeTests` | No validation error code a client receives is a FluentValidation default (a validator class name); it fails on a hand-written code ending in `Validator` or on a read of `ValidationFailure.ErrorCode` that forwards the raw code (`Contracts/ValidationErrorCodeTests.cs:4-10`) |
| `AuditedSecretConventionTests` | On every audited entity, a public property ending in `Hash`, `Secret`, `Token`, `Salt` or `Password` carries `[Sensitive]` or `[Pii]`, so the audit trail records the redaction placeholder instead of the value (`Privacy/AuditedSecretConventionTests.cs:4-9`, §30) |

| Class with a per-repo override | The decision it encodes |
|---|---|
| `ControllerConventionTests` | Controllers inherit `ApiControllerBase` and declare `[ApiVersion]`, with an explicit exemption list (line 11): `OAuthController` drives the OAuth2 redirect/challenge flow and `ServiceInfoController` is an anonymous version-discovery diagnostic, so neither returns domain Results |
| `IntegrationEventContractTests` | Freezes the cross-service async wire contract as literal signatures (line 9). Reshaping one without versioning it reds the build |
| `ConstructorDependencyCountTests` | Single-responsibility ceiling of **9** (line 36). The doc comment (lines 10-17) is the whole point of the class: it was 8 while the comment claimed `AuthenticationService` had 8 dependencies when it had 7, so the gate carried a phantom slot of headroom and was tightened to the real mark on 2026-07-28; it then moved to 9 when refresh tokens became multi-device sessions and the framework's `AuthenticationServiceBase` took on the session store and its options. Both additions are framework-imposed collaborators of the same facade rather than a second responsibility, so the honest response was a raised ceiling and not an artificial bundle |
| `RawQueryableConventionTests` | Application code must not use the repository's raw `IQueryable` surfaces (EF-coupled handlers cannot move behind a gRPC boundary). `AllowedFiles` (line 16) is an adoption ratchet of repo-relative paths pinning existing deliberate uses so only NEW code is blocked, and an entry that no longer matches a raw use fails as stale; the base's `ApplicationSourceDirectories()` default (`Bases/Cqrs/RawQueryableConventionTestsBase.cs:57`) scans every declared module's Application project, so the thin Notification module is scanned under the same rule |
| `FormsConventionTests` | The Conference create forms keep their `UnsavedChangesGuard`, dirty tracking, validated `MudForm` and per-form error summary (§24); `MinimumCreateForms => 9` (line 17) is the anti-vacuity floor and `RequiredMarkers` (base, `Bases/Ui/FormsConventionTestsBase.cs:73`) is the marker set, plus a bespoke fact for the Identity Profile form, which does not match the `*Create.razor` glob |
| `LocalizedTextConventionTests` | No hard-coded user-visible literals in `.razor`; `MinimumScannedFiles = 60` (line 20) is the anti-vacuity floor |
| `TranslationCompletenessTests` | Every base `.resx` has a complete, non-empty `.es.resx` sibling (`RequiredCultures`, line 15); `MinimumBaseResources = 40` (line 17) is the floor (§27, ADR-027) |
| `CommandValidatorCoverageTests` | Every handled, data-carrying command has a real validator, with a `MinimumCommands` floor so the module dropping out of the map fails loudly rather than passing vacuously |
| `BrandColorTokenTests` | The shared `ADCHome` stylesheet sources the primary brand color from `var(--mmca-primary)`, not a re-hardcoded hex (§20). Reads the embedded CSS, not an assembly |
| `DataResidencyTests` | The data-residency statement in `PRIVACY.md` must match the region where PII is actually provisioned, extracted by `ExtractDeployedRegion` (line 22) from `deploy.yml`. `ForbiddenResidencyClaims` (line 16) blocks the stale "central United States" wording that once contradicted the deployed region (§30) |
| `ObservabilityConventionTests` | Every provisioned SLO alert in `infra/main.bicep` keeps a matching, severity-correct section in `infra/OPERATIONS.md`, and no orphan runbook sections exist (§13). Reads the two embedded resources |
| `SqlAuditConventionTests` | Reads the embedded `infra/main.bicep` (`Governance/SqlAuditConventionTests.cs:14`): the auditing policy must record audit-trail updates and deletes, and the databases conference mode scales up must be exactly the service databases, so one added to `serviceDatabaseNames` alone cannot stay on the small tier under conference-day load (lines 79-95) |
| `DecoratorPipelineOrderTests` | The ADR-058 runtime conformance base, driven against the real `ChangePreferencesCommand` / `GetUserPreferencesQuery` pair through the Identity module's genuine registration sequence (line 35) |
| `PublicCachedReadScopeTests` | A `[PublicCachedReads]` controller serves its base reads from one output-cache entry shared by every caller, so its read scope must never depend on who is asking (`Api/Caching/PublicCachedReadScopeTests.cs:4-7,19`). `ReviewedReadScopeOverrides` (line 28) lists the Conference controllers that scope by role only, so the shared entry only ever holds the public view, and `MinimumScannedControllers => 14` (line 43) is the anti-vacuity floor for the fourteen such controllers |

### The topology gate that reads the AppHost and the Bicep

Three of the ADC architecture gates read artifacts rather than assemblies. A fourth of the same shape
lives outside the architecture project, in the Gateway suite:
`AppHostBicepParityTests` (`MMCA.ADC/Tests/Hosts/MMCA.ADC.Gateway.Tests/AppHostBicepParityTests.cs:11`), a thin subclass whose parser and both facts live in MMCA.Common's `AppHostBicepParityTestsBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Conformance/ServiceDiscovery/AppHostBicepParityTestsBase.cs:31`).

The service-discovery topology is declared **twice** and nothing connects the two declarations. The
Aspire AppHost's `WithReference(peer)` calls inject `services__{peer}__{endpoint}__0` environment
variables for local development and the E2E stack; `infra/main.bicep` hand-writes the same variables
onto each production container app. So a new cross-service call wired in the AppHost boots locally,
passes every test, and then fails in production with an unresolvable service name, and the reverse
case (a Bicep entry for an edge that no longer exists) is dead configuration nobody notices
(base class doc, lines 6-29).

Two facts close the loop in both directions:
`EveryAppHostServiceReference_HasAMatchingBicepServiceDiscoveryEntry` (base line 75) and
`EveryBicepServiceDiscoveryEntry_HasAMatchingAppHostReference` (base line 99). Three details are worth
reading:

- **Both files are read as text, not executed** (base class doc, line 18). The AppHost is a
  `DistributedApplication` that hangs when started headless, and Bicep is not executable in a test
  process at all. `ReadAppHostEdges` (base line 117) parses `Source/Hosting/MMCA.ADC.AppHost/Program.cs`
  statement by statement, mapping each `AddDotnetProject("name", ...)` variable to its Aspire
  resource name (`AppHostBicepEdgeParser.cs:30-37`) and attributing every `WithReference` to the resource the statement
  is about (`AppHostBicepEdgeParser.cs:39-56`), so both the chained and the standalone call forms are counted. The parse
  is deliberately narrow so reformatting either file does not move the gate.
- **The exception list carries reasons, not just names.** `KnownAppHostOnlyEdges` (`AppHostBicepParityTests.cs:26`) holds the
  one UI edge (`ui->gateway`) that production deliberately does not wire as service discovery, and the remarks
  above it (`AppHostBicepParityTests.cs:13-25`) say why: the Blazor server head reaches only the gateway, through
  `Api__ApiEndpoint`, because one of its consumers is a SignalR `HubConnection` that builds its own
  message handler and never sees the service-discovery handler, while the WASM client needs the
  separately-configured browser-reachable `Api__WasmApiEndpoint`. The comment states the operating
  rule plainly: an unexplained entry is indistinguishable from the drift the test exists to catch
  (base `AppHostBicepParityTestsBase.cs:43-45`).
- **The parse is guarded against becoming vacuous.** The reverse fact asserts the Bicep edge set is
  non-empty first, on the grounds that an empty parse means the test stopped reading the file rather
  than that the file is clean (base line 111).

[Rubric §17, DevOps & Deployment]: §17 assesses whether the deployment configuration is verified
rather than trusted; this is a unit-tier test that gates a production infrastructure fact, at no
Azure cost and no container start. [Rubric §13, Observability & Operability]: an unresolvable
service name is a production-only failure with a confusing signature, and this converts it into a
build-time one.

### The same rules in Store and Helpdesk

MMCA.Store's `MMCA.Store.Architecture.Tests` subclasses the same bases over `StoreArchitectureMap`,
and adds the same two order gates (`DecoratorPipelineOrderTests.cs:32`,
`MiddlewarePipelineOrderTests.cs:19`). Store and Helpdesk also subclass `DependencyVersionTestsBase` and
`FrameworkVersionConsistencyTestsBase`, the same pair ADC adopts (Store:
`Layering/DependencyVersionTests.cs:10` and `Governance/FrameworkVersionConsistencyTests.cs:9`; Helpdesk:
`Governance/DependencyVersionTests.cs` and
`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs:47`).

MMCA.Helpdesk is the interesting case, because it is the reference app: the bulk of its architecture
suite is **one file** of 28 one-line subclasses over `HelpdeskArchitectureMap`
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`, 296 lines),
which is the intended cost of adoption made visible. Five siblings sit beside it where a subclass
needed more than one line: `AnonymousEndpointTests`, `ContractImplementationTests`,
`ServiceContractPurityTests`, `DecoratorPipelineOrderTests` and `MiddlewarePipelineOrderTests`.

Two details in that file are worth reading. Several subclasses carry a short comment explaining why
the seed opts in even where the rule is vacuous today: `SpecificationConventionTests` is vacuous
because Tickets has no specifications, but keeps the reference app consistent and guards future ones
(lines 25-28), while `EventConventionTests` is explicitly non-vacuous because Tickets ships
`TicketOpenedIntegrationEvent`, which closed an enforcement gap where the rule was only subclassed in
ADC and Store (lines 34-37). And `CommandValidatorCoverageTests` sets `MinimumCommands => 6` against
7 real commands (lines 185-190), with the reasoning that the floor should sit just below the true
count so a rename does not trip it while the module dropping out of the map still does.

The trailing comment (lines 273-296) is the part to read last: it records which bases are **not**
adopted and why, separating "legitimately inapplicable" (`ConstructorDependencyCountTestsBase`
deliberately fails when it finds no Application `*Service`, and this seed's Application layer is
handlers-only; `DataResidency`/`BrandColorToken`/`FormsConvention` are reduced-scope) from an
enforcement gap, and it names the trigger for adopting the first one (the moment an Application
`*Service` appears, at ceiling 7 to match ADC). That distinction is the difference between an audited
inventory and an unexamined one.

### The compile-time layer rules the packages ship

The runtime rules above have a compile-time counterpart that ships inside the packages rather than in
a test project. `MMCA.Common.Shared` carries a `buildTransitive` targets file that gives any consumer
project named `{App}.{Module}.{Layer}` the layer rules at `ResolveProjectReferences`, with no opt-in
(`MMCA.Common/.github/workflows/ci.yml:1014-1016`): `MMCA0001` for a forbidden project reference and
`MMCA0002` for a forbidden package reference. The proof runs in `package-consumption` (`ci.yml:958`),
the job that consumes the freshly packed local feed, in the step "Layer rules ship with the packages
(compile-time probes)" (`ci.yml:1012`). Every step of that job calls one script,
`MMCA.Common/build/consumer-check/Invoke-ConsumerCheck.ps1`, one stage per step (`Pack`, `Scaffold`,
`Build`, `Probes`, dispatched at `Invoke-ConsumerCheck.ps1:281-285`). The reason is stated above the
first step: the script is the one implementation a contributor also runs locally, where
`pwsh build/consumer-check/Invoke-ConsumerCheck.ps1` runs all four stages, while one stage per CI step
keeps each step's name and log (`ci.yml:990-994`). A non-`All` stage refuses to run without a pinned
version, so every stage builds against the same packed nupkgs (`Invoke-ConsumerCheck.ps1:117-118`).
The `Probes` stage builds one positive probe and two negative ones (`Invoke-ConsumerCheck.ps1:262-278`),
and each negative probe must both fail and fail for its named code: `Assert-ProbeFails` stops the check
when the probe builds and again when its log lacks the expected code (`Invoke-ConsumerCheck.ps1:238-256`),
for `MMCA0002` on a domain probe that references the Infrastructure package (line 270) and `MMCA0001`
on a domain probe that references an Application project (line 275). The negatives carry the weight: a
passing probe on its own would also pass if the targets file were silently missing from the package, so
only a build refused with the expected code proves the rules arrived (`ci.yml:1017-1018`).

---

## 5. Integration and E2E strategy

### Per-service integration tests (SQL-gated)

The four integration test projects (Identity, Conference, Engagement, Notification) each boot their
service in-process with `WebApplicationFactory<Program>`. **The lifecycle is not written per repo:**
it lives once in `SqlServerIntegrationTestFixtureBase<TEntryPoint>`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/SqlServerIntegrationTestFixtureBase.cs:27`), and the
concrete fixture supplies only the host-specific delta. Reading the base is what tells you what a
test run actually does:

1. **Database creation.** A throwaway SQL Server database is created with a GUID-embedded name,
   `{DatabaseNamePrefix}_{Guid:N}` (line 71), on the server given by the repo's
   `SqlBaseEnvironmentVariable`. If that variable is absent it defaults to
   `(localdb)\MSSQLLocalDB` (line 70).
2. **Environment injection.** Before the host builds, `ASPNETCORE_ENVIRONMENT=Testing` and the
   connection string are pushed as **process environment variables** (lines 75-76), then the
   subclass pushes its own (line 77). Process variables rather than `ConfigureAppConfiguration`
   because the host reads these at configure-time, before `WebApplicationFactory`'s
   `ConfigureServices` override runs. Pinning `Testing` also stops `appsettings.Development.json`
   loading, whose `DataSources` entry would point the module at `localhost` (line 74).
   Only the **first** original value per key is recorded (line 149), so re-pushing a key cannot
   clobber the restore point, and every one is restored on disposal (lines 159-164).
3. **Schema migration.** Creating the first `HttpClient` (line 83) forces `Program.cs` to run, which
   calls `InitializeDatabaseAsync(DatabaseInitStrategy.Migrate)`: the host's own init strategy
   applies the migrations, so the schema under test is the one production produces, not a fixture's
   guess.
4. **Per-test reset via Respawn.** `Respawner.CreateAsync` (line 90) configures Respawn to delete
   all rows except `__EFMigrationsHistory` (line 93). Each test calls `ResetDatabaseAsync()`
   (line 99) through `IntegrationTestBase.InitializeAsync()` before its body runs. This is faster
   than dropping and re-creating the database and handles foreign key cascades automatically.
5. **Disposal.** `SqlConnection.ClearAllPools()` releases pooled connections so the database is free
   to drop (line 170), then a `SET SINGLE_USER WITH ROLLBACK IMMEDIATE` + `DROP DATABASE` removes it
   (lines 182-183). The GUID name is server-generated, never user input, which is why the CA2100
   suppression there is safe (line 179).

The Identity fixture is what is left after all that:
`IdentityIntegrationTestFixture` (`MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestFixture.cs:24`)
declares `ADC_TEST_SQL_BASE` (line 59) and `ADC_IdentityIntegrationTest` (line 61), returns its
factory (line 63), and overrides `ConfigureTestEnvironment` (line 74) with the Identity-specific
concerns (the base itself now re-points every named SQL Server `DataSources` entry at the same
throwaway database, `SqlServerIntegrationTestFixtureBase.cs:93` and `:170-186`): the committed RS256
test keypair and `kid` (lines 78-81), a fixed service-token signing key (line 86), a lifted
registration throttle so the register tests can create several accounts from one IP
(line 89), and dummy OAuth client credentials so the Google/GitHub challenge endpoints wire up
without any real provider call (lines 91-99). It is left **non-sealed** (doc, lines 19-22) so
`JwksEnabledIdentityFixture` can add the single JWKS-publishing delta. The web-application factory
beside it neutralizes the global rate limiter for the same reason
(`IdentityTestWebApplicationFactory.cs:33`).

Cross-service gRPC edges are faked for isolation: the non-Identity services re-point their
`AddForwardedJwtBearer` scheme at the in-process test key, and gRPC clients that would call other
services use stub implementations. This keeps each integration suite testing only its own service's
behavior. [Rubric §14, Testability]: §14 awards credit for isolation, per-test DB reset plus
per-service `WebApplicationFactory` means each test is truly independent.

### Testcontainers tiers: where the fakes stop

The fakes above are the point of the per-service tier, and also its limit: nothing in it exercises a
real broker or a real cross-service call. Two Docker-dependent projects close that gap, both in
`MMCA.ADC.slnx` but in neither `.slnf`, so a full `dotnet test --solution MMCA.ADC.slnx` needs a
Docker daemon (`MMCA.ADC.slnx:107-110` records exactly that).

- `MMCA.ADC.CrossService.IntegrationTests` (13 types) boots the three REST hosts in one process
  against real SQL Server and RabbitMQ containers and drives the genuine outbox to broker to
  consumer round-trip (the `UserRegistered` speaker auto-link, the `SpeakerLinked`/`Unlinked`
  back-link) plus the real Conference to Engagement gRPC read.
- `MMCA.ADC.ServiceBusEmulator.IntegrationTests` (3 types) smokes the Service Bus transport against the
  official Azure Service Bus emulator for broker parity.

Neither is in `deploy.needs`, because the gating jobs have no Docker daemon. Both run from their own
workflow, jobs `cross-service` (`cross-service-tests.yml:98`) and `servicebus-emulator-smoke`
(`cross-service-tests.yml:169`), on two triggers with two purposes. On **every pull request to `main`**
(`cross-service-tests.yml:34-35`) both are required checks, so a change that breaks the broker round-trip or
a cross-service gRPC read cannot merge; there is no path filter, because a workflow-level one would
leave a required check pending forever (`cross-service-tests.yml:25-28`, `MMCA.ADC/CONTRIBUTING.md:88-90`).
On a **weekday-nightly schedule** (`cross-service-tests.yml:37-41`) they catch what no pull request
changes, such as a moved container image or an expired package, and their **recency** gates the deploy through
`cross-service-freshness` (`MMCA.ADC/.github/workflows/deploy.yml:1391`): the deploy fails if the last
successful nightly proving **both** tiers is stale, and it counts a run only when both required
broker jobs actually succeeded rather than skipped (`deploy.yml:1400-1410`, through the shared `freshness-gate` action). The emulator smoke has been **authoritative** rather than advisory since
2026-08-31 (`cross-service-tests.yml:143-153`), and the same comment records the standing rule: if it
goes red, fix it or dispatch a green run, do not re-add `continue-on-error` to unblock a deploy. The
window was widened from 3 to 5 days when the nightly moved to weekdays plus skip-if-unchanged, so a
legitimate weekend or holiday gap does not red the gate. Both jobs also sit
behind a `should-run` guard (`cross-service-tests.yml:64`) that skips a scheduled night with no new
commits and always runs on any other event (`cross-service-tests.yml:78-81`).
Each job runs with a floor equal to its measured count, `11` for the cross-service tier and `3` for the
emulator smoke (`cross-service-tests.yml:135`, `:200`), so a run that loses a test fails instead of
feeding `cross-service-freshness` a partial proof (`cross-service-tests.yml:129-132`).
That is the general pattern for a tier too expensive to run per-deploy: gate
on the freshness of the evidence rather than on the run itself. MMCA.Store mirrors the arrangement
with `MMCA.Store.CrossService.IntegrationTests` and `MMCA.Store.ServiceBusEmulator.IntegrationTests`
behind its own `cross-service-freshness` gate (`MMCA.Store/.github/workflows/deploy.yml:1101`), with
floors of `6` and `2` (`MMCA.Store/.github/workflows/cross-service-tests.yml:135`, `:197`).

The full Aspire composition is booted where it is exercised end to end: `e2e.yml` starts the consumer
AppHost for every Playwright run (`MMCA.ADC/.github/workflows/e2e.yml:255`; the step first mints an ephemeral
3072-bit RSA signing pair for the Identity service, `e2e.yml:258-264`, because outside Development the
framework refuses a key below `Jwt:MinimumRsaKeySizeBits`, default 3072,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:81`), and the framework's own
AppHost tier, the blocking `apphost-testing` job in MMCA.Common's `ci.yml`, covers the shared
`Aspire.Hosting.Testing` base (`MMCA.Common/.github/workflows/ci.yml:1494-1557`). The nightly
`cross-service-tests.yml` carries no AppHost job: its two test jobs are the two the freshness gate
requires (`MMCA.ADC/.github/workflows/cross-service-tests.yml:98`, `:169`).

### The AppHost outage tier (`apphost-tests.yml`)

`MMCA.ADC/.github/workflows/apphost-tests.yml` is the consumer-side counterpart of the framework's
`apphost-testing` job. Its single job, `apphost-outage`, runs on `ubuntu-latest` with a 45-minute budget
(`apphost-tests.yml:44-47`) and executes `MMCA.ADC.AppHost.OutageTests` (`apphost-tests.yml:78-86`).
That project boots the **real** ADC AppHost through Aspire's testing builder (SQL Server, Redis,
RabbitMQ, MailDev, the four services, the gateway and the UI) on session-lifetime, throwaway
containers, stops Redis and then RabbitMQ, and asserts what Notification's `/health`, `/health/ready`
and `/alive` answer while each dependency is down and after it is back (`apphost-tests.yml:3-6`). The
assertions come from the shipped `DependencyOutageTestBase` in `MMCA.Common.Testing.Aspire`, the base
the framework's own sample outage scenario exercises in `apphost-testing` (`MMCA.Common/.github/workflows/ci.yml:1508-1516`).
There is deliberately no SQL Server scenario: a restarted SQL Server container comes back empty and the
services migrate only at start, so the assertion would test the container, not the stack
(`apphost-tests.yml:7-8`).

**When it runs.** On demand, weekly on Tuesdays at 07:00 UTC (placed off the Monday and Thursday E2E
nights), and on a pull request that touches the AppHost, the service hosts, the test project itself or
`Directory.Packages.props` (`apphost-tests.yml:15-25`), which is exactly the set of changes that can
alter how the composition degrades. A newer push to the same ref cancels the older run
(`apphost-tests.yml:31-33`), and the token is read-only (`apphost-tests.yml:27-29`).

**The steps, and why each exists.**

- **Free runner disk** (`apphost-tests.yml:53-59`): the stack's images plus the build fill the hosted
  runner's root volume, which kills the runner before any log uploads, so toolchains the job never uses
  are dropped first (the same reason `e2e.yml` gives).
- **Two runtimes** (`apphost-tests.yml:36-39`, `apphost-tests.yml:61-64`): `global.json` pins the .NET
  11 SDK and the 10.0 runtime is installed beside it, as in `e2e.yml`.
- **Trusted dev certificate** (`apphost-tests.yml:66-67`): the precondition gate skips every test when no trusted development certificate is present (`apphost-tests.yml:12-13`).
- **Aspire CLI, hash-pinned** (`apphost-tests.yml:69-76`): an Aspire 17 C# AppHost cannot build
  without the matching CLI on `PATH` (ASPIRE013), and the test project references the AppHost. No remote
  script is piped into a shell: the step uses MMCA.Common's shared `aspire-cli` composite action, which
  downloads the versioned release archive and refuses it unless its SHA-512 equals the pinned value. The
  action's defaults hold the version (17.0.0, matching the Aspire packages) and the hash in one place
  (`apphost-tests.yml:71-74`). The same action installs the CLI in `e2e.yml` (`e2e.yml:227-228`), in the
  `deploy.yml` integration job, in MMCA.Common's own `consumer-source-build` and `apphost-testing` jobs
  (`MMCA.Common/.github/workflows/ci.yml:819-821`, `ci.yml:1538-1540`) and in the three MMCA.Helpdesk
  jobs that build an AppHost (`MMCA.Helpdesk/.github/workflows/ci.yml:136-137`, `:211-212`, `:281-282`).
- **Run the tier** (`apphost-tests.yml:78-86`): a plain (not locked) restore matching the AppHost's in
  `e2e.yml`, the opt-in `MMCA_APPHOST_TESTS: '1'` that `AppHostEnvironmentGate` reads, and
  `--minimum-expected-tests 1`.

**Why it gates nothing.** The workflow is not a required check, not in `deploy.needs` and not a
freshness input, so a red run fails this workflow only (`apphost-tests.yml:10-11`). The project sits
outside `MMCA.ADC.slnx` and both solution filters, so the unit loop never builds it
(`apphost-tests.yml:11-12`, `MMCA.ADC/MMCA.ADC.slnx:107-110`). A missing precondition (opt-in unset,
no Docker, no trusted certificate) makes every test skip with the gate's reason, and the floor of `1`
keeps a run that discovered nothing red rather than a green no-op (`apphost-tests.yml:12-13`).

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

`MMCA.Common.Infrastructure.Tests` (887 types) uses SQLite-backed `EnsureCreated` contexts for
tests that need a real EF pipeline, with `MMCA.Common.Infrastructure.Tests.MigrationsFixture` beside
it as the real migrations assembly those tests point EF at. SQLite avoids the SQL Server dependency
entirely, which is why `MMCA.Common` builds and tests without any SQL Server or Docker in the local
environment. The tradeoff is that SQLite does not support all SQL Server features (row-level locking,
certain index hints), but EF Core's cross-provider abstraction is sufficient for the behaviors being
tested (outbox persistence, repository queries, soft-delete filters). Where the storage FORMAT itself
is the thing under test, SQLite is not enough: `MMCA.Common.Infrastructure.Redis.Tests` exists
precisely because a counter written as a string and read back as a hash round-trips fine against a
mocked `IDistributedCache` and answers WRONGTYPE against a real server, so that one project runs Redis
via Testcontainers, out of the slnx, in its own CI job (`MMCA.Common/.github/workflows/ci.yml:1070-1084,1086`),
which is a required merge check because the two-level cache is production-relevant to ADC and Store
(`ci.yml:1080-1083`, `MMCA.Common/CONTRIBUTING.md:75-76`). `rabbitmq-integration` is required too
(`CONTRIBUTING.md:77-78`); the other Testcontainers and emulator tiers below stay advisory as contexts
of their own, although a red one removes its coverage from the required `coverage-risk` job and can turn
that check red (`ci.yml:666-667`, see Coverage floors in section 7).
The same argument now has a second instance: `postgresql-integration` (`ci.yml:1137`) runs the shipped
`PostgreSQLDbContext` against a real PostgreSQL container because the SQL the framework **emits** is
what matters there, and a model assertion cannot express it (a partial-index predicate written the SQL
Server way, a soft-delete predicate comparing a boolean to `0`, or a non-UTC `DateTime` Kind all build
a valid EF model and are rejected by the server, `ci.yml:1142-1145`). A third, `sqlserver-integration`
(`ci.yml:1249`), runs the shipped `SQLServerDbContext` and `DbContextFactory` against a real SQL Server
because there the **session** state and server-generated values matter, and neither a mock nor SQLite
can express them: `SET IDENTITY_INSERT` holds only on the session that ran it, a rowversion is issued
by the server on every write, and the outbox row must reach the database in the same `SaveChanges` as
its aggregate (`ci.yml:1256-1260`). It is not a required check yet; promoting it is a branch-protection
setting (`ci.yml:1261-1262`). Two more apply the same argument to the cloud adapter packages.
`aws-integration` (`ci.yml:1308`) runs `MMCA.Common.Aws` against LocalStack, because only a real
endpoint settles whether the S3 API accepts the requests the adapter builds (checksum posture,
path-style addressing) and whether the ambient `MMCA-*` headers survive SNS plus SQS, packed into one message attribute
under the 10-attribute cap (`ci.yml:1314-1319`). `gcp-integration` (`ci.yml:1368`) runs
`MMCA.Common.Gcp` against fake-gcs-server and the Firestore emulator, because only a real endpoint
settles whether a stale `IfGenerationMatch` key-ring write is rejected with 412 and whether the FCM
installation-ownership transaction lets exactly one of two racing claims win (`ci.yml:1375-1386`). Each
runs its project by path with a floor (`18` at `ci.yml:1356`, `14` at `ci.yml:1422`), and neither is a
required check (`ci.yml:1320-1321`, `ci.yml:1387`). Two broker tiers follow the same argument. `rabbitmq-integration` (`ci.yml:1197`) runs
the shared broker conformance scenarios against a real RabbitMQ, because only a broker settles that a
fanout exchange fans out, that a delay queue's message TTL dead-letters the copy back for redelivery
and that competing consumers each get a message once (`ci.yml:1202-1207`). `azure-integration`
(`ci.yml:1434`) runs the native Service Bus transport of `MMCA.Common.Azure` against the official
emulator through `ServiceBusEmulatorFixtureBase`, the base ADC and Store derive their broker-parity tiers
from, because only a real broker settles whether the management plane accepts the topology and whether a
dead-lettered message lands in the native dead-letter queue (`ci.yml:1441-1448`); its 25-minute budget
covers two cold image pulls (`ci.yml:1438-1440`), and it is not a required check (`ci.yml:1447-1448`). An eighth, `apphost-testing` (`ci.yml:1494`), boots a sample AppHost through `Aspire.Hosting.Testing` to execute the one layer
nothing else runs, the AppHost wiring itself: the solution build never runs an AppHost and every
in-process tier boots hosts directly through `WebApplicationFactory`, so a renamed resource, an
unresolvable reference or a `WaitFor` cycle is invisible everywhere else (`ci.yml:1502-1505`). It is
**blocking** and a required merge check, even though it is the only tier that
starts a real orchestrator and the slowest thing in the repo per assertion (`ci.yml:1499-1500`,
`MMCA.Common/CONTRIBUTING.md:81-82`). The
sample AppHost's default scenario declares two resources over one sample project, one with a SQLite
file and one on the Http2-only h2c profile, and needs no container runtime; its outage scenario
(`SampleOutageTests` over `DependencyOutageTestBase`) runs a SQL Server and a RabbitMQ container and
stops and starts them, so the job needs Docker, and the pulls plus the stop-start cycles are why its
budget is 40 minutes (`ci.yml:1498`). Neither scenario needs a development certificate
(`ci.yml:1508-1516`). It gates on `MMCA_APPHOST_TESTS` with a `--minimum-expected-tests` floor so a
silently skipped tier is visible rather than a green no-op (`ci.yml:1546-1557`).

### E2E tests

`MMCA.ADC.E2E.Tests` (126 types) and `MMCA.Common.UI.E2E.Tests` (42 types) require either the
full Aspire stack (`dotnet run --project Source/Hosting/MMCA.ADC.AppHost`) or the Gallery
backend (`MMCA.Common.UI.Gallery`) respectively. The Aspire AppHost starts SQL Server, Redis,
RabbitMQ, MailDev, all four service hosts, the Gateway, and the UI; it cannot be launched
headlessly in a local background shell (it stalls at control-plane init), which is why the browser
tier is a CI concern and an interactive-terminal concern, never a background one. In CI, where Docker
is available, `e2e.yml` brings the stack up with `dotnet run` on the AppHost and the hang does not
occur (`MMCA.ADC/.github/workflows/e2e.yml:4-5`).

That workflow is also where the cold-start hardening lives, and it is worth reading because cold start
is the dominant cause of red E2E runs (`e2e.yml:14-22`). Two steps do the work: a **per-service**
readiness gate that waits until the UI, Identity (the login path) and Conference (the data path) each
return 200 through the Gateway, not just the UI aggregate, so the suite never starts against a
half-warm backend; and a warm-up step that JITs every service's hot path before the timed suite,
including a **real admin login POST** that exercises the Identity DB user lookup, the password hash
and RS256 signing, which a UI-only warm-up never touched. `E2E_TIMEOUT` stays at 45 seconds for the
residual first-navigation latency (line 22). The note beneath them (lines 23-25) is the kind of thing
worth keeping: a red run here is residual cold-start timeouts, not an a11y or product regression, so
do not "fix" it by disabling prerender.

When a run does go red, the evidence is in the processes' own logs, not the AppHost's. The
`Collect service logs` step runs on `failure()` (the same condition as the upload below, its only consumer) and sweeps the working tree, `$HOME` and `/tmp` for
every `MMCAADC*.txt` rolling Serilog file, then flattens them into `artifacts/service-logs/`
(`e2e.yml:557-573`). The glob covers the four services and the UI host (`MMCAADCUIWeb<date>.txt`),
and the UI host is in the sweep because it runs the Blazor Server circuit (lines 553-554). The search
is that broad because the directory each process writes to depends on the working directory Aspire
launches it from, and it is needed at all because the AppHost orchestrator log carries only DCP and
dashboard chatter, never the services' own output (lines 555-558). The bundle is uploaded only on
`failure()` with a 3-day retention (the upload step at lines 568-578): a green run needs no offline triage, and each
browser's diagnostics bundle runs to roughly 350 MB.

The cross-browser matrix runs the same suite once per engine by varying `E2E_BROWSER`:
`chromium`, `firefox`, `webkit`. Mobile is covered by responsive layout testing (grid to card at a
narrow viewport), not a separate app. [Rubric §22, Responsive & Cross-Browser/Device]: §22
assesses whether the browser support matrix is exercised; the `E2E_BROWSER` env var is the
mechanism.

**Where the engines actually run differs by repo, and the reason is cost.** The Gallery is
backend-less, so MMCA.Common runs all three engines on every PR and all three are required merge
checks. A full Aspire-stack leg costs roughly twenty to twenty-five minutes, so ADC and Store run
**chromium only** on the deploy path (`e2e.yml:8-11`, the reusable-workflow input at `e2e.yml:34-41`)
and lean on the Common matrix for engine coverage. Their firefox and webkit legs stay on a **Mon/Thu**
schedule (`e2e.yml:54-55`), and since 2026-07-29 the two crons are separate entries rather than one
`1,4` expression specifically so the matrix can branch on `github.event.schedule`: **Monday runs
firefox, Thursday runs webkit**, halving the nightly spend from about 100 to about 50 minutes a week
while still exercising each engine every week (lines 49-52). A manual dispatch still gets all three.
Section 7 has the gate wiring.

The nightly's skip-if-unchanged guard works per engine: it compares the head commit with the last run
in which tonight's engine passed, not with the newest successful run, because a non-chromium leg is
`continue-on-error` and its run concludes `success` either way
(`MMCA.ADC/.github/workflows/e2e.yml:96-106`, `:140-147`; Store mirrors it,
`MMCA.Store/.github/workflows/e2e.yml:91-101`, `:136-147`). Both apps tee the test output to a log, and a report-only
`Report retried tests` step lists every test that failed at least one attempt in the step summary, so a
green run that passed only on retry still names its flaky tests
(`MMCA.ADC/.github/workflows/e2e.yml:496-533`, `MMCA.Store/.github/workflows/e2e.yml:516`).

[Rubric §21, Accessibility]: the `AssertNoAccessibilityViolationsAsync` call in the shipped workflow
bases, in each app's own `AccessibilityTests`, and in `MMCA.Common.UI.E2E.Tests` is the runtime
axe-core gate for WCAG 2.1 AA. Coverage beyond the shared bases is hand-maintained: nothing forces a
new page into `AccessibilityTests`, and today that suite holds 52 scans in ADC
(`MMCA.ADC/Tests/E2E/MMCA.ADC.E2E.Tests/Workflows/AccessibilityTests.cs:31`) and 33 in Store
(`MMCA.Store/Tests/E2E/MMCA.Store.E2E.Tests/Workflows/AccessibilityTests.cs`), against
far larger page inventories.

---

## 6. Worked examples

Three examples tie the infrastructure above to real test code.

### Example A, Architecture fitness function (`DependencyVersionTests`)

The fact and its reason live once in the shared base; the per-repo class subclasses it and adds the
adversarial facts that prove the rule bites:

```csharp
// MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:10-19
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

// MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs:10-29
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
reintroduced `MassTransit*` pin would compile and pass every test, because CI never starts a broker
(base doc, `Bases/Governance/DependencyVersionTestsBase.cs:4-7`). `DependencyVersionTests` makes it a
build-time failure: the shared rule parses `Directory.Packages.props` directly, not the compiled
assembly, and matches the prefix case-insensitively as NuGet ids are
(`Rules/Governance/ArchitectureRules.Governance.cs:61-72`), so the failure happens in the
`build-and-test` job before any project even references the package. The lower-cased
`masstransit.azure.servicebus.core` row in the `[Theory]` exists to pin that case-insensitivity.

This is the pattern of a fitness function: an executable rule that enforces a policy that cannot be
expressed as a type error. The subclass's throwaway-props facts are part of the design: a ban that
only ever runs against a clean file could pass vacuously forever, so the Common suite proves it
fails on a pinned id and passes on a clean one (`DependencyVersionTests.cs:12-45`).
[Rubric §32, Dependency & Supply-Chain]: this is the highest-signal embodiment
of §32 in the codebase, a deliberate, documented dependency policy with an automated gate.

### Example B, Integration test base usage (`IdentityIntegrationTestBase`)

```csharp
// MMCA.ADC/Tests/Integration/MMCA.ADC.Identity.IntegrationTests/Infrastructure/IdentityIntegrationTestBase.cs:21-29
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

A concrete test (`AttendeeAuthTests`, `AttendeeProfileTests`, etc.) inherits
`IdentityIntegrationTestBase`. The lifecycle is:

1. `IdentityIntegrationTestFixture` starts once per collection (xUnit class fixture), migrates
   the database, and creates the `Respawner`.
2. `IntegrationTestBase.InitializeAsync()` calls `Fixture.ResetDatabaseAsync()` before each test.
3. The test calls `AuthenticateAsAttendee(userId)` (line 32) which calls `SetBearerToken(...)`,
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
// MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/Pages/Users/Profile/ProfileTests.cs:18-58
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
(`MMCA.ADC/Tests/Modules/Identity/MMCA.ADC.Identity.UI.Tests/BunitTestBase.cs:15`) is a single
declaration with no body: it inherits `BunitComponentTestBase` from the shipped
`MMCA.Common.Testing.UI` package and adds nothing. Even the device-capability defaults covering the
media picker the profile pages inject (the ADR-042/045 capability abstraction) come from the shared
base, which calls `Services.AddDeviceCapabilityDefaults()`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:91`).
Individual tests override them with recording mocks, last registration wins.

Everything the test actually uses comes from the shared base
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.UI/Infrastructure/BunitComponentTestBase.cs:38`):
MudBlazor services, the UI facades, `JSInterop.Mode = JSRuntimeMode.Loose` (so MudBlazor's JS calls
do not throw), `AddAuthorizationCore`, localization, and the **mutable**
`AuthenticationStateProvider` (the `MutableAuthenticationStateProvider` inner class, line 189) that
`ProfilePage` injects directly. `RenderAs<TComponent>(principal, parameters)` (line 157) sets the
provider's principal, then renders the component with a cascading `AuthenticationState` wrapping the
same principal; `RenderUnderTest<TComponent>` (line 151) is the anonymous shortcut. The provider is
mutable rather than a hardcoded-anonymous one precisely so it serves both consumers: components that
read the cascading `AuthenticationState` and pages that call `GetAuthenticationStateAsync()` on the
injected service.

The test constructs `UserWithId` (a principal carrying the `AuthClaimTypes.Subject` claim, line 20)
and `UserWithoutId` (a principal without it, line 23), then asserts two render states. The first
fact (line 41) asserts the fallback avatar carries an accessible name, with a comment naming why
(lines 43-44): MudAvatar renders `role="img"`, and the deploy-gating Profile WCAG scan's
`role-img-alt` rule requires a name even in the no-photo state. The second (line 52) asserts the
error state when the claim is missing. The constructor's comment (line 28) explains the narrow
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
| Unit + architecture + bUnit | none | Common `build-and-test`; ADC/Store `build-and-test` over `CI.slnf` | Merge, on every code PR |
| AI golden replay + prompt contract | none, no API key, no network | ADC `build-and-test` over `CI.slnf` (the tests carry no trait, `MMCA.ADC/.github/workflows/deploy.yml:745`) | Merge, on every ADC code PR |
| AI live judge (paid model calls) | `ANTHROPIC_API_KEY` | ADC `ai-eval-gate`, only when the diff touches the scoring code | The deploy, on a scoring-code deploy |
| Unit + architecture, seed | none, no database | Helpdesk `build-and-test` over `MMCA.Helpdesk.slnx`, against MMCA.Common **source** | Merge, on Helpdesk PRs |
| Runtime conformance, host-free order gates | none | Same job as the unit tier, all four repos | Merge |
| Runtime conformance, Gateway trio | none (Production-pinned boot) | Same job as the unit tier | Merge |
| Topology parity (AppHost vs. Bicep) | none, text parse | ADC `MMCA.ADC.Gateway.Tests`, so the unit tier | Merge, through the PR's `build-and-test`, which is the deploy's test gate |
| Runtime conformance, HTTP suites | real SQL Server | ADC/Store `integration-tests` over `Integration.slnf` | Merge (PR-only required check), **not** the deploy |
| Testcontainers cross-service / broker | Docker | ADC `cross-service-tests.yml`, on every pull request and weekday-nightly | Merge: both jobs are required checks (`MMCA.ADC/CONTRIBUTING.md:88-90`); and the deploy, indirectly, via `cross-service-freshness` |
| Real cache (Redis) | Docker | Common `redis-integration` | Merge: a required check (`MMCA.Common/.github/workflows/ci.yml:1080-1083`) |
| Real-engine persistence (PostgreSQL) | Docker | Common `postgresql-integration` | Nothing until it is added to branch protection; the job is written to be promotable |
| Real-engine persistence (SQL Server) | Docker | Common `sqlserver-integration` | Nothing until it is added to branch protection (`MMCA.Common/.github/workflows/ci.yml:1261-1262`) |
| Cloud adapters (AWS, Google Cloud) | Docker (LocalStack; fake-gcs-server plus the Firestore emulator) | Common `aws-integration`, `gcp-integration` | Nothing until added to branch protection (`MMCA.Common/.github/workflows/ci.yml:1320-1321`, `ci.yml:1387`) |
| Real broker (RabbitMQ) | Docker | Common `rabbitmq-integration` | Merge: a required check (`MMCA.Common/CONTRIBUTING.md:77-78`) |
| AppHost orchestration | `MMCA_APPHOST_TESTS`, plus Docker for the outage scenario (no dev certificate) | Common `apphost-testing` | Merge: a required check (`MMCA.Common/.github/workflows/ci.yml:1499-1500`) |
| Browser (gallery) | Playwright, no backend | Common `ui-e2e`, three engines | Merge, all three engines |
| Browser (full stack) | full Aspire stack | ADC/Store `e2e-gate`, chromium only | The deploy, when the change is ui-scoped |
| Browser (full stack), firefox and webkit | full Aspire stack | ADC `e2e.yml` on alternating weekly crons, one engine each | The deploy, indirectly, via `cross-browser-freshness` |
| Coverage risk ratchet (ADR-147) | the coverage files the unit and integration tiers upload | Common, ADC and Store `coverage-risk` | Merge, on new untested risk only |
| Benchmarks | none | Common `performance-smoke` | Merge |
| Load at volume (outbox drain, paged queries) | none, temp-file SQLite | Common `load-tests.yml`, weekly cron plus manual dispatch | Nothing, deliberately: a trend signal, not a merge gate |
| Cross-repo consumer canary | ephemeral SQL Server | Common `consumer-source-build`, building Helpdesk against this PR's framework source | Merge, on MMCA.Common PRs |
| Template generation smoke | none | Helpdesk `template-smoke`, package mode from nuget.org | Merge, on Helpdesk PRs |

### The accessibility gate (ADR-063)

MMCA.Common's `ui-e2e` job (`MMCA.Common/.github/workflows/ci.yml:368`) builds the out-of-slnx
gallery plus E2E project (`ci.yml:406-410`) and runs the axe scans across a `chromium, firefox, webkit`
matrix (`ci.yml:376-377`), one engine per leg via `E2E_BROWSER` (`ci.yml:527`), with
`fail-fast: false` (`ci.yml:375`) so each engine reports independently. **All three are required merge
checks**, three of the thirteen enumerated in `MMCA.Common/CONTRIBUTING.md:60-82` (firefox was promoted
2026-07-12 and webkit 2026-07-16 after 11 consecutive green main runs, `ci.yml:378-380` and
`CONTRIBUTING.md:63-65`). No leg collects coverage: the `coverage` job reads only the unit tier
(`ci.yml:599-600`). `CONTRIBUTING.md` also names the live ruleset as authoritative over its own copy
(`CONTRIBUTING.md:86-88`), which is the right instinct for any list of gates.

Because all three legs are required, a leg that cannot install its browser blocks every merge, so the
install is hardened rather than left to the runner's defaults. The job's budget is 34 minutes
(`ci.yml:372`). The browser cache is keyed on the `Microsoft.Playwright` version read out of
`Directory.Packages.props` (`ci.yml:414-424`, key at `ci.yml:435`), since the browser builds are a
function of that version alone and a hash of the whole props file changed on every unrelated bump. The
engine's OS packages (for webkit, about 130 `.deb` files) are cached too, keyed on that version plus
the runner image, so a warm run installs offline (`ci.yml:437-448`). The install step carries its own
26-minute bound (`ci.yml:454-456`), reorders the runner's apt mirror list to put the fastest responder
first, because apt moves to the next mirror only on an error and never on a slow transfer
(`ci.yml:470-475`), and retries each half of the install three times under `timeout`, with the OS half
run as root so a timed-out `apt-get` dies with its process group instead of holding the dpkg lock
against the retry (`ci.yml:450-453`). [Rubric §29, Resilience & Business Continuity]: §29 assesses
whether a system degrades and recovers predictably; here the same thinking is applied to the delivery
pipeline, so a slow package mirror costs minutes on one leg instead of a red required check.

The deployed apps gate the deploy instead: ADC's `e2e-gate` (`MMCA.ADC/.github/workflows/deploy.yml:1306`)
calls the reusable `e2e.yml` (line 1242) with `browsers: '["chromium"]'` (line 1244), and the `deploy`
job waits on it (`deploy.yml:1729,1304`). Store's is the same shape at
`MMCA.Store/.github/workflows/deploy.yml:1019-1032,1381`.

**The deploy gate is ui-scoped and may legitimately skip.** Both apps gate `e2e-gate` on a `ui` change
filter (`MMCA.ADC/.github/workflows/deploy.yml:1308-1317`), and the `deploy` job's condition accepts
`success` **or** `skipped` for that need while requiring `success` from every unconditional one
(`deploy.yml:1757-1768`). That asymmetry is deliberate and was learned the hard way: under default
`success()` semantics a legitimately skipped `e2e-gate` cascaded into a skipped deploy, so a
green run shipped nothing (`deploy.yml:1749-1752`).

On both apps the cost of that fix is bounded by branch protection rather than by a second deploy gate.
Admins are enforced and an up-to-date branch is required, so the PR's `build-and-test` ran the unit,
architecture and bUnit tiers against the exact tree that merges, and a skipped `e2e-gate` does not mean
an untested deploy (`deploy.yml:1312-1316`, `deploy.yml:1730-1732`). What a backend-only deploy still
ships without is a **browser scan**: axe did not run on that commit, and the post-deploy smoke gate is
the backstop for anything the unit tier cannot see.

MMCA.Helpdesk adopts none of the browser tier: it pins the package version but no project references
it, and the repo has no E2E test project at all, so the seed shows a reader no worked example of
adopting the scan.

### The cross-engine freshness gate (rubric §22)

Moving firefox and webkit off the deploy gate bought about 40 minutes per UI deploy, and it opened a
hole of the same shape the broker tier once had: the nightly `e2e.yml` matrix is `fail-fast: false`
with `continue-on-error` on the non-chromium legs, so those legs could stay red for weeks without
blocking a single deploy. The proof was produced and then discarded
(`MMCA.ADC/.github/workflows/deploy.yml:1414-1429`). `cross-browser-freshness` (`deploy.yml:1430`)
closes it the way `cross-service-freshness` (`deploy.yml:1391`) closes the broker one: it does not run
the engines, it refuses to deploy unless a recent run passed on **each** of them.

- **Push-only** (the `freshness` job condition, `deploy.yml:1336`), like every other freshness gate: a PR is not a rollout.
- **A 10-day window** (`deploy.yml:1443`). The two engines alternate on separate weekly crons
  (Monday firefox, Thursday webkit), so the window is a 7-day cadence plus slack for a skipped
  night (the nightly's should-run guard skips a night with no new commits) and for a manual re-run
  landing late.
- **The check is per job, not per run.** It walks completed `e2e.yml` runs newest first and takes
  the first one in which the job named `E2E (<engine>)` itself concluded `success`, regardless of
  the run's conclusion. The run conclusion is unusable in both directions: `continue-on-error` means
  an engine's red need not red the run, another job's red can red a run in which this engine passed,
  and the should-run guard can conclude a run `success` with every leg skipped. Each engine is
  resolved independently, because their proofs normally come from two different runs, and the older
  of the two decides the gate (the step at `deploy.yml:1430-1451` hands this to MMCA.Common's shared `freshness-gate`
  composite action, `deploy.yml:1436`, in its `per-job` mode,
  `MMCA.Common/.github/actions/freshness-gate/action.yml:20-24`, which fails when either engine is
  missing or stale).
- **Break-glass is loud, not silent.** A `workflow_dispatch` skip requires a justification; without
  one the step fails rather than waving the deploy through, and with one it writes a warning and a
  step-summary entry (`MMCA.Common/.github/actions/freshness-gate/action.yml:118-133`). That logic lives
  in the shared action rather than in this file, so ADC and Store run one copy of it (`action.yml:7-8`). The skip path exits `success`
  inside the step, which is why `deploy`'s condition can demand `success` from this need
  unconditionally (`deploy.yml:1764`).

[Rubric §22, Responsive & Cross-Browser]: §22 assesses whether the app is verified on more than one
rendering engine; this gate is what makes the nightly cross-engine matrix *enforced* coverage rather
than a report nobody reads, without putting two more browser legs on the per-deploy critical path.

### The AI scoring evaluation gate (TD-22)

The AI session scorer is the one place in this repo where behavior can change with **no code
change**: a prompt edit, a model deprecation or a provider-side contract change all move the numbers
an organizer uses to accept or decline talks, and every unit test in `CI.slnf` stays green through
all three (`MMCA.ADC/.github/workflows/deploy.yml:741-744`). `ai-eval-gate` (`deploy.yml:761`) is the
behavioral check, and it is split into two tiers by cost.

**Tier 1, golden replay plus prompt contract, on every PR.** Its tests carry no trait, so
`build-and-test` runs them in its `CI.slnf` pass against the exact tree that merges
(`deploy.yml:747-752`); inside `ai-eval-gate` the replay step re-runs the evaluation project with
`--filter-not-trait "Category=AiEval.Live"` and a `--minimum-expected-tests 1` floor
(`deploy.yml:788-795`). No API key and no network: seven recorded proposals in
`Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/Golden/` are replayed through
the **real** `SessionScoringService`. The harness is the framework's: `GoldenReplayTests`
(`GoldenReplayTests.cs:35`) derives from `GoldenReplayTestsBase` and drives a `ReplayChatClient`,
and each case's recorded answer lives beside it as `Golden/<id>.response.json` in the `ChatResponse`
shape rather than in a provider's wire format, so a provider swap cannot invalidate the corpus
(`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Scoring.Evaluation.Tests/GoldenCase.cs:11-15`).
The replay client sits innermost under the **governed** chain the Conference host composes
(`AddMmcaChatClient` at `GoldenReplayTests.cs:200`), and each case first asserts that the
`GuardrailChatClient` really is in front of it (`GoldenReplayTests.cs:63`): a composition that
quietly dropped the guardrail layer would otherwise satisfy every band assertion, which is the blind
spot the tier had while it drove the scorer bare. Each case then pins both directions at once. What
goes **out**: exactly one model call, carrying the delimited envelope and the untrusted-input brief
(`GoldenReplayTests.cs:72-74`), asserted on the request itself because the service never throws for a
scoring failure and an unmet expectation would otherwise surface only as "Success was false"
(`GoldenReplayTests.cs:70-71`). What comes **back**: the recorded response still parses, still
succeeds, lands inside the band the case declares, and reproduces the weighted overall re-derived
from the same recorded sub-scores. The `contact-details-in-bio` case is the standing proof that
request-side redaction reached the provider: the email address and phone numbers are gone from what
the model received while the speaker's public name survives (`GoldenReplayTests.cs:140-145`). The base
gives each case a fresh replay client and collects failures rather than stopping at the first, so a
prompt edit reports every case it broke (`GoldenReplayTests.cs:22-24`). A separate fact guards the
corpus itself: at least six unique cases, `injection-attempt` and `no-speakers` both present, and a
recorded response beside every case, because a corpus that quietly shrank to one happy path would
keep the theory green while measuring nothing (`GoldenReplayTests.cs:104-110`).

`PromptContractTests` (`PromptContractTests.cs:29`) is the versioning half. It renders the prompt for
one canonical proposal fixed in the test file rather than read from the corpus (so editing a golden
case cannot change what the hash covers), hashes it, and requires the hash recorded for the current
`PromptVersion` in `Golden/prompt-versions.json` to match (`PromptContractTests.cs:48`). Both failure
modes are real and both fail loudly: a prompt edit without a version bump breaks the hash, and a
version bump without a recorded hash breaks the key lookup, each with the fix spelled out in the
assertion message. Two smaller facts pin the version string as a dated `yyyy-MM-dd.N` contract that
fits the `nvarchar(32)` column it is persisted into (`PromptContractTests.cs:75`) and pin both halves
of the assembled prompt: the reviewer brief, the anti-injection `UntrustedInputBrief` paragraph, the
`<session_proposal>` envelope, and the rule that an absent tagline is omitted rather than emitted
empty (`PromptContractTests.cs:81-87`). A further fact pins the `SessionScoringContract` the service
hands the framework (its name, version, model and system prompt) to those same values
(`PromptContractTests.cs:113-119`).

**Tier 2, the live judge, only when the scoring code changed.** `LiveJudgeTests`
(`LiveJudgeTests.cs:42`) carries `[Trait("Category", "AiEval.Live")]` (line 62) and makes real paid
calls to the configured provider for each golden proposal, asserting the overall lands in the case's
band. It composes the same governed `AddMmcaChatClient` chain as the host and names no vendor type
(`LiveJudgeTests.cs:29`, `LiveJudgeTests.cs:156`). The deploy
runs it only when `needs.changes.outputs.scoring == 'true'` (`deploy.yml:763`), and that filter
is deliberately **narrow**: unlike `code` and `ui` it does not fail safe to true on an unrecognized
path, because a false positive here spends money on every unrelated deploy while the key-free tier
already runs unconditionally (`deploy.yml:268-273`, the three matched paths at `deploy.yml:274-276`).
The whole-diff fail-safe still applies one level up: when the push range cannot be determined the
classifier sets `scoring=true` along with everything else (`deploy.yml:146-151`, `deploy.yml:160-166`).
Without `AI_API_KEY` (`LiveJudgeTests.cs:44`) each case calls `Assert.Skip`
(`LiveJudgeTests.cs:72`), reported as skipped and never as passed, which is why that step alone
carries no `--minimum-expected-tests` floor (`deploy.yml:798-800`). The variable name is
provider-neutral to match the `Ai:ApiKey` configuration key, while the repository secret that feeds
it keeps its `ANTHROPIC_API_KEY` name because it holds an Anthropic credential (`deploy.yml:807-809`).

Two choices are worth naming. The job itself runs only on a code deploy whose diff touches the
scoring code, because it exists for the paid judge: the key-free replay already ran on the PR, and
the job re-runs it first only as a cheap precondition for spending on the judge, so every other
deploy skips it and the `deploy` job accepts `skipped` (`deploy.yml:757-760`, `deploy.yml:1767-1768`); and
the live bands are wide on purpose, because a judge model is not deterministic and a flaky gate gets
ignored (`deploy.yml:753-755`).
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

- **A dedicated job measures, then verifies.** `performance-smoke` (`MMCA.Common/.github/workflows/ci.yml:549`),
  named "Performance gate (BenchmarkDotNet Short + baseline verify)" (`ci.yml:550`), runs the
  suite with `--filter "*" --job Short --exporters json` (`ci.yml:585`) and then runs `build/perfgate`
  over the exported artifacts (`ci.yml:594`). `--job Short` is 3 warmup plus 3 iterations, chosen to
  produce real measurements inside a bounded budget; `--filter "*"` is required because
  BenchmarkDotNet otherwise prompts for a selection and would hang the runner (`ci.yml:581-584`).
- **The baseline is a committed JSON file**, `Tests/Performance/perf-baseline.json` (`ci.yml:594`),
  not a stored previous run. A gate comparing against the previous run ratchets silently: every PR is
  only slightly worse than the last, and the sum is invisible. A committed number is a line a reviewer
  questions in the same PR as the code that spends it.
- **Allocations are gated absolutely**, because bytes per operation do not depend on how busy the
  runner is. The ten ceilings (`MMCA.Common/Tests/Performance/perf-baseline.json:3-14`) carry roughly
  25% headroom over the measured value.
- **The write path has its own two ceilings.** `CommandPipelineBenchmarks`
  (`MMCA.Common/Tests/Performance/MMCA.Common.Benchmarks/CommandPipelineBenchmarks.cs:27`) composes the
  stack a host composes over in-memory SQLite. `CommandPipeline_NoOpHandler` (line 96) holds a scope plus
  the full decorator pipeline around an empty handler to 5,000 bytes, and
  `CommandPipeline_SavesOneAggregate` (line 100) holds one transactional load, change and save with its
  outbox row to 172,000 (`perf-baseline.json:12-13`). Its setup first proves that the save wrote both the
  aggregate and the outbox row (lines 69-76), because a command that silently did less would pass any
  ceiling.
- **Latency is gated only as a ratio between two benchmarks in the same run.** Both run in the same
  process, on the same machine, under the same noise, so the machine cancels out of the quotient. The
  committed floor asks "does the cache still exist", which survives a noisy measurement, rather than
  "is the cache exactly this fast", which does not. **No absolute latency threshold exists anywhere in
  the gate.**
- **A missing measurement fails, it does not pass.** Every benchmark named by a rule must be present
  in the results or the verifier reports that the gate would be vacuous and fails. Zero exported
  artifacts is a failure rather than an empty pass, and a benchmark reporting no allocation data fails
  with an instruction to keep `[MemoryDiagnoser]` on the suite. Vacuity is the failure mode a
  benchmark gate actually has: a renamed method or a filter selecting nothing would leave a gate that
  passes while measuring nothing, which is worse than no gate because it reads as evidence
  (the verifier invocation is `ci.yml:594`; the rules it enforces live in `MMCA.Common/build/perfgate`).

The job is a **required merge gate**, not advisory: it is one of the thirteen contexts listed in
`MMCA.Common/CONTRIBUTING.md:60-82` (its entry at lines 68-71), which also names raising a ceiling to silence a red gate as
defeating it. That last part is enforced by review, not by the tool.

**This gate is MMCA.Common only.** The harness, the baseline and the verifier exist in that repo and
nowhere else. ADC and Store have no benchmark suite and no perfgate; their performance artifact is a
periodic k6 load test against deployed read endpoints (ADC's also loads the UI host's public pages,
`MMCA.ADC/.github/workflows/load-test.yml:13`) whose recency is gated by `load-freshness`
(`MMCA.ADC/.github/workflows/deploy.yml:1370`), not a pull-request gate. Helpdesk has neither.
Consumers inherit the framework's bounded hot paths through the released packages, not the gate over
their own code.

### The weekly load tier (`load-tests.yml`)

The benchmark gate answers "did a hot path regress", per pull request, without trusting wall-clock
time. It cannot answer "does the persistence stack hold up at realistic volume", which needs real
rows, a real background processor and real timings. MMCA.Common answers that second question in a
separate workflow, `MMCA.Common/.github/workflows/load-tests.yml`, over
`Tests/Performance/MMCA.Common.LoadTests` (18 types, `00-inventory.md:132`; the types are rolled up in
[`group-29-testing-infrastructure.md`](group-29-testing-infrastructure.md)).

- **Three scenarios, each a correctness assertion plus a timing bound** (`load-tests.yml:3-10`).
  `OutboxProcessor_Drains10000Messages_ExactlyOnce_AboveThroughputFloor` enqueues 10,000 messages
  in chunks of 500 and lets the **real** `OutboxProcessor`, resolved from `AddInfrastructure` as a
  hosted service, drain them, asserting exactly-once delivery and a per-engine throughput floor
  (`MMCA.Common/Tests/Performance/MMCA.Common.LoadTests/OutboxThroughputLoadTests.cs:22,25,29,35,62`).
  `PagedQueries_At100000Rows_ReturnExactRows_WithinLatencyCeilings` seeds 100,000 rows
  (`Support/PagedQueryFixture.cs:18`) and bounds the median of a first page, a deep page and a
  filtered, sorted page, and `FiftyConcurrentPagedReads_AllSucceed_P95WithinShareOfSequentialTime`
  holds the p95 of 50 concurrent paged reads to a share of the time the same 50 reads take one after
  another in the same run (`PagedQueryLoadTests.cs:24-30,33,98`).
- **One run per engine, each with its own thresholds.** The job is a matrix over `sqlite`,
  `sqlserver` and `postgresql` with `fail-fast: false`, so one engine's red never cancels the
  others' trend lines (`load-tests.yml:40-44`), and the matrix value reaches the tests as
  `MMCA_LOAD_ENGINE` (`load-tests.yml:73-74`). `LoadEngine` parses it (unset means SQLite, anything
  else unknown throws) and hands each scenario that engine's `LoadFloors`
  (`Support/LoadEngine.cs:21,73,86-93,95-102`):

  | Engine | Outbox floor (msg/s) | First / deep / filtered page median (ms) | 50-read p95 / sequential time |
  |---|---|---|---|
  | SQLite | 500 | 30 / 45 / 65 | 0.40 |
  | SQL Server | 250 | 70 / 170 / 430 | 0.75 |
  | PostgreSQL | 800 | 40 / 225 / 80 | 0.75 |

  (`Support/LoadEngine.cs:30-35,54-59,65-70`). Each set carries the measurements it was derived
  from in the comment above it: the throughput floors and page ceilings sit at about 3x the worst
  measured run, taken from 25 local runs for SQLite and from five runs (one local, four on the GitHub
  runner) for each server engine (`Support/LoadEngine.cs:23-29,37-53,61-64`). The comment also records why
  a server engine is allowed to be slower than SQLite: it pays a network round trip per statement
  the in-process driver does not. One process measures one engine, so no engine's numbers share a
  CPU or a disk with another's (`Support/LoadEngine.cs:6-9`).
- **The concurrent reads are bounded by a ratio, not by milliseconds.** Across three runner runs their
  p95 in milliseconds spread 1.8x while the ratio stayed within 0.47 to 0.54, because a slow runner slows
  both numbers (`Support/LoadEngine.cs:42-46`). Reads that only queue behind each other score about 0.95,
  so the 0.75 ceiling still fails a stack that has stopped serving reads in parallel. The test runs one
  unmeasured burst, times the 50 reads in sequence, then times the burst
  (`PagedQueryLoadTests.cs:121-134`). It is the perfgate's idea applied to latency under load: let the
  machine cancel out of the quotient.
- **Why three engines, not one.** SQLite admits one writer at a time, so its outbox number cannot
  show the contention a server engine sees (`load-tests.yml:8-9`, `Support/LoadEngine.cs:12-16`).
  The SQL Server and PostgreSQL runs drive the same scenarios through the shipped
  `SQLServerDbContext` and `PostgreSQLDbContext` against Testcontainers servers on the images the
  `sqlserver-integration` and `postgresql-integration` tiers of `ci.yml` use
  (`Support/LoadDatabaseServer.cs:21-22,67,74`), each scenario in its own freshly named database
  (`Support/LoadStack.cs:61-70`). Ubuntu runners ship a Docker daemon, so the server engines need no
  extra setup and the SQLite run starts no container (`load-tests.yml:71-72`).
- **SQLite runs on a temp file with connection pooling off.** `LoadStack` wires the framework's real
  `AddApplication` plus `AddInfrastructure` against the chosen engine (`Support/LoadStack.cs:91-92`);
  for SQLite it points them at a temp-file database with `Microsoft.Data.Sqlite` pooling off, with
  the flake rate that motivated it recorded in the comment above the setting, while the server
  engines keep their providers' default pooling, as a deployed host does (`Support/LoadStack.cs:73-82`).
- **Schedule plus manual dispatch, never a pull request.** The cron is Sunday 04:17 UTC, off-peak and
  off the top of the hour where scheduled runs queue up (`load-tests.yml:16-20`). The header states
  why it is neither in `ci.yml` nor a required check (`load-tests.yml:13-15`): the project sits
  outside `MMCA.Common.slnx`, so the solution-wide `dotnet test --solution` never discovers it, and a
  timing tier on shared runners is a trend signal, not a merge gate. It is ADR-060's refusal to gate
  on absolute latency applied from the other side: where absolute ceilings exist, they stay off the
  merge path.
- **The job keeps `ci.yml`'s posture.** Read-only `contents` permission (`load-tests.yml:22-24`), a
  non-cancelling concurrency group (`load-tests.yml:29-31`), a 30-minute timeout that bounds a hung
  processor, restore or container start against local runs of about 15 s (SQLite), 25 s
  (PostgreSQL) or 100 s (SQL Server) plus the build and image pull (`load-tests.yml:37-39`), a
  shallow checkout with `persist-credentials: false` (`load-tests.yml:46-48`), the same lock-file
  cache key as `ci.yml` (`load-tests.yml:57-61`), a `--locked-mode` restore (`load-tests.yml:63-64`)
  and a build by csproj path, like the other out-of-solution tiers (`load-tests.yml:66-68`). The run
  step executes the self-hosted test executable directly (`load-tests.yml:76`) with
  `MMCA_LOAD_RESULTS_DIR` pointing at the artifact folder (`load-tests.yml:75`, read by
  `Support/LoadResults.cs:16`).
- **A missing scenario fails.** Each scenario writes its JSON summary before asserting, and the
  "Verify every scenario reported" step requires exactly three of them (`load-tests.yml:78-84`), so a
  discovery or filter regression cannot pass as a no-op: the same anti-vacuity rule the perfgate and
  every `--minimum-expected-tests` floor enforce.
- **The results are kept as a trend.** The summaries upload on `always()` as one artifact per engine
  (`load-test-results-<engine>`), so a failing run still leaves its numbers, with a 90-day retention
  (`load-tests.yml:86-93`) so runs can be compared over time.

[Rubric §12, Performance & Efficiency]: §12 assesses whether performance is measured at realistic
volume rather than assumed; this tier measures the outbox drain and paged reads at production-like
row counts on a schedule, and keeps the absolute numbers it produces out of the merge path, where
runner noise would turn them into a flaky gate.

### The two cross-repo gates, and MMCA.Helpdesk's own CI


Two gates run a *different repo's* code than the one being changed, and both exist because a green
build in one repo has repeatedly proved nothing about the other.

**MMCA.Common's consumer canary** (`consumer-source-build`,
`MMCA.Common/.github/workflows/ci.yml:686`, named "Consumer source build (Helpdesk)" at `ci.yml:687`)
checks MMCA.Helpdesk out as a sibling (`ci.yml:736`) and builds it against **this PR's** framework
source (`ci.yml:798`), so a breaking public-API change reds here rather than after a release plus a
lockstep sweep. Helpdesk is the right canary precisely because it is
minimal: no database and no GitHub Packages token, and its committed `local.props` already swaps the
`MMCA.Common.*` package references for project references into `../MMCA.Common/Source`. The job also
proves the framework's **migration** path end to end, starting an ephemeral SQL Server
(`ci.yml:772`), applying the consumer's real EF migrations to it (`ci.yml:860`) and then asserting the
migrations were recorded and the schema exists (`ci.yml:879`), and it runs the seed's suite with a
floor of `40` (`ci.yml:805`), far below the `235` that Helpdesk's own CI holds over the same solution
(`MMCA.Helpdesk/.github/workflows/ci.yml:151`): the two floors are set independently. The same-name-branch resolution step described below has its Common-side
twin here (`ci.yml:719`).

**MMCA.Helpdesk's own `ci.yml`** is the other half of that pair, and it is deliberately small. It runs
on pull requests and pushes to `main` (`MMCA.Helpdesk/.github/workflows/ci.yml:3-7`). A `changes`
job (line 32) classifies the changed paths, and the `build-and-test` job (line 74) checks MMCA.Common
out as a source companion (line 109), installs the Aspire CLI through the shared `aspire-cli` action
(lines 136-137) and runs the whole seed solution with no database:
`dotnet test --solution MMCA.Helpdesk.slnx -c Release --no-build --minimum-expected-tests 235`
(line 151). The floor is about 95 percent of the 248 tests measured across the four test projects,
rounded down, and it catches a project dropped from the solution or a partial discovery loss, which
MTP's exit 8 does not (lines 143-147). The same job then runs an EF model-drift gate,
`dotnet ef migrations has-pending-model-changes` against the committed snapshot, which needs no
database (lines 161-176). The header comment states the boundary the seed keeps (lines 9-12): domain plus
architecture run headless here, and the Aspire round-trip is not run at all.

The step worth reading is **"Resolve MMCA.Common ref (same-name branch, else main)"** (line 91). Both
repos gate on the other's `main`, so a breaking framework change and its consumer adaptation would
deadlock each other: neither PR can go green alone. The convention resolves it without a bypass. Name
the adaptation branch here identically to the framework branch, and this step builds against that
branch instead of `main` (resolution at lines 101-105; the branch name reaches the script through `env`, never through a
template substitution, lines 93-98). No match means `main`, so the
normal case costs nothing.

A second job, `template-smoke` (line 192), is not redundant with the first, and the comment above it
says why in two numbered points (lines 178-191). This repo **is** the source of the `MMCA.Templates`
`dotnet new` pack, so there is no second copy to drift; `build-and-test` builds in **local-source**
mode against MMCA.Common's `main`, while a generated app builds in **package** mode against a
released version from nuget.org, and a source-mode build can pass where a package-mode Release build
fails on an analyzer. The job therefore checks out no MMCA.Common at all (its one checkout, lines 196-198, is this repository), which is
exactly the credential-free public install path being proven, and runs `build/templates/smoke.ps1`
(line 217). That script packs the template, installs it, generates three deliberately different apps
and restores, builds and tests each, then sweeps the generated tree for residual `Helpdesk` / `Ticket`
tokens, because `sourceName` and the symbol replacements run as separate passes and a token nested
inside another (`Ticket` inside `Tickets`) is where a rename silently half-applies
(`MMCA.Helpdesk/build/templates/smoke.ps1:13`, case rationale at lines 77-101). A fourth job, `postgresql-canary` (line 230), generates a
PostgreSQL app from the template and migrates it against a real server; it is advisory
(`continue-on-error`, line 239) and deliberately kept out of branch protection (lines 224-227).
[Rubric §33, Developer Experience & Inner Loop]: §33 assesses the friction of adopting and working in
the codebase; a template that generates an app which does not build is the highest-friction failure
this workspace can ship, and this is the gate that catches it.

### Coverage floors

Coverage is enforced as floors inside the test jobs, not reported as a number, and every floor is
scoped so it measures the code it claims to measure. A job named `coverage` is not by itself a floor:
in ADC and Store the required `coverage` context is report-only, merging the tiers into one report
with no threshold step (`MMCA.ADC/.github/workflows/deploy.yml:1184-1220`,
`MMCA.Store/.github/workflows/deploy.yml:896`), and the floors below run in `build-and-test` and
`integration-tests`. MMCA.Common's `coverage` job is the one that carries a floor itself.

- **MMCA.Common:** the `coverage` job (`MMCA.Common/.github/workflows/ci.yml:599`) merges the tiers
  with ReportGenerator (`ci.yml:623`) and fails if the **unit tier drops below 68.3% line coverage**
  (`ci.yml:659`). It gates the
  unit tier rather than the merged report because the gallery E2E tier dilutes it, and it excludes
  generated code (`*.generated.cs` / `*.g.cs`) because source generators emit large uncovered files
  that otherwise tank the number: 45.3% raw versus 61.9% hand-written on the run that prompted the
  filter (`ci.yml:638-643`, assembly and file filters applied at `ci.yml:656`). It runs only when
  `build-and-test` succeeded, so an upstream failure does
  not add a confusing secondary coverage failure (`ci.yml:645-647`).
- **MMCA.ADC:** two floors run inside `build-and-test`, both PR-only. The global unit-tier floor sits
  at **55.5%** (`MMCA.ADC/.github/workflows/deploy.yml:547`), measured over **ADC's own code only**.
  The comment above it is the part worth reading: the raw cobertura also
  instruments the consumed framework assemblies (tested in their own repo, near 0% here), plus the
  service hosts and the protobuf-dominated contracts assemblies, and leaving them in deflated the
  number to something that measured nothing (26.8% raw, then 52.8% versus 62.5% filtered after the
  service-host assemblies appeared). The assembly filter is what makes the floor mean what it says,
  and it is one line: `+MMCA.ADC.*;-*.Tests;-MMCA.ADC.*.Service;-MMCA.ADC.*.Contracts`
  (`deploy.yml:545`). A second, tighter floor gates **Application-layer branch coverage at 77.5%**
  (`deploy.yml:583`) over `+MMCA.ADC.*.Application` only (`deploy.yml:574`), because the repo-wide
  average is dominated by UI, Infrastructure and generated code, and because the business decisions
  it wants to measure are branches rather than lines (`deploy.yml:553-559`); the floor sits about two
  points under the 79.7% branch coverage measured on the full unit tier, so ordinary churn does not
  trip it while a real regression does (`deploy.yml:561-564`). It carries its own
  anti-vacuity guard: if the filtered report covers fewer than four assemblies (Conference,
  Engagement, Identity, Notification) the step fails outright, on the grounds that a filter matching
  nothing would make the floor pass vacuously (`deploy.yml:576-580`). A third floor runs in
  `integration-tests`: the integration tier's line coverage must stay at or above **42.5%**
  (`deploy.yml:1168`).
- **MMCA.Store:** the same three floors. The unit-tier line floor sits at **51.6%**
  (`MMCA.Store/.github/workflows/deploy.yml:428`) and Application-layer branch coverage at **72.8%**
  (`deploy.yml:461`), both in `build-and-test`, and an Infrastructure plus API integration line floor
  of **33.0%** runs in `integration-tests` (`deploy.yml:882`).
- **MMCA.Helpdesk has no coverage floor at all**, and that is consistent with what it is. The seed's
  job is to be readable and adoptable, so its CI asserts that the suite builds and runs
  above a test-count floor of `235` (`MMCA.Helpdesk/.github/workflows/ci.yml:151`) rather than holding a percentage a reader would have
  to maintain while learning the framework.

**The risk ratchet beside the floors (ADR-147).** A floor is an average, so a well-covered codebase can
absorb a new, complex, untested method without moving it. `coverage-risk` asks the per-method question
instead, and it is a required check in both MMCA.Common (`MMCA.Common/CONTRIBUTING.md:72-74`) and
MMCA.ADC (`MMCA.ADC/CONTRIBUTING.md:43`):

- **New risk only, against a committed baseline.** It merges the unit and integration coverage and fails
  on a method above CRAP 30 that is missing from `.github/coverage-baselines/crap.txt`, or on a baselined
  method whose score rose (`MMCA.Common/.github/workflows/ci.yml:661-667`, job at `ci.yml:668`, ratchet
  step at `ci.yml:695-704`). Existing debt is recorded rather than forgiven, and it cannot grow unnoticed.
- **It is a separate job on purpose.** If the integration tiers were in the `coverage` job's `needs`, a red
  one would skip `coverage`, and a skipped required check posts green. `coverage-risk` runs with
  `if: always()` instead (`ci.yml:670`), so a red tier shows up as missing coverage, which can turn this
  check red: fix or re-run the tier first.
- **ADC adds a second ratchet for entry points.** Its job is pull-request-only
  (`MMCA.ADC/.github/workflows/deploy.yml:1229-1231`) and also fails on a controller action, a gRPC service
  method or an integration-event handler that has 0% coverage in the **integration** report and is not in
  `entrypoints.txt` (`deploy.yml:1222-1228`, step at `deploy.yml:1260-1272`). A unit test that calls a
  handler directly does not prove that a request can reach it. MMCA.Store runs the same two ratchets
  (`MMCA.Store/.github/workflows/deploy.yml:998`, `:1023`, `:1033`).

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
| §12 Performance & Efficiency | §7 the ADR-060 benchmark baseline gate and the weekly load tier |
| §13 Observability & Operability | §4 ObservabilityConventionTests alert-to-runbook pairing, and AppHostBicepParityTests turning an unresolvable service name into a build failure |
| §14 Testability & Test Strategy | §1 CI filter rationale, §2 project layout, §5 integration strategy, §7 the AI scoring evaluation gate, the coverage floors and the coverage risk ratchet |
| §17 DevOps & Deployment | §1 two-filter CI rationale and the complementary deploy gates, §4 the AppHost/Bicep topology parity gate, §7 the tier-to-gate map |
| §21 Accessibility (a11y) | §3 AxeOptions and AssertNoAccessibilityViolationsAsync, §5 E2E strategy, §7 the ADR-063 gate |
| §22 Responsive & Cross-Browser | §3 PlaywrightFixture engine selection, §5 the alternating-engine nightly |
| §28 Front-End Testing & Quality | §2 UI/E2E project layout, §3 Testing.E2E and Testing.UI packages, §6 bUnit example |
| §29 Resilience | §3 GracefulShutdownTestsBase |
| §30 Compliance, Privacy & Data Governance | §4 PiiConventionTests + PiiErasureContractFitnessTests, DataResidencyTests |
| §32 Dependency & Supply-Chain | §4 DependencyVersionTests, §6 Example A |
| §33 Developer Experience & Inner Loop | §1 MTP filter syntax, self-hosted test binaries; §7 the consumer canary, the same-name-branch convention that keeps it from deadlocking, and the template generation smoke |
| §34 Architecture Governance & Documentation | §4 overall fitness-function framing |

---

## Cross-links

- Primer: [`00-primer.md#5-the-solution--test-layout`](00-primer.md#5-the-solution--test-layout)
 , solution files, MTP runner, slnx-excluded UI projects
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
