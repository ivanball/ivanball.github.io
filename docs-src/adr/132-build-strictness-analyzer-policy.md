# ADR-132: Build Strictness: Analyzers at Error Severity, a Shared Baseline, and CI Test Floors

## Status
Accepted (2026-10-07). The policy predates this record: all four .NET repos have built this way for
some time, and this is the first written decision for it rather than the start of the practice.
Revised 2026-10-21: the four repos now pin identical analyzer versions (the pins stay per repo),
Common's source-only PublicApiAnalyzers group is recorded, and the props, workflow and coverage-gate
anchors are re-pointed.
Revised 2026-10-26: Meziantou moves to `3.0.317` in all four repos, Common's AWS LocalStack and
Google Cloud emulator floors are recorded, and the props and workflow anchors are re-pointed.
Revised 2026-10-28: anchors refreshed after a 32-line shift in Common's `ci.yml` moved the floor
and coverage-gate lines, and the baseline comparison run is re-dated.
Revised 2026-11-23: three analyzer pins move (StyleCop now stable `1.3.180`), Common's unit floor is
per framework leg (`11250`) with `22500` on the release run, four Common job floors move (two lower,
two higher), both
consumers gain integration-tier coverage floors and Store's line filter drops the service hosts, the
comparison script runs three checks, and the pin-divergence report in `/nuget-audit` is recorded.
Revised 2026-12-06: Meziantou moves to `3.0.344` in all four repos, the ADC, Store and Helpdesk unit
and integration count floors and several Common job floors rise, the ADC and Store browser E2E runs
now carry a count floor, Common's RabbitMQ and Azure Service Bus emulator floors are recorded, the
comparison script no longer passes (the consumer props block differs), and the props, `.editorconfig`
and workflow anchors are re-pointed.
Revised 2026-12-08: SonarAnalyzer moves to `10.38.0.16364` in Common, ADC and Store (Helpdesk
stays on `10.37.0.15768`), and the props and workflow anchors are re-pointed.
Revised 2026-12-18: Meziantou, Threading and Roslynator move and Helpdesk's SonarAnalyzer catches
up, so all five shared analyzer pins match in the four repos, and the CRAP-score ratchet is recorded
as a required check in Common, ADC and Store.
Revised 2026-12-26: Common's unit coverage floor and ADC's unit line floor rise to about two points
under what CI measures.
Revised 2027-01-01: Common's container-backed jobs set their floor to the exact test count over both
frameworks (two of the seven lag it), a third run without a count floor is recorded, the builds that
skip the analyzers are named, both consumer coverage filters drop the migrations assemblies, and the
two ways Common packages share internal helpers (linked source files and `InternalsVisibleTo` grants)
are recorded.

## Context
Four repos (`MMCA.Common`, `MMCA.ADC`, `MMCA.Store`, `MMCA.Helpdesk`) share one framework, one set of
conventions, and a large share of their code is written or edited by agents. A convention that lives
only in prose is applied unevenly; a convention the compiler enforces is applied on every build. Two
gaps follow from that. First, a warning that does not fail the build is a warning nobody reads, and
four repos with four slightly different rule sets mean that code which is clean in one repo fails in
another when it moves. Second, a green CI run proves only that the tests which ran passed: a broken
filter, a discovery failure, or a deleted test project can turn a suite into zero tests and still
report success, and coverage can erode one untested change at a time with no single PR looking
responsible.

Several existing records already lean on this posture without stating it:
[ADR-015](015-architecture-fitness-functions.md) (fitness tests as executable conventions),
[ADR-049](049-library-configureawait-policy.md) (CA2007 is only meaningful because it errors),
[ADR-109](109-feature-by-folder-convention.md) (IDE0130 under TreatWarningsAsErrors), and the other CI
gates ([ADR-060](060-performance-regression-gate.md), [ADR-063](063-accessibility-conformance-gate.md),
[ADR-092](092-web-vitals-budget-gate.md)). This record states the policy they assume.

## Decision
1. **Warnings are errors, for the compiler and for code analysis alike.** Every repo's root
   `Directory.Build.props` sets `TreatWarningsAsErrors` and `CodeAnalysisTreatWarningsAsErrors` to
   `true` (`MMCA.Common/Directory.Build.props`; `MMCA.ADC/Directory.Build.props`; `MMCA.Store/Directory.Build.props`; `MMCA.Helpdesk/Directory.Build.props`).
   All four also pin `AnalysisLevel` to `latest`, set `AnalysisMode` to `All` and turn on
   `EnforceCodeStyleInBuild` (`MMCA.Common/Directory.Build.props`; `MMCA.ADC/Directory.Build.props`; `MMCA.Store/Directory.Build.props`; `MMCA.Helpdesk/Directory.Build.props`), so IDE-only style rules run in the
   command-line build too.
2. **Five third-party analyzer packages run on every project in the strict build.** Meziantou,
   Microsoft.VisualStudio.Threading, Roslynator, SonarAnalyzer and StyleCop are referenced from the
   root props of each repo (`MMCA.Common/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`, `MMCA.Store/Directory.Build.props`, `MMCA.Helpdesk/Directory.Build.props`). Two kinds of project are outside it. Docker Compose
   `.dcproj` projects are excluded by the condition on that item group
   (`MMCA.Common/Directory.Build.props`, `MMCA.ADC/Directory.Build.props`, `MMCA.Store/Directory.Build.props`, `MMCA.Helpdesk/Directory.Build.props`), because they
   have no compiler to run an analyzer in. Common adds a sixth analyzer,
   Microsoft.CodeAnalysis.PublicApiAnalyzers (the RS0016/RS0017 public API baseline), only on its
   `Source` projects, never on a `.dcproj` and never on `MMCA.Common.UI.Maui` (`MMCA.Common/Directory.Build.props`). Common's two build tools, the FACTS generator and the perf
   gate, are isolated from the strict build through `MMCA.Common/build/Directory.Build.props`
   (`MMCA.Common/build/facts/facts.csproj`) and turn off `TreatWarningsAsErrors`,
   `EnforceCodeStyleInBuild` and `RunAnalyzers` (`MMCA.Common/build/facts/facts.csproj`, `MMCA.Common/build/perfgate/perfgate.csproj`). The packages are pinned
   through Central Package Management (`MMCA.Common/Directory.Packages.props`, PublicApiAnalyzers; `MMCA.ADC/Directory.Packages.props`; `MMCA.Store/Directory.Packages.props`; `MMCA.Helpdesk/Directory.Packages.props`). The pins are per repo and are not required to
   match; as of 2027-01-01 all four carry the same version of each of the five shared packages.
   Some CI builds of code that another job already analyzed turn the analyzers off
   (`RunAnalyzers=false`); the Build time trade-off names them.
3. **Every analyzer diagnostic defaults to error severity.** The shared `.editorconfig` block sets
   `dotnet_analyzer_diagnostic.severity = error` (`MMCA.Common/.editorconfig`, the same line in
   `MMCA.ADC/.editorconfig`, `MMCA.Store/.editorconfig` and `MMCA.Helpdesk/.editorconfig`);
   individual rules are then relaxed or disabled by name, with the reason beside them, rather than
   the default being lowered.
4. **One analyzer baseline, shared above a marker.** Each repo's root `.editorconfig` states the
   contract at its head (`MMCA.Common/.editorconfig`) and carries the `# REPO-SPECIFIC DELTAS`
   marker in all four files (`MMCA.ADC/.editorconfig`, `MMCA.Store/.editorconfig`, `MMCA.Helpdesk/.editorconfig`). Everything above the marker is meant to be identical across
   the four repos; per-repo overrides go below it.
5. **The shared block is checked by a script, and an edit to it triggers a reminder.**
   `Tools/Scripts/compare-analyzer-config.ps1` (workspace root) reads all four files as lines, finds the
   marker (an error when it is missing), keeps the lines above it, compares each slice against Common's with
   `Compare-Object`, and flags a line that appears on one side only. The same script runs two more checks: an
   ordered, case-sensitive comparison of the shared block between the BEGIN and END SHARED CONSUMER BUILD
   BASELINE markers in the ADC and Store `Directory.Build.props`, and whole-file identity, line endings
   ignored, of `global.json` in all four repos and of `Directory.Build.targets`, `nuget.config` and
   `local.props.template` in ADC and Store. Any of the three failing exits `1`, otherwise it exits `0`. A run
   on 2026-12-18 fails: the `.editorconfig` and whole-file checks pass, but the consumer props block differs
   in one place, a comment that reads differently in ADC and Store (`MMCA.ADC/Directory.Build.props`,
   `MMCA.Store/Directory.Build.props`). The `.editorconfig` check is line-set equality, not byte equality:
   reading by line drops line endings, and a default `Compare-Object` is case-insensitive and does not compare
   line order, so a CRLF/LF difference, a case-only change or a reordered block passes. The contract header
   says as much: the block "holds the same lines" and the check "ignores case and line order"
   (`MMCA.Common/.editorconfig`), and the note under the marker qualifies its own "byte-identical" the same
   way. The post-edit hook does not run the script itself: on an edit to any of the four `.editorconfig` files
   it emits a FOLLOW-UP REQUIRED message naming the script and the obligation to mirror an above-marker change
   (`.claude/hooks/post-edit-followups.sh`), and it emits a similar message for the ADC and Store shared build
   files.
6. **CI asserts a minimum test count, so an empty run fails.** The solution-wide unit runs carry
   `--minimum-expected-tests`. Common runs its unit suite once per framework leg (`build-and-test-tfm`, matrix
   `net10.0`/`net11.0`, `MMCA.Common/.github/workflows/ci.yml`) with a per-leg floor of `11250`, and its
   release run covers both frameworks in one pass with `22500` (`MMCA.Common/.github/workflows/release.yml`).
   ADC carries `6800` on its `net11.0` unit run (`MMCA.ADC/.github/workflows/deploy.yml`) and again on its
   `net10.0` leg, Store `4450` (`MMCA.Store/.github/workflows/deploy.yml`), Helpdesk `235`
   (`MMCA.Helpdesk/.github/workflows/ci.yml`). The integration tiers carry their own (ADC `650` at
   `MMCA.ADC/.github/workflows/deploy.yml`, Store `350` at `MMCA.Store/.github/workflows/deploy.yml`, and
   Helpdesk `1` in the `integration-tests` job of `MMCA.Helpdesk/.github/workflows/ci.yml`, which is advisory
   because it sets `continue-on-error`), as do Common's gallery E2E (`ci.yml`, `145`) and AppHost (`1`) jobs,
   Common's Helpdesk canary (`ci.yml`, `40`), ADC's AppHost tests
   (`MMCA.ADC/.github/workflows/apphost-tests.yml`, `1`), both consumers' cross-service jobs (ADC `11` and
   `3`, `MMCA.ADC/.github/workflows/cross-service-tests.yml`; Store `6` and `2`,
   `MMCA.Store/.github/workflows/cross-service-tests.yml`) and both consumers' browser E2E runs (ADC `223`,
   `MMCA.ADC/.github/workflows/e2e.yml`; Store `165`, `MMCA.Store/.github/workflows/e2e.yml`). These
   values are as of 2027-01-01. Common's seven container-backed jobs (Redis, PostgreSQL, SQL Server, RabbitMQ,
   AWS LocalStack, Google Cloud emulator and Azure Service Bus emulator, all in
   `MMCA.Common/.github/workflows/ci.yml`) follow a stricter rule: the floor is meant to be the exact test case
   count of the project over both target frameworks, because one run covers both, so losing one test or one
   framework fails the job, and adding a test means raising the floor by two in the same PR. Nothing enforces
   that last step, and as of 2027-01-01 two of the seven lag: SQL Server floors at `74` and runs 88 tests, and
   Redis floors at `36` and runs 38. Losing a whole framework still fails both. Three runs carry no count floor,
   the first two deliberately. ADC's live AI judge has none because without its API key every case
   skips (`MMCA.ADC/.github/workflows/deploy.yml`), while the gating golden-replay and prompt-contract step in
   the same job keeps a floor of `1` (`MMCA.ADC/.github/workflows/deploy.yml`). Common's weekly load tier runs
   its test executable with no `--minimum-expected-tests` (`MMCA.Common/.github/workflows/load-tests.yml`) and
   instead checks that all three scenario summaries were written; it is not a merge gate. Common's
   `documented-commands-es` job (`MMCA.Common/.github/workflows/ci.yml`) runs the build and test commands of
   `CONTRIBUTING.md` as written, on a Spanish system and over both frameworks; it is not a required check, and
   the floored framework legs stay the gate.
7. **CI enforces line-coverage floors per tier, not on the merged report.** Common gates the unit,
   architecture and bUnit tier with generated code excluded at `88.5` percent
   (`MMCA.Common/.github/workflows/ci.yml`, the floor and comparison on one line), merging the two
   per-framework unit reports first, and says why the merged all-tier report is not used: the gallery E2E tier
   dilutes it. ADC gates its own code (filtered to `MMCA.ADC.*` minus the test, `*.Service` host,
   `*.Contracts` and `MMCA.ADC.Migrations.*` assemblies, the last being EF-generated code apart from a
   design-time context factory in each, `MMCA.ADC/.github/workflows/deploy.yml`) at `79.5` percent line coverage and adds
   an Application-layer branch floor of `77.5` percent, which also fails when the report covers fewer than
   four Application assemblies; both run on the `net11.0` unit leg only. Store does the same over
   `MMCA.Store.*` minus tests, the `*.Service` hosts, `*.Contracts` and `MMCA.Store.Migrations.*`
   (`MMCA.Store/.github/workflows/deploy.yml`, each exclusion explained) at `51.6` percent line and `72.8`
   percent Application-layer branch, which also fails when the report covers fewer than three Application
   assemblies. Both consumers also gate the integration tier on an Infrastructure+API line floor (ADR-147):
   ADC `42.5` percent (`MMCA.ADC/.github/workflows/deploy.yml`, at least six assemblies), Store `33.0` percent
   (`MMCA.Store/.github/workflows/deploy.yml`, at least five assemblies). Every consumer floor fails closed
   when its coverage file is missing (`MMCA.ADC/.github/workflows/deploy.yml`;
   `MMCA.Store/.github/workflows/deploy.yml`). Common, ADC and Store also run a CRAP-score risk ratchet,
   `coverage-risk`, over their unit and integration reports (`MMCA.Common/.github/workflows/ci.yml`, job,
   step; `MMCA.ADC/.github/workflows/deploy.yml`, step; `MMCA.Store/.github/workflows/deploy.yml`, step). It
   is a required status check on `main` in all three, but it fails on new risk rather than on a percentage, so
   it is outside this floor policy and belongs to [ADR-147](147-test-gaps-risk-ratchets-and-traceability.md).
   Helpdesk has no coverage floor in its CI. The values are configuration and change by ratchet; current test
   counts and measured coverage belong to `MMCA.Common/FACTS.md` and are not restated here.
8. **An internal helper that several Common packages need has one source and stays internal.** It is shared in
   one of two ways: a linked source file, or an `InternalsVisibleTo` grant from the package that owns it. A
   linked file lives under `MMCA.Common/Source/Build`, declares an `internal` type, and is compiled into each package
   that uses it by a `Compile Include` with a `Link` in that package's project file. No package is published for
   it and it adds nothing to the public API baseline. `MMCA.Common.Infrastructure.csproj`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure`) shows most of the set: the scan and decorate helpers
   (`DependencyInjection/ServiceCollectionDecoration.cs`), the Redis helpers (`Redis/RedisCounterScript.cs`,
   `Redis/RedisOutageCircuit.cs`, `Redis/RedisTimeoutDefaults.cs`), the JWT algorithm lists and key loader
   (`Auth/JwtAlgorithms.cs`, `Auth/JwtKeyMaterial.cs`), the client address key
   (`RateLimiting/ClientAddressKey.cs`) and the four `Logging` files that keep database values out of logs. The
   other files are two more rate-limit types (`RateLimiting/RemainingWindowFixedWindowRateLimiter.cs`,
   `RateLimiting/RetryAfterRejection.cs`), `Text/InvisibleText.cs` and `MailDev/MailDevDefaults.cs`.
   [ADR-019](019-rate-limiting.md) and [ADR-088](088-gateway-edge-responsibilities.md) describe what the
   rate-limit files do. The grant serves a package that already references the owner:
   `MMCA.Common.Infrastructure` grants `MMCA.Common.Aws`, `MMCA.Common.Azure` and `MMCA.Common.Gcp` its
   `TransportFailure` classification, and `MMCA.Common.Domain` grants `MMCA.Common.Application` its
   `ParameterReplacer` visitor, each with the reason in the owner's project file.

## Rationale
- **Errors are feedback that cannot be skipped.** An analyzer error sits inside the build loop, names
  the rule and the line, and needs no reviewer, which makes it the cheapest available enforcement for
  a convention and the one an agent cannot route around by not noticing.
- **Error-by-default with named relaxations keeps the exceptions visible.** Starting from
  `dotnet_analyzer_diagnostic.severity = error` means every rule that does not apply here is turned
  off by name with a reason, so the exception list is reviewable rather than implied by silence.
- **One baseline makes code portable across the four repos.** Code moved from a consumer into Common
  (or copied from the Helpdesk template into a new app) meets the same rules on arrival, and a fix
  for an analyzer finding is the same fix everywhere.
- **A mechanical comparison beats a remembered one.** A changed or missing rule line in an 800-line
  file is invisible to a reader; `compare-analyzer-config.ps1` makes it a one-command check with an
  exit code. Its `.editorconfig` check covers line content, not case, order or line endings; the
  props-block check is ordered and case-sensitive, and the whole-file check is
  case-sensitive with line endings ignored.
- **Count floors turn "zero tests ran" into a failure.** A discovery or filter breakage is otherwise
  indistinguishable from a passing suite.
- **Per-tier coverage is the stable number to gate.** A unit or integration floor moves with code
  that tier tests, not with how much of the UI an E2E gallery happened to exercise, so a drop is a
  real regression.
- **A linked file shares code without adding a dependency.** It keeps `MMCA.Common.Gateway` and
  `MMCA.Common.AI` free of any MMCA reference (the remarks in
  `MMCA.Common/Source/Build/RateLimiting/RemainingWindowFixedWindowRateLimiter.cs` and the comment in
  `MMCA.Common/Source/Core/MMCA.Common.AI/MMCA.Common.AI.csproj`), and it serves packages in different
  layers without making a small helper a public type of a shared package
  (`MMCA.Common/Source/Build/Redis/RedisCounterScript.cs`).
- **A grant keeps one type where the reference already exists.** The consuming package uses the owner's
  compiled type instead of its own copy, and the public surface does not grow. It is safe between packages
  that ship in lockstep ([ADR-016](016-lockstep-versioning-masstransit-pin.md)), the reason
  `MMCA.Common.Infrastructure.csproj` gives.

## Trade-offs
- **Build time.** Five analyzer packages plus code-style enforcement lengthen every local build and every CI
  build that runs them. Several CI builds turn the analyzers off, on the ground that a required job already
  ran them on the same code: Common's release build (`MMCA.Common/.github/workflows/release.yml`), the
  `wasm-payload-budget` pull request job in ADC and Store (each repo's `deploy.yml`), and, on `main` only, the
  ADC and Store image publishes (`deploy.yml`, through the `RUN_ANALYZERS` build argument of the Dockerfiles),
  the ADC and Store browser E2E builds (`e2e.yml`) and Store's cross-service and Service Bus emulator builds
  (`MMCA.Store/.github/workflows/cross-service-tests.yml`). An analyzer finding therefore surfaces in the
  job that ran them, not in those. Store's AppHost is the gap: no required job compiles
  `MMCA.Store/Source/Hosting/MMCA.Store.AppHost` (it is in neither CI solution filter, and no project the
  required jobs build references it), so on `main` an analyzer finding there surfaces in no job, only in a
  local build or an `e2e.yml` run dispatched from another branch. ADC's required job covers its AppHost by
  building `MMCA.ADC.AppHost.OutageTests`, which references it.
- **A linked file is a separate type in every assembly.** Each package holds its own copy of the type and of its
  static state: `RedisOutageCircuit` opens independently in `MMCA.Common.Infrastructure` and in
  `MMCA.Common.API`. Code that must recognize the other assembly's copy cannot use a type check, so
  `ValueWithholdingLogging.IsWrapper` (`MMCA.Common/Source/Build/Logging/ValueWithholdingLogging.cs`) compares
  the type's full name.
- **Suppression pressure.** Error severity makes suppressing a rule the fastest way to green, and a
  suppression added to make something pass looks the same in a diff as a deliberate relaxation. The
  defense is review of `.editorconfig` and `NoWarn` changes, not this policy.
- **CI-only analyzer failures.** Local `local.props` source mode can build green while package-mode
  CI fails on an analyzer, so a green local build is not proof of a green CI run, and some changes
  need a CI round-trip to surface their findings.
- **A shared-block edit is a four-repo change.** Any edit above the marker must be mirrored into the
  other three repos, each through its own PR, or `compare-analyzer-config.ps1` reports drift. The
  hook only reminds; it does not block.
- **Analyzer pins can drift between repos.** The baseline is shared but the package versions are
  pinned per repo, so a bump in one repo lets a rule behave differently there until the others
  follow. All five pins match today, kept aligned by the one-pass bump rule in `/nuget-audit`
  (`.claude/commands/nuget-audit.md`, with the analyzer group a lockstep family). Its
  inventory script reports cross-repo version divergence per package
  (`Tools/Scripts/nuget-audit-inventory.ps1`, count printed), but only when the audit
  runs it on demand (`.claude/commands/nuget-audit.md`): no CI gate or schedule compares the pins.
  Common's Dependabot `analyzers` group (`MMCA.Common/.github/dependabot.yml`) can move
  Common's pins ahead of the consumers between audits.
- **Floors lag and can be gamed.** A count floor set below the real count lets a large deletion pass
  (Common's container-backed jobs aim to avoid this with an exact count, at the cost of an edit for every added
  test; where that edit was missed, in the SQL Server and Redis jobs, the slack is back),
  a coverage floor kept two points under the measured value absorbs small regressions, and both rise
  only when someone ratchets them. A count floor can also be lowered on purpose, in the PR that
  deletes tests (`MMCA.Common/.github/workflows/ci.yml`, and the same wording for ADC's browser
  E2E at `MMCA.ADC/.github/workflows/e2e.yml`). Coverage measures lines executed, not behavior asserted, so a test
  that runs code without checking it raises the number. Floors are also uneven: ADC's live AI judge,
  Common's weekly load tier and Common's non-required `documented-commands-es` job carry no count floor (the
  load tier counts scenario summaries instead), and Helpdesk's coverage is not gated.

## Revision (2026-10-21)
Re-verified against current source. The policy is unchanged: warnings as errors, five analyzer packages on
every non-`.dcproj` project except Common's `build/` tools (`MMCA.Common/build/Directory.Build.props`,
`MMCA.Common/build/facts/facts.csproj`), error-by-default severity, the shared `.editorconfig` block above the
marker, and the same test-count and coverage floor values. What moved is the analyzer pin picture and one
unrecorded Common analyzer.

1. The analyzer pins now match in all four repos: Meziantou `3.0.315`, Threading `18.12.1`,
   Roslynator `5.0.1`, SonarAnalyzer `10.35.0.4138`, StyleCop `1.2.0-beta.556`
   (`MMCA.Common/Directory.Packages.props`; `MMCA.ADC/Directory.Packages.props`; `MMCA.Store/Directory.Packages.props`; `MMCA.Helpdesk/Directory.Packages.props`).
   The pins stay per repo, so Decision 2 drops the divergence example and the Trade-offs bullet now
   describes drift as a possibility rather than a current state.
2. Common's `Source` projects (not `.dcproj`, not `MMCA.Common.UI.Maui`) also reference
   Microsoft.CodeAnalysis.PublicApiAnalyzers (`MMCA.Common/Directory.Build.props`, pinned
   `5.6.0` at `MMCA.Common/Directory.Packages.props`); Decision 2 now records it.
3. In ADC's AI evaluation job the gating golden-replay and prompt-contract step carries
   `--minimum-expected-tests 1` (`MMCA.ADC/.github/workflows/deploy.yml`); only the live judge
   omits it. The ADC Application-layer branch floor also fails closed on a missing file and when fewer than four assemblies are covered.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The policy and every floor value are unchanged: warnings as errors, five
analyzer packages on every non-`.dcproj` project, Common's source-only PublicApiAnalyzers group,
error-by-default severity, the shared `.editorconfig` block above the marker, count floors Common `2000`, ADC
`5000`, Store `2650`, Helpdesk `1`, and coverage floors `68.3`, `55.5`/`77.5` and `51.6`/`72.8`. What moved is
one analyzer pin and two Common floored jobs not yet listed.

1. Meziantou.Analyzer is now `3.0.317` in all four repos
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`); the other
   four pins are unchanged and still identical, so Decision 2 records `3.0.317`.
2. Common's CI also floors its AWS LocalStack job (`--minimum-expected-tests 14`, `MMCA.Common/.github/workflows/ci.yml`) and its Google Cloud emulator job (`14`);
   Decision 6 now lists both.
3. PublicApiAnalyzers is pinned at `5.6.0` in `MMCA.Common/Directory.Packages.props`.

## Revision (2026-10-28)
Re-verified against current source. The policy and every floor value are unchanged: count floors Common `2000`
(`MMCA.Common/.github/workflows/ci.yml`, `release.yml`), gallery E2E `1`, Helpdesk canary `40`, Redis `15`,
PostgreSQL `11`, SQL Server `3`, AWS LocalStack `14`, Google Cloud emulator `14`, AppHost `1`, and the Common
unit-tier coverage floor `68.3`.

1. `Tools/Scripts/compare-analyzer-config.ps1` reported the shared baseline identical across the four repos on
   2026-10-28 (exit `0`). Decision 5 now records that run in place of the 2026-10-07 one.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The policy shape is unchanged: warnings as errors, five analyzer packages
on every non-`.dcproj` project, Common's source-only PublicApiAnalyzers group, error-by-default severity, the
shared `.editorconfig` block above the marker, count floors on every gating suite except browser E2E and the
live AI judge, and the line and branch floors `68.3`, `55.5`/`77.5` and `51.6`/`72.8`. What moved is three
analyzer pins, the Common unit floor, four Common job floors, the consumer coverage gates, and the comparison
script and hook.

1. The analyzer pins now read Meziantou `3.0.342`, SonarAnalyzer `10.37.0.15768` and StyleCop
   `1.3.180` (a stable release, no longer a beta) in all four repos, Threading and Roslynator
   unchanged (`MMCA.Common/Directory.Packages.props`; `MMCA.ADC/Directory.Packages.props`; `MMCA.Store/Directory.Packages.props`; `MMCA.Helpdesk/Directory.Packages.props`). Decision 2 records them.
2. Common's unit suite now runs once per framework (`MMCA.Common/.github/workflows/ci.yml`) with a per-leg floor of `11250`, while `release.yml` keeps a combined floor of
   `22500` (`MMCA.Common/.github/workflows/release.yml`). The coverage gate merges the two
   per-framework unit reports (`ci.yml`). Decision 6 and Decision 7 now say so.
3. Common job floors changed: Redis `14` (was `15`), PostgreSQL `12` (was `11`), SQL Server `5` (was
   `3`), AWS LocalStack `13` (was `14`); Google Cloud emulator `14`, AppHost `1`, gallery E2E `1` and
   Helpdesk canary `40` are unchanged (`MMCA.Common/.github/workflows/ci.yml`). Because two of them fell, the Trade-offs bullet on
   floors now says a floor can be lowered deliberately (`ci.yml`).
4. ADC also floors its `net10.0` unit leg at `5000` (`MMCA.ADC/.github/workflows/deploy.yml`)
   and its AppHost tests at `1` (`MMCA.ADC/.github/workflows/apphost-tests.yml`); Decision 6 lists
   both.
5. Both consumers gate the integration tier on an Infrastructure+API line floor, ADC `42.5`
   (`MMCA.ADC/.github/workflows/deploy.yml`) and Store `33.0`
   (`MMCA.Store/.github/workflows/deploy.yml`), so Decision 7 is no longer unit-tier only and its
   bold lead now says the floors are per tier. Store's unit line filter now also excludes `MMCA.Store.*.Service`
   (`MMCA.Store/.github/workflows/deploy.yml`, reason).
6. `Tools/Scripts/compare-analyzer-config.ps1` now runs three checks, the `.editorconfig`
   line-set comparison plus an ordered comparison of the ADC/Store shared `Directory.Build.props`
   block and a whole-file identity check of the shared root files; it passed
   all three on 2026-11-23 (exit `0`). The post-edit hook also reminds on the ADC/Store shared build
   files (`.claude/hooks/post-edit-followups.sh`). Decision 5 records both.
7. The pin-alignment rule in `/nuget-audit` is at `.claude/commands/nuget-audit.md`, and its inventory script
   reports cross-repo divergence on demand (`Tools/Scripts/nuget-audit-inventory.ps1`); `/push-release` does
   not touch analyzer pins, so the Trade-offs bullet no longer credits it.
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The policy shape is unchanged: warnings as errors, five analyzer packages
on every non-`.dcproj` project, Common's source-only PublicApiAnalyzers group, error-by-default severity, the
shared `.editorconfig` block above the marker, Common's per-leg `11250` and release `22500` floors, and the
coverage floors `68.3`, `55.5`/`77.5`, `51.6`/`72.8`, `42.5` and `33.0`. What moved is one analyzer pin, most
consumer and several Common count floors, the browser E2E floors and the comparison result.

1. Meziantou.Analyzer is now `3.0.344` in all four repos
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`, `MMCA.Helpdesk/Directory.Packages.props`); the other
   four pins are unchanged and identical. Decision 2 records it.
2. Count floors rose: ADC unit `6800` on both legs (`MMCA.ADC/.github/workflows/deploy.yml`), Store unit `3800` (`MMCA.Store/.github/workflows/deploy.yml`), Helpdesk `235`
   (`MMCA.Helpdesk/.github/workflows/ci.yml`), ADC integration `650`
   (`MMCA.ADC/.github/workflows/deploy.yml`), Store integration `350`
   (`MMCA.Store/.github/workflows/deploy.yml`), Common gallery E2E `145`
   (`MMCA.Common/.github/workflows/ci.yml`), PostgreSQL `20` and AWS LocalStack `18`, and the cross-service jobs ADC `11`/`3`
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml`) and Store `6`/`2`
   (`MMCA.Store/.github/workflows/cross-service-tests.yml`). Redis `14`, SQL Server `5`,
   Google Cloud emulator `14`, AppHost `1`, Helpdesk canary `40` and ADC AppHost tests `1` are
   unchanged. Decision 6 records the values.
3. Two Common floored jobs were not yet listed: RabbitMQ `8`
   (`MMCA.Common/.github/workflows/ci.yml`) and Azure Service Bus emulator `6`.
   Decision 6 now lists both.
4. The ADC and Store browser E2E runs now carry a count floor, ADC `223`
   (`MMCA.ADC/.github/workflows/e2e.yml`) and Store `165` (`MMCA.Store/.github/workflows/e2e.yml`, rationale).
   Decision 6 drops "Adoption is not universal", and the Trade-offs bullet now names ADC's live AI judge and
   Common's weekly load tier (`MMCA.Common/.github/workflows/load-tests.yml`, scenario-count check) as the
   unfloored runs. Because AWS LocalStack rose, that bullet no longer says it sits below its 2026-10-28 value.
5. `Tools/Scripts/compare-analyzer-config.ps1` exits `1` on 2026-12-06: the `.editorconfig` and whole-file
   checks pass, but the ADC/Store `Directory.Build.props` shared block differs in one place
   (`MMCA.ADC/Directory.Build.props` against `MMCA.Store/Directory.Build.props`, both comments). Decision 5 no
   longer claims a pass. The `.editorconfig` contract header no longer calls the block byte-identical
   (`MMCA.Common/.editorconfig`), and the note under the marker qualifies the word itself, so Decision 5 drops
   the parenthetical that said the header overstated the check.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The policy shape and every count and coverage floor value are unchanged:
warnings as errors, five analyzer packages on every non-`.dcproj` project, Common's source-only
PublicApiAnalyzers group, error-by-default severity, the shared `.editorconfig` block above the marker, and
the floors recorded in the 2026-12-06 revision. What moved is one analyzer pin.

1. SonarAnalyzer.CSharp is now `10.38.0.16364` in Common, ADC and Store
   (`MMCA.Common/Directory.Packages.props`, `MMCA.ADC/Directory.Packages.props`, `MMCA.Store/Directory.Packages.props`); Helpdesk stays on `10.37.0.15768`
   (`MMCA.Helpdesk/Directory.Packages.props`), so the four repos no longer match on that pin. The
   other four pins are unchanged and identical across the repos, and Common's PublicApiAnalyzers
   `5.6.0` (`MMCA.Common/Directory.Packages.props`) is unchanged. Decision 2 records it.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The policy shape and every count and coverage floor value are
unchanged: warnings as errors, five analyzer packages on every non-`.dcproj` project, Common's
source-only PublicApiAnalyzers group, error-by-default severity, the shared `.editorconfig` block
above the marker, and the floors recorded in the 2026-12-06 revision. What moved is four analyzer
pins and the standing of the CRAP-score ratchet.

1. Meziantou.Analyzer is now `3.0.357`, Microsoft.VisualStudio.Threading.Analyzers `18.13.4` and
   Roslynator.Analyzers `5.1.0` in all four repos, and Helpdesk joins the others on
   SonarAnalyzer.CSharp `10.38.0.16364` (`MMCA.Helpdesk/Directory.Packages.props`). With StyleCop
   unchanged, all five shared pins are identical again (`MMCA.Common/Directory.Packages.props`; `MMCA.ADC/Directory.Packages.props`; `MMCA.Store/Directory.Packages.props`; `MMCA.Helpdesk/Directory.Packages.props`).
   Decision 2 and the Trade-offs bullet on pin drift record it; the pins stay per repo.
2. The CRAP-score ratchet `coverage-risk` is a required status check on `main` in Common, ADC and
   Store (`MMCA.Common/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`, matching live branch protection on this date). Decision 7 no
   longer calls it non-required or Common-only.
3. `Tools/Scripts/compare-analyzer-config.ps1` still exits `1` on 2026-12-18 for the same single reason, the
   one differing comment in the ADC/Store shared `Directory.Build.props` block. Decision 5 carries the new run
   date.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-26)
Two floors rise to about two points under what CI measures: Common's unit floor from `68.3` to `88.5` percent
(measured 90.6) and ADC's unit line floor from `55.5` to `79.5` percent (measured 81.8). Decision 7 carries
the new values; the policy is unchanged.

## Revision (2027-01-01)
Re-verified against current source. The policy shape and every coverage floor value are unchanged: warnings as
errors, five analyzer packages on every non-`.dcproj` project except Common's `build/` tools, Common's
source-only PublicApiAnalyzers group, error-by-default severity and the shared `.editorconfig` block above the
marker. What moved is two analyzer pins, several count floors, both consumer coverage filters and the
description of where the analyzers run. One existing practice is recorded for the first time.

1. Meziantou.Analyzer and Roslynator.Analyzers move in all four repos, and all five shared pins still match.
   Decision 2 no longer repeats the versions: each repo's `Directory.Packages.props` holds them.
2. Store's unit count floor is `4450` (`MMCA.Store/.github/workflows/deploy.yml`). The rule for
   Common's seven container-backed jobs is now a floor at the exact test case count over both frameworks
   (`MMCA.Common/.github/workflows/ci.yml`). Five jobs match it; SQL Server and Redis floor below the tests
   they run. Decision 6 states the rule and those two values instead of all seven, and the Trade-offs bullet
   on floors says the same.
3. Decision 6 adds Helpdesk's advisory `integration-tests` job
   (`MMCA.Helpdesk/.github/workflows/ci.yml`, floor `1`) and a third run with no count floor, Common's
   non-required `documented-commands-es` job (`MMCA.Common/.github/workflows/ci.yml`).
4. The ADC and Store unit coverage filters also exclude the migrations assemblies, which are mostly EF-generated
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Decision 7 says so.
5. The Build time trade-off no longer says every CI build runs the analyzers; it names the builds that set
   `RunAnalyzers=false` and why, and the one project that leaves unanalyzed on `main`, Store's AppHost.
6. Decision 8 records how Common packages share an internal helper: linked source files under
   `MMCA.Common/Source/Build`, with the trade-off of one type identity per assembly, or an
   `InternalsVisibleTo` grant to a package that references the owner.
7. Status gains the missing 2026-12-26 entry.

## Related
[ADR-015](015-architecture-fitness-functions.md) (fitness tests, the other executable-convention
layer), [ADR-016](016-lockstep-versioning-masstransit-pin.md) (lockstep package versioning, which
governs the `MMCA.Common.*` pins but not the analyzer pins here),
[ADR-019](019-rate-limiting.md) and [ADR-088](088-gateway-edge-responsibilities.md) (the rate-limit
helpers shared as linked source files),
[ADR-049](049-library-configureawait-policy.md) (CA2007, enforced only because it errors),
[ADR-060](060-performance-regression-gate.md), [ADR-063](063-accessibility-conformance-gate.md) and
[ADR-092](092-web-vitals-budget-gate.md) (the other CI gates),
[ADR-109](109-feature-by-folder-convention.md) (IDE0130 under TreatWarningsAsErrors).
