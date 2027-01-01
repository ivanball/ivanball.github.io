# ADR-060: Performance-Regression Gate (Committed Benchmark Baseline in CI)

## Status
Accepted (2026-07-28). Revised 2026-08-01 (corrected the count in Trade-offs: the single ratio floor
names two of the eight benchmarks, so six, not seven, are gated on allocations alone; refreshed the
`ci.yml` line anchors for the `performance-smoke` job, which had shifted by about two lines).
Revised 2026-09-25 (records that MMCA.ADC and MMCA.Store gate every production deploy on the
recency of their k6 load-test run through a `load-freshness` job in `deploy.needs`; the load-test and
`ci.yml` citations are re-anchored).
Revised 2026-10-01 (the consumer `load-freshness` jobs call the shared `freshness-gate` composite
action; citations re-anchored). Revised 2026-10-06 (the consumers call the shared action in its
default success mode; the omitted 2026-10-01 entry is added here; anchors re-verified). Revised
2026-10-07: the consumer load-freshness gate is a step of a single `freshness` job, which
`deploy.needs` lists, and the shared action, which the consumers pin at `@main`, filters runs
client-side; anchors re-verified against current source. Revised 2026-10-21: anchors refreshed
after the consumer deploy workflows, `CONTRIBUTING.md` and `release.yml` shifted. Revised
2026-10-26: anchors refreshed after the Common `ci.yml` and the consumer deploy workflows shifted. Revised
2026-10-28: anchors refreshed after the Common `ci.yml` and ADR-015 shifted. Revised 2026-11-23:
the consumers pin the shared `freshness-gate` action by commit SHA (`v1.313.0`) instead of `@main`;
anchors refreshed after the Common `ci.yml`, `release.yml`, the consumer deploy workflows and
ADR-015 shifted. Revised 2026-12-06: the suite is ten benchmarks in three classes, the two
`JwtTokenInfoBenchmarks` run ungated (no ceiling, outside the vacuity check) and the benchmark
project also references `MMCA.Common.UI`; the job is one of nine required contexts; the consumers
pin the shared action at `v1.335.0`; anchors refreshed. Revised 2026-12-08: the job is one of
twelve required contexts in `CONTRIBUTING.md` (the ruleset payload still lists eight); the consumers
pin the shared action at `v1.340.0`; anchors refreshed. Revised 2026-12-18: the suite is twelve
benchmarks in four classes with ten ceilings, because two command-pipeline benchmarks over in-memory
SQLite joined it, so it is no longer DB-free and it also references Infrastructure; the job is one of
thirteen required contexts and the ruleset payload lists all thirteen; the consumers pin the shared
action at `v1.343.0`; anchors refreshed. Revised 2027-01-01: the verifier
reports an artifact that lists no benchmarks, and any listed benchmark without a measurement, as a
named violation, ungated ones included; the benchmark command raises the build
timeout to 600 seconds; the ceiling headroom is stated per group (roughly 25% on seven ceilings, more
on two, none on the zero ceiling); the consumers pin the shared action at a newer release.

## Context
Rubric section 12 asks for hot-path efficiency that is **measured, not assumed**
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md`). MMCA.Common has a
BenchmarkDotNet harness for its in-process hot paths, but a harness a maintainer runs by hand proves
nothing about the pull request in front of them. The first CI wiring only proved the benchmarked
code paths still compile and execute; it asserted nothing about the numbers they produced.

Turning that into a real gate runs into the environment it has to run in. CI runs on shared,
GitHub-hosted Ubuntu runners, where wall-clock timings move run to run by more than most regressions
worth catching. An absolute latency assertion (`IsSatisfiedBy` must stay under N nanoseconds) on that
hardware is either tight enough to go red on a noisy neighbour or loose enough never to fire at all.
A gate that cries wolf gets muted, and a gate that never fires was never a gate. That is the design
problem this record answers.

No existing ADR covers it. ADR-015's fitness functions assert **structure and registration**, and
say so explicitly: they are "not runtime behavior"
(`Website/docs-src/adr/015-architecture-fitness-functions.md`). ADR-038 gates the supply chain
(SBOM, lock files, vulnerability audit), which is provenance, not cost. ADR-041 instruments
production, so it observes a regression **after** it deploys rather than failing the PR that
introduced it. Nothing owned the statement "a performance regression must fail the merge."

## Decision
Measure the hot-path suite on every code PR and verify the results against a **committed** baseline
that carries two rule kinds: absolute allocation ceilings where the measurement is deterministic, and
benchmark-to-benchmark ratio floors where it is not.

- **A dedicated CI job measures, then verifies.** The `performance-smoke` job, named
  `Performance gate (BenchmarkDotNet Short + baseline verify)`
  (`MMCA.Common/.github/workflows/ci.yml`), runs the suite with `--filter "*" --job Short
  --exporters json --buildTimeout 600` (`ci.yml`) and then runs the verifier over the
  exported artifacts (`ci.yml`). `--job Short` (3 warmup plus 3 iterations) is chosen to produce real
  measurements inside the job's 15-minute budget (`ci.yml`); `--filter "*"` is required
  because BenchmarkDotNet otherwise prompts for a selection and would hang the runner
  (`ci.yml`). `--buildTimeout 600` replaces BenchmarkDotNet's 120-second default for building its
  generated project, because a build that times out yields no measurements (`ci.yml`).

- **The baseline is a committed JSON file, not a stored previous run.**
  `MMCA.Common/Tests/Performance/perf-baseline.json` holds an `allocationCeilingsBytes` object
  and a `ratioFloors` array, and its own header states the rule: update it deliberately, in the same
  PR as the change that moves the numbers (`perf-baseline.json`).

- **Allocations are gated absolutely.** Each ceiling is per-operation managed bytes, and the verifier
  fails the run when the measured value is strictly greater
  (`MMCA.Common/build/perfgate/Program.cs`). Ten ceilings are committed today, one per
  specification, query-pipeline and command-pipeline benchmark (`perf-baseline.json`), from
  `IsSatisfiedBy_CachedCompile` at `0` B/op to `CommandPipeline_SavesOneAggregate` at `172000` B/op.
  Against the measured values recorded in the file's own header, the five query-pipeline and two
  command-pipeline ceilings carry roughly 25% headroom, `IsSatisfiedBy_RecompileEachCall` and
  `BuildComposedCriteria` carry between 40% and 50%, and the `0` ceiling on
  `IsSatisfiedBy_CachedCompile` carries none, so any allocation there fails (`perf-baseline.json`).

- **Latency is gated only as a ratio between two benchmarks in the same run.** A `ratioFloors` rule
  names a slow and a fast benchmark and a `minRatio`; the verifier divides
  `mean(slowBenchmark) / mean(fastBenchmark)` and fails when the quotient drops below the floor
  (`Program.cs`). One floor is committed today: `IsSatisfiedBy_RecompileEachCall` over
  `IsSatisfiedBy_CachedCompile` must stay at or above `1000` (`perf-baseline.json`), against a
  measured value of roughly 120,000x (`perf-baseline.json`). **No absolute latency threshold exists
  anywhere in the gate**: means are read (`Program.cs`) and printed for the run log
  (`Program.cs`), but they are only ever compared to each other.

- **A missing measurement fails, it does not pass.** Every benchmark named by a rule must be present
  in the results, or the verifier reports that "the gate would be vacuous" and fails: once for
  allocation ceilings (`Program.cs`) and once for either side of a ratio floor
  (`Program.cs`). Neighbouring holes are closed the same way: zero exported artifacts is a
  failure rather than an empty pass, and so is an artifact that lists no benchmarks
  (`Program.cs`). A benchmark that appears in the results without a mean fails by name
  whether or not a rule names it (`Program.cs`). A benchmark under a ceiling that reports no allocation
  data fails with an instruction to keep `[MemoryDiagnoser]` on the suite (`Program.cs`). All
  violations are listed together and the process exits 1 (`Program.cs`).

- **The verifier is a dependency-free local tool.** `build/perfgate` has no `PackageReference` at all
  (BCL plus `System.Text.Json`), no lock file, no NuGet audit surface and no analyzer pass
  (`MMCA.Common/build/perfgate/perfgate.csproj`), so the gate itself cannot become a restore or
  supply-chain problem. It reads BenchmarkDotNet's `*-report-full-compressed.json` exports from the
  results directory it is handed (`Program.cs`), which CI points at
  `BenchmarkDotNet.Artifacts/results` (`ci.yml`).

- **The job is a required merge gate, not advisory.** It is listed among the thirteen required
  merge gates in `MMCA.Common/CONTRIBUTING.md` and in the reproducible
  ruleset payload there, which lists the same thirteen contexts (`CONTRIBUTING.md`, this gate) and which the file says matches the live ruleset (`CONTRIBUTING.md`). The live
  branch protection on `ivanball/MMCA.Common` returns the same context (read 2026-07-28 via
  `gh api repos/ivanball/MMCA.Common/branches/main/protection --jq '.required_status_checks.contexts[]'`).
  Moving a number therefore requires editing the baseline in the same PR, and raising a ceiling to
  silence a red gate is called out as defeating it (`CONTRIBUTING.md`).

The suite the gate measures is twelve `[MemoryDiagnoser]` benchmarks in four classes
(`Tests/Performance/MMCA.Common.Benchmarks/SpecificationBenchmarks.cs`, `QueryPipelineBenchmarks.cs`, `JwtTokenInfoBenchmarks.cs`, `CommandPipelineBenchmarks.cs`):
the specification compiled-delegate path and its recompile anti-pattern plus criteria composition
(`SpecificationBenchmarks.cs`), the per-request read pipeline, two filter shapes, dynamic
sorting, and full-field versus sparse-field shaping of a 100-row page
(`QueryPipelineBenchmarks.cs`), the per-request bearer freshness check, a handler per call
against the production read of the `exp` claim alone (`JwtTokenInfoBenchmarks.cs`), and the
write path (`CommandPipelineBenchmarks.cs`): a fresh scope and the default decorator pipeline
(without the opt-in caching decorator) around a no-op handler, and the same pipeline around one
transactional load, change and save of an aggregate with its outbox row. The write path runs the
framework's default registrations over an in-memory SQLite database
(`CommandPipelineBenchmarks.cs`), and its setup throws unless the save wrote both the
aggregate and its outbox row, so a save that silently did less cannot pass its ceiling.
The ten specification, query-pipeline and command-pipeline benchmarks are each named by a ceiling, so
the vacuity check covers them. The two `JwtTokenInfoBenchmarks` are named by no rule in
`perf-baseline.json`: they run under `--filter "*"` and their numbers are printed, but nothing gates
those numbers. If one is listed in the results without a measurement the run fails, but if one is
absent from the results altogether the run still passes, because the verifier looks for a missing
benchmark only among the names the baseline lists (`Program.cs`; its OK line counts every measured
benchmark, ungated ones included). The benchmark project references Application, Domain, Infrastructure (for the write
path), Shared and `MMCA.Common.UI` (for `JwtTokenInfo`) and sits deliberately outside
`MMCA.Common.slnx` so the unit-test loop stays fast (`MMCA.Common.Benchmarks.csproj`).

**This gate is MMCA.Common only.** The harness, the baseline and the verifier exist in that repo and
nowhere else. MMCA.ADC and MMCA.Store have no benchmark suite and no perfgate; their performance
artifact for backend hot paths is a k6 load test against deployed read endpoints, which runs monthly
on a schedule and on demand, not on a pull request (`MMCA.ADC/.github/workflows/load-test.yml`, `MMCA.Store/.github/workflows/load-test.yml`). Both consumers gate every production deploy on
that run's recency: a `load-freshness` step fails the deploy when the latest successful `load-test.yml`
run is older than 35 days (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store `MMCA.Store/.github/workflows/deploy.yml`, `window-days`). The step is
one of four inside a single `freshness` job (ADC `deploy.yml`, Store `deploy.yml`) and runs
unless the job is cancelled (ADC `deploy.yml`, Store `deploy.yml`), so it reports even
when an earlier freshness step fails. Both steps call the shared composite action
`ivanball/MMCA.Common/.github/actions/freshness-gate`, pinned by commit SHA to a tagged
MMCA.Common release, which a comment on each `uses:` line names, rather than tracking a branch
(ADC `deploy.yml`, Store `deploy.yml`), in its
default success mode (no `required-jobs` input), which lists the workflow's
runs with no server-side status filter, keeps the completed ones whose conclusion is success on the
client, and takes the newest
(`MMCA.Common/.github/actions/freshness-gate/action.yml`), then fails when its age in
whole days exceeds the window (`action.yml`). The `deploy` job lists `freshness` in `needs`
(ADC `deploy.yml`, Store `deploy.yml`). A break-glass skip exists and refuses to fire
without a written justification (`action.yml`; the deploy workflows pass `skip` and `skip-justification` at ADC `deploy.yml`, Store `deploy.yml`).
That makes the k6 run a standing precondition of shipping, not a per-PR measurement: it proves
capacity was checked within the window, not that the change being deployed kept it. MMCA.Helpdesk
has neither. The client-side
counterpart, a Core Web Vitals budget asserted per deploy inside the chromium e2e-gate, is
[ADR-092](092-web-vitals-budget-gate.md)'s decision, not this gate's.

## Rationale
- **A ratio is a property of the code; an absolute nanosecond count is a property of the runner.**
  Both benchmarks in a floor run in the same process, on the same machine, in the same run, under the
  same JIT and the same noise from whatever else that hosted runner is doing. Whatever slows one
  slows the other, so the machine cancels out of the quotient. That is what makes a latency assertion
  valid on hardware nobody controls: the gate never claims to know how fast the runner is, only that
  one path stayed enormously faster than the other.
- **The ratio encodes the invariant that actually matters.**
  `Specification<TEntity, TIdentifierType>` caches its compiled delegate per instance
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs`),
  and the two benchmarks are exactly the production path (one instance reused) and the anti-pattern
  the cache exists to avoid (a fresh instance per evaluation, recompiling every call)
  (`SpecificationBenchmarks.cs`). If someone deletes the cache field, moves the compile into
  the property, or makes the specification transient per call, the ratio collapses toward 1 and no
  amount of runner noise can hide it. The gate asks "does the cache still exist," which survives a
  noisy measurement, instead of "is the cache exactly this fast," which does not.
- **The floor is set three orders of magnitude below the measurement on purpose.** 1000 against a
  measured 120,000 (`perf-baseline.json`) is not a weak threshold, it is the threshold matched
  to the claim. Anything that keeps the cache intact stays far above it; anything that breaks the
  cache falls far below it. There is no band of ambiguity for CI noise to land in.
- **Allocations are the deterministic half, so they get absolute numbers.** Bytes per operation do
  not depend on how busy the runner is, which is precisely why ceilings are legitimate there and
  ratios are not needed. Splitting the baseline by measurement stability (absolute where
  deterministic, relative where noisy) is what lets one gate assert both kinds of cost without
  either half being a lie.
- **Vacuity is the failure mode a benchmark gate actually has.** A renamed method, a dropped
  `[MemoryDiagnoser]`, or a filter that selects nothing would all leave a gate that passes while
  measuring nothing, which is worse than no gate because it reads as evidence. Failing on absence
  (`Program.cs`) is the difference between a check and a decoration.
- **A committed baseline makes a cost change reviewable.** The number lives in a file in the diff, so
  deliberately paying more allocation is a line a reviewer sees and questions in the same PR as the
  code that spends it. A gate that compared against the previous run instead would ratchet silently:
  every PR is only slightly worse than the last, and the sum is invisible.
- **Same posture as the rest of the repo's gates.** Turning a discipline ("remember to check the hot
  paths") into a build invariant is the lever ADR-015 applies to layer rules and ADR-038 applies to
  supply-chain provenance; this record applies it to runtime cost.

## Trade-offs
- **The Short job cannot see small latency regressions.** Three warmup and three iterations
  (`ci.yml`) give wide confidence intervals: enough for a 1000x floor and for counting bytes,
  useless for detecting a 5% slowdown. Detecting that would need a longer job and a dedicated runner,
  which the 15-minute budget (`ci.yml`) deliberately does not buy.
- **Only one ratio floor exists today** (`perf-baseline.json`), so the machine-independent
  latency half of the gate protects exactly one invariant. That floor names two of the twelve
  benchmarks (`perf-baseline.json`), so eight more are gated on allocations alone, which
  catches a new allocation but not a pure CPU regression, and the numbers of the two
  `JwtTokenInfoBenchmarks` are not gated: a regression in the bearer freshness check
  shows only in the run log.
- **Nine of the ten ceilings have headroom** (`perf-baseline.json`): roughly 25% on seven and between
  40% and 50% on `IsSatisfiedBy_RecompileEachCall` and `BuildComposedCriteria`, so a regression
  smaller than that passes. Only the `0` ceiling on `IsSatisfiedBy_CachedCompile` has no slack.
  The headroom is what keeps the gate stable across BenchmarkDotNet and runtime revisions; the cost is that it is a ratchet with slack, not a tripwire.
- **Nothing stops a ceiling being raised to make a red gate green.** `CONTRIBUTING.md` names
  that as defeating the gate, but it is enforced by review, not by the tool.
- **Coverage is the in-process hot paths only.** The write path is measured over in-memory SQLite, the
  filter and sort benchmarks only compose an expression tree over an in-memory queryable and never
  execute it (`QueryPipelineBenchmarks.cs`), and shaping runs over an in-memory list, so a real database server, EF translation of the list-query pipeline, HTTP, and the
  publish side of the outbox (the processor and the broker) are outside the suite. So is the opt-in
  caching decorator: the benchmark host never calls `AddQueryCaching()`
  (`CommandPipelineBenchmarks.cs`), which leaves it out of the pipeline
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), so its cost
  is ungated for a host that opts in, as MMCA.Helpdesk does
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). The JWT payload read is in the
  suite but ungated. The published `ApplyFilters` ceilings are tens of KB per call precisely because
  System.Linq.Dynamic.Core re-parses the predicate on each request (`perf-baseline.json`):
  the gate bounds that cost, it does not remove it.
- **The gate runs on pull requests only.** CI has no `push: main` trigger
  (`MMCA.Common/.github/workflows/ci.yml`), and `release.yml` does not run `build/perfgate` (it
  only mentions the project in two NuGet cache-key comments, `MMCA.Common/.github/workflows/release.yml`), so a release tag is not re-verified against
  the baseline.
- **A green context does not always mean the benchmarks ran.** On a documentation-only PR the heavy
  steps are skipped by the `changes` classifier while all required contexts still post green, which
  is what keeps branch protection satisfiable (`ci.yml`).
- **Consumers inherit the numbers, not the gate.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk get the
  framework's bounded hot paths through the released packages, but none of them gates their own
  application code this way.

## Revision (2026-10-01)
No decision or rationale changed. The consumer `load-freshness` jobs no longer carry the recency query and the
break-glass check inline: both MMCA.ADC and MMCA.Store now call the shared composite action
`MMCA.Common/.github/actions/freshness-gate/action.yml` (query, age check, justification check) with a 35-day
window (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store `MMCA.Store/.github/workflows/deploy.yml`), so the
Decision paragraph now cites the action.

## Revision (2026-10-06)
- No decision or rationale changed. The Decision paragraph now notes that both consumer
  `load-freshness` jobs call the shared action in its default success mode (no `required-jobs`
  input); the action also offers a required-jobs mode that this gate does not use.
- The Status block now lists the 2026-10-01 revision, which it had omitted.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision or rationale changed: the benchmark suite, the
committed baseline, the verifier and the 35-day consumer window are as recorded. What moved is the
shape of the consumer gate and the query inside the shared action.

1. The consumer `load-freshness` gate is now a step, not a job: it is one of four steps inside a single
   `freshness` job (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`), each step after the first guarded on `!cancelled()`, and the
   `deploy` job lists `freshness` in `needs` (ADC `deploy.yml`, Store `deploy.yml`). The Decision paragraph is
   reworded to match. The job wording in the Status block and in the 2026-10-01 revision is kept as recorded.
2. The shared `freshness-gate` action no longer asks the Actions API for successful runs: it lists
   the workflow's runs with no server-side status filter, keeps completed runs whose conclusion is
   success client-side, and pages up to 5 pages
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`); the success-mode branch takes
   the newest of them (`action.yml`). The gate still fails on the latest successful run's
   age.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision or rationale changed: the eight required contexts,
the release workflow's non-use of `build/perfgate`, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command, the perfgate invocation, the docs-only step guards
and the consumer `freshness` job (four steps, `load-freshness` second, success mode with no
`required-jobs` input, 35-day window, break-glass skip with a mandatory justification) are as
recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments and the three code-flag guards in the job (the setup-dotnet cache and the two
heavy steps) are as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the eight required contexts, the release workflow's non-use of
`build/perfgate`, and the consumer `freshness` job (four steps, `load-freshness` second, success
mode with no `required-jobs` input, 35-day window, break-glass skip with a mandatory justification)
are as recorded. What moved is how the consumers reference the shared action.

1. The consumers no longer call the shared `freshness-gate` action at `@main`: every freshness step
   in both deploy workflows pins it by commit SHA, annotated `v1.313.0` (ADC
   `MMCA.ADC/.github/workflows/deploy.yml`, Store `MMCA.Store/.github/workflows/deploy.yml`),
   so a merged change to the action reaches a consumer deploy only when that consumer moves the pin.
   The Decision paragraph is reworded to match; the `@main` wording in the Status block's
   2026-10-07 sentence is kept as recorded.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the eight allocation ceilings (0 B to 87000 B, roughly 25% headroom), the single
1000x ratio floor, the release workflow's non-use of `build/perfgate`, and the consumer `freshness`
job (four steps, `load-freshness` second, success mode with no `required-jobs` input, 35-day window,
break-glass skip with a mandatory justification) are as recorded. What moved is the size of the
suite, the required-context count and the consumers' pin of the shared action.

1. The suite is ten `[MemoryDiagnoser]` benchmarks in three classes, not eight in two:
   `JwtTokenInfoBenchmarks` adds `IsFresh_HandlerPerCall` and `IsFresh_ExpClaimOnly`
   (`Tests/Performance/MMCA.Common.Benchmarks/JwtTokenInfoBenchmarks.cs`). Neither is named
   in `perf-baseline.json`, so both run under `--filter "*"` ungated and outside the
   vacuity check, which only covers names the baseline lists (`build/perfgate/Program.cs`);
   the verifier's OK line counts every measured benchmark, these two included (`Program.cs`).
   The Decision suite paragraph, the ceilings bullet ("one per specification and query-pipeline
   benchmark") and the ratio-floor trade-off (two of ten, six on allocations alone, two ungated) are
   reworded to match.
2. The benchmark project also references `MMCA.Common.UI`, for `JwtTokenInfo.IsFresh`
   (`MMCA.Common.Benchmarks.csproj`); the suite stays DB-free. The Decision suite paragraph and
   the coverage trade-off are reworded to match.
3. The job is one of nine required merge gates, not eight: `Redis integration (Testcontainers)` was
   promoted to required (`MMCA.Common/CONTRIBUTING.md`), and the `changes` classifier
   comment says all 9 required contexts must post green (`ci.yml`). The Decision bullet is
   reworded; the 2026-07-28 live-protection read it cites is kept as recorded.
4. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.335.0`, no
   longer `v1.313.0` (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`). The Decision paragraph is reworded to match.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the three code-flag guards, the absence of a `push` trigger, the ten-benchmark
suite with its eight ceilings and single 1000x floor, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded. What moved is the required-context count and the
consumers' pin of the shared action.

1. The job is one of twelve required merge gates, not nine: `RabbitMQ integration (Testcontainers)`,
   `Package-mode consumer (pack + local feed)` and `AppHost integration (Aspire.Hosting.Testing)`
   joined the list (`MMCA.Common/CONTRIBUTING.md`; the Performance gate entry and its "defeats
   it" wording are unchanged). The reproducible ruleset payload still lists eight
   contexts (`CONTRIBUTING.md`, Performance gate), so it now lags the list by four.
   The `changes` classifier comment still says all 9 required contexts must post green
   (`MMCA.Common/.github/workflows/ci.yml`); that is a stale source comment, not a change to this
   gate. The Decision bullet is reworded; the 2026-07-28 live-protection read it cites is kept as
   recorded.
2. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.340.0`, no
   longer `v1.335.0`, on all four freshness steps (ADC
   `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`). The Decision paragraph is
   reworded to match.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job name
and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
verifier and its vacuity checks, the single 1000x ratio floor, the roughly 25% ceiling headroom, the
release workflow's non-use of `build/perfgate`, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded. What moved is the scope of the suite, the
required-context count and the consumers' pin of the shared action.

1. The suite is twelve `[MemoryDiagnoser]` benchmarks in four classes, not ten in three:
   `CommandPipelineBenchmarks` adds `CommandPipeline_NoOpHandler` and
   `CommandPipeline_SavesOneAggregate`
   (`MMCA.Common/Tests/Performance/MMCA.Common.Benchmarks/CommandPipelineBenchmarks.cs`).
   Both carry a ceiling, `5000` and `172000` B/op (`perf-baseline.json`) over measured values of
   4008 and 137684, so there are ten ceilings and eight benchmarks gated on
   allocations alone. The two `JwtTokenInfoBenchmarks` remain ungated.
2. The suite is no longer DB-free. The save benchmark loads an aggregate by id through EF Core and
   writes it with its outbox row in one transaction over in-memory SQLite
   (`CommandPipelineBenchmarks.cs`), which also puts the outbox payload serialization
   under a ceiling
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`). The
   project references Infrastructure for it (`MMCA.Common.Benchmarks.csproj`). Both command
   benchmarks run the default decorator pipeline: the opt-in caching decorator is not registered
   (`CommandPipelineBenchmarks.cs`), so its cost is ungated. The Context sentence, the Decision
   suite paragraph and the coverage trade-off are reworded to match, and the trade-off now also says
   that the filter and sort benchmarks compose an expression without executing it
   (`QueryPipelineBenchmarks.cs`).
3. The job is one of thirteen required merge gates, not twelve: `coverage-risk` (ADR-147) joined the
   list (`MMCA.Common/CONTRIBUTING.md`, entry). The reproducible ruleset payload now
   lists all thirteen and is stated to match the live ruleset, so the lag recorded
   on 2026-12-08 is closed and its description is removed from the Decision bullet. The 2026-07-28
   live-protection read cited there is kept as recorded.
4. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.343.0`, no longer
   `v1.340.0`, on all four freshness steps (ADC
   `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`); the action itself is identical in the
   two releases.
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job name
and 15-minute budget, the twelve-benchmark suite with its ten ceilings and single 1000x ratio floor,
the thirteen required contexts, and the consumers' 35-day `load-freshness` window are as recorded.
What changed is how the verifier reports a run without measurements, one benchmark flag, the
description of the ceiling headroom and the consumers' pin of the shared action.

1. The verifier (`MMCA.Common/build/perfgate/Program.cs`) names two shapes of an empty run as
   violations. A listed benchmark with no `Statistics.Mean` already failed the run, but through an
   unhandled exception that named nothing. An artifact that lists no benchmarks already failed when
   the baseline names its benchmarks, as missing from the results, and passed only for the ungated
   `JwtTokenInfoBenchmarks`; it now fails for every class. The numbers of those two benchmarks remain
   ungated, and their total absence still passes. An unmeasured benchmark is reported
   once by name and not again by the ceiling or floor that names it. The Decision bullet on missing
   measurements and the suite paragraph are reworded to match.
2. The benchmark command also passes `--buildTimeout 600`
   (`MMCA.Common/.github/workflows/ci.yml`), because BenchmarkDotNet's generated project was
   reaching the 120-second default on the hosted runner. The Decision bullet on the CI job now says so.
3. The headroom is not a uniform 25%. Over the measurements recorded in
   `MMCA.Common/Tests/Performance/perf-baseline.json`, seven ceilings carry roughly 25%,
   `IsSatisfiedBy_RecompileEachCall` (`8000` over 5588) and `BuildComposedCriteria` (`4500` over
   3040) carry more, and `IsSatisfiedBy_CachedCompile` (`0` over 0) carries none. The ceilings
   themselves did not change. The Decision bullet and the headroom trade-off are reworded to match.
4. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.359.0`, no longer
   `v1.343.0`, on all four freshness steps (ADC `MMCA.ADC/.github/workflows/deploy.yml`, Store
   `MMCA.Store/.github/workflows/deploy.yml`); the action itself is identical in the two releases.
   The Decision paragraph no longer restates the version, which each `uses:` line carries.

## Related
ADR-015 (structural fitness functions, which explicitly stop at structure and registration; this is
their runtime-cost counterpart), ADR-038 (the other build-gating control set, applied to supply-chain
provenance rather than cost), ADR-041 (production telemetry, which observes cost after deploy where
this fails it before merge), ADR-055 (the specification contract whose per-instance compiled-delegate
cache the ratio floor protects), ADR-034 (the generic query layer whose per-request filter, sort and
shaping cost the allocation ceilings bound).
