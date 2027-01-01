# ADR-062: SLO Alerting as Code with an Alert-to-Runbook Build Gate

## Status
Accepted (2026-08-01). Revised 2026-08-18: Store's two operational extras (the `outbox-dead-letter` scheduled
query rule and the outside-in Gateway availability web test with its severity 1 metric alert) merged to `main`
on 2026-08-13 and are recorded here as shipped rather than as in flight. Revised 2026-08-23: both templates
grew above the alert block, so every `main.bicep` citation is re-anchored; two statements are corrected.
Store's `OPERATIONS.md` does carry triage for its two operational extras (under `####` headings, deliberately
outside the gate's `###` match), and Store's resource prefix is `mmca-`, not `store-`, which makes the
heading-versus-deployed-name trade-off wider than previously recorded. No decision changed. Revised
2026-08-31: both templates dropped the superseded metric alert declarations entirely, so the bullet that
recorded them as "declared and disabled, never deleted", its Rationale entry, and the carried-debt trade-off
are rewritten around what actually keeps the supersede safe (the distinct `-v2` names). Every `main.bicep`
citation is re-anchored again. No decision changed. Revised 2026-09-01: ADC's `infra/OPERATIONS.md` gained the
same `## Operational alert runbooks` section Store carries, with a `####` heading per ungated alert family it
provisions, so the coverage boundary paragraph and the trade-off that cited Store's triage alone are rewritten
around both consumers. The gate still scopes to the `sloAlertSpecs` window by design and the honour-system
caveat still applies to every `####` section. No decision changed. Revised 2026-09-03: both consumers now
provision a `revision-activation-failed` alert outside the spec window, and both templates moved the SLO rules
and the gateway web test to a 15-minute cadence, so the coverage-boundary paragraph, the alert counts and the
evaluation-frequency statement are rewritten around what the templates declare today. Store's runbook carries
the matching `####` section and ADC's does not, so the honour-system trade-off is recorded as one being paid
rather than as a hypothetical. The framework base and its cross-assembly guard moved into `Governance/`
subfolders, and every `main.bicep` and `OPERATIONS.md` citation is re-anchored. The trade-off that described
ADC's runbook headings as dropping the environment segment and the `-v2` suffix is corrected: they spell the
deployed production name out in full. No decision changed. Revised 2026-09-07 (a security-signal rule and an
ingestion-cap rule join the SLO rules in Store, which is what makes the deliberate 401 exclusion in the
failure rules safe). Revised 2026-09-11: the ungated space is now twelve alerts, six per consumer, and triage
exists for nine of them (Store six of six, ADC three of six), so the coverage-boundary paragraph, the triage
paragraph and the ungated trade-off are rewritten around what the templates and runbooks hold today. The
2026-09-07 revision recorded two new Store rules where three landed, and its closing line had the gate
backwards: those rules are declared outside the `sloAlertSpecs` window, so the gate neither requires nor
forbids their runbook sections. ADC's `failed-requests` query now also excludes crawler 404s, so "only 401 and
499" is true of Store and of ADC's dependency rule, not of all of them. Store's runbook Governance section no
longer counts the ungated alerts; ADC's still does, and miscounts. Every `main.bicep` and `OPERATIONS.md`
citation is re-anchored. No decision changed. Revised 2026-09-19: both templates grew a fourth SLO spec,
`resilience-circuit-open` (severity 2, threshold 0 rows, fired by the first Polly `OnCircuitOpened` event in
the window), and both runbooks carry its `###` section, so every "three specs per consumer" statement is now
four. Neither workbook gained a panel for it and `MinimumAlertSpecs` stays at 3, both of which are recorded.
ADC's runbook also gained a `####` section for `ai-scoring-token-ceiling`, so ungated triage is ten of twelve
rather than nine, and the two ADC families still without triage are `revision-activation-failed` and
`log-ingestion-cap-reached`. No decision changed. Revised 2026-09-25: ADC's `ai-scoring-token-ceiling` rule is
a fifth `sloAlertSpecs` entry, so ADC's gate covers five specs and Store's four, and each consumer's test
subclass raises `MinimumAlertSpecs` to its own count (5 and 4). ADC's spec loop takes per-spec cadence and
`enabled` overrides, which the AI ceiling uses. The ungated space is eleven alerts (ADC five, Store six), and
every one of the eleven has written `####` triage in its runbook. The coverage-boundary paragraph, the triage
paragraph, the floor bullets and the ungated trade-off are rewritten around what the templates and runbooks
hold today, and every `main.bicep` and `OPERATIONS.md` citation is re-anchored. No decision changed. Revised
2026-10-01: both templates grew above the alert block, so every `main.bicep` citation in the current-state
sections is re-anchored. No decision changed. Revised 2026-10-06: the framework base now ships a fourth,
opt-in fact (`RequireWorkbook`, enabled only by MMCA.Common's own deployment-sample subclass), the latency
predicate and the Common adoption boundary are stated as the code has them, and every ADC citation is
re-anchored. No decision changed. Revised 2026-10-07: ADC's `scheduledQueryAlertSpecs` gained
`signalr-backplane-errors`, so the ungated space is twelve alerts (six per consumer) with triage for eleven,
ADC's runbook having no section for the new rule; ADC anchors and both Governance anchors are re-pointed.
Revised 2026-10-10: both consumers moved 404 and 429 out of `failed-requests` into a new severity 3
`request-rejections` spec (more than 50 per 15 minutes, crawler `/robots.txt` and `/sitemap.xml` probes
excluded), and `dependency-failures` now also drops the rows of any operation whose request answered 499,
after ADC paged on 10/6, 10/9 and 10/10 on scanner and crawler 404/429 bursts and on 10/10 on 499-cancelled
dependency rows. ADC's gate covers six specs and Store's five, each subclass raises `MinimumAlertSpecs` to
match (6 and 5), and both runbooks carry the new `###` section. This supersedes the 2026-09-11 line that "only
401 and 499" is true of Store and of ADC's dependency rule (every `failed-requests` query now excludes 401,
404, 429 and 499, and both dependency rules add the 499-operation anti-join), the "four SLOs", "five specs and
Store's four" and `MinimumAlertSpecs` (5 and 4) counts carried since 2026-09-19 and 2026-09-25, and the
2026-10-07 note that ADC's runbook preamble and Governance caveat count five ungated alerts (both now count
six, five with triage). Store's template comment no longer says it has no 429 rule because `failed-requests`
counts 429: `request-rejections` covers that volume, overlapping the `auth-failure-spike` rule on `/Auth` by
accepted design. Every `main.bicep` and `OPERATIONS.md` citation is re-anchored. No decision changed. Revised
2026-10-11: both consumers' `server-response-time` query now skips any window in which a Container Apps
revision was created or took traffic, after Store paged at 3,067 ms on 10/10 from five post-deploy probe rows
(the 5-row floor alone did not stop it). Both templates gained the reasoning above `sloAlertSpecs` and both
runbooks a deploy-skip note in the latency triage step. No decision changed. Revised 2026-10-19: ADC gains the
two security-signal rules Store already had (`auth-failure-spike`, `forbidden-burst`), its ingestion rule also
matches `ApproachingQuota`, and its runbook gains the missing `signalr-backplane-errors` triage, so the
ungated space is sixteen alerts (ADC nine, Store seven, `broker-error-queue` now on both) with triage for all
sixteen; `RequireWorkbook` is recorded as on by default. No decision changed. Revised 2026-10-21: the runbook
pairing is recorded as the whole-token heading match the base ships (an optional `-v<digits>` suffix, no
`-p99`-style continuation), the stale "opt-in, neither consumer turns it on" workbook wording is corrected,
and every Store `main.bicep`, ADC gateway/workbook/budget and base-file citation is re-anchored. Revised
2026-10-26: ADC's ungated space grows to twelve alerts (`outbox-backlog-age`, `outbox-broker-circuit-open` and
`live-broadcast-dropped` join its `scheduledQueryAlertSpecs` array), so the fleet's is nineteen, all with
triage, while ADC's runbook preamble and Governance caveat still count nine; the one-gap asymmetry statement
is corrected and the ADC and Store anchors are re-pointed. Revised 2026-10-28: ADC's runbook preamble and
Governance caveat now count twelve operational alerts, all with triage, so the 2026-10-26 "still count nine"
statement and the second honour-system miss it recorded are withdrawn, and the ADC `OPERATIONS.md` triage and
Governance anchors are re-pointed. No decision changed. Revised 2026-11-23: the ungated space is twenty-five
declared alerts (ADC fifteen with `native-push-failed`, `internal-command-backlog-age` and `key-ring-access`;
Store ten with three security signals provisioned only when `enableSecuritySignalAlerts` is on), all with
triage; the shared `auth-failure-spike` rule runs different thresholds and measures (25 on ADC, 50 on Store)
while `forbidden-burst` keeps 20 on both and differs only in what it counts, ADC's `dependency-failures` also
skips deploy windows, and the outbox paragraph is corrected (an open broker circuit spends no retry and only a
failed half-open probe does, which supports ADC's backlog premise, not Store's). No decision changed. Revised
2026-12-05: the ungated space is thirty-two declared alerts (ADC eighteen, with the broker dead-letter metric
alert and the gated `sql-auth-failures`, `key-vault-secret-read` and `registry-push` rules; Store fourteen,
with the broker dead-letter metric alert, `internal-command-backlog-age` and six gated security signals), all
with triage; the coverage-boundary paragraph, the triage paragraph and the ungated trade-off are rewritten
around what the templates and runbooks hold today, and their anchors are refreshed. No decision changed.
Revised 2026-12-06: each template's `broker-dead-letter` metric alert is recorded beside the gateway alert
(the "only metric alert" statement is withdrawn), both workbooks are recorded as charting 404/429 rejections,
the Common deployment sample's floor is 5, the inventory trade-off counts all nine gated security signals,
Store's outbox comment is recorded as describing the open-circuit case, and every template, runbook and Common
anchor in the live sections is re-pointed. No decision changed. Revised 2026-12-08: the Common deployment
sample declares a sixth spec, `broker-faults`, and its floor is 6 with a dedicated fact pinning it; the outbox
open-circuit anchors move to `OutboxProcessor.Retry.cs`, and every ADC `main.bicep` and `deploy.yml` anchor is
re-pointed. No decision changed. Revised 2026-12-18: ADC's `scheduledQueryAlertSpecs` gains a tenth entry,
`mcp-tool-refusals`, so the ungated space is thirty-three declared alerts (ADC nineteen, Store fourteen), all
with triage, while ADC's runbook preamble and Governance caveat still count eighteen; every moved template,
runbook and Common sample anchor is re-pointed. No decision changed. Revised 2026-12-25: both templates gain an
`origin-refused` rule, so the ungated space is thirty-five declared alerts (ADC twenty, Store fifteen), all with
triage, and ADC's runbook preamble and Governance caveat count twenty, which matches its template. No decision
changed. Revised 2027-01-01: Store gains `payment-review`, so the alerts outside the spec window are thirty-six
(ADC twenty, Store sixteen), all with triage; each consumer's own architecture tests are recorded as pairing
those alerts with their runbook headings (every ADC alert in both directions, Store's log alerts from alert to
heading), which withdraws the "no build consequence" trade-off; and Store's runbook preamble count is recorded
as stale. No decision changed.
## Context
ADR-041 standardized what the fleet **emits**: RED histograms off the CQRS pipeline, an outbox
dead-letter counter, correlation ids, exporters, and the cost knobs that keep ingestion affordable.
It stops at emission. Which of those signals wakes a human, at what threshold, at what severity, and
what that human does next were decided in the deployment templates and in an operations runbook, with
no record. ADR-009 is adjacent but different: it fixes RTO/RPO, the restore mechanism, and the drilled
`infra/DISASTER-RECOVERY.md`, which is the **recovery** contract, not the **detection** one.

Three forces shaped the decision.

1. **Portal-defined alerts drift.** An alert clicked together in the portal is invisible to review,
   absent from the next environment, and impossible to diff. An alert wired to no notification channel
   is worse than no alert: it looks like coverage and pages nobody.
2. **An alert without triage is a page with no next step**, and a runbook section for an alert that no
   longer exists is stale guidance an operator will follow at 3am. Both directions rot silently,
   because nothing compares the two files.
3. **A metric alert cannot express a predicate.** The original metric alerts on `requests/failed`,
   `requests/duration` and `dependencies/failed` paged on routine traffic: 401 (expired or absent auth)
   and 499 (client disconnected) both count as failed requests, and a long-lived SignalR hub connection
   reports its **connection lifetime** as request duration. On ADC every page on 2026-07-24 and
   2026-07-29 resolved to exactly that, one window holding 8x401 plus 2x499 plus a single readiness 503
   and zero other failures, and five hub connections averaging 11.3s dragged the fleet-wide average to
   5539ms against a 3000ms threshold while every real request was fast
   (`MMCA.ADC/infra/main.bicep`, the 401/499 page, the hub lifetime).

## Decision
Declare each consumer's SLO alerts as **data in its Bicep template**, materialize them as Log Analytics
scheduled query rules, and make the alert-to-runbook pairing a **build gate shipped by the framework**.

- **`sloAlertSpecs` is the declaration.** A single array of records carrying `key`, `description`,
  `query`, `timeAggregation`, `metricMeasureColumn`, `threshold` and `severity`
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Both consumers declare the same
  five SLOs with the same numbers: `failed-requests` (severity 2, more than 10 per 15 min),
  `request-rejections` (severity 3, more than 50 per 15 min), `server-response-time` (severity 3,
  average above 3000ms), `dependency-failures` (severity 2, more than 10 per 15 min)
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`),
  and `resilience-circuit-open` (severity 2, more than 0 rows), which fires on the first Polly
  `OnCircuitOpened` event a service reports in the window rather than on a rate, because an open
  breaker is already the failure mode the retry budget was meant to absorb
  (`MMCA.ADC/infra/main.bicep`, reasoning; `MMCA.Store/infra/main.bicep`, reasoning). ADC declares a sixth, ADC-only
  spec, `ai-scoring-token-ceiling` (severity 3, a rolling two-day provider token total above the
  `aiScoringTokenCeiling` parameter), and declares it inside the array precisely so the gate covers
  it (`MMCA.ADC/infra/main.bicep`, reasoning, the in-array placement).

- **Materialized as Log Analytics scheduled query rules.** One `Microsoft.Insights/scheduledQueryRules`
  per spec (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), named
  `${prefix}-alert-${spec.key}-v2` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), scoped to the Log Analytics workspace, and by default enabled and
  evaluated every 15 minutes over a 15-minute window with `autoMitigate`
  (`MMCA.Store/infra/main.bicep`). Store pins those four values for every spec. ADC
  reads each from the spec and falls back to the same defaults (`enabled` at
  `MMCA.ADC/infra/main.bicep`, `evaluationFrequency`, `windowSize` and `autoMitigate`, reasoning), because one spec needs different values: the AI ceiling
  evaluates a two-day window every twelve hours and switches itself off when no AI key is deployed. For every other spec evaluation frequency equals window size, so consecutive windows
  tile instead of overlapping: each rule still reads the same 15 minutes of data against the same
  threshold, and what the cadence trades is billed evaluations against worst-case detection latency.
  Both templates state the billing half inline and Store's comment also states the latency half
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). A `union(...)` supplies `metricMeasureColumn` only for an
  aggregate rule; the empty-string case makes a rule count returned **rows**, which is what the
  row-count SLOs want (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).

- **The KQL predicate is the point of the migration.** Both consumers' `failed-requests` query
  excludes 401, 404, 429 and 499 (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
  404 and 429 are the volume a scanner, crawler or rate limiter produces with no fault behind it,
  which on ADC paged on 10/6, 10/9 and 10/10 (`MMCA.ADC/infra/main.bicep`), so
  `request-rejections` watches them separately at a volume threshold and drops the crawler probes for
  `/robots.txt` and `/sitemap.xml` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`; the robots/sitemap page that first prompted that exclusion is recorded at
  `MMCA.ADC/infra/main.bicep`). Both `dependency-failures` queries exclude 401 and 499 and
  also anti-join away every row of an operation whose request answered 499, because a dependency call
  cancelled by a disconnecting caller logs `ResultCode` 0 with a `TaskCanceledException`, never 499
  (`MMCA.ADC/infra/main.bicep`, reasoning; `MMCA.Store/infra/main.bicep`, reasoning); a timeout with no 499 parent still counts
  (`MMCA.ADC/infra/main.bicep`). The latency
  query excludes `/hubs/` requests, `ResultCode` 101 (a hub or Blazor circuit connection, whose
  duration is its lifetime) and requests with no `Url` (background consumer spans), and averages
  `DurationMs` only when the window holds at least 5 requests, so a single cold request cannot page
  (`MMCA.ADC/infra/main.bicep`, described; `MMCA.Store/infra/main.bicep`, described). It also skips any window in which `ContainerAppSystemLogs_CL` records a
  `RevisionCreation` or `RevisionUpdate`, because during a rollout the post-deploy probes alone
  supply the 5 rows and one of them is a cold first request; a release that stays slow pages in the
  next window (reasoning at `MMCA.ADC/infra/main.bicep` and `MMCA.Store/infra/main.bicep`). ADC's `dependency-failures` query carries the same deploy
  skip (`MMCA.ADC/infra/main.bicep`), on the reasoning that a rollout's own transient peer
  failures are not a dependency incident and a real one pages in the next window;
  Store's does not (`MMCA.Store/infra/main.bicep`), so the two consumers' gated specs differ in
  that one predicate while keeping the same thresholds and severities. A genuine 400 or 500 burst
  still pages at the same threshold as before.

- **The superseded metric alerts are no longer declared, and the `-v2` names stay.** Neither template
  carries a `legacySloMetricAlertSpecs` array or a metric alert on `requests/failed`,
  `requests/duration` or `dependencies/failed`. Each still declares two
  `Microsoft.Insights/metricAlerts` resources, neither of them an SLO signal: the severity 2
  `broker-dead-letter` alert over the Service Bus namespace (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and the severity 1 gateway-availability alert, which stays
  because availability has no status-code confound and never produced a false page
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). The `-v2` suffix on
  the replacements is what made that removal safe and is now part of each rule's identity in Azure:
  renaming it would create a second rule alongside the live one rather than update it, and the
  unsuffixed names stay occupied in the resource group by the superseded alerts, which an incremental
  ARM deployment does not delete just because they left the template
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).

- **One unconditional action group.** `alertEmailAddress` is a required parameter with no default
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), so the action group's email
  receiver is not conditional (`MMCA.ADC/infra/main.bicep`, its receiver; `MMCA.Store/infra/main.bicep`, its receiver) and every scheduled query rule routes to it
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The monthly cost budget
  notifies the same group (`MMCA.ADC/infra/main.bicep`, `contactGroups`; `MMCA.Store/infra/main.bicep`, `contactGroups`).

- **A saved workbook renders four of the SLO signals.** `sloWorkbook`
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) is bound to the Log Analytics
  workspace and embeds `workbooks/adc-slo-workbook.json` / `workbooks/store-slo-workbook.json` at
  compile time via `loadTextContent` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), grouped per service by `AppRoleName`, so the visualization cannot
  diverge from the alerts by being maintained somewhere else. Both workbooks carry the same five
  panels (titles, of each file): request volume with failures
  in the `failed-requests` form and 404/429 rejections in the `request-rejections` form, requests by
  service, response-time percentiles, dependency calls and failures, and top exceptions
  (`MMCA.ADC/infra/workbooks/adc-slo-workbook.json`, `MMCA.Store/infra/workbooks/store-slo-workbook.json`). Neither has a panel for
  `resilience-circuit-open`, and ADC's has none for its AI token ceiling, so those specs page
  without a matching view (neither workbook mentions `resilience.polly.strategy.events`, and ADC's
  does not mention the `mmca.ai` counters). Nothing gates that pairing: the build gate
  pairs alerts with runbook sections, not with workbook panels. Its workbook fact (below), on by
  default and not overridden by either consumer, checks only that a workbook or dashboard resource
  exists.

- **`infra/OPERATIONS.md` is the paired artifact.** Each repo's runbook carries one `###` section per
  SLO alert whose heading names the alert as a whole token (the `-alert-<key>` infix, an optional
  `-v<digits>` suffix, then the end of the heading, whitespace, `(` or a backtick) and carries the
  alert's severity as `(sev N)`
  (`MMCA.ADC/infra/OPERATIONS.md`; `MMCA.Store/infra/OPERATIONS.md`),
  each followed by numbered triage steps. Both runbooks carry the sections the `request-rejections`
  and `resilience-circuit-open` specs require (`MMCA.ADC/infra/OPERATIONS.md` and `MMCA.Store/infra/OPERATIONS.md`), tagged `(sev 3)` and `(sev 2)` to match, and ADC's
  carries a sixth for its AI token ceiling (`MMCA.ADC/infra/OPERATIONS.md`, tagged `(sev 3)`).
  Restore procedure is
  deliberately not duplicated here: the
  runbook defers it to `DISASTER-RECOVERY.md` (`MMCA.ADC/infra/OPERATIONS.md`, `MMCA.Store/infra/OPERATIONS.md`).

- **The pairing is enforced by a framework test base, and it fails the build.**
  `ObservabilityConventionTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs`)
  ships four facts:
  - `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired` requires the template to
    declare a `Microsoft.Insights/workbooks` or `Microsoft.Portal/dashboards` resource
    (`MonitoringViewResourceRegex`) whenever the virtual `RequireWorkbook` is true, which
    is the default (since MMCA.Common v1.243.0); a subclass opts out by overriding it to false,
    and the fact then returns immediately. Neither ADC's nor Store's subclass overrides it, so the fact
    runs for both consumers, and both templates satisfy it (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
  - `SloAlertSpecs_AreDiscovered_GateIsNotVacuous` requires at least `MinimumAlertSpecs` discovered specs,
    default 3 (`ObservabilityConventionTestsBase.cs`), so a drifted parse anchor fails loudly instead of
    passing with zero alerts. The property is virtual, and each consumer raises it to its own spec count
    (below), so the floor also catches a spec that goes missing, not only a parser that discovers nothing.
  - `EveryProvisionedSloAlert_HasASeverityCorrectRunbookSection` fails when a spec has no `###` heading
    naming `-alert-<key>` (the infix constant, the lookup) **and**
    fails when the matching heading does not carry `(sev N)` for that spec's current severity, so re-tiering an alert without moving its runbook is a red build.
  - `EveryRunbookAlertSection_MapsToAProvisionedAlert` fails on an orphan runbook section whose alert no
    longer exists.
  Both pairing facts match a heading through one predicate, `HeadingNamesAlert`, whose
  pattern requires `-alert-<key>`, then an optional `-v<digits>`, then the end of the
  heading, whitespace, `(` or a backtick. A plain substring test would let a `server-response-time-p99`
  section answer for `server-response-time`, or hide an orphan `x-extra` section behind a surviving
  `x` alert; the framework pins that whole-token match with its own cases
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/ObservabilityConventionTestsBaseTests.cs`).
  Discovery parses the template between the literal anchors `var sloAlertSpecs` and
  `resource sloAlerts` with two source-generated regexes, and a key-count
  versus severity-count mismatch is itself a failure, so a change to the spec shape cannot
  quietly desynchronize the parser.

- **Consumers wire it with an embedded-resource pair and a one-override subclass.** The base reads
  `infra.main.bicep` and `infra.OPERATIONS.md` (`ObservabilityConventionTestsBase.cs`) from
  `ResourceAssembly`, which defaults to the **derived** type's assembly; resolving against the
  base's own assembly would look for the consumer's template inside the framework package and always
  throw. Each consumer embeds the two real files under those logical names
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/MMCA.ADC.Architecture.Tests.csproj`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/MMCA.Store.Architecture.Tests.csproj`)
  and declares a subclass whose only member raises `MinimumAlertSpecs` to that consumer's spec count:
  6 for ADC
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`, the override) and 5 for Store
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs`, the override). Both test projects are in the CI solution filter
  (`MMCA.ADC/MMCA.ADC.CI.slnf`, `MMCA.Store/MMCA.Store.CI.slnf`), so the gate runs in the same
  deploy-gating test job as the rest of the fitness tier.

- **The framework guards its own indirection.** `ObservabilityConventionTestsBaseTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/ObservabilityConventionTestsBaseTests.cs`)
  subclasses the base from a different assembly, re-points it at a fixture template and runbook, and asserts `ResourceAssembly` is the derived assembly and not the base's. The
  regression it exists for is silent: framework CI would stay green and the break would surface only in
  the first consumer that adopted the gate.

**Adoption boundary.** ADC and Store only. MMCA.Helpdesk does **not** subclass this base. It has no `infra/`
folder of its own; the Bicep it tracks is the deploy recipe its `mmca-app` template hands to a generated app
(`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`), which declares no scheduled query rule or
metric alert and ships no `OPERATIONS.md`, so there is nothing for the gate to pair; it is not an un-adopted
gate there, it is an inapplicable one. MMCA.Common runs the base twice: against its own fixture pair, and through
`SampleDeploymentObservabilityTests` against the framework's deployment sample, `samples/deployment`
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`, embedded at
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/MMCA.Common.Architecture.Tests.csproj`),
which sets `MinimumAlertSpecs` to 6, the six specs the sample declares (`failed-requests`, `server-response-time`, `availability`, `ai-token-spend`, `signin-failures` and `broker-faults`, `MMCA.Common/samples/deployment/main.bicep`, the last), and states
`RequireWorkbook` as true explicitly, the same value every subclass now inherits. A
dedicated fact, `SampleDeployment_AlertsOnDeadLetteredIntegrationEvents`, also requires the
`broker-faults` spec inside the parse window, reading the `broker.fault.count` counter against a
parameterized threshold (`SampleDeploymentObservabilityTests.cs`). It runs against a sample template, not a deployed environment.

**Coverage boundary inside the templates.** The framework gate covers exactly the alerts declared between the two parse
anchors: six specs on ADC (the five shared SLOs plus `ai-scoring-token-ceiling`) and five on Store.
Thirty-six further alerts are declared outside that window, twenty on ADC and sixteen on Store, nine of
them (three on ADC, six on Store) provisioned only when `enableSecuritySignalAlerts` is on. ADC provisions a
eleven-entry `scheduledQueryAlertSpecs` array (`MMCA.ADC/infra/main.bicep`, keys `outbox-dead-letter`,
`sql-dependency-failures`, `revision-activation-failed`, `signalr-backplane-errors`, the last watching
warning-or-above lines from the Notification service's SignalR Redis backplane logger, `outbox-backlog-age`
(an outbox row waiting more than 15 minutes for dispatch), `outbox-broker-circuit-open`,
`live-broadcast-dropped` (Engagement dropping a live-channel broadcast under backpressure),
`native-push-failed` (an OS-level push send failing for at least one recipient),
`internal-command-backlog-age` (a due internal command waiting more than 15 minutes), `mcp-tool-refusals`
(more than 10 refused or failed MCP tool calls in 15 minutes, read from the warning-or-above lines under the
`MMCA.Common.Mcp.ToolCalls` logger category) and `origin-refused` (any Error line that holds
`and origin signing is enforced`, which `OriginSigner` writes when it refuses the identity on a broker message, an
outbox row or an internal command, [ADR-150](150-authenticated-origin-on-background-hops.md)), each described in the comment above the array, all materialized
by one loop and pinned to severity 2), a `broker-dead-letter` metric alert over the Service Bus namespace
(severity 2), a `log-ingestion-cap-reached` rule (severity 2) whose query matches `ApproachingQuota` as well
as `OverQuota`, `auth-failure-spike` (severity 2), `forbidden-burst` (severity 3) and `key-ring-access`
(severity 2), which fires when a request on the private `dataprotection-keys` container succeeds for a
principal other than the shared apps identity and the identity and UI apps, or by any means other than trusted
access and OAuth. Three more are declared `if (enableSecuritySignalAlerts)`: `sql-auth-failures` (severity 2),
`key-vault-secret-read` (severity 2), which fires on a secret read by a principal outside the app identities,
and `registry-push` (severity 2), which fires on an image push or import by anything other than the deploy
identity. The last is a severity 1 gateway-availability metric alert over a three-location Standard
availability web test (`kind: 'standard'`). Store declares sixteen as standalone resources rather than from
an array. Ten are unconditional: the `outbox-dead-letter` scheduled query rule
(`MMCA.Store/infra/main.bicep`, severity 2), a `broker-dead-letter` metric alert (severity 2), the
`revision-activation-failed` rule over `ContainerAppSystemLogs_CL` (severity 2) that closes the gap where a
revision whose readiness never went green left the previous revision serving and paged nobody,
`internal-command-backlog-age` (severity 2), the same threshold and shape as ADC's, `origin-refused`
(severity 2), the same query as ADC's, `payment-review` (severity 2), which fires on the first
warning-or-above line that holds `Payment needs review`, the phrase Sales writes
(`PaymentReview.Phrase`,
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/PaymentReview.cs`) when it
records a payment it cannot match to its order, `auth-failure-spike`
(severity 2), `forbidden-burst` (severity 3), `log-ingestion-quota` (severity 2), and the outside-in Gateway
availability web test with its severity 1 metric alert. Six more are security signals declared
`if (enableSecuritySignalAlerts)`: `sql-auth-failures` (severity 2), `signin-failures` (severity 2),
`stripe-webhook-signature` (severity 2), `key-vault-secret-read` (severity 2), `registry-push` (severity 2)
and `key-ring-access` (severity 2). That parameter defaults to false in both templates
(`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`) and each deploy workflow sets it only when the
`ENABLE_SECURITY_SIGNAL_ALERTS` repository variable is `true` (`MMCA.Store/.github/workflows/deploy.yml`;
`MMCA.ADC/.github/workflows/deploy.yml`). All of these sit alongside the SLO rules and the budget
notifications. No other `infra/*.bicep` file in either repo declares a scheduled query rule or metric alert.
The two security-signal rules both consumers share unconditionally do not measure the same quantity, and one
of them also differs in threshold. `forbidden-burst` pages above 20 on both, but ADC weights each 403 row by
its `ItemCount` sampling weight (`MMCA.ADC/infra/main.bicep`) while Store counts rows
(`MMCA.Store/infra/main.bicep`). `auth-failure-spike` on ADC pages above 25 on a summed value, failed password
sign-ins from the `mmca.auth.signin` counter plus the other `/Auth` 401 and 429 requests weighted by
`ItemCount` and halved for the two hops (`MMCA.ADC/infra/main.bicep`), because head sampling made a row count
undercount real traffic; on Store it pages above 50 on a raw row count of `/Auth` 401 and 429 requests
(`MMCA.Store/infra/main.bicep`). Every one of those thirty-six sits after its own template's `sloAlerts`
loop closes (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and therefore outside the parse
window, so the framework gate neither requires nor forbids runbook sections for any of them ("ungated" in
this record means outside that gate).

**Repo-local pairing tests.** Each consumer's architecture test project adds its own check over that space, in
the same deploy-gating job. On ADC, `AlertRunbookTests`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/Deployment/AlertRunbookTests.cs`) requires a
`####` heading with the matching severity for each of the nine standalone alerts
(`EveryStandaloneAlert_HasARunbookHeadingWithItsSeverity`, metric alerts included, with a floor of nine) and
fails on a `####` heading that names no declared alert (`EveryRunbookHeading_NamesAnAlertThatExists`), while
`OriginRefusedAlertTests.EveryLogAlert_HasARunbookSection` (same folder) requires a `(sev 2)` heading for each
`scheduledQueryAlertSpecs` entry, so all twenty are paired in both directions. On Store,
`OriginRefusedAlertTests.EveryOperationalLogAlert_HasARunbookSection`
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/Deployment/OriginRefusedAlertTests.cs`)
requires a heading with the matching severity for each of the fourteen standalone scheduled query rules, the
gated ones included. Store's two metric alerts and an orphan `####` heading on Store stay unchecked. Store's
`PaymentReviewAlertTests` (same folder) also pins the `payment-review` query and the runbook's copy of it to
`PaymentReview.Phrase`.

Both consumers write triage for all of that ungated space, and both keep it out of the framework gate's
reach on purpose. Each repo's `OPERATIONS.md` carries an `## Operational alert runbooks` section of
`####` headings with numbered triage steps, one per ungated alert. Store's
(`MMCA.Store/infra/OPERATIONS.md`) holds all sixteen: `store-alert-outbox-dead-letter` (sev 2), `store-alert-broker-dead-letter` (sev 2),
`store-alert-revision-activation-failed` (sev 2),
`store-alert-internal-command-backlog-age` (sev 2), `store-alert-origin-refused` (sev 2),
`store-alert-payment-review` (sev 2), `store-alert-gateway-availability`
(sev 1), `store-alert-auth-failure-spike` (sev 2), `store-alert-forbidden-burst`
(sev 3) and `store-alert-log-ingestion-quota` (sev 2), then, under a `### Security
signal alert runbooks` subheading that states the parameter gate,
`store-alert-sql-auth-failures` (sev 2), `store-alert-signin-failures` (sev 2),
`store-alert-stripe-webhook-signature` (sev 2), `store-alert-key-vault-secret-read` (sev 2), `store-alert-registry-push` (sev 2) and `store-alert-key-ring-access` (sev 2). That `###` subheading does not read to the gate as an orphan, because the base keeps only
`###` headings that contain the `-alert-` infix
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs`).
ADC's (`MMCA.ADC/infra/OPERATIONS.md`) sits after its six `###` SLO sections and holds all
twenty: `adc-prod-alert-outbox-dead-letter` (sev 2), `adc-prod-alert-broker-dead-letter`
(sev 2), `adc-prod-alert-sql-dependency-failures` (sev 2),
`adc-prod-alert-revision-activation-failed` (sev 2),
`adc-prod-alert-signalr-backplane-errors` (sev 2), `adc-prod-alert-outbox-backlog-age`
(sev 2), `adc-prod-alert-outbox-broker-circuit-open` (sev 2),
`adc-prod-alert-live-broadcast-dropped` (sev 2), `adc-prod-alert-native-push-failed`
(sev 2), `adc-prod-alert-internal-command-backlog-age` (sev 2),
`adc-prod-alert-mcp-tool-refusals` (sev 2), `adc-prod-alert-origin-refused` (sev 2),
`adc-prod-alert-log-ingestion-cap-reached`
(sev 2), `adc-prod-alert-auth-failure-spike` (sev 2), `adc-prod-alert-forbidden-burst` (sev 3),
`adc-prod-alert-key-ring-access` (sev 2), `adc-prod-alert-sql-auth-failures` (sev 2), `adc-prod-alert-key-vault-secret-read` (sev 2), `adc-prod-alert-registry-push`
(sev 2) and `adc-prod-alert-gateway-availability` (sev 1), named with the full
deployed names its SLO headings already use. Its preamble's count matches the template: it lists the eleven
`scheduledQueryAlertSpecs` entries, the seven standalone rules (three behind the flag) and the two
metric alerts, and says all twenty carry triage (`MMCA.ADC/infra/OPERATIONS.md`), and the section holds
twenty headings.
The headings are `####` rather than `###` in both repos, because `RunbookHeadingRegex` is `^###\s+.*$`
(`ObservabilityConventionTestsBase.cs`) and does not match a `####` line: an `###` heading
naming a non-spec alert would read to `EveryRunbookAlertSection_MapsToAProvisionedAlert` as an orphan
section and fail the build. Each runbook states that reasoning inline, above its own first `####`
heading (`MMCA.Store/infra/OPERATIONS.md`, `MMCA.ADC/infra/OPERATIONS.md`). So the
triage exists and is discoverable at 3am for all thirty-six ungated alerts (Store sixteen of
sixteen, ADC twenty of twenty), while the framework gate sees exactly six paired alerts on ADC and five on
Store. The ungated space is not symmetric. Store does not port `sql-dependency-failures`, deliberately,
because its own `dependency-failures` SLO rule already spans SQL, gRPC and HTTP, which the template
records beside the outbox rule (`MMCA.Store/infra/main.bicep`), so a narrower SQL-scoped twin
would page twice for one fault. ADC's `outbox-backlog-age`, `outbox-broker-circuit-open`,
`signalr-backplane-errors`, `live-broadcast-dropped`, `native-push-failed` and
`mcp-tool-refusals` have no Store counterpart. Store's `payment-review` has no ADC counterpart. Store's gated `sql-auth-failures`
has an ADC counterpart behind the same flag, while
`stripe-webhook-signature` has none, and `signin-failures` (the `mmca.auth.signin` counter for
`invalid_credentials` and `locked_out` above 25) is folded into ADC's `auth-failure-spike`, which
sums the same counter and outcomes into its value at the same threshold
(`MMCA.ADC/infra/main.bicep`). For outbox row age Store records the reason in its
template: row age is queryable but gets no alert, because a row the broker refuses dead-letters
within about 150 seconds and pages through `outbox-dead-letter`, while an open broker circuit leaves
rows to age rather than dead-letter (`MMCA.Store/infra/main.bicep`), and the outbox twin and
the broker breaker stay without a rule there as an accepted divergence. ADC's
template justifies its `outbox-backlog-age` rule on the opposite premise, that a row older than 15
minutes means the broker is refusing it or the drain cannot keep up, "neither of which dead-letters
until every retry is spent" (`MMCA.ADC/infra/main.bicep`, the comment above `scheduledQueryAlertSpecs`).
Common's processor supports ADC's reading of the open-broker case: a publish rejected by an open
broker circuit (`BrokenCircuitException`) does not increment `RetryCount` and cannot dead-letter the
row, and the row is re-leased for the break duration instead of a retry backoff
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`, `BrokenCircuitException`, the re-lease, the open-circuit return with no
dead-letter; `MMCA.Common/CHANGELOG.md`, under 1.282.0). Only a real publish
failure spends one of the default `MaxRetries` of 5
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`)
with a count-keyed backoff (`OutboxProcessor.Retry.cs`), and so does the failed half-open probe,
which reaches the broker (`OutboxProcessor.Retry.cs`) once per 15 second break
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/BrokerResilienceDefaults.cs`). So during
a sustained broker outage most of Store's rows age without spending a retry, and only a row that
repeatedly lands as the probe can exhaust its budget, dead-letter and page `outbox-dead-letter`; how
quickly that happens depends on which row the fetch hands to the probe, which this ADR does not
pin. Store's template comment states that case (an open circuit spends no retry, only the failed
half-open probe counts, so most rows age instead of dead-lettering, `MMCA.Store/infra/main.bicep`),
but Store has no alert on the growing backlog itself, while ADC's rule covers both the outage and a
drain that falls behind.

## Rationale
- **Alerts as data, not as portal state.** One array is reviewable in a PR, diffable across
  environments, and re-deployable; the rules, the workbook, and the notification channel are created by
  the same template that creates the workloads they watch.
- **A new name, not a reused one, is what makes a supersede safe under incremental ARM.** Removing a
  resource from a template is a no-op against the resource group, so "delete the old alert" on its own
  ships a duplicate paging path rather than replacing one. The replacements take distinct `-v2` names
  instead, which is what lets the legacy declarations be absent from both templates today without
  either renaming a live rule or colliding with the unsuffixed resources that still hold those names.
- **A log-search rule can say what a metric alert cannot.** The whole class of false pages came from
  predicates a metric alert has no way to express. Moving to KQL kept the thresholds and severities
  identical while removing the 401/499 and connection-lifetime confounds, so the change is a precision
  fix, not a sensitivity cut.
- **Pairing enforced, not remembered.** "Update the runbook when you change an alert" is exactly the
  kind of rule that does not survive a growing change history, so it becomes a red build instead
  (ADR-015's invariant-over-discipline posture). Severity is included in the match because a re-tiered
  alert with stale triage urgency is a subtler failure than a missing section.
- **A floor is what keeps a text gate honest.** A parser over someone else's file can silently discover
  nothing. Requiring a minimum spec count converts that failure mode from a vacuous pass into a build
  break.
- **The rule body ships once, the consumer supplies identity.** Same shared-package-plus-subclass
  wiring the rest of the fitness tier uses (ADR-015), so a rule improvement reaches every consumer with
  a version bump rather than a copy-paste.

## Trade-offs
- **It is a text gate over IaC, not a check against deployed state.** The base matches literal anchors
  and regexes in the template and headings in markdown. It proves the two files agree; it does not prove
  the deployment ran, the rule exists in Azure, or the KQL is valid. Renaming `sloAlertSpecs` or
  reshaping its entries breaks the parser, which the floor and the key/severity count assertion are
  designed to surface loudly rather than silently.
- **The framework gate checks pairing and severity, plus a workbook presence check, nothing else.**
  Whether 10 failures per 15 minutes is the right threshold, whether the query measures what it
  claims, and whether the triage steps are correct all remain review concerns. Severity is the only
  value the framework gate cross-checks between the two files. The `RequireWorkbook` fact proves only
  that some workbook or dashboard resource is declared, never what it shows; it runs for both consumers
  by default.
- **The framework gate covers only the spec-window alerts.** ADC's outbox dead-letter, SQL dependency,
  revision-activation, SignalR backplane-errors, outbox backlog-age, outbox broker-circuit-open,
  live-broadcast-dropped, native-push-failed, internal-command backlog-age, mcp-tool-refusals, origin-refused,
  broker dead-letter, log-ingestion-cap, auth-failure-spike, forbidden-burst, key-ring-access and
  gateway-availability alerts plus its three gated security signals (SQL auth failures, Key Vault secret reads, registry
  pushes), and Store's outbox dead-letter, broker dead-letter, revision-activation, internal-command
  backlog-age, origin-refused, payment-review, auth-failure-spike, forbidden-burst, log-ingestion-quota and gateway-availability
  alerts plus its six gated security signals (SQL auth failures, sign-in failures, Stripe webhook
  signature, Key Vault secret reads, registry pushes, key-ring access) are declared outside it. All
  thirty-six have written triage today (Store `MMCA.Store/infra/OPERATIONS.md`; ADC
  `MMCA.ADC/infra/OPERATIONS.md`), and what keeps it there is each repo's own tests, not the shared
  base, so the protection is uneven. ADC's `AlertRunbookTests` and `OriginRefusedAlertTests` fail the
  build on a new or renamed alert with no section and on an orphan section, for all twenty. Store's
  `OriginRefusedAlertTests` does the first for its fourteen log alerts only: its broker dead-letter and
  gateway-availability metric alerts can change, and a section can outlive its alert, with no build
  consequence. A third consumer inherits none of this from the package. The cost of having no check was
  paid once: ADC's `signalr-backplane-errors` rule (`MMCA.ADC/infra/main.bicep`) shipped with no `####`
  section and nothing failed until the 2026-10-19 drift wave wrote one by hand. Both runbooks still say
  in their Governance sections (`MMCA.Store/infra/OPERATIONS.md`; `MMCA.ADC/infra/OPERATIONS.md`) that
  these alerts are on the honour system, which lags the tests, and both state the gated count their template
  declares (six on ADC, five on Store) and the floor their subclass sets. ADC's caveat, like its
  preamble, says twenty operational alerts, all with triage, as its template declares;
  Store's states no ungated count, and its preamble counts nine signals plus the six gated security signals
  (`MMCA.Store/infra/OPERATIONS.md`), one short of the ten unconditional alerts its template declares and its
  section covers. Nothing checks either count sentence, because the gate and the repo-local tests
  match headings, not prose: ADC's runbook carried a stale count of nine, and later of eighteen, until each
  was corrected by hand.
- **The template is not the inventory of the resource group.** The superseded metric alerts are gone
  from both templates, but an incremental ARM deployment does not delete what it stops declaring, so
  their unsuffixed names stay occupied in the resource group, and the template says so
  (`MMCA.Store/infra/main.bicep`). The reverse also holds: the gated security-signal rules,
  six on Store and three on ADC, are in the templates but exist in Azure only when
  `enableSecuritySignalAlerts` is on (Store parameter at `MMCA.Store/infra/main.bicep`, rules; ADC parameter at `MMCA.ADC/infra/main.bicep`),
  so a declared alert is not proof of a provisioned one. Anything that exists only in Azure is invisible to every check in this record:
  the pairing gate parses the template, not the deployment.
- **The runbook heading is not the deployed resource name.** The gate matches only from the `-alert-<key>`
  infix onward, as a whole token
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs`),
  so the prefix in a heading is unchecked. Live rules resolve from `prefix` and carry the `-v2`
  suffix. ADC's headings spell that deployed name out in full, `adc-prod-alert-failed-requests-v2`
  (`MMCA.ADC/infra/OPERATIONS.md`), which matches only because `prefix` is `adc-${environmentName}`
  (`MMCA.ADC/infra/main.bicep`) and the deployed environment is `prod`: the same runbook read
  against any other environment names rules that do not exist. On Store the prefix does not match at
  all: `prefix` is `mmca-${environmentName}` (`MMCA.Store/infra/main.bicep`), so the deployed rule
  is `mmca-<env>-alert-failed-requests-v2` against a heading that reads `store-alert-failed-requests`
  (`MMCA.Store/infra/OPERATIONS.md`). A heading is therefore a searchable handle, not a guaranteed
  copy of what an operator sees in the portal, and on Store it is not even a prefix match on the
  resource name.
- **One action group, one receiver, no routing.** Severity 1 and severity 3 land in the same inbox,
  alongside budget notifications. Severity is metadata for triage order, not a delivery decision.
- **Adoption is opt-in per consumer.** A consumer that provisions alerts without embedding the two
  resources and subclassing the base gets no gate at all, the same audit-the-inventory caveat that
  applies to the rest of the fitness tier (ADR-015).

## Revision (2026-09-07)
The alert-to-runbook model is unchanged. Store's rule set grew by three, in one block from the
2026-09-07 security review (`MMCA.Store/infra/main.bicep`).

1. **A security signal now has a rule of its own** (SEC-Store-54). The failed-request and failed-dependency
   SLO rules exclude 401 and 499 on purpose (`MMCA.Store/infra/main.bicep`), because an expired token and a
   client disconnect are not service failures. The side effect was that a credential-stuffing run produced
   nothing an alert could see. A dedicated rule watches sustained 401s on the `/Auth` route (threshold 50),
   with the trade-off written beside it: a lockout storm under ADR-029 also surfaces as a 401, so the rule's
   runbook has to distinguish an attack from real users being locked out.
2. **An authorization-probing burst has its own severity 3 rule** (severity, query `AppRequests | where ResultCode == "403"`, threshold 20 per 15 min),
   which keeps a 403 burst distinct from the authentication signal above.
3. **The workspace ingestion cap is alerted on** (SEC-Store-55). At the cap, ingestion of every table
   stops until the next UTC midnight and every other rule in this deployment evaluates empty data, so
   the cap event is a detection outage that has to page before the rules go quiet:, query, matching `ApproachingQuota` as well as `OverQuota`.

All three are declared after the `sloAlertSpecs`..`sloAlerts` window closes, which the template states
where they are declared, so the alert-to-runbook build gate neither requires nor forbids
runbook sections for them. Their triage lives under `####` headings on the honour system instead
(`MMCA.Store/infra/OPERATIONS.md`).

## Revision (2026-10-01)
No decision or rationale changed. The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
No decision or rationale changed.

- The framework base ships a fourth fact, `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired`,
  gated by the virtual `RequireWorkbook` (default false). Neither consumer overrides it; MMCA.Common's
  `SampleDeploymentObservabilityTests` (which runs the gate over `samples/deployment`) is the one
  subclass that does, so the facts list, the adoption boundary and the "pairing and severity"
  trade-off are rewritten around it.
- The latency query is stated in full: besides `/hubs/` it drops `ResultCode` 101 and URL-less
  requests and needs at least 5 requests per window.
- The 2026-09-07 revision's Store rules now sit at `MMCA.Store/infra/main.bicep` (auth spike, query) (forbidden burst) (ingestion quota), with triage at
  `MMCA.Store/infra/OPERATIONS.md`. The auth-spike query now matches
  `ResultCode` 401 or 429 on `/Auth`, not 401 alone as that revision records.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The gate, its four facts, the spec counts (five on ADC, four on Store),
the floors and the adoption boundary are unchanged. What moved is the ungated space on ADC.

1. **ADC's ungated array has a fourth entry.** `scheduledQueryAlertSpecs` now declares
   `signalr-backplane-errors` (`MMCA.ADC/infra/main.bicep`), severity 2 like the rest of the array, watching warning-or-above lines from the Notification service's SignalR Redis backplane
   logger. ADC's ungated count is six and the fleet's is twelve, so the coverage-boundary paragraph and
   the ungated trade-off are rewritten around twelve.
2. **Triage covers eleven of the twelve.** `MMCA.ADC/infra/OPERATIONS.md` has no `####` section for
   `signalr-backplane-errors`, and its preamble and Governance caveat still
   count five ungated alerts that all carry triage. The ADR records that as the honour-system cost
   being paid; the runbook fix belongs to an ADC PR.
3. Store's runbook gained a manual cost-drift reset entry (`MMCA.Store/infra/OPERATIONS.md`) above its
   Governance section.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
No decision changed. The gated core is unchanged on both consumers (six specs and a floor of 6 on ADC, `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`; five and 5 on Store, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs`).
What moved is the ungated space and one framework default:

1. **ADC ports Stores two security-signal rules.** `auth-failure-spike` (more than 50 401s or 429s on
   `/Auth` per 15 minutes, severity 2, `MMCA.ADC/infra/main.bicep`) and `forbidden-burst` (more
   than 20 403s per 15 minutes, severity 3) are standalone resources, because the
   `scheduledQueryAlertSpecs` loop pins severity 2. ADCs `log-ingestion-cap-reached` query
   now also matches `ApproachingQuota`, as Stores does (`MMCA.Store/infra/main.bicep`).
2. **The ungated space is sixteen alerts, all with triage.** `broker-error-queue` now exists on both
   consumers (ADC array entry `MMCA.ADC/infra/main.bicep`, Store `MMCA.Store/infra/main.bicep`),
   so ADC carries nine ungated alerts and Store seven, superseding the twelve (six per consumer) of
   2026-10-07. ADCs runbook gained the `signalr-backplane-errors` section
   (`MMCA.ADC/infra/OPERATIONS.md`) plus the two new security sections, and its
   preamble and Governance caveat both count nine with triage for all nine.
   Stores seven sections are unchanged in content (`MMCA.Store/infra/OPERATIONS.md`). The
   coverage-boundary paragraph and the ungated trade-off are rewritten around these counts.
3. **`RequireWorkbook` defaults to true** (`ObservabilityConventionTestsBase.cs`, MMCA.Common
   v1.243.0), so `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired` runs for both consumers
   rather than being a no-op; both templates declare a workbook (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). MMCA.Commons sample subclass still states it explicitly
   (`SampleDeploymentObservabilityTests.cs`).

The deliberate asymmetry is unchanged: Store still does not port `sql-dependency-failures`
(`MMCA.Store/infra/main.bicep`).

## Revision (2026-10-21)
Re-verified against current source. The gate, its four facts, the spec counts (six on ADC, five on Store), the
floors, the ungated space and the adoption boundary are unchanged. What moved is the description of how a
runbook heading is matched and one stale statement about the workbook fact.

1. **The pairing gate matches a whole token, not a substring.** Both pairing facts read headings
   through `HeadingNamesAlert`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs`),
   whose pattern accepts `-alert-<key>` only when followed by an optional `-v<digits>` and
   then the end of the heading, whitespace, `(` or a backtick, so a `-p99` or `-extra` continuation
   neither satisfies nor shadows the key
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/ObservabilityConventionTestsBaseTests.cs`).
   The `OPERATIONS.md` bullet and the severity-fact description now say so. The trade-off that the
   heading prefix is unchecked still holds.
2. **The workbook fact runs for both consumers.** `RequireWorkbook` defaults to true
   (`ObservabilityConventionTestsBase.cs`) and neither consumer subclass overrides it
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`, `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs`
   override only `MinimumAlertSpecs`), so the workbook bullet's "opt-in ... neither consumer turns it
   on" sentence and the "opt-in" in the pairing-and-severity trade-off heading are corrected; the
   facts list already said so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The gate, its four facts, the spec counts (six on ADC, five on Store), the
floors (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`,
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs`),
Store's seven ungated alerts and the adoption boundary are unchanged. What moved is ADC's ungated space, the
asymmetry statement, and the runbook-count statement.

1. **ADC's ungated space is twelve alerts, so the fleet's is nineteen.** ADC's
   `scheduledQueryAlertSpecs` array (`MMCA.ADC/infra/main.bicep`) has eight entries, adding
   `outbox-backlog-age`, `outbox-broker-circuit-open` and `live-broadcast-dropped` to the five recorded on 2026-10-19, all still pinned to severity 2 by the loop. With `log-ingestion-cap-reached`, `auth-failure-spike`,
   `forbidden-burst` and the gateway metric alert that is twelve on ADC against
   seven on Store, nineteen in total, superseding the sixteen (nine and seven) of 2026-10-19. No other
   `infra/*.bicep` file in either repo declares an alert. The coverage-boundary paragraph and the
   ungated trade-off are rewritten around these counts.
2. **ADC's runbook carries triage for all twelve, but its own count is stale.** Its `####` sections now number
   twelve (`MMCA.ADC/infra/OPERATIONS.md`), while the preamble still says nine signals, lists five array
   entries and says all nine carry triage, and the Governance caveat repeats nine. The statement that ADC's
   runbook count matches its template is withdrawn and recorded as a second, prose, honour-system miss.
3. **The ungated asymmetry is no longer one deliberate gap.** Store still does not port
   `sql-dependency-failures` (`MMCA.Store/infra/main.bicep`), and ADC's three new alerts have
   no Store counterpart; for outbox row age Store records why it does not alert
   (`MMCA.Store/infra/main.bicep`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The gate, its four facts, the spec counts (six on ADC, five on Store), the
floors, the nineteen ungated alerts (ADC twelve, Store seven), their triage and the adoption boundary are
unchanged. What moved is ADC's runbook count prose.

1. **ADC's runbook count matches its template again.** The preamble now says twelve signals, lists
   all eight `scheduledQueryAlertSpecs` entries plus the log-ingestion cap, the auth-failure spike,
   the 403 burst and the gateway metric alert, and says all twelve carry triage
   (`MMCA.ADC/infra/OPERATIONS.md`); the Governance caveat says the same. The 2026-10-26 statement that both still count nine, and the second, prose,
   honour-system miss it recorded, are withdrawn; the coverage-boundary paragraph and the ungated
   trade-off are rewritten around the corrected count. The cost of the honour system stands as
   recorded: nothing checks either count sentence, because the gate matches headings, not prose.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The gate, its four facts, the spec counts (six on ADC, five on Store), the
floors (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`,
`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/ObservabilityConventionTests.cs`), the
embedded-resource pairs and the adoption boundary are unchanged. What moved is the ungated space on both
consumers, two cross-consumer symmetry statements, and the outbox reading.

1. **The ungated space is twenty-five declared alerts, all with triage.** ADC's
   `scheduledQueryAlertSpecs` has ten entries, adding `native-push-failed`
   (`MMCA.ADC/infra/main.bicep`) and `internal-command-backlog-age`, and ADC declares a
   fourth standalone rule, `key-ring-access` (severity 2), so ADC carries fifteen.
   Store declares three security-signal rules, `sql-auth-failures`, `signin-failures` and
   `stripe-webhook-signature` (`MMCA.Store/infra/main.bicep`), each behind
   `enableSecuritySignalAlerts` (default false), set by the deploy workflow only from the
   `ENABLE_SECURITY_SIGNAL_ALERTS` repository variable
   (`MMCA.Store/.github/workflows/deploy.yml`), so Store declares ten. This
   supersedes the nineteen (ADC twelve, Store seven) of 2026-10-26. ADC's runbook carries all fifteen
   `####` sections and its preamble and Governance caveat count fifteen
   (`MMCA.ADC/infra/OPERATIONS.md`); Store's carries ten, the three new ones
   under a `### Security signal alert runbooks` subheading (`MMCA.Store/infra/OPERATIONS.md`)
   that the gate ignores because it keeps only headings carrying the `-alert-` infix
   (`ObservabilityConventionTestsBase.cs`). The coverage-boundary paragraph, the triage
   paragraph, the ungated trade-off and the inventory trade-off are rewritten around these counts.
2. **The shared security-signal rules no longer measure the same quantity.** ADC's
   `auth-failure-spike` pages above 25 on a summed value (the `mmca.auth.signin` counter plus
   `ItemCount`-weighted, halved `/Auth` 401 and 429 requests, `MMCA.ADC/infra/main.bicep`, threshold), where Store's pages above 50 on a raw row count
   (`MMCA.Store/infra/main.bicep`); `forbidden-burst` is 20 on both, weighted by `ItemCount`
   on ADC (`MMCA.ADC/infra/main.bicep`) and a row count on Store
   (`MMCA.Store/infra/main.bicep`), so only `auth-failure-spike` differs in threshold. The
   "same thresholds" sentence is replaced. Store's `signin-failures` (`MMCA.Store/infra/main.bicep`, threshold 25) is not without an ADC counterpart: ADC's `auth-failure-spike` sums the
   same counter and outcomes at the same threshold (`MMCA.ADC/infra/main.bicep`).
   `key-ring-access` also exempts the shared `appsIdentity`, to which every app's identity resolves
   while `usePerAppIdentities` keeps its default of false (`MMCA.ADC/infra/main.bicep`; `MMCA.ADC/.github/workflows/deploy.yml`), so by default it does not fire on an
   access by any ADC app.
3. **ADC's `dependency-failures` query also skips deploy windows** (`MMCA.ADC/infra/main.bicep`, reasoning); Store's does not (`MMCA.Store/infra/main.bicep`). The KQL bullet now
   records that asymmetry instead of describing the deploy skip as latency-only.
4. **The outbox reading is corrected.** The paragraph said Common's processor supports Store's
   reading because every failed publish, an open broker circuit included, spends a retry. Current
   source does the opposite for the circuit-open case: a `BrokenCircuitException` does not increment
   `RetryCount`, cannot dead-letter the row, and re-leases it for the break duration
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`; `MMCA.Common/CHANGELOG.md`), which supports ADC's backlog-age premise
   (`MMCA.ADC/infra/main.bicep`). A failed half-open probe still spends a retry
   (`OutboxProcessor.cs`) once per 15 second break
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/BrokerResilienceDefaults.cs`), so a
   sustained outage can still dead-letter a repeatedly probed row. Store's comment that a refused row dead-letters within about
   150 seconds (`MMCA.Store/infra/main.bicep`) holds only for real publish failures.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The gate, its four facts, the spec counts and values (six on ADC, five on
Store, thresholds 10, 50, 3000, 10 and 0 at severities 2, 3, 3, 2 and 2, the AI ceiling at severity 3), the
consumer floors, the thirty-two ungated alerts and their triage, and the adoption boundary are unchanged. What
moved is one metric-alert statement, the workbook coverage, the Common sample floor, the inventory trade-off,
and the Store outbox reading.

1. **Each template declares two metric alerts, not one.** Besides the severity 1
   gateway-availability alert (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), each declares `brokerDeadLetterAlert` as a
   `Microsoft.Insights/metricAlerts` resource (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), which the coverage paragraph already counted. The bullet that
   called the gateway alert the only metric alert left is corrected.
2. **Both workbooks chart the `request-rejections` signal.** Their first panel queries `ResultCode`
   and plots 404/429 rejections in the alert's form beside failures in the `failed-requests` form
   (`MMCA.ADC/infra/workbooks/adc-slo-workbook.json`, `MMCA.Store/infra/workbooks/store-slo-workbook.json`), so the workbook bullet renders four
   SLO signals, not three. Neither workbook has a `resilience-circuit-open` panel and ADC's has none
   for the AI ceiling, as before.
3. **The Common deployment sample's floor is 5.** `SampleDeploymentObservabilityTests`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`)
   overrides `MinimumAlertSpecs` to 5, matching the five specs in
   `MMCA.Common/samples/deployment/main.bicep`, and `RequireWorkbook` to true.
4. **The inventory trade-off counts every gated rule.** It named three Store security-signal rules;
   Store gates six (`MMCA.Store/infra/main.bicep`) and
   ADC three behind the same parameter (`MMCA.ADC/infra/main.bicep`), matching the coverage
   paragraph.
5. **Store's outbox comment describes the open-circuit case.** It states that an open broker circuit spends no
   retry and only the failed half-open probe counts, so most rows age instead of dead-lettering
   (`MMCA.Store/infra/main.bicep`); the outbox paragraph's "no longer describes that case" is replaced. Store
   still has no backlog-age alert. The Common behavior is unchanged: no retry spent on
   `BrokenCircuitException` (`OutboxProcessor.cs`), the break-duration re-lease, `MaxRetries` 5
   (`OutboxSettings.cs`), and the changelog entry under 1.282.0 (`MMCA.Common/CHANGELOG.md`).
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The gate, its four facts, the consumer spec counts and values (six on ADC,
five on Store), the consumer floors, the thirty-two ungated alerts and their triage, the outbox open-circuit
behavior and the adoption boundary are unchanged. What moved is the Common deployment sample and the home of
the outbox retry logic.

1. **The Common deployment sample declares six specs and its floor is 6.**
   `SampleDeploymentObservabilityTests` overrides `MinimumAlertSpecs` to 6
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`, the comment naming the six), matching the sample's keys at
   `MMCA.Common/samples/deployment/main.bicep`
   (`broker-faults`), with `sloAlertSpecs` and `resource sloAlerts`. A dedicated
   fact, `SampleDeployment_AlertsOnDeadLetteredIntegrationEvents`, requires the `broker-faults` spec,
   the `broker.fault.count` counter and a parameterized threshold inside the parse window. `RequireWorkbook` stays true. This replaces the adoption-boundary statement
   of five specs and a floor of 5.
2. **The outbox open-circuit handling lives in the `OutboxProcessor.Retry.cs` partial.** The behavior
   is unchanged: `circuitOpen` is `ex is BrokenCircuitException`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`),
   `RetryCount` increments only when the circuit is not open, the row is re-leased for the
   break duration or a count-keyed backoff, the open-circuit path returns without
   dead-lettering, and the comment records that the failed half-open probe still counts. The 1.282.0 changelog entry is at `MMCA.Common/CHANGELOG.md`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The gate, its four facts, the consumer spec counts and values (six on ADC,
five on Store), the consumer floors, the Common sample's six specs and floor of 6, Store's fourteen ungated
alerts, the outbox open-circuit behavior and the adoption boundary are unchanged. What moved is ADC's ungated
space and the accuracy of its runbook count.

1. **ADC's ungated space is nineteen alerts, so the fleet's is thirty-three.**
   `scheduledQueryAlertSpecs` (`MMCA.ADC/infra/main.bicep`) has ten entries, adding
   `mcp-tool-refusals`: more than 10 warning-or-above rows in 15 minutes under the
   `MMCA.Common.Mcp.ToolCalls` logger category (`MMCA.Common/Source/Presentation/MMCA.Common.Mcp/McpToolAudit.cs`), severity 2 from the loop. Store has no counterpart. This supersedes the thirty-two (ADC eighteen, Store fourteen)
   of 2026-12-05; nine of the thirty-three stay behind `enableSecuritySignalAlerts`. The rule's
   triage is at `MMCA.ADC/infra/OPERATIONS.md`, so every ungated alert still has a section.
2. **ADC's runbook count is stale again.** The preamble (`MMCA.ADC/infra/OPERATIONS.md`) and
   the Governance caveat still say eighteen, and the preamble lists nine array entries,
   while the template declares nineteen and the section holds nineteen `####` headings. The statement
   that the count matches the template is withdrawn; nothing fails, because the gate matches
   headings, not prose. The runbook fix belongs to an ADC PR.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-25)
Re-verified against the ADC and Store releases on MMCA.Common v1.356.0. No decision changed. What changed is the
size of the ungated space.

1. **Both consumers alert on a refused origin.** ADC adds `origin-refused` to `scheduledQueryAlertSpecs`
   (`MMCA.ADC/infra/main.bicep`) and Store declares `originRefusedAlert` (`MMCA.Store/infra/main.bicep`), severity
   2 on both, on the first Error line that holds `and origin signing is enforced`. The rule is needed because the
   signer's line no longer says "dead-lettered"
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), so the
   `outbox-dead-letter` rule does not see it
   ([ADR-087](087-broker-poison-message-handling.md), Revision (2026-12-25)). The ungated space is thirty-five
   (ADC twenty, Store fifteen), superseding the thirty-three of 2026-12-18.
2. **ADC's runbook count matches again.** Its preamble and Governance caveat say twenty
   (`MMCA.ADC/infra/OPERATIONS.md`), so item 2 of the 2026-12-18 Revision no longer holds.

## Revision (2027-01-01)
Re-verified against current source. The framework gate, its four facts, the consumer spec counts (six on ADC,
five on Store), the floors and ADC's twenty ungated alerts are unchanged. What changed is Store's ungated space
and the record of what checks the ungated alerts.

1. **Store alerts on a payment that needs a person.** `paymentReviewAlert` (`MMCA.Store/infra/main.bicep`,
   severity 2, threshold 0) fires on the phrase `PaymentReview.Phrase` holds, and its triage is
   `store-alert-payment-review` in `MMCA.Store/infra/OPERATIONS.md`. ADC has no counterpart. The ungated space is
   thirty-six (ADC twenty, Store sixteen), superseding the thirty-five of 2026-12-25; nine stay behind
   `enableSecuritySignalAlerts`.
2. **The ungated alerts are not without a build check.** Repo-local architecture tests pair them with their
   `####` headings: `AlertRunbookTests` and `OriginRefusedAlertTests.EveryLogAlert_HasARunbookSection` cover all
   twenty on ADC in both directions, and `OriginRefusedAlertTests.EveryOperationalLogAlert_HasARunbookSection`
   covers Store's fourteen log alerts from alert to heading. The statement that an ungated alert can change with
   no build consequence is withdrawn. It still holds for Store's two metric alerts, and Store has no orphan check.
3. **Two runbook statements lag.** Store's preamble (`MMCA.Store/infra/OPERATIONS.md`) still counts nine
   unconditional signals where ten exist, and both Governance sections still place these alerts on the honour
   system. The fixes belong to ADC and Store PRs.
4. **Two citations are corrected.** MMCA.Helpdesk tracks Bicep as a template recipe for generated apps, with no
   scheduled query rule or metric alert in it, so the gate stays inapplicable there; and the quoted premise of
   ADC's `outbox-backlog-age` rule is in the comment above `scheduledQueryAlertSpecs`, not in the rule
   description.

## Related
ADR-041 (the telemetry this alerts on top of: it defines emission, instrumentation and cost knobs and
stops before thresholds, severities and runbooks), ADR-009 (recovery objectives and the drilled
`DISASTER-RECOVERY.md` these runbooks defer restore procedure to; that record is detection's recovery
sibling), ADR-015 (fitness functions: the pairing gate is one, wired through the same shared-package
plus per-repo-subclass extension point), ADR-058 (the other package-shipped test tier, which boots a
real host to assert runtime contracts, where this one parses the consumer's IaC and runbook text).
