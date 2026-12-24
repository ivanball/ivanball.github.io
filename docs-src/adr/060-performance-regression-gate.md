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
action at `v1.343.0`; anchors refreshed.

## Context
Rubric section 12 asks for hot-path efficiency that is **measured, not assumed**
(`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:386`). MMCA.Common has a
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
(`Website/docs-src/adr/015-architecture-fitness-functions.md:177`). ADR-038 gates the supply chain
(SBOM, lock files, vulnerability audit), which is provenance, not cost. ADR-041 instruments
production, so it observes a regression **after** it deploys rather than failing the PR that
introduced it. Nothing owned the statement "a performance regression must fail the merge."

## Decision
Measure the hot-path suite on every code PR and verify the results against a **committed** baseline
that carries two rule kinds: absolute allocation ceilings where the measurement is deterministic, and
benchmark-to-benchmark ratio floors where it is not.

- **A dedicated CI job measures, then verifies.** The `performance-smoke` job, named
  `Performance gate (BenchmarkDotNet Short + baseline verify)`
  (`MMCA.Common/.github/workflows/ci.yml:549-550`), runs the suite with `--filter "*" --job Short
  --exporters json` (`ci.yml:585`) and then runs the verifier over the exported artifacts
  (`ci.yml:594`). `--job Short` (3 warmup plus 3 iterations) is chosen to produce real
  measurements inside the job's 15-minute budget (`ci.yml:553,583-584`); `--filter "*"` is required
  because BenchmarkDotNet otherwise prompts for a selection and would hang the runner
  (`ci.yml:582-583`).

- **The baseline is a committed JSON file, not a stored previous run.**
  `MMCA.Common/Tests/Performance/perf-baseline.json:1-22` holds an `allocationCeilingsBytes` object
  and a `ratioFloors` array, and its own header states the rule: update it deliberately, in the same
  PR as the change that moves the numbers (`perf-baseline.json:2`).

- **Allocations are gated absolutely.** Each ceiling is per-operation managed bytes, and the verifier
  fails the run when the measured value is strictly greater
  (`MMCA.Common/build/perfgate/Program.cs:67-70`). Ten ceilings are committed today, one per
  specification, query-pipeline and command-pipeline benchmark (`perf-baseline.json:4-13`), from
  `IsSatisfiedBy_CachedCompile` at `0` B/op to `CommandPipeline_SavesOneAggregate` at `172000` B/op.
  They carry roughly 25% headroom over the measured value (`perf-baseline.json:2`).

- **Latency is gated only as a ratio between two benchmarks in the same run.** A `ratioFloors` rule
  names a slow and a fast benchmark and a `minRatio`; the verifier divides
  `mean(slowBenchmark) / mean(fastBenchmark)` and fails when the quotient drops below the floor
  (`Program.cs:74-93`). One floor is committed today: `IsSatisfiedBy_RecompileEachCall` over
  `IsSatisfiedBy_CachedCompile` must stay at or above `1000` (`perf-baseline.json:16-20`), against a
  measured value of roughly 120,000x (`perf-baseline.json:2`). **No absolute latency threshold exists
  anywhere in the gate**: means are read (`Program.cs:43`) and printed for the run log
  (`Program.cs:96-99`), but they are only ever compared to each other.

- **A missing measurement fails, it does not pass.** Every benchmark named by a rule must be present
  in the results, or the verifier reports that "the gate would be vacuous" and fails: once for
  allocation ceilings (`Program.cs:59-62`) and once for either side of a ratio floor
  (`Program.cs:82-86`). Two neighbouring holes are closed the same way: zero exported artifacts is a
  failure rather than an empty pass (`Program.cs:29-33`), and a benchmark that reports no allocation
  data fails with an instruction to keep `[MemoryDiagnoser]` on the suite (`Program.cs:63-66`). All
  violations are listed together and the process exits 1 (`Program.cs:101-110`).

- **The verifier is a dependency-free local tool.** `build/perfgate` has no `PackageReference` at all
  (BCL plus `System.Text.Json`), no lock file, no NuGet audit surface and no analyzer pass
  (`MMCA.Common/build/perfgate/perfgate.csproj:2-21`), so the gate itself cannot become a restore or
  supply-chain problem. It reads BenchmarkDotNet's `*-report-full-compressed.json` exports from the
  results directory it is handed (`Program.cs:26-33`), which CI points at
  `BenchmarkDotNet.Artifacts/results` (`ci.yml:594`).

- **The job is a required merge gate, not advisory.** It is listed among the thirteen required
  merge gates in `MMCA.Common/CONTRIBUTING.md:60-82` (entry at `:68-71`) and in the reproducible
  ruleset payload there, which lists the same thirteen contexts (`CONTRIBUTING.md:210-224`, this gate
  at `:219`) and which the file says matches the live ruleset (`CONTRIBUTING.md:236`). The live
  branch protection on `ivanball/MMCA.Common` returns the same context (read 2026-07-28 via
  `gh api repos/ivanball/MMCA.Common/branches/main/protection --jq '.required_status_checks.contexts[]'`).
  Moving a number therefore requires editing the baseline in the same PR, and raising a ceiling to
  silence a red gate is called out as defeating it (`CONTRIBUTING.md:70-71`).

The suite the gate measures is twelve `[MemoryDiagnoser]` benchmarks in four classes
(`Tests/Performance/MMCA.Common.Benchmarks/SpecificationBenchmarks.cs:13`,
`QueryPipelineBenchmarks.cs:16`, `JwtTokenInfoBenchmarks.cs:14`, `CommandPipelineBenchmarks.cs:26`):
the specification compiled-delegate path and its recompile anti-pattern plus criteria composition
(`SpecificationBenchmarks.cs:37-52`), the per-request read pipeline, two filter shapes, dynamic
sorting, and full-field versus sparse-field shaping of a 100-row page
(`QueryPipelineBenchmarks.cs:53-86`), the per-request bearer freshness check, a handler per call
against the production read of the `exp` claim alone (`JwtTokenInfoBenchmarks.cs:34-43`), and the
write path (`CommandPipelineBenchmarks.cs:95-100`): a fresh scope and the default decorator pipeline
(without the opt-in caching decorator) around a no-op handler, and the same pipeline around one
transactional load, change and save of an aggregate with its outbox row. The write path runs the
framework's default registrations over an in-memory SQLite database
(`CommandPipelineBenchmarks.cs:29,41-61`), and its setup throws unless the save wrote both the
aggregate and its outbox row (`:69-76`), so a save that silently did less cannot pass its ceiling.
The ten specification, query-pipeline and command-pipeline benchmarks are each named by a ceiling, so
the vacuity check covers them. The two `JwtTokenInfoBenchmarks` are named by no rule in
`perf-baseline.json`: they run under `--filter "*"` and their numbers are printed, but nothing gates
them and their absence would not fail the run (the verifier only checks names the baseline lists,
`Program.cs:57-62,76-86`; its OK line counts every measured benchmark, ungated ones included,
`Program.cs:112`). The benchmark project references Application, Domain, Infrastructure (for the write
path), Shared and `MMCA.Common.UI` (for `JwtTokenInfo`) and sits deliberately outside
`MMCA.Common.slnx` so the unit-test loop stays fast (`MMCA.Common.Benchmarks.csproj:3-6,21-25`).

**This gate is MMCA.Common only.** The harness, the baseline and the verifier exist in that repo and
nowhere else. MMCA.ADC and MMCA.Store have no benchmark suite and no perfgate; their performance
artifact for backend hot paths is a k6 load test against deployed read endpoints, which runs monthly
on a schedule and on demand, not on a pull request (`MMCA.ADC/.github/workflows/load-test.yml:19-32`,
`MMCA.Store/.github/workflows/load-test.yml:11-21`). Both consumers gate every production deploy on
that run's recency: a `load-freshness` step fails the deploy when the latest successful `load-test.yml`
run is older than 35 days (ADC `MMCA.ADC/.github/workflows/deploy.yml:1370-1371`, window at
`:1379`; Store `MMCA.Store/.github/workflows/deploy.yml:1139-1140`, window at `:1148`). The step is
one of four inside a single `freshness` job (ADC `deploy.yml:1334`, Store `deploy.yml:1102`) and runs
unless the job is cancelled (ADC `deploy.yml:1372`, Store `deploy.yml:1141`), so it reports even
when an earlier freshness step fails. Both steps call the shared composite action
`ivanball/MMCA.Common/.github/actions/freshness-gate`, pinned by commit SHA to the `v1.343.0`
release rather than tracking a branch (ADC `deploy.yml:1375`, Store `deploy.yml:1144`), in its
default success mode (no `required-jobs` input), which lists the workflow's
runs with no server-side status filter, keeps the completed ones whose conclusion is success on the
client, and takes the newest
(`MMCA.Common/.github/actions/freshness-gate/action.yml:170-202,284-293`), then fails when its age in
whole days exceeds the window (`action.yml:158-168`). The `deploy` job lists `freshness` in `needs`
(ADC `deploy.yml:1729`, Store `deploy.yml:1483`). A break-glass skip exists and refuses to fire
without a written justification (`action.yml:118-123`; the deploy workflows pass `skip` and
`skip-justification` at ADC `deploy.yml:1381-1382`, Store `deploy.yml:1150-1151`).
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
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Specifications/Specification.cs:15,27,32`),
  and the two benchmarks are exactly the production path (one instance reused) and the anti-pattern
  the cache exists to avoid (a fresh instance per evaluation, recompiling every call)
  (`SpecificationBenchmarks.cs:36-42`). If someone deletes the cache field, moves the compile into
  the property, or makes the specification transient per call, the ratio collapses toward 1 and no
  amount of runner noise can hide it. The gate asks "does the cache still exist," which survives a
  noisy measurement, instead of "is the cache exactly this fast," which does not.
- **The floor is set three orders of magnitude below the measurement on purpose.** 1000 against a
  measured 120,000 (`perf-baseline.json:2,19`) is not a weak threshold, it is the threshold matched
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
  (`Program.cs:59-62,63-66,82-86,29-33`) is the difference between a check and a decoration.
- **A committed baseline makes a cost change reviewable.** The number lives in a file in the diff, so
  deliberately paying more allocation is a line a reviewer sees and questions in the same PR as the
  code that spends it. A gate that compared against the previous run instead would ratchet silently:
  every PR is only slightly worse than the last, and the sum is invisible.
- **Same posture as the rest of the repo's gates.** Turning a discipline ("remember to check the hot
  paths") into a build invariant is the lever ADR-015 applies to layer rules and ADR-038 applies to
  supply-chain provenance; this record applies it to runtime cost.

## Trade-offs
- **The Short job cannot see small latency regressions.** Three warmup and three iterations
  (`ci.yml:583-584`) give wide confidence intervals: enough for a 1000x floor and for counting bytes,
  useless for detecting a 5% slowdown. Detecting that would need a longer job and a dedicated runner,
  which the 15-minute budget (`ci.yml:553`) deliberately does not buy.
- **Only one ratio floor exists today** (`perf-baseline.json:15-21`), so the machine-independent
  latency half of the gate protects exactly one invariant. That floor names two of the twelve
  benchmarks (`perf-baseline.json:16-20`), so eight more are gated on allocations alone, which
  catches a new allocation but not a pure CPU regression, and the two `JwtTokenInfoBenchmarks` are
  not gated at all: a regression in the bearer freshness check shows only in the run log.
- **The ceilings have roughly 25% headroom** (`perf-baseline.json:2`), so a regression smaller than
  that passes. The headroom is what keeps the gate stable across BenchmarkDotNet and runtime
  revisions; the cost is that it is a ratchet with slack, not a tripwire.
- **Nothing stops a ceiling being raised to make a red gate green.** `CONTRIBUTING.md:70-71` names
  that as defeating the gate, but it is enforced by review, not by the tool.
- **Coverage is the in-process hot paths only.** The write path is measured over in-memory SQLite, the
  filter and sort benchmarks only compose an expression tree over an in-memory queryable and never
  execute it (`QueryPipelineBenchmarks.cs:36-46,54-76`), and shaping runs over an in-memory list
  (`:48-50,80-86`), so a real database server, EF translation of the list-query pipeline, HTTP, and the
  publish side of the outbox (the processor and the broker) are outside the suite. So is the opt-in
  caching decorator: the benchmark host never calls `AddQueryCaching()`
  (`CommandPipelineBenchmarks.cs:56-60`), which leaves it out of the pipeline
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:166-169,178`), so its cost
  is ungated for a host that opts in, as MMCA.Helpdesk does
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:131`). The JWT payload read is in the
  suite but ungated. The published `ApplyFilters` ceilings are tens of KB per call precisely because
  System.Linq.Dynamic.Core re-parses the predicate on each request (`perf-baseline.json:2`):
  the gate bounds that cost, it does not remove it.
- **The gate runs on pull requests only.** CI has no `push: main` trigger
  (`MMCA.Common/.github/workflows/ci.yml:14-16`), and `release.yml` does not run `build/perfgate` (it
  only mentions the project in two NuGet cache-key comments,
  `MMCA.Common/.github/workflows/release.yml:103,384`), so a release tag is not re-verified against
  the baseline.
- **A green context does not always mean the benchmarks ran.** On a documentation-only PR the heavy
  steps are skipped by the `changes` classifier while all required contexts still post green, which
  is what keeps branch protection satisfiable (`ci.yml:45-48,574,580,588`).
- **Consumers inherit the numbers, not the gate.** MMCA.ADC, MMCA.Store and MMCA.Helpdesk get the
  framework's bounded hot paths through the released packages, but none of them gates their own
  application code this way.

## Revision (2026-10-01)
No decision or rationale changed. The consumer `load-freshness` jobs no longer carry the recency
query and the break-glass check inline: both MMCA.ADC and MMCA.Store now call the shared composite
action `MMCA.Common/.github/actions/freshness-gate/action.yml` (query at `:185-187`, age check at
`:134-143`, justification check at `:93-98`) with a 35-day window (ADC
`MMCA.ADC/.github/workflows/deploy.yml:886,890`, Store `MMCA.Store/.github/workflows/deploy.yml:859,863`),
so the Decision paragraph now cites the action. The remaining citations are re-anchored: the rubric
(`ArchitectureEvaluationCriteria.md:386`), ADR-015 (`015-architecture-fitness-functions.md:83`), the
`performance-smoke` job in `ci.yml` (`:355-356`, `:359`, `:383`, `:385-386`, `:388`, `:391`, `:397`),
`release.yml:52,186`, `CONTRIBUTING.md:203`, and the consumer `load-freshness` and `deploy.needs`
lines.

## Revision (2026-10-06)
- No decision or rationale changed. The Decision paragraph now notes that both consumer
  `load-freshness` jobs call the shared action in its default success mode (no `required-jobs`
  input); the action also offers a required-jobs mode that this gate does not use.
- The Status block now lists the 2026-10-01 revision, which it had omitted.
- Anchors re-verified against current source: ADC `deploy.yml:922,933,937,939-940,1242`, Store
  `deploy.yml:890,901,905,907-908,1187`, and `action.yml:214-217` (query), `:137-146` (age check),
  `:96-101` (justification check). The 2026-10-01 anchors above are kept as recorded on that date.

## Revision (2026-10-07)
Re-verified against current source. No decision or rationale changed: the benchmark suite, the
committed baseline, the verifier and the 35-day consumer window are as recorded. What moved is the
shape of the consumer gate and the query inside the shared action.

1. The consumer `load-freshness` gate is now a step, not a job: it is one of four steps inside a
   single `freshness` job (ADC `MMCA.ADC/.github/workflows/deploy.yml:817,849-851`, Store
   `MMCA.Store/.github/workflows/deploy.yml:774,806-808`), each step after the first guarded on
   `!cancelled()`, and the `deploy` job lists `freshness` in `needs` (ADC `deploy.yml:1145`, Store
   `deploy.yml:1083`). The Decision paragraph is reworded to match. The job wording in the Status
   block and in the 2026-10-01 revision is kept as recorded; the 2026-10-06 anchors were correct on
   that date.
2. The shared `freshness-gate` action no longer asks the Actions API for successful runs: it lists
   the workflow's runs with no server-side status filter, keeps completed runs whose conclusion is
   success client-side, and pages up to 5 pages
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:158-183`); the success-mode branch takes
   the newest of them (`action.yml:222-231`). The gate still fails on the latest successful run's
   age.
3. Anchors re-verified against current source: `ci.yml:310-311` (job and name), `:314` (15-minute
   budget), `:340-341` (`--filter "*"` and Short-job rationale), `:343` (run), `:352` (perfgate),
   `:332,338,346` (docs-only guards; the classifier comment at `:41-44` is unchanged);
   `release.yml:52,188`; ADC `deploy.yml:854,858,860-861`, Store `deploy.yml:811,815,817-818`;
   `action.yml:99-104` (justification refusal), `:139-149` (age check); and ADR-015's "not runtime
   behavior" sentence at `015-architecture-fitness-functions.md:93`.

## Revision (2026-10-21)
Re-verified against current source. No decision or rationale changed: the eight required contexts,
the release workflow's non-use of `build/perfgate`, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded. Only line anchors moved.

1. Anchors re-verified against current source: `CONTRIBUTING.md:207` (the Performance gate context
   in the ruleset payload; the eight-gates list at `:60,68-71` is unchanged); `release.yml:52,190`
   (the two cache-key comments; no step invokes perfgate); ADC
   `MMCA.ADC/.github/workflows/deploy.yml:832` (job), `:864-865` (step name and id), `:866`
   (`!cancelled()`), `:869` (action), `:873` (window), `:875-876` (skip inputs), `:1160`
   (`deploy.needs`); Store `MMCA.Store/.github/workflows/deploy.yml:776`, `:808-809`, `:810`,
   `:813`, `:817`, `:819-820`, `:1098`. The anchors in the earlier revisions are kept as recorded.

## Revision (2026-10-26)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command, the perfgate invocation, the docs-only step guards
and the consumer `freshness` job (four steps, `load-freshness` second, success mode with no
`required-jobs` input, 35-day window, break-glass skip with a mandatory justification) are as
recorded. Only line anchors moved.

1. Anchors re-verified against current source: `MMCA.Common/.github/workflows/ci.yml:363-364` (job
   and name), `:367` (15-minute budget), `:393-395` (`--filter "*"` and Short-job rationale; `:394`
   for the Short job alone), `:396` (run), `:405` (perfgate), `:385,391,399` (docs-only guards; the
   classifier comment at `:41-44` is unchanged); ADC `MMCA.ADC/.github/workflows/deploy.yml:833`
   (job), `:865-866` (step name and id), `:867` (`!cancelled()`), `:870` (action), `:874` (window),
   `:876-877` (skip inputs), `:1161` (`deploy.needs`); Store `MMCA.Store/.github/workflows/deploy.yml:777`,
   `:809-810`, `:811`, `:814`, `:818`, `:820-821`, `:1099`; and ADR-015's "not runtime behavior"
   sentence at `015-architecture-fitness-functions.md:114`. The anchors in the earlier revisions are
   kept as recorded.

## Revision (2026-10-28)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments and the three code-flag guards in the job (the setup-dotnet cache and the two
heavy steps) are as recorded. Only line anchors moved.

1. Anchors re-verified against current source: `MMCA.Common/.github/workflows/ci.yml:395-396` (job
   and name), `:399` (15-minute budget), `:425-427` (`--filter "*"` and Short-job rationale; `:426`
   for the Short job alone), `:428` (run), `:437` (perfgate), `:417,423,431` (code-flag guards; the
   classifier comment at `:41-44` is unchanged); and ADR-015's "not runtime behavior" sentence at
   `015-architecture-fitness-functions.md:121`. The anchors in the earlier revisions are kept as
   recorded.

## Revision (2026-11-23)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the eight required contexts, the release workflow's non-use of
`build/perfgate`, and the consumer `freshness` job (four steps, `load-freshness` second, success
mode with no `required-jobs` input, 35-day window, break-glass skip with a mandatory justification)
are as recorded. What moved is how the consumers reference the shared action, plus line anchors.

1. The consumers no longer call the shared `freshness-gate` action at `@main`: every freshness step
   in both deploy workflows pins it by commit SHA, annotated `v1.313.0` (ADC
   `MMCA.ADC/.github/workflows/deploy.yml:1266`, Store `MMCA.Store/.github/workflows/deploy.yml:1028`),
   so a merged change to the action reaches a consumer deploy only when that consumer moves the pin.
   The Decision paragraph is reworded to match; the `@main` wording in the Status block's
   2026-10-07 sentence is kept as recorded.
2. Anchors re-verified against current source: `MMCA.Common/.github/workflows/ci.yml:507-508` (job
   and name), `:511` (15-minute budget), `:541-542` (`--filter "*"` and Short-job rationale; `:542`
   for the Short job alone), `:544` (run), `:553` (perfgate), `:533,539,547` (code-flag guards; the
   classifier comment at `:41-44` is unchanged); `CONTRIBUTING.md:68,207` (unchanged);
   `release.yml:61,276` (the two cache-key comments; no step invokes perfgate); ADC
   `deploy.yml:1229` (job), `:1261-1262` (step name and id), `:1263` (`!cancelled()`), `:1266`
   (action), `:1270` (window), `:1272-1273` (skip inputs), `:1571` (`deploy.needs`); Store
   `deploy.yml:991`, `:1023-1024`, `:1025`, `:1028`, `:1032`, `:1034-1035`, `:1318`; `action.yml`
   `:99-104`, `:139-149`, `:158-183` and `:222-231` (unchanged); and ADR-015's "not runtime
   behavior" sentence at `015-architecture-fitness-functions.md:128`. The anchors in the earlier
   revisions are kept as recorded.

## Revision (2026-12-06)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the eight allocation ceilings (0 B to 87000 B, roughly 25% headroom), the single
1000x ratio floor, the release workflow's non-use of `build/perfgate`, and the consumer `freshness`
job (four steps, `load-freshness` second, success mode with no `required-jobs` input, 35-day window,
break-glass skip with a mandatory justification) are as recorded. What moved is the size of the
suite, the required-context count and the consumers' pin of the shared action, plus line anchors.

1. The suite is ten `[MemoryDiagnoser]` benchmarks in three classes, not eight in two:
   `JwtTokenInfoBenchmarks` adds `IsFresh_HandlerPerCall` and `IsFresh_ExpClaimOnly`
   (`Tests/Performance/MMCA.Common.Benchmarks/JwtTokenInfoBenchmarks.cs:14,34-43`). Neither is named
   in `perf-baseline.json` (`:4-11,14-18`), so both run under `--filter "*"` ungated and outside the
   vacuity check, which only covers names the baseline lists (`build/perfgate/Program.cs:57-62,76-86`);
   the verifier's OK line counts every measured benchmark, these two included (`Program.cs:112`).
   The Decision suite paragraph, the ceilings bullet ("one per specification and query-pipeline
   benchmark") and the ratio-floor trade-off (two of ten, six on allocations alone, two ungated) are
   reworded to match.
2. The benchmark project also references `MMCA.Common.UI`, for `JwtTokenInfo.IsFresh`
   (`MMCA.Common.Benchmarks.csproj:21-24`); the suite stays DB-free. The Decision suite paragraph and
   the coverage trade-off are reworded to match.
3. The job is one of nine required merge gates, not eight: `Redis integration (Testcontainers)` was
   promoted to required (`MMCA.Common/CONTRIBUTING.md:60,72-74`), and the `changes` classifier
   comment says all 9 required contexts must post green (`ci.yml:45-48`). The Decision bullet is
   reworded; the 2026-07-28 live-protection read it cites is kept as recorded.
4. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.335.0`, no
   longer `v1.313.0` (ADC `MMCA.ADC/.github/workflows/deploy.yml:1358`, Store
   `MMCA.Store/.github/workflows/deploy.yml:1144`). The Decision paragraph is reworded to match.
5. Anchors re-verified against current source: `MMCA.Common/.github/workflows/ci.yml:537-538` (job
   and name), `:541` (15-minute budget), `:570-571` (`--filter "*"` and Short-job rationale; `:571`
   for the Short job alone), `:573` (run), `:582` (perfgate), `:562,568,576` (code-flag guards),
   `:45-48` (the classifier comment); `CONTRIBUTING.md:68-71,210` (the Performance gate entry and
   its ruleset-payload context; the payload at `:202-211` still lists eight contexts, omitting
   `Redis integration (Testcontainers)`); `release.yml:103,382` (the two cache-key comments; no step invokes
   perfgate); ADC `deploy.yml:1317` (job), `:1353-1354` (step name and id), `:1355`
   (`!cancelled()`), `:1358` (action), `:1362` (window), `:1364-1365` (skip inputs), `:1712`
   (`deploy.needs`); Store `deploy.yml:1102`, `:1139-1140`, `:1141`, `:1144`, `:1148`,
   `:1150-1151`, `:1483`; `action.yml:118-123` (justification refusal), `:158-168` (age check),
   `:170-202` (client-side listing, up to 5 pages), `:284-293` (success mode takes the newest run);
   and ADR-015's "not runtime behavior" sentence at `015-architecture-fitness-functions.md:160`. The
   anchors in the earlier revisions are kept as recorded.

## Revision (2026-12-08)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job
name and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
perfgate arguments, the three code-flag guards, the absence of a `push` trigger, the ten-benchmark
suite with its eight ceilings and single 1000x floor, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded. What moved is the required-context count and the
consumers' pin of the shared action, plus line anchors.

1. The job is one of twelve required merge gates, not nine: `RabbitMQ integration (Testcontainers)`,
   `Package-mode consumer (pack + local feed)` and `AppHost integration (Aspire.Hosting.Testing)`
   joined the list (`MMCA.Common/CONTRIBUTING.md:60-79`; the Performance gate entry and its "defeats
   it" wording are unchanged at `:68-71`). The reproducible ruleset payload still lists eight
   contexts (`CONTRIBUTING.md:207-216`, Performance gate at `:215`), so it now lags the list by four.
   The `changes` classifier comment still says all 9 required contexts must post green
   (`MMCA.Common/.github/workflows/ci.yml:47`); that is a stale source comment, not a change to this
   gate. The Decision bullet is reworded; the 2026-07-28 live-protection read it cites is kept as
   recorded.
2. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.340.0`, no
   longer `v1.335.0`, on all four freshness steps (ADC
   `MMCA.ADC/.github/workflows/deploy.yml:1355,1375,1398,1438`, Store
   `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`). The Decision paragraph is
   reworded to match.
3. Anchors re-verified against current source: `MMCA.Common/.github/workflows/ci.yml:549-550` (job
   and name), `:553` (15-minute budget), `:582-583` (`--filter "*"` rationale), `:583-584` (Short-job
   rationale), `:585` (run), `:594` (perfgate), `:574,580,588` (code-flag guards), `:45-48` (the
   classifier comment), `:14-16` (pull_request only); `CONTRIBUTING.md:60,68-71,215` and the payload
   at `:202-225`; ADC `deploy.yml:1334` (job), `:1370-1371` (step name and id), `:1372`
   (`!cancelled()`), `:1375` (action), `:1379` (window), `:1381-1382` (skip inputs), `:1729`
   (`deploy.needs`); Store `deploy.yml:1102`, `:1139-1140`, `:1141`, `:1144`, `:1148`,
   `:1150-1151`, `:1483` (unchanged); `release.yml:103,382` and `action.yml:118-123`, `:158-168`,
   `:170-202`, `:284-293` (unchanged); and ADR-015's "not runtime behavior" sentence at
   `015-architecture-fitness-functions.md:170`. The anchors in the earlier revisions are kept as
   recorded.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: the `performance-smoke` job name
and 15-minute budget, the benchmark command (`--filter "*" --job Short --exporters json`), the
verifier and its vacuity checks, the single 1000x ratio floor, the roughly 25% ceiling headroom, the
release workflow's non-use of `build/perfgate`, and the consumer `freshness` job (four steps,
`load-freshness` second, success mode with no `required-jobs` input, 35-day window, break-glass skip
with a mandatory justification) are as recorded. What moved is the scope of the suite, the
required-context count and the consumers' pin of the shared action, plus line anchors.

1. The suite is twelve `[MemoryDiagnoser]` benchmarks in four classes, not ten in three:
   `CommandPipelineBenchmarks` adds `CommandPipeline_NoOpHandler` and
   `CommandPipeline_SavesOneAggregate`
   (`MMCA.Common/Tests/Performance/MMCA.Common.Benchmarks/CommandPipelineBenchmarks.cs:26,95-100`).
   Both carry a ceiling, `5000` and `172000` B/op (`perf-baseline.json:12-13`) over measured values of
   4008 and 137684 (`:2`), so there are ten ceilings (`:4-13`) and eight benchmarks gated on
   allocations alone. The two `JwtTokenInfoBenchmarks` remain ungated.
2. The suite is no longer DB-free. The save benchmark loads an aggregate by id through EF Core and
   writes it with its outbox row in one transaction over in-memory SQLite
   (`CommandPipelineBenchmarks.cs:29,41-61,135-145`), which also puts the outbox payload serialization
   under a ceiling
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:189`). The
   project references Infrastructure for it (`MMCA.Common.Benchmarks.csproj:23`). Both command
   benchmarks run the default decorator pipeline: the opt-in caching decorator is not registered
   (`CommandPipelineBenchmarks.cs:56-60`), so its cost is ungated. The Context sentence, the Decision
   suite paragraph and the coverage trade-off are reworded to match, and the trade-off now also says
   that the filter and sort benchmarks compose an expression without executing it
   (`QueryPipelineBenchmarks.cs:54-76`).
3. The job is one of thirteen required merge gates, not twelve: `coverage-risk` (ADR-147) joined the
   list (`MMCA.Common/CONTRIBUTING.md:60-82`, entry at `:72-74`). The reproducible ruleset payload now
   lists all thirteen (`:210-224`) and is stated to match the live ruleset (`:236`), so the lag recorded
   on 2026-12-08 is closed and its description is removed from the Decision bullet. The 2026-07-28
   live-protection read cited there is kept as recorded.
4. The consumers pin the shared `freshness-gate` action by commit SHA annotated `v1.343.0`, no longer
   `v1.340.0`, on all four freshness steps (ADC
   `MMCA.ADC/.github/workflows/deploy.yml:1355,1375,1398,1438`, Store
   `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`); the action itself is identical in the
   two releases.
5. Anchors re-verified against current source: `perf-baseline.json:1-22` (file), `:15-21` (ratio
   floors), `:16-20` (the one rule), `:19` (its minimum); `CONTRIBUTING.md:219` (this gate in the
   payload; its list entry at `:68-71` is unchanged); `release.yml:103,384` (the two cache-key
   comments); ADC `load-test.yml:19-32` (triggers; Store `:11-21` unchanged); and ADR-015's "not
   runtime behavior" sentence at `015-architecture-fitness-functions.md:175`. The `ci.yml`,
   `Program.cs`, `action.yml` and consumer `deploy.yml` anchors are unchanged. The anchors in the
   earlier revisions are kept as recorded.

## Related
ADR-015 (structural fitness functions, which explicitly stop at structure and registration; this is
their runtime-cost counterpart), ADR-038 (the other build-gating control set, applied to supply-chain
provenance rather than cost), ADR-041 (production telemetry, which observes cost after deploy where
this fails it before merge), ADR-055 (the specification contract whose per-instance compiled-delegate
cache the ratio floor protects), ADR-034 (the generic query layer whose per-request filter, sort and
shaping cost the allocation ceilings bound).
