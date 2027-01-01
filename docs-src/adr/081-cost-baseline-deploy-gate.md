# ADR-081: The Cost Baseline as a Hard Deploy Gate

## Status
Accepted (2026-08-14). Revised 2026-08-31 (the read-only claim is qualified: one `az config set` on
the runner's own CLI precedes the queries; citations re-anchored). Revised 2026-09-01: ADC's
Notification app now declares `maxReplicas: 2` like its five peers, so the declared baseline is
uniform across all eleven Container Apps in the two repos, and ADC's deploy condition now tolerates
two skippable test gates rather than one; the gate mechanism and the `2` ceiling are unchanged.
Revised 2026-09-03: the premise recorded for Store's wider SQL tier window is corrected. The legacy
`MMCAStore` archive it was written around was exported to a bacpac and dropped on 2026-09-02, so the
window is no longer about keeping an S0 rollback readable; it is kept so a deliberate bump to S0 does
not read as drift. Store also gained a `backend-test-gate`, so the pair of skippable test gates is
now symmetric across the two repos. Citations re-anchored throughout (both `cost-guard.yml` files,
both Bicep templates, both `deploy.yml` files); the gate mechanism and the `2` ceiling are unchanged.
Revised 2026-09-11: the skippable-need lists are no longer symmetric. ADC's deploy condition tolerates
three conditional gates (`e2e-gate`, `backend-test-gate` and `ai-eval-gate`) while Store tolerates two,
and both repos now carry a fourth freshness gate (`cross-browser-freshness`) beside `cost-guard` in
`deploy.needs`. Citations re-anchored throughout (both Bicep templates, both `deploy.yml` files); the
gate mechanism, the `2` ceiling and the per-repo SQL tier sets are unchanged.
Revised 2026-09-19: two content corrections. ADR-064 is now described as deciding **four**
proof-of-recency gates rather than three, matching its own 2026-09-11 revision, and the claim that the
two `cost-guard.yml` files differ *only* in prefix, tier set, heading and drift wording is dropped,
because Store's header carries three passages ADC's does not. The gate mechanism, the `2` ceiling and
the per-repo SQL tier sets are unchanged.
Revised 2026-10-01 (Store's SQL check now reads the service objective and accepts only Basic or
Standard S0, closing the S0-to-S3 gap; see Revision below).
Revised 2026-10-06: ADC's dated conference-mode window is recorded as a sanctioned per-repo
difference in the gate, and Common's workflow list now includes `load-tests.yml`.
Revised 2026-10-07: Common's workflow list is three files with no Claude workflows, ADC's Notification
app is recorded as staying off the conference-mode replica ceiling, and `backend-test-gate` is
recorded as gone from both deploy conditions; anchors refreshed after the v1.233.0 release.
Revised 2026-10-19: ADC's cron runs daily while Store's stays weekly (a sanctioned per-repo cadence), the circular-remediation trade-off is retired because neither drift message suggests re-running the deploy, `deploy_gate` is recorded as a `workflow_call` input, and the ADC and deploy-path anchors are re-pointed.
Revised 2026-10-21: anchors refreshed after both Bicep templates, both CONTRIBUTING files, ADC's
`cost-guard.yml` and ADR-064 moved; no statement changed.
Revised 2026-10-26: the "no drift message offers a re-run" sentence is scoped to the surge-drift
messages, since ADC's expired-window message does say to run the deploy (which the gate lets
through), and anchors are refreshed after both Bicep templates and both `deploy.yml` files moved.
Revised 2026-10-28: the per-service `service` cost-attribution tag, enforced by the shared
`CostTagConventionTestsBase` fitness test in ADC and Store, is recorded as the gate's attribution
companion, and anchors are refreshed after both Bicep templates, both CONTRIBUTING files and ADR-064
moved.
Revised 2026-11-23: both `cost-guard` callers pass an explicit three-secret map instead of
`secrets: inherit` and run on a code push or a dispatch, never on a PR or a docs-only push, the
no-break-glass bullet names ADC's `runtime` dispatch input, the 2026-09-11 "fourth freshness gate"
wording is superseded (`cross-browser-freshness` is a step of the single `freshness` job in
`deploy.needs`), and anchors are refreshed after both `cost-guard.yml` files, both `deploy.yml` files,
both Bicep templates, ADC's CONTRIBUTING, ADR-064 and `CostTagConventionTestsBase` moved.
Revised 2026-12-06: `CostTagConventionTestsBase`'s database fact is recorded as also requiring a
`service:` tag line in every non-`existing` database resource body, ADC's conference-mode S2 lift is
scoped to the named hot-path databases, and anchors are refreshed after both `deploy.yml` files, both
Bicep templates, ADC's CONTRIBUTING, ADR-064 and `CostTagConventionTestsBase` moved.
Revised 2026-12-08: anchors refreshed after ADC's `deploy.yml`, ADC's Bicep template and ADC's
CONTRIBUTING moved; no statement changed.
Revised 2026-12-18: ADC's conference-mode S2 lift is recorded as covering all four per-service
databases rather than only the attendee hot-path ones, and anchors are refreshed after both Bicep
templates, both CONTRIBUTING files and ADR-064 moved.
Revised 2027-01-01: the gate's limits are stated as source has them: a failed `az ... list` call passes
unread while a failed login or `az ... show` fails the job, an empty SQL reading scores drift while an
empty replica count passes, and ADC's `CONFERENCE_MODE_UNTIL` variable lets drift through the gate with no
pull request.

## Context
Both deployed apps run a deliberately small production footprint: every Container App is declared with
`maxReplicas: 2` (ADC's five scaled apps read `conferenceScaledMaxReplicas`, which `conferenceMode` raises
to 4, `MMCA.ADC/infra/main.bicep`, while Notification keeps a literal `maxReplicas: 2`; the
same mode lifts all four per-service databases, named in `conferenceScaledDatabaseNames`, to S2; see Revision (2026-10-06) and Revision (2026-12-18)) and every SQL
database with the `Basic` tier
(`MMCA.Store/infra/main.bicep`; `MMCA.ADC/infra/main.bicep`). That
footprint is the cost baseline, and it is what the monthly bill is planned against.

The footprint is also expected to move temporarily. A conference day, a load test, a slow query under
real traffic: an operator scales the replica ceiling or the SQL tier up by hand and is supposed to
scale it back down afterwards. The failure mode is not the surge, it is the **un-reverted** surge, and
it is silent: nothing breaks, no alert fires on a healthy oversized system, and the app keeps serving
traffic perfectly while costing several times its baseline.

The existing control against that was the monthly Azure budget declared in both Bicep templates
(`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`), which notifies at 80% of
actual spend and 100% of forecast spend (`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`). The Store template names the exact case it is meant to catch
in its own comment, "a scale-up (manual SQL-tier / replica) silently running for weeks"
(`MMCA.Store/infra/main.bicep`). A spend threshold is a lagging indicator: by the time it
trips, weeks of the overspend have already happened, and the notification says a number, not which
resource is wrong. What was missing was a check on the **configuration** itself, and a moment at which
someone would have to look at it.

This is the FinOps sibling of the deploy gates the framework already records: ADR-038 (supply-chain
provenance), ADR-060 (the performance-regression gate against a committed baseline) and ADR-062 (SLO
alerting as code). ADR-064 decides the four proof-of-recency gates and mentions this gate only in
passing: as "a FinOps cost check" among the jobs that "have the change itself as their subject"
(`Website/docs-src/adr/064-deploy-recency-gates.md`), and as `cost-guard` in its list of
`deploy.needs` jobs (four-gate decision), but it does not decide it. This record
does.

## Decision
The cost baseline is asserted by a **read-only reusable workflow** that both runs on a schedule and sits in
`deploy.needs`, so an un-reverted scale-up that the check reads blocks the next production deploy. On ADC
that holds only while no conference window is set: with `CONFERENCE_MODE_UNTIL` holding a current, future
or past date, the deploy-path run passes on drift (see the output bullet below).

- **One workflow, two triggers plus a call.** `cost-guard.yml` carries a 07:00 UTC cron,
  `workflow_dispatch`, and `workflow_call`
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
  The cadence is a sanctioned per-repo difference: ADC runs daily (`MMCA.ADC/.github/workflows/cost-guard.yml`),
  so an expired conference window or an out-of-band scale-up is reported within a day, and Store runs
  on Mondays (`MMCA.Store/.github/workflows/cost-guard.yml`), because it has no dated window to expire.
  The single `surge-drift` job runs on `ubuntu-latest` with a 10-minute timeout under
  `environment: production`, which is what makes the OIDC token subject match the federated credential
  the deploy itself uses (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). Permissions are `id-token: write` and
  `contents: read` only (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).

- **Two dimensions are checked, both by name prefix inside one resource group.** For every Container
  App whose name starts with `mmca-` (Store) or `adc-` (ADC), the job reads
  `properties.template.scale.maxReplicas` and flags a value greater than `BASELINE_MAX_REPLICAS`,
  which is `"2"` in both repos (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). For every SQL server under the same prefix it
  enumerates the databases except `master` and reads `sku.tier` (ADC) or both `sku.tier` and the
  service objective `sku.name` (Store)
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). The resource group comes from the
  `AZURE_RESOURCE_GROUP` repo variable (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).

- **The accepted SQL tier differs per repo, deliberately.** ADC accepts `Basic` and nothing else
  (`MMCA.ADC/.github/workflows/cost-guard.yml`). Store accepts `Basic` (any objective) **or** `Standard` at
  objective `S0` only, through the `sql_sku_ok` function (`MMCA.Store/.github/workflows/cost-guard.yml`), so a
  scaled-up Standard (S1 to S12) reports drift even though its tier reads `Standard`. Every Store database is
  Basic today: the live per-service databases are declared Basic (`MMCA.Store/infra/main.bicep`) and the
  legacy `MMCAStore` archive that used to sit beside them at S0 is gone, exported on 2026-09-02 to the bacpac
  blob `sql-archive/MMCAStore-20260902.bacpac` and then dropped (`MMCA.Store/infra/main.bicep`, blob). The
  wider window is kept anyway, and the workflow header states why: so that a **deliberate** bump to S0 (the
  tier a Store database would be raised to under real load, or the tier a bacpac restore would land on) does
  not fail the gate as if it were an un-reverted surge, while anything above Standard S0 still does
  (`MMCA.Store/.github/workflows/cost-guard.yml`). ADC has no comparable headroom case: its archive was
  dropped the same day (`MMCA.ADC/infra/main.bicep`) and its baseline stayed at `Basic` alone. The asymmetry
  is deliberate in both directions.

- **It never mutates production.** Every Azure call is an `az ... list` or `az ... show`; the one
  write in the step is `az config set extension.use_dynamic_install=yes_without_prompt`, which
  configures the runner's own CLI and touches nothing in the subscription
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
  The job's stated contract is that on drift it fails the run and prints what to reset
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
  There is no auto-revert.

- **The output is a step-summary table, and drift is a non-zero exit.** The job writes a Container Apps
  table and a SQL table with a per-row `ok` or `DRIFT` status into `$GITHUB_STEP_SUMMARY`, then either
  prints the reset instruction and exits 1, or prints the all-clear
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). ADC has two
  exceptions, both set by `CONFERENCE_MODE_UNTIL`: drift exits 0 while the window is on, and exits 0 on
  the deploy path (`deploy_gate: true`) once the window has expired
  (`MMCA.ADC/.github/workflows/cost-guard.yml`). The whole step runs under `set -euo pipefail`
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).

- **`deploy` waits on it by name.** `cost-guard` is listed in `deploy.needs`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), and
  because the deploy condition runs under `always()` with explicit per-need results, the condition
  requires `needs.cost-guard.result == 'success'` literally
  (`MMCA.Store/.github/workflows/deploy.yml`, the literal; `MMCA.ADC/.github/workflows/deploy.yml`, the literal). The only needs allowed to be `skipped` there are
  the diff-scoped gates, and the two lists are not symmetric. Store tolerates one, `e2e-gate`, which
  runs when the diff touches the UI (`MMCA.Store/.github/workflows/deploy.yml`). ADC tolerates
  `e2e-gate` plus `ai-eval-gate`, which runs when the diff touches the scoring code
  (`MMCA.ADC/.github/workflows/deploy.yml`). Either way a cost-guard that fails, errors or
  is skipped on a code push leaves `deploy` unrun; on a docs-only push `cost-guard` and `deploy` both
  skip (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

- **Gate on deploys only, never on pull requests.** The calling job carries
  `if: github.event_name != 'pull_request' && needs.changes.outputs.code == 'true'`
  (`MMCA.Store/.github/workflows/deploy.yml`, `if`; `MMCA.ADC/.github/workflows/deploy.yml`, `if`), because there is no production
  OIDC on a PR and the deploy is PR-skipped anyway. Neither caller uses `secrets: inherit`: each
  passes an explicit map of exactly `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
  so the caller passes none of the deploy's other secrets (environment-scoped secrets still reach the
  called job through its `environment: production`, `MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`), and both `cost-guard.yml` files
  declare those three as optional `workflow_call` secrets (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). ADC's calling job also grants its own `id-token: write` and
  `contents: read` (`MMCA.ADC/.github/workflows/deploy.yml`), because ADC's workflow-level
  permissions deliberately omit `id-token`; Store's calling job does the same
  (`MMCA.Store/.github/workflows/deploy.yml`), because its workflow-level permissions omit
  `id-token` too. Both repos' CONTRIBUTING files list `cost-guard` among the push-only
  jobs that must **not** be added to branch protection (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`).

- **Raising the baseline is a reviewed repo change, not a click.** The ceiling lives in the workflow's
  `env` (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`) and the tier allow-list lives in the comparison
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
  A legitimately larger footprint means editing those **and** the Bicep that declares the footprint,
  in a pull request, together: otherwise the next `main.bicep` run pushes the resource back down to
  the declared value. Neither surge-drift message offers a re-run of the deploy as the reset, because
  with the gate in `deploy.needs` that re-run would fail again: Store's says to reset to baseline by
  hand in Azure (`MMCA.Store/.github/workflows/cost-guard.yml`), and ADC's out-of-band message
  points at the runbook's recovery move, which reverts through an expired conference window
  (`MMCA.ADC/.github/workflows/cost-guard.yml`). The one message that does say to run the deploy
  is ADC's expired-window message (`MMCA.ADC/.github/workflows/cost-guard.yml`), and there the
  re-run succeeds, because on the deploy path an expired window passes the gate and that
  deploy reverts `conferenceMode`.

- **Spend is attributable per service, by a tag the build enforces.** The gate caps the footprint; a companion
  fitness test keeps the bill splittable. `CostTagConventionTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/CostTagConventionTestsBase.cs`)
  reads the consumer's embedded `infra/main.bicep` and fails when any `Microsoft.App/containerApps` resource
  has no `service:` key in the `tags:` line within the first lines of its body. Its database fact makes two
  checks: every non-`existing` `Microsoft.Sql/servers/databases` resource must carry a `tags:` line with a
  `service:` key inside its own body, so a database declared outside the per-service loop cannot ship
  untagged, and the file must still contain the loop's tag line that unions into `commonTags` a `service`
  value derived from the database name prefix. The check is textual: it does not itself require the union with
  `commonTags` on an app or on a database outside the loop, and each repo declares its per-service databases
  in one loop resource (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). Today every app tag in
  both templates is that union (anchors below). A minimum container-app count keeps it non-vacuous, and the
  database fact asserts at least one database declaration before it checks any. ADC derives it with six apps
  and the `ADC_` prefix
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/CostTagConventionTests.cs`; tags at
  `MMCA.ADC/infra/main.bicep`), and Store with five apps and the `Store_` prefix
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/CostTagConventionTests.cs`; tags at
  `MMCA.Store/infra/main.bicep`). MMCA.Helpdesk has no derivation, consistent with it having no Azure deploy.

**Adoption is the two deployed apps, in near-identical form apart from ADC's conference window (Revision (2026-10-06)).** The files differ in the resource name
prefix, the accepted SQL tier set, the header rationale, the summary heading and the wording of the
drift message (ADC's names the conference-day surge, Store's does not). The step body diverges too:
Store's carries an ADR-081 comment block (`MMCA.Store/.github/workflows/cost-guard.yml`), the
`sql_sku_ok` tier-plus-objective check, a `tier / objective` SQL column, and an S0-specific baseline line and drift message. The header is where
the two also diverge: Store's carries three passages ADC's has no counterpart for, the SQL-baseline rationale
(`MMCA.Store/.github/workflows/cost-guard.yml`), a note that the check reads `maxReplicas` only
and is therefore blind by design to the 2026-09-02 container right-size, and a
`(Mirrors MMCA.ADC.)` marker on the `workflow_call` trigger. MMCA.Helpdesk and MMCA.Common
carry no `cost-guard.yml` and no deploy workflow at all: Helpdesk's `.github/workflows/` holds `ci.yml`,
`release-templates.yml` and the two Claude workflows, and Common's holds only `ci.yml`, `release.yml`
and `load-tests.yml`, so neither has a rollout for this gate to block.

## Rationale
- **Configuration drift is the leading indicator; spend is the lagging one.** The budget notification
  fires at 80% of actual spend, after the money is gone, and names a number rather than a resource.
  Reading `maxReplicas` and `sku.tier` directly answers "what is wrong and where" on day one of the
  drift instead of week three.
- **The deploy is the moment someone is already looking.** A scheduled run catches an un-reverted surge
  up to a day late on ADC and up to seven days late on Store, and a red scheduled run is easy to leave
  unread. Putting the same check in
  `deploy.needs` attaches it to an event that has a human waiting on it, which is what converts a
  notification into a control.
- **Read-only is what makes it safe on the critical path.** The gate performs a handful of `az`
  queries and mutates nothing in the subscription, so it can block a deploy or miss drift, but it
  cannot make an unintended production change. Its worst failure mode is a false all-clear, when a
  failed list call leaves drift unread (see Trade-offs). Auto-reverting a surge would be the opposite
  trade: a gate that can itself take production down mid-incident, possibly while the surge is the thing keeping
  the app up.
- **One definition serves both cadences.** Making the check a reusable workflow (`workflow_call`)
  rather than duplicating a job into `deploy.yml` means the scheduled run and the deploy gate cannot
  drift apart, and dispatching it manually to answer "are we at baseline right now" costs nothing.
- **The baseline belongs in version control next to the Bicep that declares it.** A threshold stored
  in the repo is reviewed, diffed and dated when it changes; a threshold stored in someone's memory of
  what the footprint should be is not a baseline at all.
- **Per-repo tier sets, because a baseline should encode the intended footprint, not the narrowest
  one.** Store's Basic-or-S0 window is not laxity. Basic is a 5-DTU tier with a 2 GB cap, and S0
  is the first step above it, so S0 is where a Store database goes under real load or when a bacpac
  restore lands. Accepting it means an operator making that deliberate, cheap move does not have to
  open a pull request against a CI threshold first, while everything that actually signals an
  un-reverted surge (S1 and up, Premium, BusinessCritical) still fails the gate. ADC keeps `Basic`
  alone because it has no such intended step: a narrower window there costs nothing and catches more.

## Trade-offs
- **A legitimate scale-up blocks Store deploys until the baseline is edited.** ADC declares its
  conference-day surge in IaC behind a dated window instead (Revision (2026-10-06)). On Store, standing up extra capacity
  for a real event and then shipping a fix during it requires a pull request against
  `BASELINE_MAX_REPLICAS` first. That is the intended friction, but it is friction at exactly the
  moment (a live event) when nobody wants to be opening a PR against a CI threshold.
- **The reset happens out of band.** With `cost-guard` in `deploy.needs`, a run of `deploy.yml` on
  Store, or on ADC with no conference window set, re-runs a failing gate and leaves `deploy` unrun, so
  the Bicep does not re-apply while the gate reads drift.
  Both drift messages say so rather than suggesting a re-run (Store resets by hand in Azure, `MMCA.Store/.github/workflows/cost-guard.yml`; ADC follows its runbook, `MMCA.ADC/.github/workflows/cost-guard.yml`). ADC's conference window is the
  exception in both of its states: while it is on, the gate passes and the deploy keeps the declared
  surge; once it has expired, the gate passes on the deploy path and the deploy IS the revert.
- **No deploy input bypasses this gate, but on ADC a repository variable does.** No `workflow_dispatch`
  input of `deploy.yml` bypasses it: the break-glass inputs cover only the four freshness gates (`skip_freshness_gates` plus
  `skip_justification`, `MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), and ADC's one other input, the `runtime` framework
  choice (`MMCA.ADC/.github/workflows/deploy.yml`), selects what is built, not which gates run.
  Store's `cost-guard.yml` declares no inputs at all (ADC's declares only `deploy_gate`, a
  `workflow_call` input, `MMCA.ADC/.github/workflows/cost-guard.yml`, which selects the deploy-path exits rather than
  skipping the check), so
  the ADR-064 escape hatch does not reach it. On Store, getting past a gate that reads drift means fixing
  the footprint or changing the baseline in a pull request. On ADC, setting `CONFERENCE_MODE_UNTIL` turns
  the same drift green with no pull request: a current or future date passes every run of the gate, and a
  past date passes it on the deploy path (`MMCA.ADC/.github/workflows/cost-guard.yml`). The past date is the
  documented recovery move for an out-of-band surge (`MMCA.ADC/infra/OPERATIONS.md`, Recovery moves): the
  deploy it lets through applies `main.bicep` at baseline, so the footprint is fixed after the gate, not
  to pass it. A past date left in place lets a later out-of-band surge through the same way.
- **It reads live Azure state, so it can block a deploy for a non-cost reason.** An OIDC login failure,
  an expired federated credential or a failed `az ... show` call (an outage, a throttled request) fails
  the job and therefore the deploy, and none of those mean the footprint is wrong. The job holds
  `id-token: write` and logs in before it can check anything
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
- **A failed list call passes.** The three `az ... list` calls (Container Apps, SQL servers, databases)
  run as command substitutions in `for` loop headers, where `set -euo pipefail` does not stop the step on
  a failure. A list call that fails yields no names, or only those it printed first, so the resources it
  did not name are never checked and are missing from the summary table. If nothing else reads as drift,
  the step prints the all-clear and the gate passes
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). A failed
  `az ... show` differs because its output is assigned to a variable, and a failed assignment does stop
  the step.
- **An empty replica count passes; an empty SQL reading does not.** A replica count that comes back
  empty is defaulted to `0` by `${max:-0}` and scores `ok` with a `?` in the table
  (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`). On that value the gate fails open rather than
  closed, the opposite of the fail-on-absence posture ADR-064 took for the recency gates. An empty SQL
  reading scores `DRIFT`: on ADC an empty tier is not `Basic`, and on Store `sql_sku_ok` rejects it. On
  ADC that drift is subject to the same conference-window exits as any other.
- **Only two cost dimensions and one name prefix are covered.** Service Bus, Redis, Log Analytics
  retention and everything else in the resource group are invisible to the gate, as is any resource
  whose name does not start with the app prefix or that lives in another resource group. Store's
  Service Bus is Standard tier (`MMCA.Store/infra/main.bicep`, tier) and would go unchecked if it
  were scaled up.
- **The ceiling is an upper bound, not an equality.** Scaling a resource **below** the baseline is not
  drift, so an accidental `maxReplicas: 1` on a service that needs two, or a downgrade that costs
  availability rather than money, passes silently. This gate is about spend, not about capacity being
  correct.

## Revision (2026-10-01)
Store's SQL check now matches its own stated window. It reads `[sku.tier, sku.name]`
(`MMCA.Store/.github/workflows/cost-guard.yml`) and passes a database only through `sql_sku_ok`, which accepts
`Basic/*` or `Standard/S0` and nothing else, with an ADR-081 comment that the window must not be narrowed to
Basic-only. A scaled-up Standard (S1 to S12) therefore fails the gate, so the trade-off recording that an
S0-to-S3 surge on Store passes is removed, the Decision now describes the Store window as Basic or S0, and the
Adoption paragraph lists the step-body differences this introduced. ADC is unchanged (tier only, Basic only,
`MMCA.ADC/.github/workflows/cost-guard.yml`). ADC's `cost-guard` caller now grants its own job-level
`id-token: write` (`MMCA.ADC/.github/workflows/deploy.yml`), which the Decision notes. The `2` replica ceiling
and the gate mechanism are unchanged.

## Related
[ADR-064](064-deploy-recency-gates.md) (the sibling deploy-precondition record, which decides the
four proof-of-recency gates and enumerates this one only in passing; its break-glass input does not
apply here), [ADR-060](060-performance-regression-gate.md) (the other committed-baseline gate, where
the baseline is a benchmark rather than a footprint),
[ADR-062](062-slo-alerting-as-code.md) (the alerting-side control this complements: alerts fire on
symptoms in production, this fails a build on configuration),
[ADR-038](038-supply-chain-provenance.md) (the other result-based job in the same `deploy.needs`
list).

## Revision (2026-10-06)

**Common's workflow list is corrected.** `MMCA.Common/.github/workflows/` holds five files: `ci.yml`,
`release.yml`, `load-tests.yml` and the two Claude workflows; the Adoption paragraph had omitted
`load-tests.yml`. The conclusion is unchanged: Common has no `cost-guard.yml` and no deploy workflow.

**ADC's conference-mode window is a sanctioned per-repo difference.** ADC declares its conference-day surge in
IaC: `conferenceMode` (`MMCA.ADC/infra/main.bicep`) sets `conferenceScaledMaxReplicas` to 4 instead of 2, the
scaled apps read it, and it lifts the attendee hot-path databases from Basic to S2. The repository variable
`CONFERENCE_MODE_UNTIL` (yyyy-MM-dd) tells the gate whether that surge is expected
(`MMCA.ADC/.github/workflows/cost-guard.yml`), and the workflow takes one `workflow_call` input,
`deploy_gate`. The step rejects a malformed date and classifies the window as on or expired. On drift it exits
0 while the window is on; exits 0 on the deploy path once the window has ended, because that deploy returns
the footprint to baseline; exits 1 off the deploy path when an ended window left the surge live; and with no
window set reports surge drift and exits 1. Store has no such window: it has no event-driven surge, and its S0
headroom (above) is its only tolerance. The "declares no inputs", "every Container App is declared with
`maxReplicas: 2`" and "a legitimate scale-up blocks deploys" statements above are scoped accordingly.

Trade-off added: **while the window is on, the gate passes any drift.** The on-window exit is 0
whatever the reading (`cost-guard.yml`), so a scale-up beyond the declared surge, or a SQL
tier change, also passes until `CONFERENCE_MODE_UNTIL` lapses. A far-future date keeps the gate open
for as long as it stands.

Store's calling job is corrected: like ADC's, it grants its own `id-token: write`
(`MMCA.Store/.github/workflows/deploy.yml`) under workflow-level permissions that omit it.

## Revision (2026-10-07)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets
and ADC's conference-mode window are unchanged; three statements moved.

1. **Common's workflow list is three files.** `MMCA.Common/.github/workflows/` holds `ci.yml`,
   `load-tests.yml` and `release.yml` and no Claude workflows, so the Adoption paragraph no longer
   says "the same two". The Revision (2026-10-06) count of five is superseded. Helpdesk's list
   (`ci.yml`, `claude-code-review.yml`, `claude.yml`, `release-templates.yml`) is unchanged. The
   conclusion stands: neither repo carries `cost-guard.yml` or a deploy workflow.
2. **ADC's Notification app stays off the conference-mode ceiling.** Five ADC Container Apps read
   `conferenceScaledMaxReplicas` (`MMCA.ADC/infra/main.bicep`), while
   Notification declares a literal `maxReplicas: 2` and its comment states it keeps the baseline in
   conference mode too. The Context now names that split.
3. **`backend-test-gate` is gone from both deploy conditions.** Neither `deploy.yml` declares it. ADC's
   deploy tolerates two skippable needs, `e2e-gate` and `ai-eval-gate`
   (`MMCA.ADC/.github/workflows/deploy.yml`), and Store's one, `e2e-gate`
   (`MMCA.Store/.github/workflows/deploy.yml`), which is what the Decision already says. The
   2026-09-03 and 2026-09-11 Status sentences that mention it are history and stay as written.
4. **ADC's AtlDevCon bacpac no longer exists.** The archive note now records that the bacpac was
   deleted on 2026-10-03, so AtlDevCon has no restore path (`MMCA.ADC/infra/main.bicep`).
   The Decision's point is unaffected: ADC's baseline is `Basic` alone.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
No decision changed; the gate, its two dimensions, both tier sets and the deploy-path wiring hold.
Five statements are corrected:
1. **The schedule is a per-repo cadence.** ADC's cron runs daily at 07:00 UTC
   (`MMCA.ADC/.github/workflows/cost-guard.yml`, since ADC #280), so an expired conference window or
   an out-of-band scale-up is reported within a day; Store's stays Monday 07:00 UTC
   (`MMCA.Store/.github/workflows/cost-guard.yml`), since it has no dated window to expire. The
   Decision and the Rationale bullet that described a weekly cron in both repos now say so.
2. **The circular-remediation trade-off is retired.** Neither drift message suggests re-running the
   deploy any more: Store's says to reset to baseline by hand in Azure
   (`MMCA.Store/.github/workflows/cost-guard.yml`), and ADC's out-of-band message points at the
   runbook's recovery move (`MMCA.ADC/.github/workflows/cost-guard.yml`). The Trade-offs bullet now
   records the out-of-band reset as the design, and the Decision sentence that justified the old
   message is rewritten.
3. **`deploy_gate` is a `workflow_call` input** (`MMCA.ADC/.github/workflows/cost-guard.yml`); the
   `workflow_dispatch` trigger declares none. The 2026-10-06 revision's wording is corrected in
   place.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds (80% actual, 100% forecast), ADC's conference-mode window and every fact in the archive
notes are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds, ADC's conference-mode window and the deploy-path wiring are unchanged; one Decision
sentence is scoped.

1. **The re-run sentence is scoped to the surge-drift messages.** The Decision said flatly that
   neither drift message offers a re-run of the deploy. ADC's expired-window message does say to run
   the deploy (`MMCA.ADC/.github/workflows/cost-guard.yml`), and that re-run is not circular,
   because on the deploy path an expired window exits 0 and the deploy reverts
   `conferenceMode`. Store's message (`MMCA.Store/.github/workflows/cost-guard.yml`) and ADC's
   out-of-band message (`MMCA.ADC/.github/workflows/cost-guard.yml`) still offer no re-run. The
   Decision now names the exception the Trade-offs bullet already carried.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds, ADC's conference-mode window and the deploy-path wiring are unchanged; one Decision
bullet is added.

1. **The per-service cost-attribution tag is recorded.** Every container app and per-service
   database in both deployed apps' `infra/main.bicep` carries a `service` tag unioned into
   `commonTags`, so Azure Cost Analysis splits the bill by service. The shared
   `CostTagConventionTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/CostTagConventionTestsBase.cs`)
   checks it textually: each container app
   needs a `service:` key in its `tags:` line, and the file must contain the one
   looped database tag line, with a minimum app count so the parse cannot pass
   vacuously. It does not itself require the `commonTags` union on an app. ADC derives it with `MinimumContainerApps => 6` and
   `DatabaseNamePrefix => "ADC_"`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/CostTagConventionTests.cs`),
   Store with `5` and `"Store_"`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/CostTagConventionTests.cs`);
   MMCA.Helpdesk has no derivation. The Decision gains a bullet for it. This is attribution, not
   a cap: the Trade-offs bullet on the gate's two cost dimensions still holds.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds, ADC's conference-mode window and every drift-message behavior are unchanged; the
calling job's secret passing and one Trade-offs sentence moved.

1. **Neither caller uses `secrets: inherit`.** Each `cost-guard` calling job passes an explicit map
   of `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID` only
   (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
   and both `cost-guard.yml` files declare those three as optional `workflow_call` secrets
   (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`).
   The calling job's `if` also requires `needs.changes.outputs.code == 'true'`
   (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), which
   is how a docs-only push skips it. The Decision bullet "Gate on deploys only" now says so; the
   job-level `id-token: write` grants and the workflow-level omission of `id-token` are unchanged.
2. **The no-break-glass bullet is scoped to what the inputs do.** ADC's `deploy.yml` dispatch takes a
   `runtime` framework choice beside the freshness break-glass
   (`MMCA.ADC/.github/workflows/deploy.yml`), so "the inputs cover only the four freshness
   gates" was literally false for ADC. No input of either repo bypasses `cost-guard`, which is what
   the bullet now states.
3. **The freshness gates are one job.** `deploy.needs` names a single `freshness` job whose steps
   include `cross-browser-freshness` (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), as ADR-064 records
   (`Website/docs-src/adr/064-deploy-recency-gates.md`). The 2026-09-11 Status sentence that
   calls it a fourth gate beside `cost-guard` is history and stays as written; the 2026-11-23 Status
   sentence records that it is superseded, and no other live section repeats it.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds (80% actual, 100% forecast), ADC's conference-mode window, the explicit three-secret
caller maps, every archive fact and Store's Standard-tier Service Bus are unchanged; two statements are
sharpened.

1. **The cost-tag database fact makes two checks.** `CostTagConventionTestsBase`'s database fact
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/CostTagConventionTestsBase.cs`)
   first fails when any non-`existing` `Microsoft.Sql/servers/databases` resource lacks a `tags:`
   line with a `service:` key in its own body, then still requires the loop's union tag line. The Decision
   bullet no longer says the single tag-line
   match is the whole database check.
2. **ADC's conference-mode SQL lift is scoped.** `conferenceMode` raises to S2 only the databases
   named in `conferenceScaledDatabaseNames`; every other ADC database stays Basic at capacity 5
   (`MMCA.ADC/infra/main.bicep`). The Context now says "the attendee hot-path
   databases named in `conferenceScaledDatabaseNames`".
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds (80% actual, 100% forecast), ADC's conference-mode window and its scoped S2 lift,
Notification's literal `maxReplicas: 2`, the explicit three-secret caller maps, the AtlDevCon archive fact and
the push-only CONTRIBUTING lists are unchanged. Both `cost-guard.yml` files are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
the budget thresholds (80% actual, 100% forecast), ADC's conference-mode window, Notification's literal
`maxReplicas: 2`, the explicit three-secret caller maps and every archive fact are unchanged; one Context
statement is corrected. Both `cost-guard.yml` files and `CostTagConventionTestsBase` are unchanged.

1. **ADC's conference-mode SQL lift covers all four databases.** `conferenceScaledDatabaseNames` lists
   `ADC_Identity`, `ADC_Conference`, `ADC_Engagement` and `ADC_Notification`
   (`MMCA.ADC/infra/main.bicep`), which is every entry of `serviceDatabaseNames`, so `conferenceMode` raises each of them from Basic to S2. The
   Context no longer says the lift is limited to the attendee hot-path databases, and item 2 of the
   Revision (2026-12-06) is superseded: no ADC database stays Basic while the mode is on. The template
   comment records why the other two are included: Identity reached 38 percent of Basic's 300 sessions
   in the rehearsals, and Notification was never loaded there. Outside the window the
   baseline is still `Basic` alone.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The gate mechanism, the `2` replica ceiling, the per-repo SQL tier sets,
ADC's conference-mode window and the deploy-path wiring are unchanged; four statements about what the gate
lets through are corrected.

1. **A failed list call passes the gate.** The Trade-offs said a control-plane outage or a throttled `az`
   call fails the job. That holds for the login and for the `az ... show` calls, whose output is assigned
   to a variable. The `az ... list` calls sit in `for` loop headers, where `set -euo pipefail` does not act
   on a failure, so the step goes on with the names it has, or none, and can print the all-clear
   (`MMCA.Store/.github/workflows/cost-guard.yml`, `MMCA.ADC/.github/workflows/cost-guard.yml`, the
   `surge-drift` job). This is a current limitation in both repos. The Rationale now names a false
   all-clear, not a blocked deploy, as the worst failure mode; the gate still mutates nothing.
2. **Only the replica count fails open on an empty reading.** `${max:-0}` scores an empty count `ok`. An
   empty SQL reading scores `DRIFT`, through the `Basic` comparison on ADC and `sql_sku_ok` on Store.
3. **ADC's gate can be passed without a pull request.** `CONFERENCE_MODE_UNTIL` is a repository variable:
   a current or future date passes any drift, and a past date passes it on the deploy path, which is the
   runbook's recovery move (`MMCA.ADC/infra/OPERATIONS.md`, Recovery moves). The Trade-offs bullet that
   said there is no break-glass now says that no `deploy.yml` input bypasses the gate, and limits "fix the
   footprint or change the baseline" to Store.
4. **The blocking claim is scoped.** The Decision lead, its output bullet and the out-of-band reset
   trade-off now say that drift exits 1 on Store and on ADC with no window set, and name ADC's two
   exit-0 states (window on, and window expired on the deploy path).
