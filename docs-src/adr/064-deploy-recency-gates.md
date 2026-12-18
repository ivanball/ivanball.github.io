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
gates; Store's `deploy.yml` citations are re-anchored for the lines the new job displaced.
Revised 2026-09-11: a **fourth** freshness gate, `cross-browser-freshness`, now runs in both repos
(`MMCA.ADC/.github/workflows/deploy.yml:1039`, `MMCA.Store/.github/workflows/deploy.yml:953`), so
every sentence that said "three" says four, and the same break-glass input governs all four. MMCA.ADC
also added a third conditional test gate, `ai-eval-gate`
(`MMCA.ADC/.github/workflows/deploy.yml:500-502`), which Store does not have, so the two
`deploy.needs` lists are no longer identical: 12 entries in ADC, 11 in Store. Every `deploy.yml`
citation below is re-anchored for the lines the new jobs displaced.
Revised 2026-09-19: the MMCA.Helpdesk inventory is corrected again. Its `ci.yml` now runs **four**
jobs, not the two the 2026-08-07 revision recorded: `changes`, `build-and-test`, `template-smoke`
and `postgresql-canary`, the last an advisory `continue-on-error` PostgreSQL consumer canary added
for ADR-113. The workflow-file count is still four and none of the four `ci.yml` jobs has an Azure
step, so the conclusion that Helpdesk has no rollout for a recency gate to block is unchanged.
Revised 2026-09-25: every `deploy.yml` citation in both repos is re-anchored onto its current line.
The gates, their windows, the break-glass contract and the `ai-eval-gate` asymmetry (12 `deploy.needs`
entries in ADC, 11 in Store) are unchanged.
Revised 2026-10-01 (the four gate bodies now run as one shared composite action owned by MMCA.Common,
so the per-repo copies and their message differences are gone; see Revision below).
Revised 2026-10-06: the job-reading gates now page an unfiltered run listing and filter completed runs client-side (MMCA.Common v1.220.0), and every citation is re-anchored.
Revised 2026-10-07: the four gates now run as the four steps of one `freshness` job that skips a docs-only push, `backend-test-gate` is retired in both repos, and the success-only lookup filters client-side (see Revision below).
Revised 2026-10-07: the Rationale's API-cost sentence now states the bounded read count and the
per-repo job timeout, and the Decision notes that both CONTRIBUTING files still name the gates as jobs.
Revised 2026-10-21: both CONTRIBUTING files now name the single `freshness` job and its four steps,
the broker-step comments are restated (neither mentions an advisory job; they differ in two places),
and every `deploy.yml` anchor is re-pointed.
Revised 2026-10-26: anchors refreshed after a one-line `deploy.yml` insertion in both apps and a
five-line `e2e.yml` insertion in ADC moved them.
Revised 2026-10-28: anchors refreshed after both CONTRIBUTING files moved their push-only sentence.
Revised 2026-11-23: both apps now pin the shared freshness-gate action (and every other MMCA.Common action) to a release-tag commit instead of `@main`, and every anchor is re-pointed.
Revised 2026-12-02: the shared freshness-gate action takes an optional `failure-key-job-prefix`, and both apps' `dr-freshness` step sets it to `drill (` so a failed drill of one database blocks deploys until that database drills green (see the Revision below).
Revised 2026-12-06: the shared freshness-gate action is now pinned to the MMCA.Common v1.335.0 release-tag commit, and every anchor is re-pointed.
Revised 2026-12-08: the shared freshness-gate action is now pinned to the MMCA.Common v1.340.0 release-tag commit, and the ADC `deploy.yml`, ADC `cross-service-tests.yml`, ADC `CONTRIBUTING.md`, Helpdesk and MMCA.Common `load-tests.yml` anchors are re-pointed.
Revised 2026-12-18: the shared freshness-gate action is now pinned to the MMCA.Common v1.343.0 release-tag commit, and the ADC `load-test.yml`, ADC `dr-drill.yml` and both `CONTRIBUTING.md` anchors are re-pointed.

## Context
A production rollout in both deployed apps waits on a list of jobs in `deploy.needs`
(`MMCA.ADC/.github/workflows/deploy.yml:1729`, `MMCA.Store/.github/workflows/deploy.yml:1483`). Most of
those jobs have the change itself as their subject: a supply-chain audit (ADR-038), a FinOps
cost check, a chromium end-to-end run against the booted stack. They answer "is this build good."

Four kinds of verification cannot answer that question inside a deploy, because they cannot run
inside one, or cost too much to run there. A point-in-time restore takes minutes and provisions a real
Azure database
(`MMCA.ADC/.github/workflows/dr-drill.yml:3-5`, `MMCA.Store/.github/workflows/dr-drill.yml:3-5`). A k6
load run drives sustained traffic at production read endpoints
(`MMCA.ADC/.github/workflows/load-test.yml:3-6`). The Testcontainers broker round-trip needs a Docker
daemon that the gating jobs deliberately do not have
(`MMCA.ADC/.github/workflows/deploy.yml:1386-1387`, `MMCA.Store/.github/workflows/deploy.yml:1155-1157`).
The firefox and webkit end-to-end legs cost roughly
twenty minutes per engine and were taken off the per-deploy gate in 2026-07 for exactly that reason,
leaving the deploy-path `e2e-gate` chromium-only
(`MMCA.ADC/.github/workflows/deploy.yml:1414-1417`,
`MMCA.Store/.github/workflows/deploy.yml:1181-1183`). Each therefore lives on its own schedule: weekly
Monday for the drill (`MMCA.ADC/.github/workflows/dr-drill.yml:39`,
`MMCA.Store/.github/workflows/dr-drill.yml:33`), monthly for the load test
(`load-test.yml:32`, Store `:21`), weeknights for the broker tier
(`MMCA.ADC/.github/workflows/cross-service-tests.yml:41`,
`MMCA.Store/.github/workflows/cross-service-tests.yml:35`), and alternating weekly crons for the two
non-chromium engines, Monday firefox and Thursday webkit
(`MMCA.ADC/.github/workflows/e2e.yml:54-55`, `MMCA.Store/.github/workflows/e2e.yml:51-52`).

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
  entries and Store's 7 (`MMCA.ADC/.github/workflows/deploy.yml:1729`,
  `MMCA.Store/.github/workflows/deploy.yml:1483`). The job runs on `ubuntu-latest` holding
  `actions: read` and `contents: read` only, with a 5-minute timeout in ADC and 10 in Store
  (`MMCA.ADC/.github/workflows/deploy.yml:1334-1341`, `MMCA.Store/.github/workflows/deploy.yml:1102-1109`).
  Each step keeps its gate's name as both `name` and `id`: `dr-freshness`, `load-freshness`,
  `cross-service-freshness` and `cross-browser-freshness`
  (`MMCA.ADC/.github/workflows/deploy.yml:1347-1348,1370-1371,1391-1392,1430-1431`,
  `MMCA.Store/.github/workflows/deploy.yml:1116-1117,1139-1140,1158-1159,1189-1190`). The last three
  carry `if: ${{ !cancelled() }}`, so they still run and report after an earlier step fails
  (`MMCA.ADC/.github/workflows/deploy.yml:1372,1393,1432`,
  `MMCA.Store/.github/workflows/deploy.yml:1141,1160,1191`). Every step calls one shared composite
  action, `ivanball/MMCA.Common/.github/actions/freshness-gate`, pinned in both apps to the commit of
  an MMCA.Common release tag with a `# v1.343.0` trailer rather than a branch ref
  (`MMCA.ADC/.github/workflows/deploy.yml:1355,1375,1398,1438`,
  `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`), so the gate logic has one
  implementation (`MMCA.Common/.github/actions/freshness-gate/action.yml`) and a change to it reaches
  a consumer only through a pin bump in that consumer (`MMCA.Store/.github/workflows/deploy.yml:9-12`).

- **Each gate asks the Actions API for the newest proof of one workflow and fails on its age.** The
  window is the action's `window-days` input: `8` for the weekly DR drill
  (`MMCA.ADC/.github/workflows/deploy.yml:1359`, `MMCA.Store/.github/workflows/deploy.yml:1128`), `35`
  for the monthly k6 run (`:1379` / `:1148`), `5` for the weekday-nightly broker tier (ADC `:1404`,
  Store `:1171`, widened from 3 on 2026-07-18 to tolerate a weekend or holiday, a note carried at
  `:1402-1403` in ADC and `:1169-1170` in Store), and `10` for the two alternating weekly browser
  crons (ADC `:1443`, Store `:1205`, a seven-day per-engine cadence plus slack for a skipped night or
  a late re-run, reasoned inline at `:1422-1423` in ADC and `:1201-1204` in Store). The DR and load
  gates pass no `required-jobs`, so the action pages an unfiltered run listing of `dr-drill.yml` and
  `load-test.yml` respectively, keeps the runs that completed with conclusion `success` (filtered
  client-side) and reads the newest one's `updated_at`
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:177-202,285-293`), computes the age in whole
  days and fails when it exceeds the window
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:159-168,312-314`). The DR gate alone also
  passes `failure-key-job-prefix: 'drill ('` (`MMCA.ADC/.github/workflows/deploy.yml:1361`,
  `MMCA.Store/.github/workflows/deploy.yml:1130`), so it has a second way to fail: a `drill (...)` job
  that concluded `failure` or `timed_out` in one of the newest completed `dr-drill.yml` runs, with no
  success of the same job in a newer run, fails the gate whatever the proof's age
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:247-282,307-310`).

- **Absence fails; it does not pass.** An empty result (no successful run at all) prints a `FAIL` line
  naming the workflow to dispatch and exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:288-290`); in the job-reading modes a missing
  proof sets the `fail` flag and the step exits 1 at the end
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:233-234,312-314`). One action produces every
  message, so both repos print the same sentences apart from the scan bound in the cross-browser absence message. A failed Actions API read
  also fails closed with `::error::`, in every mode
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:231,286,308-309`).

- **The broker gate keys off the jobs, not the run conclusion.** It passes the two broker job names as
  `required-jobs` with `required-jobs-mode: same-run` and `max-runs: '25'`
  (`MMCA.ADC/.github/workflows/deploy.yml:1406-1410`, `MMCA.Store/.github/workflows/deploy.yml:1173-1177`),
  so the action enumerates completed runs of `cross-service-tests.yml` (any conclusion) and, for each,
  asks the jobs API which jobs concluded `success`, stopping at the first run where all the named jobs
  did (`MMCA.Common/.github/actions/freshness-gate/action.yml:207-225`). The listing is requested
  without a server-side `status` filter and narrowed to completed runs client-side, paging (at most
  five pages of `max-runs` each) until `max-runs` completed runs are collected or the listing ends, and
  the first listed run's id and creation time go to the step summary so a stale listing is visible
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:177-202`). Two jobs are required in both repos as of
  2026-08-31 (ADC, TD-17) and immediately after in Store: `cross-service`, the Testcontainers RabbitMQ
  outbox to broker to consumer round-trip, and `servicebus-emulator-smoke`, the Azure Service Bus
  emulator topology plus AMQP round-trip, so the production transport is a deploy precondition too
  (ADR-066). The reasoning for reading jobs rather than the run is recorded inline in both repos: a
  skip-if-unchanged guard can make a run conclude `success` with the test jobs skipped and no
  round-trip executed (`MMCA.ADC/.github/workflows/deploy.yml:1396-1397`,
  `MMCA.Store/.github/workflows/deploy.yml:1162-1163`). Both comments also count a completed run of any
  conclusion, "so a cancelled-but-proven run still counts"
  (`MMCA.ADC/.github/workflows/deploy.yml:1394-1395`, `MMCA.Store/.github/workflows/deploy.yml:1161`). Neither
  mentions an advisory job, and neither repo's `cross-service-tests.yml` carries an advisory job today: its jobs are `should-run`,
  `cross-service` and `servicebus-emulator-smoke`
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml:64,98,169`,
  `MMCA.Store/.github/workflows/cross-service-tests.yml:59,96,168`).

- **The cross-browser gate resolves each engine separately, for the same reason.** It passes
  `E2E (firefox)` and `E2E (webkit)` as `required-jobs` with `required-jobs-mode: per-job`
  (`MMCA.ADC/.github/workflows/deploy.yml:1445-1449`, `MMCA.Store/.github/workflows/deploy.yml:1207-1211`),
  so the action walks completed `e2e.yml` runs newest first once per engine, takes the first run in
  which that engine's job concluded `success`, and age-checks each engine's proof on its own; any
  engine that is stale or missing sets the `fail` flag, so both are reported before the step exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:164-166,233-234,238,298-301,312-314`). Two properties of
  the nightly force the per-job read: the engines run on alternating crons, so the newest firefox proof
  and the newest webkit proof normally come from different runs and there is no single run to point at,
  and the scheduled non-chromium legs are `continue-on-error`, so a run can conclude `success` with an
  engine red (`MMCA.ADC/.github/workflows/e2e.yml:193`, `MMCA.Store/.github/workflows/e2e.yml:201`).
  ADC records both properties inline
  (`MMCA.ADC/.github/workflows/deploy.yml:1420-1421,1425-1427,1433-1435`); Store's comments record
  only the alternation (`MMCA.Store/.github/workflows/deploy.yml:1183-1184,1192-1193`).

- **Break-glass exists as a dispatch input pair and refuses to fire without a written reason.**
  `workflow_dispatch` carries `skip_freshness_gates` (boolean, default `false`) and
  `skip_justification` (string, default empty)
  (`MMCA.ADC/.github/workflows/deploy.yml:13-20`, `MMCA.Store/.github/workflows/deploy.yml:35-42`).
  Every step passes both to the action as `skip` and `skip-justification`
  (`MMCA.ADC/.github/workflows/deploy.yml:1362-1363,1381-1382,1411-1412,1450-1451`,
  `MMCA.Store/.github/workflows/deploy.yml:1131-1132,1150-1151,1178-1179,1212-1213`), which maps them into its
  step environment (`MMCA.Common/.github/actions/freshness-gate/action.yml:112-113`) and, when the flag
  is true with an empty justification, emits `::error::` and exits 1
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:120-123`). With a justification it writes a
  headed break-glass block plus the reason to the step summary, raises a `::warning::` annotation
  carrying the same text, and exits 0
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:124-132`). One input governs all four gates,
  because every step reads the same two inputs.

- **The skip path is unreachable on a push, and the gates never run on a pull request or a docs-only
  push.** `inputs` is empty outside a dispatch, so `${FG_SKIP:-false}` reads `false`
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:119`), and the `freshness` job carries
  `if: github.event_name != 'pull_request' && needs.changes.outputs.code == 'true'`
  (`MMCA.ADC/.github/workflows/deploy.yml:1336`, `MMCA.Store/.github/workflows/deploy.yml:1106`): the
  gates run on a push or manual dispatch that changes code, and a docs-only push skips them along with
  the deploy, whose condition also requires `needs.changes.outputs.code == 'true'`
  (`MMCA.ADC/.github/workflows/deploy.yml:1761`, `MMCA.Store/.github/workflows/deploy.yml:1511`).

- **A break-glass skip still reports success, which is what the deploy condition demands.** The deploy
  runs under `always()` with explicit per-need results and requires `success` from the `freshness` job
  by name; only a conditional gate may be `skipped`
  (`MMCA.ADC/.github/workflows/deploy.yml:1757-1768`,
  `MMCA.Store/.github/workflows/deploy.yml:1507-1517`). Store allows it for `e2e-gate` alone, which runs
  only when the diff touches the UI (`MMCA.Store/.github/workflows/deploy.yml:1086`); ADC allows it for
  `e2e-gate` (`MMCA.ADC/.github/workflows/deploy.yml:1317`) and for `ai-eval-gate`, which runs only when
  the diff touches the scoring code (`MMCA.ADC/.github/workflows/deploy.yml:763`). A code deploy that
  skips `e2e-gate` is still tested: the test gate is the pull request's `build-and-test`, because
  branch protection enforces admins and requires an up-to-date branch, so the merged tree is the
  PR-tested tree (`MMCA.ADC/.github/workflows/deploy.yml:1312-1316,1730-1732`,
  `MMCA.Store/.github/workflows/deploy.yml:1082-1085,1484-1486`). Exiting 0 inside the step is what keeps
  break-glass compatible with that contract, and both repos say so in the comment above the condition
  (`MMCA.ADC/.github/workflows/deploy.yml:1749-1752`,
  `MMCA.Store/.github/workflows/deploy.yml:1499-1503`).

- **Deploy-time only, and deliberately not a required merge check.** Both repos document the
  `freshness` job (the four gates) as push-only, run after merge and never added to branch protection,
  since a job that never runs on a pull request would block every merge
  (`MMCA.ADC/CONTRIBUTING.md:44-47,128-129`, `MMCA.Store/CONTRIBUTING.md:44-47,129-130`). In both
  files the push-only half is the earlier passage and the "do not require these jobs" sentence is the
  later one. Both match the workflow: the earlier passage names the single `freshness` job and all
  four of its steps (`dr-freshness`, `load-freshness`, `cross-service-freshness` and
  `cross-browser-freshness`), and the later sentence lists `freshness` among the push-only jobs
  (`MMCA.ADC/CONTRIBUTING.md:128`, `MMCA.Store/CONTRIBUTING.md:129`), which is the one job that runs
  (`MMCA.ADC/.github/workflows/deploy.yml:1334`, `MMCA.Store/.github/workflows/deploy.yml:1102`).

**Adoption is the two deployed apps, and all four gates are the same shape in both.** The
`deploy.needs` lists are not identical, because ADC carries `ai-eval-gate` and Store does not:
8 entries in ADC against 7 in Store (`MMCA.ADC/.github/workflows/deploy.yml:1729`,
`MMCA.Store/.github/workflows/deploy.yml:1483`). The `freshness` job and `e2e-gate` are common to the
two lists. There is no per-repo gate body: both repos call
the same MMCA.Common action, so every message is identical apart from that scan bound, and the only per-repo difference in the
gate inputs is the cross-browser scan bound, 40 completed `e2e.yml` runs in ADC against 50 in Store
(`MMCA.ADC/.github/workflows/deploy.yml:1449`, `MMCA.Store/.github/workflows/deploy.yml:1211`). The job
timeout differs too, 5 minutes in ADC against 10 in Store
(`MMCA.ADC/.github/workflows/deploy.yml:1338`, `MMCA.Store/.github/workflows/deploy.yml:1105`). The
broker-step comments explaining the job read differ in two places: ADC's opens with a "Shared
composite action (ADR-038)." sentence and Store's closes with the clause "and a cancelled run can
still hold a genuine proof" (`MMCA.ADC/.github/workflows/deploy.yml:1394-1397`,
`MMCA.Store/.github/workflows/deploy.yml:1161-1164`);
ADC's backlog items TD-02 and TD-17 survive only in comments, in ADC
(`MMCA.ADC/.github/workflows/deploy.yml:1384,1735`) and in the Store step header that mirrors them
(`MMCA.Store/.github/workflows/deploy.yml:1153`); the header comments above each step still
differ in wording.
**MMCA.Helpdesk has no
deploy pipeline at all**: its `.github/workflows/` holds four files, `ci.yml`, the two Claude
workflows, and `release-templates.yml`, and the fourth publishes the MMCA.Templates `dotnet new` pack
to nuget.org on a `templates-v*` tag rather than rolling anything out
(`MMCA.Helpdesk/.github/workflows/release-templates.yml:3,25`). `ci.yml` runs four jobs and none has
an Azure step: `changes` classifies the changed paths so the heavy advisory job below can skip a
docs-only pull request (`MMCA.Helpdesk/.github/workflows/ci.yml:32`), `build-and-test` builds and
tests against MMCA.Common source (`MMCA.Helpdesk/.github/workflows/ci.yml:74`), `template-smoke`
packs the template, generates an app and builds it through `build/templates/smoke.ps1`
(`MMCA.Helpdesk/.github/workflows/ci.yml:213`), and `postgresql-canary` generates a
PostgreSQL-shaped app against a real `postgres:17` service container as the ADR-113 consumer canary,
advisory by `continue-on-error` and gated on `needs.changes.outputs.code == 'true'`
(`MMCA.Helpdesk/.github/workflows/ci.yml:251,257,260,263`). There is no rollout for a recency gate to
block.
**MMCA.Common has no deploy workflow either**: its `.github/workflows/` holds three files, `ci.yml`,
`release.yml` and `load-tests.yml` (a scheduled and manually dispatched load run,
`MMCA.Common/.github/workflows/load-tests.yml:16-20`); it publishes
packages on a tag rather than deploying a service, and none of those files runs a freshness gate. It does own the gate implementation: the composite action
`MMCA.Common/.github/actions/freshness-gate/action.yml`, which both deployed apps consume.

## Rationale
- **A proof with no expiry date is documentation, not a control.** ADR-009 already required the drill
  to be recorded, and recording it was the honest half of the problem; a record has no shelf life. The
  age comparison is what converts an artifact into something that can say no.
- **The expensive verification stays off the deploy path.** Running the restore, the k6 scenario or a
  Testcontainers broker tier per deploy would add minutes and real Azure or Docker cost to every
  rollout, and the broker tier could not run there at all. A bounded set of Actions API reads (at most
  five listing pages per listing, one listing in the success and same-run modes and one per required
  job in the per-job mode the cross-browser gate uses, plus one jobs read per scanned run per required
  job, `MMCA.Common/.github/actions/freshness-gate/action.yml:183,212,298-301`; the DR gate's failure
  key lists the runs a second time and reads the jobs of each completed run it scans, up to
  `max-runs`, so that gate reads at most ten listing pages,
  `MMCA.Common/.github/actions/freshness-gate/action.yml:249,253,307-310`) inside a job with a 5-minute
  timeout in ADC and 10 in Store (`MMCA.ADC/.github/workflows/deploy.yml:1338`,
  `MMCA.Store/.github/workflows/deploy.yml:1105`) buys the same guarantee at effectively zero marginal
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
  (`MMCA.Store/.github/workflows/deploy.yml:1184-1185`). A recency gate restores enforcement for two
  Actions API queries rather than by putting roughly forty minutes of browser time back on every UI
  deploy (`MMCA.ADC/.github/workflows/deploy.yml:1416-1417`).
- **A justified skip beats an undocumented one.** The alternative to break-glass is not "no skip," it
  is someone commenting the gate out or force-merging around it. Requiring a non-empty reason, then
  printing it in the step summary and as a run annotation, ties the decision to the exact deploy that
  shipped without it.
- **Windows are the cadence plus slack, not round numbers.** 8 days over a weekly cron, 35 over a
  monthly one, 5 over a weekday-only nightly, 10 over a weekly per-engine cron: each tolerates one
  missed or delayed run without tolerating a dead schedule. Store's comment states the boundary
  explicitly for the newest window: 7 plus 1 would red the deploy on any single-week hiccup, and a
  wider one would let an engine rot for two full cycles (`MMCA.Store/.github/workflows/deploy.yml:1201-1204`).

## Trade-offs
- **An unrelated stale proof blocks an unrelated deploy.** A one-line hotfix does not ship when the
  monthly k6 cron did not fire, and the failure surfaces after merge: the `freshness` job goes red and
  `deploy` is left skipped by its explicit per-need condition
  (`MMCA.ADC/.github/workflows/deploy.yml:1757-1768`,
  `MMCA.Store/.github/workflows/deploy.yml:1507-1517`). The coupling is deliberate, and the cost is a
  blocked rollout at whatever moment the schedule happened to lapse.
- **Break-glass is auditable but human-judged.** Only non-emptiness is checked: nothing rates the
  reason, there is no second approver, no expiry and no tracked follow-up beyond the step-summary
  sentence telling the operator to re-run the workflow. One input also skips all four gates at once,
  so a deploy forced past a broken broker nightly silently forgoes the DR, capacity and cross-engine
  proofs too.
- **Recency is not relevance.** The DR drill rotates across the live per-service databases by ISO week
  (four in ADC, three in Store), so a "fresh" recovery proof may belong to a database this deploy does
  not touch (`MMCA.ADC/.github/workflows/dr-drill.yml:7-12`,
  `MMCA.Store/.github/workflows/dr-drill.yml:7-13`). The same applies to the other three: the newest k6
  run, the newest round-trip and the newest firefox and webkit legs proved an earlier commit, not this
  one. The cross-browser window is the widest, so a UI change can ship against an engine proof up to
  ten days old.
- **Whole-day arithmetic widens every window.** The age is integer division by 86400 compared with
  `-gt` (`MMCA.Common/.github/actions/freshness-gate/action.yml:162,164`), so a proof up to a day
  older than the stated number still passes.
- **The job-reading gates scan a bounded history.** The broker gate walks at most the 25 most recent
  completed runs (`MMCA.ADC/.github/workflows/deploy.yml:1410`,
  `MMCA.Store/.github/workflows/deploy.yml:1177`) and the cross-browser gate at most 40 in ADC and 50 in
  Store (`MMCA.ADC/.github/workflows/deploy.yml:1449`,
  `MMCA.Store/.github/workflows/deploy.yml:1211`); the action rejects a `max-runs` outside 1 to 100
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:138-139`). Past the bound they fail closed
  with a message that names it, "no completed <workflow> run among the newest <N> in which <jobs>
  executed and passed" (`MMCA.Common/.github/actions/freshness-gate/action.yml:233`). Each scanned run
  also costs a second API call for its jobs, and the cross-browser gate pays that per engine; when
  in-progress runs crowd the listing, collecting the completed runs can take extra listing pages
  (at most five, `MMCA.Common/.github/actions/freshness-gate/action.yml:183-199`).
- **No pull-request signal.** Because the gates are push-only, a contributor cannot learn from the PR
  that a proof is about to be stale; the discovery happens on the post-merge deploy run.

## Revision (2026-10-01)
The four gate bodies no longer live in each repo's `deploy.yml`. MMCA.Common v1.216.0 (#463) added the
composite action `MMCA.Common/.github/actions/freshness-gate/action.yml`, and both deployed apps now
call it from a single step per gate (`MMCA.ADC/.github/workflows/deploy.yml:861,886,915,967`,
`MMCA.Store/.github/workflows/deploy.yml:834,859,887,926`). The decision is unchanged: the same four
gates, windows (`8`, `35`, `5`, `10`, now the `window-days` input in place of the job-level
`FRESHNESS_DAYS`), job-reading logic, fail-on-absence rule and break-glass contract hold, and the
deploy condition and `deploy.needs` counts (12 in ADC, 11 in Store) are untouched. What changed is
where the logic lives and three consequences of sharing it. First, the per-repo differences in
messages are gone (apart from the cross-browser scan bound): ADC's broker failure messages no longer carry the `(TD-02 / TD-17)` suffix, and
the broker-gate step comments in the two repos are now identical
(`MMCA.ADC/.github/workflows/deploy.yml:911-914`, `MMCA.Store/.github/workflows/deploy.yml:883-886`),
so ADC's inline naming of `apphost-smoke` and of the 2026-07-21 to 07-24 break-glass incident, and
Store's comment about `workflow_call` legs not appearing in the listing, no longer exist in source.
Second, the job-reading failure message now names the scan bound
(`MMCA.Common/.github/actions/freshness-gate/action.yml:176`) and a failed Actions API read fails
closed with `::error::` (`:173-174`), so the "never ran rather than not recently" ambiguity the
Trade-offs recorded is gone. Third, the cross-browser gate age-checks each engine independently
(`:197-200`) rather than computing the older of the two proofs, which gives the same outcome. Every
gate-body citation in Decision, Rationale and Trade-offs is re-anchored onto the action or onto the
current `deploy.yml` lines, and the Adoption paragraph now records that MMCA.Common owns the gate
implementation. Not recorded as a decision here: both apps reference the action at the mutable ref
`@main` (`MMCA.ADC/.github/workflows/deploy.yml:861`, `MMCA.Store/.github/workflows/deploy.yml:834`)
while other actions in the same file are pinned to a commit SHA
(`MMCA.ADC/.github/workflows/deploy.yml:79`), so a merge to MMCA.Common `main` changes both apps'
deploy gates with no consumer-side change. Whether that is deliberate is not determinable from source.

## Revision (2026-10-06)
- The job-reading listing changed in MMCA.Common v1.220.0 (`MMCA.Common/CHANGELOG.md:247`): runs are
  listed without the server-side `status=completed` filter, narrowed to completed runs client-side,
  paged (at most five pages) until `max-runs` completed runs are collected, and the first listed run
  is logged to the step summary (`MMCA.Common/.github/actions/freshness-gate/action.yml:148-198`).
  Decision and Trade-offs now record this, plus the 1 to 100 validation of `max-runs`
  (`:116-118`). The pass/fail decision on a correct listing is unchanged.
- MMCA.Common's workflow inventory in the Adoption paragraph now lists five files, adding
  `load-tests.yml`; none runs a freshness gate, so the conclusion stands.
- Correction to the 2026-10-01 note on the `@main` ref: third-party actions are SHA-pinned
  (`MMCA.ADC/.github/workflows/deploy.yml:79`, `MMCA.Store/.github/workflows/deploy.yml:88`), but
  every first-party MMCA.Common action in both files is referenced at `@main`, not only
  `freshness-gate` (ADC `:478,647,672`, Store `:510,617,642`).
- Current locations of jobs named in earlier Status revisions: `cross-browser-freshness` at
  `MMCA.ADC/.github/workflows/deploy.yml:1000` and `MMCA.Store/.github/workflows/deploy.yml:954`;
  `ai-eval-gate` at `MMCA.ADC/.github/workflows/deploy.yml:558-560`.
- Every `path:line` anchor in Context, Decision, Rationale and Trade-offs was re-verified against
  current source and re-anchored; gates, windows, `deploy.needs` counts (12 in ADC, 11 in Store) and
  the break-glass contract are unchanged.

## Revision (2026-10-07)
- The four freshness gates are no longer four jobs. Both apps run them as the four steps of one
  `freshness` job, each step keeping its gate's name as `name` and `id`, the last three under
  `if: ${{ !cancelled() }}` (`MMCA.ADC/.github/workflows/deploy.yml:817-930`,
  `MMCA.Store/.github/workflows/deploy.yml:774-880`), and `deploy.needs` names `freshness` in their
  place (`MMCA.ADC/.github/workflows/deploy.yml:1145`, `MMCA.Store/.github/workflows/deploy.yml:1083`).
  Gate names, windows, job-reading modes, scan bounds and the break-glass contract are unchanged.
- The `freshness` job skips a docs-only push (`needs.changes.outputs.code == 'true'`,
  `MMCA.ADC/.github/workflows/deploy.yml:819`, `MMCA.Store/.github/workflows/deploy.yml:778`), as do
  `cost-guard` and, on a push, `supply-chain` (ADC `:772`, `:566`; Store `:732`, `:529`); the deploy
  itself already skipped that path (ADC `:1176`, Store `:1110`).
- `backend-test-gate` is retired in both repos, ending the post-merge `CI.slnf` re-test that ADC added
  as TD-20 on 2026-08-31 and Store adopted on 2026-09-03. Branch protection on both repos now enforces
  admins with strict up-to-date required checks, so the merged tree is the tree the pull request's
  `build-and-test` already tested (`MMCA.ADC/.github/workflows/deploy.yml:1146-1148`,
  `MMCA.Store/.github/workflows/deploy.yml:1084-1086`; the protection settings themselves live in
  GitHub, not in any file). The deploy condition therefore tolerates `skipped` from `e2e-gate` alone in
  Store and from `e2e-gate` and `ai-eval-gate` in ADC, and `ai-eval-gate` now also requires a diff that
  touches the scoring code (`MMCA.ADC/.github/workflows/deploy.yml:511`). The `deploy.needs` counts
  are 8 in ADC and 7 in Store.
- The success-only lookup used by the DR and load gates no longer lists runs with a server-side
  `status=success` filter: like the job-reading modes it pages an unfiltered listing and keeps the runs
  that completed with conclusion `success` client-side
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:12-15,152-167`). The pass/fail decision on a
  correct listing is unchanged.
- `cross-service-tests.yml` no longer carries an advisory job in either repo (the `apphost-smoke` job
  is removed; the jobs are `should-run`, `cross-service` and `servicebus-emulator-smoke`), so the
  advisory-job half of the broker gate's job-read rationale has no live example; the skip-if-unchanged
  half still applies.
- MMCA.Common's workflow inventory in the Adoption paragraph is three files; its two Claude workflows
  are deleted.
- Decision, Adoption, Rationale and Trade-offs are re-anchored onto the current `deploy.yml` and action
  lines.

Re-verified against current source after the v1.233.0 release. The gates, windows, `deploy.needs`
counts (8 in ADC, 7 in Store, `MMCA.ADC/.github/workflows/deploy.yml:1145`,
`MMCA.Store/.github/workflows/deploy.yml:1083`) and the break-glass contract are unchanged; the
counts and anchors quoted in the earlier dated Status sentences and Revision sections are
historical and are left as written.

1. Rationale no longer says "one or two Actions API reads inside a five-minute job": a gate reads at
   most five listing pages, once per required job in the per-job mode the cross-browser gate uses
   (`MMCA.ADC/.github/workflows/deploy.yml:927`, `MMCA.Store/.github/workflows/deploy.yml:877`), and
   adds one jobs read per scanned run per required job
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:164,190,193,236-239`), and the `freshness` job timeout
   is 5 minutes in ADC and 10 in Store (`MMCA.ADC/.github/workflows/deploy.yml:821`,
   `MMCA.Store/.github/workflows/deploy.yml:777`).
2. Decision now notes that both `CONTRIBUTING.md` files still list the gates by step id as though
   each were a job (`MMCA.ADC/CONTRIBUTING.md:42-44`, `MMCA.Store/CONTRIBUTING.md:42-43`) and list
   "the freshness gates" among the push-only jobs (`MMCA.ADC/CONTRIBUTING.md:111`,
   `MMCA.Store/CONTRIBUTING.md:118`), while the job that runs is `freshness`.
3. Anchors re-verified against current source: the weeknight broker cron is
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:32` (Store `:35` unchanged).

## Revision (2026-10-21)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store) and the
break-glass contract are unchanged. Two descriptions moved.

1. Both `CONTRIBUTING.md` files now name the single `freshness` job and all four of its steps
   (`MMCA.ADC/CONTRIBUTING.md:42-45`, `MMCA.Store/CONTRIBUTING.md:42-45`), and the "do not require
   the push-only jobs" sentence lists `freshness` (`MMCA.ADC/CONTRIBUTING.md:112`,
   `MMCA.Store/CONTRIBUTING.md:120`). The Decision no longer says the enumerations are incomplete or
   that the files treat the gates as jobs.
2. The broker-step comments are restated. Neither mentions an advisory job; both count a completed
   run of any conclusion "so a cancelled-but-proven run still counts"
   (`MMCA.ADC/.github/workflows/deploy.yml:888-889`, `MMCA.Store/.github/workflows/deploy.yml:830`). They
   differ in two places: ADC's leading "Shared composite action (ADR-038)." sentence
   (`MMCA.ADC/.github/workflows/deploy.yml:888`) and Store's trailing clause "and a cancelled run can
   still hold a genuine proof" (`MMCA.Store/.github/workflows/deploy.yml:833`).
3. Anchors re-verified against current source: `deploy.needs` ADC `:1160`, Store `:1098`; deploy
   condition ADC `1187-1198` (code check `:1191`), Store `1121-1131` (`:1125`); PR-tested-tree
   comments ADC `1161-1163`, Store `1099-1101`; break-glass-exits-success comments ADC `1181-1182`,
   Store `1115-1117`; `freshness` job ADC `832-839` (`if` `:834`, timeout `:836`), Store `776-783`
   (timeout `:779`, `if` `:780`); step name/id, `!cancelled()`, `uses`, `window-days`,
   `required-jobs` blocks and skip inputs as cited in the Decision; e2e-gate `if` ADC `:818`, Store
   `:763`, with the untested-skip comments at ADC `813-815` and Store `759-761`; `ai-eval-gate` `if`
   ADC `:525`; Docker note ADC `880-881`, Store `824-826`; chromium-only note ADC `908-911`, Store
   `850-852`; TD-02/TD-17 comments ADC `:878,1166`, Store `:822`; cross-browser alternation ADC
   `914-915,927-929` and continue-on-error `919-921`, Store alternation `852,861-862`; Store 7+1
   boundary `870-873` and "sit red for weeks" `853-854`; ADC "roughly 40 minutes" `910-911` (all in
   the respective `.github/workflows/deploy.yml`). First-party MMCA.Common actions remain referenced
   at `@main` (ADC `:495,609,624` plus the four freshness steps; Store `:512,559,573` plus the four
   freshness steps) while third-party actions stay SHA-pinned (ADC `:79`, Store `:88`).

## Revision (2026-10-26)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy
condition, the broker-step comment wording and the break-glass contract are unchanged. Only anchors
moved: every `deploy.yml` line from `ai-eval-gate` down sits one line later in both apps, and ADC's
`e2e.yml` schedule and `continue-on-error` lines sit five lines later. The break-glass inputs (ADC
`13-20`, Store `26-33`), the schedule files, the `cross-service-tests.yml` job lines, both
`CONTRIBUTING.md` files and the freshness-gate action anchors are unchanged.

1. Anchors re-verified against current source: `deploy.needs` ADC `:1161`, Store `:1099`; deploy
   condition ADC `1188-1199` (code check `:1192`), Store `1122-1132` (`:1126`); PR-tested-tree
   comments ADC `1162-1164`, Store `1100-1102`; break-glass-exits-success comments ADC `1182-1183`,
   Store `1116-1118`; `freshness` job ADC `833-840` (`if` `:835`, timeout `:837`), Store `777-784`
   (timeout `:780`, `if` `:781`); step name/id ADC `846-847,865-866,886-887,925-926`, Store
   `791-792,809-810,828-829,859-860`; `!cancelled()` ADC `867,888,927`, Store `811,830,861`; `uses`
   ADC `851,870,893,933`, Store `795,814,835,867`; `window-days` ADC `855,874,899,938`, Store
   `799,818,841,875`; broker `required-jobs` block ADC `901-905`, Store `843-847`; cross-browser
   block ADC `940-944`, Store `877-881`; skip inputs ADC `857-858,876-877,906-907,945-946`, Store
   `801-802,820-821,848-849,882-883`; e2e-gate `if` ADC `:819`, Store `:764`, with the
   untested-skip comments at ADC `814-816` and Store `760-762`; `ai-eval-gate` `if` ADC `:526`;
   Docker note ADC `881-882`, Store `825-827`; chromium-only note ADC `909-912`, Store `851-853`;
   TD-02/TD-17 comments ADC `:879,1167`, Store `:823`; broker-step comments ADC `889-892`, Store
   `831-834`; cross-browser alternation ADC `915-916,928-930` and continue-on-error `920-922`, Store
   alternation `853,862-863`; Store 7+1 boundary `871-874` and "sit red for weeks" `854-855`; ADC
   "roughly 40 minutes" `911-912` (all in the respective `.github/workflows/deploy.yml`). The ADC
   non-chromium crons are `MMCA.ADC/.github/workflows/e2e.yml:54-55` and their `continue-on-error`
   is `MMCA.ADC/.github/workflows/e2e.yml:152` (Store `:46-47` and `:149` unchanged).

## Revision (2026-10-28)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy
condition, every `deploy.yml`, `e2e.yml`, `cross-service-tests.yml` and freshness-gate action
anchor, and the break-glass contract are unchanged. Only the `CONTRIBUTING.md` anchors for the
"do not require the push-only jobs" sentence moved; its wording, which still lists `freshness`, is
unchanged.

1. Anchors re-verified against current source: the push-only sentence is
   `MMCA.ADC/CONTRIBUTING.md:115-116` (was `112-113`) and `MMCA.Store/CONTRIBUTING.md:122-123` (was
   `120-121`); the earlier passage naming the `freshness` job and its four steps stays at
   `MMCA.ADC/CONTRIBUTING.md:42-45` and `MMCA.Store/CONTRIBUTING.md:42-45`.

## Revision (2026-11-23)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` counts (8 in ADC, 7 in Store), the deploy
condition, the broker-step comment wording, the `cross-service-tests.yml` job set and the
break-glass contract are unchanged. One description moved: the reference to the shared action.

1. The `@main` reference recorded in the 2026-10-01, 2026-10-06 and 2026-10-21 revisions no longer
   holds. Neither app's `deploy.yml` references any MMCA.Common action at `@main`: every first-party
   action is pinned to commit `e991c4707cacc90ab01217730eed5ec0960cac4c` with a `# v1.313.0`
   trailer, the four freshness steps included (`MMCA.ADC/.github/workflows/deploy.yml:1247,1266,1289,1329`,
   `MMCA.Store/.github/workflows/deploy.yml:1009,1028,1049,1081`), as are `wasm-payload-budget`,
   `nuget-vulnerability-audit`, `cyclonedx-sbom` and `coverage-ratchet`
   (`MMCA.ADC/.github/workflows/deploy.yml:642,798,815,1147,1157`,
   `MMCA.Store/.github/workflows/deploy.yml:541,635,649,912,922`). Store states the policy in its
   header: first-party composite actions are pinned to a release tag's commit like third-party ones,
   so a change merged to MMCA.Common `main` reaches the pipeline only through a consumer PR, and
   the shared MMCA.Common `lint-workflows` action (`MMCA.Common/.github/actions/lint-workflows/action.yml`,
   which Common, ADC, Store and Helpdesk all run) fails a `uses:` that is not a 40-hex SHA, a local
   path or a digest-pinned `docker://` image (`MMCA.Store/.github/workflows/deploy.yml:9-15`). The Decision now records the pin, so the
   2026-10-01 note that "a merge to MMCA.Common `main` changes both apps' deploy gates with no
   consumer-side change" describes past state only.
2. Anchors re-verified against current source: `deploy.needs` ADC `:1571`, Store `:1318`; deploy
   condition ADC `1598-1609` (code check `:1602`), Store `1341-1351` (`:1345`); PR-tested-tree
   comments ADC `1572-1574`, Store `1319-1321`; break-glass-exits-success comments ADC `1592-1593`,
   Store `1335-1337`; `freshness` job ADC `1229-1236` (`if` `:1231`, timeout `:1233`), Store
   `991-998` (timeout `:994`, `if` `:995`); step name/id ADC `1242-1243,1261-1262,1282-1283,1321-1322`,
   Store `1005-1006,1023-1024,1042-1043,1073-1074`; `!cancelled()` ADC `1263,1284,1323`, Store
   `1025,1044,1075`; `uses` ADC `1247,1266,1289,1329`, Store `1009,1028,1049,1081`; `window-days`
   ADC `1251,1270,1295,1334`, Store `1013,1032,1055,1089`; broker `required-jobs` block ADC
   `1297-1301`, Store `1057-1061`; cross-browser block ADC `1336-1340`, Store `1091-1095`; skip
   inputs ADC `1253-1254,1272-1273,1302-1303,1341-1342`, Store `1015-1016,1034-1035,1062-1063,1096-1097`;
   e2e-gate `if` ADC `:1212`, Store `:975`, with the untested-skip comments at ADC `1207-1211` and
   Store `971-974`; `ai-eval-gate` `if` ADC `:672`; Docker note ADC `1277-1278`, Store `1039-1041`;
   chromium-only note ADC `1305-1308`, Store `1065-1067`; TD-02/TD-17 comments ADC `:1275,1577`,
   Store `:1037`; broker-step comments ADC `1285-1288`, Store `1045-1048`; cross-browser alternation
   ADC `1311-1312,1324-1326` and continue-on-error `1316-1318`, Store alternation
   `1066-1067,1076-1077`; Store 7+1 boundary `1085-1088` and "sit red for weeks" `1068-1069`; ADC
   "roughly 40 minutes" `1307-1308` (all in the respective `.github/workflows/deploy.yml`). The
   Store break-glass inputs are `MMCA.Store/.github/workflows/deploy.yml:32-39` (ADC `13-20`
   unchanged). The Store non-chromium crons are `MMCA.Store/.github/workflows/e2e.yml:51-52`, and the
   `continue-on-error` expression is `MMCA.ADC/.github/workflows/e2e.yml:156` and
   `MMCA.Store/.github/workflows/e2e.yml:159` (ADC crons `54-55` unchanged). The
   `cross-service-tests.yml` jobs are ADC `55,83,146`, Store `59,90,146`. Helpdesk's `template-smoke`
   is `MMCA.Helpdesk/.github/workflows/ci.yml:138` and `postgresql-canary` `:180` (`if` `:186`,
   `continue-on-error` `:189`, `postgres:17` `:192`). The ADC push-only passage and "do not require"
   sentence are `MMCA.ADC/CONTRIBUTING.md:43-46,117-118` (Store unchanged). The dr-drill, load-test
   and broker crons and the freshness-gate action anchors are unchanged.

## Revision (2026-12-02)
The `dr-freshness` gate keys a failed drill to the database it drilled. The shared action takes an
optional `failure-key-job-prefix` input (`MMCA.Common/.github/actions/freshness-gate/action.yml:71-77`,
handed to the step as `FG_FAIL_PREFIX` at `:111`; `MMCA.Common/CHANGELOG.md:21`). Empty, the default,
changes no mode. When it is set, the gate also walks the newest `max-runs` completed runs newest first
and reads every job whose name starts with the prefix (latest attempt): a job name that concluded
failure or timed_out with no success of the same name in a newer run blocks the gate, and the error
names the job and that run's URL; a cancelled or skipped job neither blocks nor clears, and a success
in the same run does not clear it (`action.yml:28-34`). Both apps pass `failure-key-job-prefix: 'drill ('`
on the `dr-freshness` step only (`MMCA.ADC/.github/workflows/deploy.yml:1285`,
`MMCA.Store/.github/workflows/deploy.yml:1073`), and their `dr-drill.yml` names the drill job
`drill (<database>)` (`MMCA.ADC/.github/workflows/dr-drill.yml:107`,
`MMCA.Store/.github/workflows/dr-drill.yml:108`), so a green drill of another database cannot clear a
failed one. The other three gates do not set the input. The Decision's `action.yml` line citations are
not re-anchored in this revision.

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
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml:1338,1358,1381,1421`,
   `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`), so the Decision now names the
   `# v1.335.0` trailer in place of `# v1.313.0`. The pin is still a release-tag commit, not a
   branch ref. Store's pin-policy header is `MMCA.Store/.github/workflows/deploy.yml:9-12`, with the
   `lint-workflows` rule at `:13-17`.
2. Anchors re-verified against current source: `deploy.needs` ADC `:1712`, Store `:1483`; deploy
   condition ADC `1740-1751` (code check `:1744`), Store `1507-1517` (`:1511`); PR-tested-tree
   comments ADC `1713-1715`, Store `1484-1486`; break-glass-exits-success comments ADC `1732-1735`,
   Store `1499-1503`; `freshness` job ADC `1317-1324` (`if` `:1319`, timeout `:1321`), Store
   `1102-1109` (timeout `:1105`, `if` `:1106`); step name/id ADC `1330-1331,1353-1354,1374-1375,1413-1414`,
   Store `1116-1117,1139-1140,1158-1159,1189-1190`; `!cancelled()` ADC `1355,1376,1415`, Store
   `1141,1160,1191`; `window-days` ADC `1342,1362,1387,1426`, Store `1128,1148,1171,1205`; the 3 to
   5 widening note ADC `1385-1386`, Store `1169-1170`; broker `required-jobs` block ADC `1389-1393`,
   Store `1173-1177`; cross-browser block ADC `1428-1432`, Store `1207-1211`; skip inputs ADC
   `1345-1346,1364-1365,1394-1395,1433-1434`, Store `1131-1132,1150-1151,1178-1179,1212-1213`;
   e2e-gate `if` ADC `:1300`, Store `:1086` (both `ui`-scoped), with the untested-skip comments at
   ADC `1295-1299` and Store `1082-1085`; `ai-eval-gate` ADC `757-759` (`if` `:759`); Docker note
   ADC `1369-1370`, Store `1155-1157`; chromium-only note ADC `1397-1400`, Store `1181-1183`;
   TD-02/TD-17 comments ADC `:1367,1718`, Store `:1153`; broker-step comments ADC `1377-1380`, Store
   `1161-1164`; cross-browser alternation ADC `1403-1404,1416-1418` and continue-on-error
   `1408-1410`, Store alternation `1183-1184,1192-1193`; Store 7+1 boundary `1201-1204` and "sit red
   for weeks" `1184-1185`; ADC "roughly 40 minutes" `1399-1400` (all in the respective
   `.github/workflows/deploy.yml`). The `cross-browser-freshness` step named in the 2026-09-11
   Status sentence is now ADC `:1413` and Store `:1189`. The Store break-glass inputs are
   `MMCA.Store/.github/workflows/deploy.yml:35-42` (defaults `:38` and `:42`; ADC `13-20` unchanged).
   The `failure-key-job-prefix: 'drill ('` input recorded in the 2026-12-02 revision is set at
   `MMCA.ADC/.github/workflows/deploy.yml:1344` and `MMCA.Store/.github/workflows/deploy.yml:1130`,
   on `dr-freshness` only; the drill job is named at `MMCA.ADC/.github/workflows/dr-drill.yml:113`
   and `MMCA.Store/.github/workflows/dr-drill.yml:114`; the input's semantics are
   `MMCA.Common/.github/actions/freshness-gate/action.yml:28-37` (input `:71-77`, `FG_FAIL_PREFIX`
   `:111`, implementation `247-282`, invoked at `307-310`); and its changelog entry is
   `MMCA.Common/CHANGELOG.md:263`. Freshness-gate action anchors now cited in the Decision,
   Rationale and Trade-offs: break-glass env `112-113`, `${FG_SKIP:-false}` `:119`, missing
   justification `120-123`, skip summary and warning `124-132`, `max-runs` validation `138-139`,
   `check_age` `159-168`, `list_completed_runs` `177-202` (page loop `:183`), `newest_run_proving`
   `207-225` (jobs read `:212`), `assert_jobs_proof` `228-239`, success mode `285-293`, mode
   dispatch `295-304` and the final exit `312-314`. The ADC `continue-on-error` expression is
   `MMCA.ADC/.github/workflows/e2e.yml:193` and Store's `MMCA.Store/.github/workflows/e2e.yml:201`
   (crons ADC `54-55`, Store `51-52` unchanged). The `cross-service-tests.yml` jobs are ADC
   `55,89,160`, Store `59,96,168`. The ADC "do not require" sentence is
   `MMCA.ADC/CONTRIBUTING.md:121-122` (ADC push-only passage `43-46` and Store `42-45,122-123`
   unchanged). The ADC weekly dr-drill cron is `MMCA.ADC/.github/workflows/dr-drill.yml:39`; the
   Store dr-drill cron, the load-test crons and the broker crons are unchanged.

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
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml:1355,1375,1398,1438`,
   `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`), so the Decision now names the
   `# v1.340.0` trailer in place of `# v1.335.0`. The pin is still a release-tag commit, not a
   branch ref.
2. Anchors re-verified against current source. Every ADC `deploy.yml` line from `ai-eval-gate` down
   moved: `ai-eval-gate` ADC `761-763` (`if` `:763`, comment block `757-760`); `deploy.needs` ADC
   `:1729`; deploy condition ADC `1757-1768` (code check `:1761`, `freshness` success `:1764`,
   `ai-eval-gate` skip tolerance `:1768`); PR-tested-tree comments ADC `1730-1732`;
   break-glass-exits-success comments ADC `1749-1752`; `freshness` job ADC `1334-1341` (`if`
   `:1336`, timeout `:1338`, permissions `1340-1341`); step name/id ADC
   `1347-1348,1370-1371,1391-1392,1430-1431`; `!cancelled()` ADC `1372,1393,1432`; `window-days` ADC
   `1359,1379,1404,1443`; the 3 to 5 widening note ADC `1402-1403`; the 10-day window reasoning ADC
   `1422-1423`; `failure-key-job-prefix` ADC `:1361`; broker `required-jobs` block ADC `1406-1410`;
   cross-browser block ADC `1445-1449`; skip inputs ADC `1362-1363,1381-1382,1411-1412,1450-1451`;
   e2e-gate `if` ADC `:1317`, with the untested-skip comments at ADC `1312-1316`; Docker note ADC
   `1386-1387`; chromium-only note ADC `1414-1417` and "roughly 40 minutes" `1416-1417`;
   TD-02/TD-17 comments ADC `:1384,1735`; broker-step comments ADC `1394-1397`; cross-browser
   alternation ADC `1420-1421,1433-1435` and continue-on-error `1425-1427` (all in
   `MMCA.ADC/.github/workflows/deploy.yml`). Store's `deploy.yml` anchors are unchanged apart from
   the pin text. The ADC weeknight broker cron is `MMCA.ADC/.github/workflows/cross-service-tests.yml:41`
   and its jobs are `64,98,169` (Store cron `:35` and jobs `59,96,168` unchanged). The ADC "do not
   require" sentence is `MMCA.ADC/CONTRIBUTING.md:126-127` (ADC push-only passage `43-46`, Store
   `42-45,122-123` unchanged). Helpdesk's `ci.yml` jobs are `changes` `:32`, `build-and-test` `:74`,
   `template-smoke` `:213` and `postgresql-canary` `:251` (`if` `:257`, `continue-on-error` `:260`,
   `postgres:17` `:263`), and the `templates-v*` tag trigger is
   `MMCA.Helpdesk/.github/workflows/release-templates.yml:25`. The MMCA.Common load run's trigger
   block, schedule and manual dispatch, is `MMCA.Common/.github/workflows/load-tests.yml:16-20`.

## Revision (2026-12-18)
Re-verified against current source. The four gates, their windows (`8`, `35`, `5`, `10`), scan
bounds (25 for the broker gate; 40 in ADC and 50 in Store for the cross-browser gate), job timeouts
(5 minutes in ADC, 10 in Store), the `deploy.needs` lists and counts (8 in ADC, 7 in Store), the
deploy condition, the `failure-key-job-prefix` wiring and the break-glass contract are unchanged. One
description moved: the release the shared action is pinned to.

1. Both apps pin every freshness step to MMCA.Common commit
   `ae9340d3faca629d08b068f0e3099f6f497299ec` with a `# v1.343.0` trailer, the commit the `v1.343.0`
   tag resolves to (`MMCA.ADC/.github/workflows/deploy.yml:1355,1375,1398,1438`,
   `MMCA.Store/.github/workflows/deploy.yml:1124,1144,1165,1197`), so the Decision now names the
   `# v1.343.0` trailer in place of `# v1.340.0`. The pin is still a release-tag commit, not a
   branch ref.
2. Anchors re-verified against current source: the ADC monthly load-test cron is
   `MMCA.ADC/.github/workflows/load-test.yml:32` (Store `:21` unchanged); the ADC drill-rotation
   comment is `MMCA.ADC/.github/workflows/dr-drill.yml:7-12` (Store `7-13` unchanged); the push-only
   passage is `MMCA.ADC/CONTRIBUTING.md:44-47` and `MMCA.Store/CONTRIBUTING.md:44-47`; and the "do not
   require" sentence is `MMCA.ADC/CONTRIBUTING.md:128-129` and `MMCA.Store/CONTRIBUTING.md:129-130`.
   The `deploy.yml` anchors in both apps are unchanged.

## Related
ADR-009 (states the recovery objectives and requires that a restore be drilled and recorded; this
record decides that a deploy is blocked on how recently that drill, and the capacity and broker proofs
beside it, actually happened), ADR-057 (the sibling CI-gate record, which constrains migration shape
and is explicitly a pull-request merge gate rather than a deploy gate).
