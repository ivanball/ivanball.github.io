# ADR-064: Deploy Preconditions as Proof-of-Recency Gates

## Status
Accepted (2026-08-01). Revised 2026-08-07: the MMCA.Helpdesk workflow inventory below was corrected
(it also carries `release-templates.yml`, and its `ci.yml` runs two jobs, not one); the conclusion
that Helpdesk has no rollout for a recency gate to block is unchanged. Revised 2026-09-01: the broker
recency gate now requires TWO job conclusions, `cross-service` and `servicebus-emulator-smoke`, in
both repos (ADC promoted the emulator tier on 2026-08-31 as TD-17, Store immediately after), so the
bullet that described one required job and treated `servicebus-emulator-smoke` as the advisory job
that justifies reading jobs instead of the run conclusion is restated; that justification now rests
on `apphost-smoke`, which is still advisory. The same date records a second change, in MMCA.ADC
only: `backend-test-gate` (TD-20, added 2026-08-31) joined `deploy.needs`, so ADC's deploy condition
now tolerates `skipped` from two conditional test gates rather than one, while MMCA.Store still
tolerates it from `e2e-gate` alone. The three freshness gates and the gate mechanism are unchanged.
Revised 2026-09-03: MMCA.Store gained its own `backend-test-gate`, so the asymmetry the 2026-09-01
revision recorded is closed and both repos now run the same complementary pair of conditional test
gates.
Revised 2026-09-11: a **fourth** freshness gate, `cross-browser-freshness`, now runs in both repos
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so
every sentence that said "three" says four, and the same break-glass input governs all four. MMCA.ADC
also added a third conditional test gate, `ai-eval-gate`
(`MMCA.ADC/.github/workflows/deploy.yml`), which Store does not have, so the two
`deploy.needs` lists are no longer identical: 12 entries in ADC, 11 in Store.
Revised 2026-09-19: the MMCA.Helpdesk inventory is corrected again. Its `ci.yml` now runs **four**
jobs, not the two the 2026-08-07 revision recorded: `changes`, `build-and-test`, `template-smoke`
and `postgresql-canary`, the last an advisory `continue-on-error` PostgreSQL consumer canary added
for ADR-113. The workflow-file count is still four and none of the four `ci.yml` jobs has an Azure
step, so the conclusion that Helpdesk has no rollout for a recency gate to block is unchanged.
Revised 2026-09-25: the gates, their windows, the break-glass contract and the `ai-eval-gate` asymmetry (12 `deploy.needs`
entries in ADC, 11 in Store) are unchanged.
Revised 2026-10-01 (the four gate bodies now run as one shared composite action owned by MMCA.Common,
so the per-repo copies and their message differences are gone; see Revision below).
Revised 2026-10-06: the job-reading gates now page an unfiltered run listing and filter completed runs client-side (MMCA.Common v1.220.0).
Revised 2026-10-07: the four gates now run as the four steps of one `freshness` job that skips a docs-only push, `backend-test-gate` is retired in both repos, and the success-only lookup filters client-side (see Revision below).
Revised 2026-10-07: the Rationale's API-cost sentence now states the bounded read count and the
per-repo job timeout, and the Decision notes that both CONTRIBUTING files still name the gates as jobs.
Revised 2026-10-21: both CONTRIBUTING files now name the single `freshness` job and its four steps,
the broker-step comments are restated (neither mentions an advisory job; they differ in two places).
Revised 2026-10-26: code references re-checked after a one-line `deploy.yml` insertion in both apps and a five-line `e2e.yml` insertion in ADC.
Revised 2026-10-28: code references re-checked after both CONTRIBUTING files moved their push-only sentence.
Revised 2026-11-23: both apps now pin the shared freshness-gate action (and every other MMCA.Common action) to a release-tag commit instead of `@main`.
Revised 2026-12-02: the shared freshness-gate action takes an optional `failure-key-job-prefix`, and both apps' `dr-freshness` step sets it to `drill (` so a failed drill of one database blocks deploys until that database drills green (see the Revision below).
Revised 2026-12-06: the shared freshness-gate action is now pinned to the MMCA.Common v1.335.0 release-tag commit.
Revised 2026-12-08: the shared freshness-gate action is now pinned to the MMCA.Common v1.340.0 release-tag commit.
Revised 2026-12-18: the shared freshness-gate action is now pinned to the MMCA.Common v1.343.0 release-tag commit.
Revised 2027-01-01: the broker tier stays off the deploy path by policy rather than for lack of Docker, MMCA.ADC also runs it as a required pull-request check so its recency proof can come from a pull-request run, MMCA.Helpdesk's `ci.yml` runs six jobs, and the API-read counts are corrected (see Revision below).

## Context
A production rollout in both deployed apps waits on a list of jobs in `deploy.needs`
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Most of
those jobs have the change itself as their subject: a supply-chain audit (ADR-038), a FinOps
cost check, a chromium end-to-end run against the booted stack. They answer "is this build good."

Four kinds of verification cannot answer that question inside a deploy, because they cost
too much to run there or are kept out by policy. A point-in-time restore takes minutes and
provisions a real Azure database
(`MMCA.ADC/.github/workflows/dr-drill.yml`, `MMCA.Store/.github/workflows/dr-drill.yml`). A k6
load run drives sustained traffic at production read endpoints
(`MMCA.ADC/.github/workflows/load-test.yml`). The Testcontainers broker round-trip boots
extracted hosts (all four in ADC; Catalog and Sales, but not Identity, in Store) against real SQL
Server and broker containers, and both repos keep it off the deploy chain by policy: "a deploy never
waits on a Testcontainers run"
(`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.Store/.github/workflows/cross-service-tests.yml`). Docker itself
is available there, since the deploy-path `e2e-gate` boots the whole Aspire stack on it
(`MMCA.ADC/.github/workflows/e2e.yml`, `MMCA.Store/.github/workflows/e2e.yml`).
The firefox and webkit end-to-end legs cost roughly
twenty minutes per engine and were taken off the per-deploy gate in 2026-07 for exactly that reason,
leaving the deploy-path `e2e-gate` chromium-only
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Each therefore lives on its own schedule: weekly
Monday for the drill (`MMCA.ADC/.github/workflows/dr-drill.yml`, `MMCA.Store/.github/workflows/dr-drill.yml`), monthly for the load test
(`load-test.yml`, Store), weeknights for the broker tier
(`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.Store/.github/workflows/cross-service-tests.yml`), and alternating weekly crons for the two
non-chromium engines, Monday firefox and Thursday webkit
(`MMCA.ADC/.github/workflows/e2e.yml`, `MMCA.Store/.github/workflows/e2e.yml`). Both repos can also
dispatch the broker tier by hand. MMCA.ADC alone adds a third trigger: it runs on
every pull request to `main`, where `cross-service` and `servicebus-emulator-smoke` are documented as required checks
(`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.ADC/CONTRIBUTING.md`). Store's runs on
the schedule and on dispatch alone (`MMCA.Store/.github/workflows/cross-service-tests.yml`).

ADR-009 requires that those objectives exist and that a restore be **drilled**: its DR doc carries a
drill-result table "that cannot stay empty." It says nothing about age. A drill recorded in March and
a drill recorded last Monday read identically in a document, and a scheduled workflow that has been
silently failing for six weeks still leaves a green-looking history behind it. Nothing decided what a
deploy should do when the newest proof is old. ADR-057, the other CI-gate record, is explicitly a
pull-request merge gate over migration shape and covers none of this.

## Decision
A production deploy is blocked not only on green tests but on **proof of recency** for out-of-band
verification: four gates assert that a real drill, a real load run, a real broker round-trip and a
real run on each non-chromium browser engine happened recently enough to still mean something.

- **Four recency gates run as the four steps of one `freshness` job in `deploy.needs`, beside the
  result-based gates.** The job is listed with `changes`, `supply-chain`, `cost-guard`, `e2e-gate`,
  `foundation` and `build-images`, plus `ai-eval-gate` in ADC only, which is why ADC's list carries 8
  entries and Store's 7 (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The job runs on `ubuntu-latest` holding
  `actions: read` and `contents: read` only, with a 5-minute timeout in ADC and 10 in Store
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
  Each step keeps its gate's name as both `name` and `id`: `dr-freshness`, `load-freshness`,
  `cross-service-freshness` and `cross-browser-freshness`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The last three
  carry `if: ${{ !cancelled() }}`, so they still run and report after an earlier step fails
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Every step calls one shared composite
  action, `ivanball/MMCA.Common/.github/actions/freshness-gate`, pinned in both apps to the commit of
  an MMCA.Common release tag, named in a trailing comment, rather than a branch ref
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so the gate logic has one
  implementation (`MMCA.Common/.github/actions/freshness-gate/action.yml`) and a change to it reaches
  a consumer only through a pin bump in that consumer (`MMCA.Store/.github/workflows/deploy.yml`).

- **Each gate asks the Actions API for the newest proof of one workflow and fails on its age.** The
  window is the action's `window-days` input: `8` for the weekly DR drill
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), `35`
  for the monthly k6 run, `5` for the weekday-nightly broker tier (ADC, Store, widened from 3 on 2026-07-18 to tolerate a weekend or holiday, a note carried in ADC and in Store), and `10` for the two alternating weekly browser
  crons (ADC, Store, a seven-day per-engine cadence plus slack for a skipped night or
  a late re-run, reasoned inline in ADC and in Store). The DR and load
  gates pass no `required-jobs`, so the action pages an unfiltered run listing of `dr-drill.yml` and
  `load-test.yml` respectively, keeps the runs that completed with conclusion `success` (filtered
  client-side) and reads the newest one's `updated_at`
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`), computes the age in whole
  days and fails when it exceeds the window
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). The DR gate alone also
  passes `failure-key-job-prefix: 'drill ('` (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so it has a second way to fail: a `drill (...)` job
  that concluded `failure` or `timed_out` in one of the newest completed `dr-drill.yml` runs, with no
  success of the same job in a newer run, fails the gate whatever the proof's age
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`).

- **Absence fails; it does not pass.** An empty result (no successful run at all) prints a `FAIL` line
  naming the workflow to dispatch and exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`); in the job-reading modes a missing
  proof sets the `fail` flag and the step exits 1 at the end
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). One action produces every
  message, so both repos print the same sentences apart from the scan bound in the cross-browser absence message. A failed Actions API read
  also fails closed with `::error::`, in every mode
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`).

- **The broker gate keys off the jobs, not the run conclusion.** It passes the two broker job names as
  `required-jobs` with `required-jobs-mode: same-run` and `max-runs: '25'`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
  so the action enumerates completed runs of `cross-service-tests.yml` (any conclusion) and, for each,
  asks the jobs API which jobs concluded `success`, stopping at the first run where all the named jobs
  did (`MMCA.Common/.github/actions/freshness-gate/action.yml`). The listing is requested
  without a server-side `status` filter and narrowed to completed runs client-side, paging (at most
  five pages of `max-runs` each) until `max-runs` completed runs are collected or the listing ends, and
  the first listed run's id and creation time go to the step summary so a stale listing is visible
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). Two jobs are required in both repos as of
  2026-08-31 (ADC, TD-17) and immediately after in Store: `cross-service`, the Testcontainers RabbitMQ
  outbox to broker to consumer round-trip, and `servicebus-emulator-smoke`, the Azure Service Bus
  emulator topology plus AMQP round-trip, so the production transport is a deploy precondition too
  (ADR-066). The reasoning for reading jobs rather than the run is recorded inline in both repos: a
  skip-if-unchanged guard can make a run conclude `success` with the test jobs skipped and no
  round-trip executed (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Both comments also count a completed run of any
  conclusion, "so a cancelled-but-proven run still counts"
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Neither
  mentions an advisory job, and neither repo's `cross-service-tests.yml` carries an advisory job today: its jobs are `should-run`,
  `cross-service` and `servicebus-emulator-smoke`
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.Store/.github/workflows/cross-service-tests.yml`).

- **The cross-browser gate resolves each engine separately, for the same reason.** It passes
  `E2E (firefox)` and `E2E (webkit)` as `required-jobs` with `required-jobs-mode: per-job`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
  so the action walks completed `e2e.yml` runs newest first once per engine, takes the first run in
  which that engine's job concluded `success`, and age-checks each engine's proof on its own; any
  engine that is stale or missing sets the `fail` flag, so both are reported before the step exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). Two properties of
  the nightly force the per-job read: the engines run on alternating crons, so the newest firefox proof
  and the newest webkit proof normally come from different runs and there is no single run to point at,
  and the scheduled non-chromium legs are `continue-on-error`, so a run can conclude `success` with an
  engine red (`MMCA.ADC/.github/workflows/e2e.yml`, `MMCA.Store/.github/workflows/e2e.yml`).
  ADC records both properties inline
  (`MMCA.ADC/.github/workflows/deploy.yml`); Store's comments record
  only the alternation (`MMCA.Store/.github/workflows/deploy.yml`).

- **Break-glass exists as a dispatch input pair and refuses to fire without a written reason.**
  `workflow_dispatch` carries `skip_freshness_gates` (boolean, default `false`) and
  `skip_justification` (string, default empty)
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
  Every step passes both to the action as `skip` and `skip-justification`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), which maps them into its
  step environment (`MMCA.Common/.github/actions/freshness-gate/action.yml`) and, when the flag
  is true with an empty justification, emits `::error::` and exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). With a justification it writes a
  headed break-glass block plus the reason to the step summary, raises a `::warning::` annotation
  carrying the same text, and exits 0
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). One input governs all four gates,
  because every step reads the same two inputs.

- **The skip path is unreachable on a push, and the gates never run on a pull request or a docs-only
  push.** `inputs` is empty outside a dispatch, so `${FG_SKIP:-false}` reads `false`
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`), and the `freshness` job carries
  `if: github.event_name != 'pull_request' && needs.changes.outputs.code == 'true'`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`): the
  gates run on a push or manual dispatch that changes code, and a docs-only push skips them along with
  the deploy, whose condition also requires `needs.changes.outputs.code == 'true'`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

- **A break-glass skip still reports success, which is what the deploy condition demands.** The deploy
  runs under `always()` with explicit per-need results and requires `success` from the `freshness` job
  by name; only a conditional gate may be `skipped`
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Store allows it for `e2e-gate` alone, which runs
  only when the diff touches the UI (`MMCA.Store/.github/workflows/deploy.yml`); ADC allows it for
  `e2e-gate` (`MMCA.ADC/.github/workflows/deploy.yml`) and for `ai-eval-gate`, which runs only when
  the diff touches the scoring code (`MMCA.ADC/.github/workflows/deploy.yml`). A code deploy that
  skips `e2e-gate` is still tested: the test gate is the pull request's `build-and-test`, because
  branch protection enforces admins and requires an up-to-date branch, so the merged tree is the
  PR-tested tree (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Exiting 0 inside the step is what keeps
  break-glass compatible with that contract, and both repos say so in the comment above the condition
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

- **Deploy-time only, and deliberately not a required merge check.** Both repos document the
  `freshness` job (the four gates) as push-only, run after merge and never added to branch protection,
  since a job that never runs on a pull request would block every merge
  (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`). In both
  files the push-only half is the earlier passage and the "do not require these jobs" sentence is the
  later one. Both match the workflow: the earlier passage names the single `freshness` job and all
  four of its steps (`dr-freshness`, `load-freshness`, `cross-service-freshness` and
  `cross-browser-freshness`), and the later sentence lists `freshness` among the push-only jobs
  (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`), which is the one job that runs
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

**Adoption is the two deployed apps, and all four gates are the same shape in both.** The
`deploy.needs` lists are not identical, because ADC carries `ai-eval-gate` and Store does not:
8 entries in ADC against 7 in Store (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The `freshness` job and `e2e-gate` are common to the
two lists. There is no per-repo gate body: both repos call
the same MMCA.Common action, so every message is identical apart from that scan bound, and the only per-repo difference in the
gate inputs is the cross-browser scan bound, 40 completed `e2e.yml` runs in ADC against 50 in Store
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The job
timeout differs too, 5 minutes in ADC against 10 in Store
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The
broker-step comments explaining the job read differ in two places: ADC's opens with a "Shared
composite action (ADR-038)." sentence and Store's closes with the clause "and a cancelled run can
still hold a genuine proof" (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`);
ADC's backlog items TD-02 and TD-17 survive only in comments, in ADC
(`MMCA.ADC/.github/workflows/deploy.yml`) and in the Store step header that mirrors them
(`MMCA.Store/.github/workflows/deploy.yml`); the header comments above each step still
differ in wording.
**MMCA.Helpdesk has no
deploy pipeline at all**: its `.github/workflows/` holds four files, `ci.yml`, the two Claude
workflows, and `release-templates.yml`, and the fourth publishes the MMCA.Templates `dotnet new` pack
to nuget.org on a `templates-v*` tag rather than rolling anything out
(`MMCA.Helpdesk/.github/workflows/release-templates.yml`). `ci.yml` runs six jobs and none
signs in to Azure or deploys anything (the template's Bicep files are compiled, never deployed):
`changes` classifies the changed paths so the three advisory jobs below can skip a
docs-only pull request (`MMCA.Helpdesk/.github/workflows/ci.yml`), `build-and-test` builds and
tests against MMCA.Common source (`MMCA.Helpdesk/.github/workflows/ci.yml`), `template-smoke`
packs the template, generates an app and builds it through `build/templates/smoke.ps1`
(`MMCA.Helpdesk/.github/workflows/ci.yml`), `integration-tests` runs the integration tier against a
real SQL Server service container, `integration-canary` runs the integration tier of a generated
two-module app the same way, and `postgresql-canary` generates a
PostgreSQL-shaped app against a real `postgres:17` service container as the ADR-113 consumer canary.
The last three are advisory by `continue-on-error` and gated on `needs.changes.outputs.code == 'true'`
(`MMCA.Helpdesk/.github/workflows/ci.yml`). There is no rollout for a recency gate to
block.
**MMCA.Common has no deploy workflow either**: its `.github/workflows/` holds three files, `ci.yml`,
`release.yml` and `load-tests.yml` (a scheduled and manually dispatched load run, `MMCA.Common/.github/workflows/load-tests.yml`); it publishes
packages on a tag rather than deploying a service, and none of those files runs a freshness gate. It does own the gate implementation: the composite action
`MMCA.Common/.github/actions/freshness-gate/action.yml`, which both deployed apps consume.

## Rationale
- **A proof with no expiry date is documentation, not a control.** ADR-009 already required the drill
  to be recorded, and recording it was the honest half of the problem; a record has no shelf life. The
  age comparison is what converts an artifact into something that can say no.
- **The expensive verification stays off the deploy path.** Running the restore, the k6 scenario or a
  Testcontainers broker tier per deploy would add minutes and real Azure or Docker cost to every
  rollout, and both repos rule the broker tier out of the deploy chain outright. A bounded set of
  Actions API reads (at most
  five listing pages per listing, one listing in the success and same-run modes and one per required
  job in the per-job mode the cross-browser gate uses, plus one jobs read per scanned
  run, repeated per required job in the per-job mode only, `MMCA.Common/.github/actions/freshness-gate/action.yml`; the DR gate's failure
  key lists the runs a second time and reads the jobs of each completed run it scans, up to
  `max-runs`, so that gate reads at most ten listing pages) inside a job with a 5-minute
  timeout in ADC and 10 in Store (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) buys the same guarantee at effectively zero marginal
  cost, which is exactly why the gate is affordable enough to keep enabled.
- **Fail on absence, because a vacuous gate is worse than none.** A gate that passes when it finds
  nothing reads as evidence while proving nothing, so an empty query result exits 1 rather than 0.
- **Job-level truth for the broker and cross-browser gates.** The run conclusion is wrong in both
  directions here (a skipped-but-green run, a failed-but-proven run), so the only honest signal is
  whether the specific job that performs the round-trip, or that drives the engine, actually ran and
  passed. Keying off the cheaper signal would have produced both a false pass and a deploy-blocking
  false red.
- **An unenforced proof rots quietly.** Moving firefox and webkit off the per-deploy gate saved the
  minutes but left nothing asserting those legs still passed, so cross-engine coverage could sit red
  for weeks while deploys kept shipping green
  (`MMCA.Store/.github/workflows/deploy.yml`). A recency gate restores enforcement for a
  bounded set of Actions API reads (at least one listing page per engine plus one jobs read per scanned
  run) rather than by putting roughly forty minutes of browser time back on every UI
  deploy (`MMCA.ADC/.github/workflows/deploy.yml`).
- **A justified skip beats an undocumented one.** The alternative to break-glass is not "no skip," it
  is someone commenting the gate out or force-merging around it. Requiring a non-empty reason, then
  printing it in the step summary and as a run annotation, ties the decision to the exact deploy that
  shipped without it.
- **Windows are the cadence plus slack, not round numbers.** 8 days over a weekly cron, 35 over a
  monthly one, 5 over a weekday-only nightly, 10 over a weekly per-engine cron: each tolerates one
  missed or delayed run without tolerating a dead schedule. Store's comment states the boundary
  explicitly for the newest window: 7 plus 1 would red the deploy on any single-week hiccup, and a
  wider one would let an engine rot for two full cycles (`MMCA.Store/.github/workflows/deploy.yml`).

## Trade-offs
- **An unrelated stale proof blocks an unrelated deploy.** A one-line hotfix does not ship when the
  monthly k6 cron did not fire, and the failure surfaces after merge: the `freshness` job goes red and
  `deploy` is left skipped by its explicit per-need condition
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The coupling is deliberate, and the cost is a
  blocked rollout at whatever moment the schedule happened to lapse.
- **Break-glass is auditable but human-judged.** Only non-emptiness is checked: nothing rates the
  reason, there is no second approver, no expiry and no tracked follow-up beyond the step-summary
  sentence telling the operator to re-run the workflow. One input also skips all four gates at once,
  so a deploy forced past a broken broker nightly silently forgoes the DR, capacity and cross-engine
  proofs too.
- **Recency is not relevance.** The DR drill rotates across the live per-service databases by ISO week
  (four in ADC, three in Store), so a "fresh" recovery proof may belong to a database this deploy does
  not touch (`MMCA.ADC/.github/workflows/dr-drill.yml`, `MMCA.Store/.github/workflows/dr-drill.yml`). The same applies to the newest k6
  run, the newest firefox and webkit legs and, in Store, the newest broker round-trip: each normally
  proved an earlier commit, not this one. ADC's broker proof is usually closer: both broker jobs are
  required on an up-to-date pull request, so the run that let a change merge tested the tree being
  deployed (`MMCA.ADC/CONTRIBUTING.md`). The cross-browser window is the
  widest, so a UI change can ship against an engine proof up to ten days old. The run listing carries no event or branch filter
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so in ADC any pull-request
  run of `cross-service-tests.yml` satisfies the broker gate, and the newest one can instead belong to
  another branch, even one that never merged.
- **Whole-day arithmetic widens every window.** The age is integer division by 86400 compared with
  `-gt` (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so a proof up to a day
  older than the stated number still passes.
- **The job-reading gates scan a bounded history.** The broker gate walks at most the 25 most recent
  completed runs (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) and the cross-browser gate at most 40 in ADC and 50 in
  Store (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`); the action rejects a `max-runs` outside 1 to 100
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). Past the bound they fail closed
  with a message that names it, "no completed <workflow> run among the newest <N> in which <jobs>
  executed and passed" (`MMCA.Common/.github/actions/freshness-gate/action.yml`). Each scanned run
  also costs a second API call for its jobs, and the cross-browser gate pays that per engine; when
  in-progress runs crowd the listing, collecting the completed runs can take extra listing pages
  (at most five, `MMCA.Common/.github/actions/freshness-gate/action.yml`).
- **No pull-request signal.** Because the gates are push-only, a contributor cannot learn from the PR
  that a proof is about to be stale; the discovery happens on the post-merge deploy run.

## Revision (2026-10-01)
The four gate bodies no longer live in each repo's `deploy.yml`. MMCA.Common v1.216.0 (#463) added the
composite action `MMCA.Common/.github/actions/freshness-gate/action.yml`, and both deployed apps now call it
from a single step per gate (`MMCA.ADC/.github/workflows/deploy.yml`,
`MMCA.Store/.github/workflows/deploy.yml`). The decision is unchanged: the same four gates, windows (`8`,
`35`, `5`, `10`, now the `window-days` input in place of the job-level `FRESHNESS_DAYS`), job-reading logic,
fail-on-absence rule and break-glass contract hold, and the deploy condition and `deploy.needs` counts (12 in
ADC, 11 in Store) are untouched. What changed is where the logic lives and three consequences of sharing it.
First, the per-repo differences in messages are gone (apart from the cross-browser scan bound): ADC's broker
failure messages no longer carry the `(TD-02 / TD-17)` suffix, and the broker-gate step comments in the two
repos are now identical (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`),
so ADC's inline naming of `apphost-smoke` and of the 2026-07-21 to 07-24 break-glass incident, and Store's
comment about `workflow_call` legs not appearing in the listing, no longer exist in source. Second, the
job-reading failure message now names the scan bound (`MMCA.Common/.github/actions/freshness-gate/action.yml`)
and a failed Actions API read fails closed with `::error::`, so the "never ran rather than not recently"
ambiguity the Trade-offs recorded is gone. Third, the cross-browser gate age-checks each engine independently
rather than computing the older of the two proofs, which gives the same outcome. The Adoption paragraph now
records that MMCA.Common owns the gate implementation. Not recorded as a decision here: both apps reference
the action at the mutable ref `@main` (`MMCA.ADC/.github/workflows/deploy.yml`,
`MMCA.Store/.github/workflows/deploy.yml`) while other actions in the same file are pinned to a commit SHA
(`MMCA.ADC/.github/workflows/deploy.yml`), so a merge to MMCA.Common `main` changes both apps' deploy gates
with no consumer-side change. Whether that is deliberate is not determinable from source.

## Revision (2026-10-06)
- The job-reading listing changed in MMCA.Common v1.220.0 (`MMCA.Common/CHANGELOG.md`): runs are
  listed without the server-side `status=completed` filter, narrowed to completed runs client-side,
  paged (at most five pages) until `max-runs` completed runs are collected, and the first listed run
  is logged to the step summary (`MMCA.Common/.github/actions/freshness-gate/action.yml`).
  Decision and Trade-offs now record this, plus the 1 to 100 validation of `max-runs`. The pass/fail decision on a correct listing is unchanged.
- MMCA.Common's workflow inventory in the Adoption paragraph now lists five files, adding
  `load-tests.yml`; none runs a freshness gate, so the conclusion stands.
- Correction to the 2026-10-01 note on the `@main` ref: third-party actions are SHA-pinned
  (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), but
  every first-party MMCA.Common action in both files is referenced at `@main`, not only
  `freshness-gate` (ADC, Store).
- The code references in this ADR were re-checked against the source.
- Gates, windows, `deploy.needs` counts (12 in ADC, 11 in Store) and the break-glass contract are unchanged.

## Revision (2026-10-07)
- The four freshness gates are no longer four jobs. Both apps run them as the four steps of one
  `freshness` job, each step keeping its gate's name as `name` and `id`, the last three under
  `if: ${{ !cancelled() }}` (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), and `deploy.needs` names `freshness` in their
  place (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
  Gate names, windows, job-reading modes, scan bounds and the break-glass contract are unchanged.
- The `freshness` job skips a docs-only push (`needs.changes.outputs.code == 'true'`,
  `MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), as do `cost-guard` and,
  on a push, `supply-chain`; the deploy itself already skipped that path.
- `backend-test-gate` is retired in both repos, ending the post-merge `CI.slnf` re-test that ADC added
  as TD-20 on 2026-08-31 and Store adopted on 2026-09-03. Branch protection on both repos now enforces
  admins with strict up-to-date required checks, so the merged tree is the tree the pull request's
  `build-and-test` already tested (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`; the protection settings themselves live in
  GitHub, not in any file). The deploy condition therefore tolerates `skipped` from `e2e-gate` alone in
  Store and from `e2e-gate` and `ai-eval-gate` in ADC, and `ai-eval-gate` now also requires a diff that
  touches the scoring code (`MMCA.ADC/.github/workflows/deploy.yml`). The `deploy.needs` counts
  are 8 in ADC and 7 in Store.
- The success-only lookup used by the DR and load gates no longer lists runs with a server-side
  `status=success` filter: like the job-reading modes it pages an unfiltered listing and keeps the runs
  that completed with conclusion `success` client-side
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`). The pass/fail decision on a
  correct listing is unchanged.
- `cross-service-tests.yml` no longer carries an advisory job in either repo (the `apphost-smoke` job
  is removed; the jobs are `should-run`, `cross-service` and `servicebus-emulator-smoke`), so the
  advisory-job half of the broker gate's job-read rationale has no live example; the skip-if-unchanged
  half still applies.
- MMCA.Common's workflow inventory in the Adoption paragraph is three files; its two Claude workflows
  are deleted.
- The code references in this ADR were re-checked against the source.

Re-verified against current source after the v1.233.0 release. The gates, windows, `deploy.needs` counts (8 in
ADC, 7 in Store, `MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`) and the
break-glass contract are unchanged; the counts quoted in the earlier dated Status sentences and Revision
sections are historical and are left as written.

1. Rationale no longer says "one or two Actions API reads inside a five-minute job": a gate reads at
   most five listing pages, once per required job in the per-job mode the cross-browser gate uses
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), and
   adds one jobs read per scanned run per required job
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`), and the `freshness` job timeout
   is 5 minutes in ADC and 10 in Store (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).
2. Decision now notes that both `CONTRIBUTING.md` files still list the gates by step id as though
   each were a job (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`) and list
   "the freshness gates" among the push-only jobs (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`), while the job that runs is `freshness`.
## Revision (2026-10-21)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store) and the
break-glass contract are unchanged. Two descriptions moved.

1. Both `CONTRIBUTING.md` files now name the single `freshness` job and all four of its steps
   (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`), and the "do not require
   the push-only jobs" sentence lists `freshness` (`MMCA.ADC/CONTRIBUTING.md`, `MMCA.Store/CONTRIBUTING.md`). The Decision no longer says the enumerations are incomplete or
   that the files treat the gates as jobs.
2. The broker-step comments are restated. Neither mentions an advisory job; both count a completed
   run of any conclusion "so a cancelled-but-proven run still counts"
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). They
   differ in two places: ADC's leading "Shared composite action (ADR-038)." sentence
   (`MMCA.ADC/.github/workflows/deploy.yml`) and Store's trailing clause "and a cancelled run can
   still hold a genuine proof" (`MMCA.Store/.github/workflows/deploy.yml`).
3. The code references in this ADR were re-checked against the source. First-party MMCA.Common actions remain
   referenced at `@main`, the four freshness steps included, while third-party actions stay SHA-pinned.

## Revision (2026-10-26)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan bounds (25 for
the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts (5 minutes in ADC, 10 in
Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy condition, the broker-step comment
wording and the break-glass contract are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan bounds (25 for
the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts (5 minutes in ADC, 10 in
Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy condition and the break-glass contract
are unchanged. The wording of the "do not require the push-only jobs" sentence, which still lists `freshness`,
is unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy
condition, the broker-step comment wording, the `cross-service-tests.yml` job set and the
break-glass contract are unchanged. One description moved: the reference to the shared action.

1. The `@main` reference recorded in the 2026-10-01, 2026-10-06 and 2026-10-21 revisions no longer
   holds. Neither app's `deploy.yml` references any MMCA.Common action at `@main`: every first-party
   action is pinned to commit `e991c4707cacc90ab01217730eed5ec0960cac4c` with a `# v1.313.0`
   trailer, the four freshness steps included (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), as are `wasm-payload-budget`,
   `nuget-vulnerability-audit`, `cyclonedx-sbom` and `coverage-ratchet`
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Store states the policy in its
   header: first-party composite actions are pinned to a release tag's commit like third-party ones,
   so a change merged to MMCA.Common `main` reaches the pipeline only through a consumer PR, and
   the shared MMCA.Common `lint-workflows` action (`MMCA.Common/.github/actions/lint-workflows/action.yml`,
   which Common, ADC, Store and Helpdesk all run) fails a `uses:` that is not a 40-hex SHA, a local
   path or a digest-pinned `docker://` image (`MMCA.Store/.github/workflows/deploy.yml`). The Decision now records the pin, so the
   2026-10-01 note that "a merge to MMCA.Common `main` changes both apps' deploy gates with no
   consumer-side change" describes past state only.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-02)
The `dr-freshness` gate keys a failed drill to the database it drilled. The shared action takes an optional
`failure-key-job-prefix` input (`MMCA.Common/.github/actions/freshness-gate/action.yml`, handed to the step as
`FG_FAIL_PREFIX`; `MMCA.Common/CHANGELOG.md`). Empty, the default, changes no mode. When it is set, the gate
also walks the newest `max-runs` completed runs newest first and reads every job whose name starts with the
prefix (latest attempt): a job name that concluded failure or timed_out with no success of the same name in a
newer run blocks the gate, and the error names the job and that run's URL; a cancelled or skipped job neither
blocks nor clears, and a success in the same run does not clear it (`action.yml`). Both apps pass
`failure-key-job-prefix: 'drill ('` on the `dr-freshness` step only (`MMCA.ADC/.github/workflows/deploy.yml`,
`MMCA.Store/.github/workflows/deploy.yml`), and their `dr-drill.yml` names the drill job `drill (<database>)`
(`MMCA.ADC/.github/workflows/dr-drill.yml`, `MMCA.Store/.github/workflows/dr-drill.yml`), so a green drill of
another database cannot clear a failed one. The other three gates do not set the input.

## Revision (2026-12-06)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `freshness` job's `if` and permissions, the `deploy.needs`
lists and counts (8 in ADC, 7 in Store), the deploy condition, the broker-step comment wording, the
`cross-service-tests.yml` job set (still no advisory job), the `failure-key-job-prefix` wiring and
the break-glass contract are unchanged. One description moved: the release the shared action is
pinned to.

1. Both apps pin every freshness step to MMCA.Common commit
   `89f79fc8e8b0453fc3a573c975bd5b211b06d622` with a `# v1.335.0` trailer, the commit the `v1.335.0`
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so the Decision now names the
   `# v1.335.0` trailer in place of `# v1.313.0`. The pin is still a release-tag commit, not a
   branch ref. Store's pin-policy header is `MMCA.Store/.github/workflows/deploy.yml`, with the
   `lint-workflows` rule.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `freshness` job's `if` and permissions, the `deploy.needs`
lists and counts (8 in ADC, 7 in Store), the deploy condition, the broker-step comment wording, the
`cross-service-tests.yml` job set (still no advisory job), the `failure-key-job-prefix` wiring, the
`CONTRIBUTING.md` wording, the Helpdesk and MMCA.Common workflow inventories and the break-glass
contract are unchanged. One description moved: the release the shared action is pinned to.

1. Both apps pin every freshness step to MMCA.Common commit
   `b9639e2b84c7da26625217fe5a14bc7411c6b5e4` with a `# v1.340.0` trailer, the commit the `v1.340.0`
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so the Decision now names the
   `# v1.340.0` trailer in place of `# v1.335.0`. The pin is still a release-tag commit, not a
   branch ref.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` lists and counts (8 in ADC, 7 in Store), the
deploy condition, the `failure-key-job-prefix` wiring and the break-glass contract are unchanged. One
description moved: the release the shared action is pinned to.

1. Both apps pin every freshness step to MMCA.Common commit
   `ae9340d3faca629d08b068f0e3099f6f497299ec` with a `# v1.343.0` trailer, the commit the `v1.343.0`
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`), so the Decision now names the
   `# v1.343.0` trailer in place of `# v1.340.0`. The pin is still a release-tag commit, not a
   branch ref.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), the
`freshness` job timeouts (5 minutes in ADC, 10 in Store) and the gate logic are unchanged. The
account of the broker tier, the Helpdesk inventory and two API-read counts are corrected.

1. Context and Rationale no longer say that the gating jobs lack a Docker daemon or that the broker
   tier could not run on the deploy path. The deploy-path `e2e-gate` boots the Aspire stack on Docker
   (`MMCA.ADC/.github/workflows/e2e.yml`, `MMCA.Store/.github/workflows/e2e.yml`); the broker tier is
   kept out by policy, stated in the header of both repos' `cross-service-tests.yml`.
   Context therefore gives cost and policy as the only reasons, and names the hosts each repo's tier
   boots.
2. Context now records that ADC's `cross-service-tests.yml` also triggers on `pull_request` to
   `main`, with `cross-service` and `servicebus-emulator-smoke` listed as required checks in
   `MMCA.ADC/CONTRIBUTING.md`. Store's workflow has no such trigger. The `freshness` job itself is
   still never a merge check.
3. Trade-offs now records the consequence: `list_completed_runs` in
   `MMCA.Common/.github/actions/freshness-gate/action.yml` filters on neither event nor branch, so an
   ADC pull-request run counts as the broker proof. That is usually the run of the change being
   deployed, and can be the run of a branch that never merged.
4. Adoption now lists six jobs in `MMCA.Helpdesk/.github/workflows/ci.yml`, adding the advisory
   `integration-tests` and `integration-canary`. No job signs in to Azure or deploys anything
   (the template's Bicep files are compiled, never deployed), so the conclusion that Helpdesk has no
   rollout to block stands.
5. Rationale now states the read counts per mode: `newest_run_proving` makes one jobs read per
   scanned run for all the named jobs together, so the same-run broker gate pays it once and only the
   per-job cross-browser gate repeats it per job. That gate therefore makes more than the "two Actions
   API queries" the Rationale claimed.
6. Both apps pin all four freshness steps to MMCA.Common commit
   `bd392046304d1babf938833b7d1e7591c83b580c`, the commit the `v1.359.0` tag resolves to
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). The
   Decision now states the pinning rule without naming a version, which lives in each `deploy.yml`.

## Related
ADR-009 (states the recovery objectives and requires that a restore be drilled and recorded; this
record decides that a deploy is blocked on how recently that drill, and the capacity and broker proofs
beside it, actually happened), ADR-057 (the sibling CI-gate record, which constrains migration shape
and is explicitly a pull-request merge gate rather than a deploy gate).
