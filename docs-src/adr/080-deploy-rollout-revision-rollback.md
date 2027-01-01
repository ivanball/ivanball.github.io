# ADR-080: Production Rollout with Automatic Revision-Only Rollback

## Status
Accepted (2026-08-14). Revised 2026-09-03 (the smoke gate is now two tiers: a revision **activation**
gate runs before the HTTP probes, and the rollback selector filters on `healthState` instead of
taking a positional index, which closes the overshoot trade-off this record used to carry. The
pre-deploy gate sets have re-converged: Store's `deploy` job waits on eleven needs and ADC's on
twelve (ADC adds `ai-eval-gate`), `backend-test-gate` included in both, so neither rests on the
smoke gate as its only backend backstop. The rollout and revision-only rollback model itself is
unchanged, and the citation anchors are refreshed).
Anchors refreshed 2026-10-01.
Revised 2026-10-07: the four recency gates now run as steps of one `freshness` job and
`backend-test-gate` is retired, so `deploy` waits on seven needs in Store and eight in ADC, and the
test gate is the pull request's required checks.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release and the Store and ADC deploy
workflow prunes; the rollout and revision-only rollback model is unchanged.
Revised 2026-10-21: Store's rollback loop now counts every app into a four-outcome rollback summary
and reports a no-candidate app there instead of under a clean-revert message, so the
indistinguishable-listing trade-off applies in full to ADC only; anchors refreshed after the
2026-10-19 Store and ADC deploy workflow changes and the 2026-10-20 ADC `main.bicep` change.
Revised 2026-10-26: ADC's rollback loop now counts every app into the same four-outcome rollback
summary as Store and no longer has a clean-revert message, so the indistinguishable-listing
trade-off applies equally to both repos; anchors refreshed after the Store and ADC deploy workflow
and `main.bicep` changes.
Revised 2026-10-28: anchors refreshed after the Store Defender for SQL and ADC #297 `main.bicep`
changes, and the ADR-057 and CONTRIBUTING citations now span their full quoted statements.
Revised 2026-11-23: the Trade-offs no longer claim the rollback loop is always reachable inside the
40-minute job, since a slow-failing total outage can reach the timeout first; anchors refreshed after
the Store and ADC `deploy.yml` and `main.bicep` growth.
Revised 2026-12-06: both smoke gates now stop at a deadline anchored to the job start that holds five
minutes of the 40-minute job back for the rollback loop, so the Trade-offs no longer say a
slow-failing total outage keeps the loop from running and instead record what the deadline does not
bound; the Gateway `/alive` readiness rationale follows the current bicep comments, and anchors are
refreshed after the Store and ADC `deploy.yml` and `main.bicep` growth.
Revised 2026-12-08: anchors refreshed after the ADC `deploy.yml` and `main.bicep` growth and the
ADR-057 and ADR-030 edits; the rollout and revision-only rollback model is unchanged.
Revised 2026-12-18: the Trade-offs name ADC's manual `runtime=net10.0` dispatch (ADR-141) as a third
by-hand revert path, not yet exercised against production; anchors refreshed after the Store and ADC
`deploy.yml` and `main.bicep` growth and the CONTRIBUTING, ADR-057 and ADR-030 edits.
Revised 2027-01-01: the record now says that only an app whose newest revision is not live is rolled
back, so a probe-only failure reverts nothing and a partial activation failure splits the fleet even
when every rollback call succeeds, that a rollback restores the old revision's settings along with its
image, that a copied revision is not checked for activation, and that an unreachable database is
caught by the activation tier rather than by the JWKS probe.

## Context
Both production apps deploy to Azure Container Apps from a single `deploy.yml` job on push to `main`,
and every gate runs **before** anything rolls out. The `deploy` job waits on seven needs in Store
(`MMCA.Store/.github/workflows/deploy.yml`) and eight in ADC
(`MMCA.ADC/.github/workflows/deploy.yml`): the shared seven are `changes`, `supply-chain`,
`cost-guard`, the `freshness` job (whose four steps are the recency gates `dr-freshness`, `load-freshness`,
`cross-service-freshness` and `cross-browser-freshness`), the chromium `e2e-gate`, `foundation` and
`build-images`, and ADC adds `ai-eval-gate` for its AI session scorer (ADR-111). The
image matrix pushes to ACR without rolling anything out. The rollout itself is one `azure/arm-deploy`
step over `infra/main.bicep` (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).

The question that step leaves open is what happens **after** ARM returns success. ARM success means
the revision was accepted by the control plane, not that it serves: a container that boots, fails to
reach Key Vault or its database, and crash-loops is still a successful template deployment. Without a
post-deploy check, a green workflow run and a dead production are the same colour.

Two existing records already reason from an answer that was never itself written down. ADR-057 states
the premise outright: "production rollback is **revision-only**", the deploy reverts the image "and
nothing else", and the previous release therefore keeps serving against the **new** schema
(`Website/docs-src/adr/057-expand-contract-schema-evolution-gate.md`), which is the entire
justification for its expand/contract guard. ADR-030 depends on the same model from the other side:
startup migration is the sole migrator, so a failed startup migration fails the new revision and
"there is no automated down-migration"
(`Website/docs-src/adr/030-startup-sole-migrator.md`). Both CONTRIBUTING files say the same
thing to contributors (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`). This
ADR records the rollout and rollback model those documents assume.

## Decision
Roll out one revision at a time, verify it from outside, and, when the verification fails, auto-revert
the **revision only** (its image and its settings, never data or schema) of each app whose newest
revision is not live.

- **Single-revision rollout.** Every container app runs `activeRevisionsMode: 'Single'`, so a deploy
  replaces the serving revision rather than splitting traffic across two: Store's identity, catalog,
  sales, gateway and ui apps (`MMCA.Store/infra/main.bicep`) and ADC's
  identity, conference, engagement, notification, gateway and ui apps
  (`MMCA.ADC/infra/main.bicep`). There is no canary or blue/green stage
  and no traffic-splitting step.
- **Readiness gating is the first line of defence.** Every app carries startup, liveness and
  readiness probes, so ACA holds user traffic on the old revision until the new one is ready
  (`MMCA.Store/infra/main.bicep`, five apps; `MMCA.ADC/infra/main.bicep`, six apps). Every
  backend and the UI take readiness on `/health/ready`, which is the ADR-025 warm-up gate doing
  rollout duty. The Gateway is the exception in both repos: its readiness probe is `/alive`, which
  makes no downstream request, while its downstream checks (`AddGatewayDownstreamHealthChecks`) sit
  outside readiness and stay on `/health` for the availability web test, so one failed downstream
  never marks the only Gateway replica unready. ADC's comment adds the cost reason: a 30-second
  readiness probe that made no downstream request never keeps an idle service replica off the
  Container Apps idle rate. The Gateway also has no JwtBearer warm-up task to wait for
  (`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`).
- **A two-tier post-deploy smoke gate is the last gating step of the deploy job.** `Smoke test
  (rollback on failure)` verifies the freshly deployed fleet from outside Azure
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`):
  tier 1 proves the new revisions activated, tier 2 probes them over HTTP, and only these two can
  fail the job. The shared `probe` helper retries 12 times with a 15-second curl timeout and a
  10-second sleep between attempts (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`); Store adds a `probe_post` twin with the same
  retry loop and exact-status rule (`MMCA.Store/.github/workflows/deploy.yml`). Before each
  attempt both helpers check the job-anchored smoke deadline described under Trade-offs and, once it
  has passed, return early counted as failed (Store, ADC). The
  step runs under `set -uo pipefail` without `-e`, so a failed probe records the
  failure instead of aborting the step before the rollback loop can run.
- **Tier 1 is a revision activation gate and runs before any probe.** For every app the newest
  revision by `createdTime` must report `healthState` `Healthy`, a `runningState` of `Running` or
  `RunningAtMaxScale`, and `trafficWeight` 100, polled 30 times at 20-second intervals (about ten
  minutes), and stops early, counted as an activation failure, at the same smoke deadline
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`; deadline checks Store, ADC). This is the tier that proves the code this run
  built is the code now serving, and Store's comment records the incident it closes
  (`MMCA.Store/.github/workflows/deploy.yml`): between 2026-08-28 and 2026-09-02 every
  backend revision failed activation, ACA kept the previous revision serving, and the step went green
  because the HTTP probes were answered perfectly by five-day-old code. Both repos read the revision
  as JSON and join it with `jq` rather than asking for `-o tsv`, because a top-level JMESPath
  multiselect list rendered as TSV prints one element per line instead of one tab-separated row and
  every field after the first parses back empty
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).
- **Tier 2 probes assert an expected status code, not merely "not an error".** Store checks Gateway
  `/health`, `/.well-known/jwks.json` (through to Identity), `/Products` (Catalog, anonymous),
  `/Orders` asserted as exactly **401**, an unsigned `POST /Payments/webhook` asserted as exactly
  **400** (the Stripe webhook path rejecting a delivery with no signature), plus the UI root
  (`MMCA.Store/.github/workflows/deploy.yml`); ADC checks Gateway `/health`,
  JWKS, `/Events` (Conference, anonymous), `/Bookmarks` and `/Notifications/inbox` both asserted as
  **401**, plus the UI root (`MMCA.ADC/.github/workflows/deploy.yml`). An
  anonymous 200 on a protected route is a failure, because it would mean authorization stopped being
  enforced; a 401 from the service proves the request traversed Gateway to service to auth pipeline.
- **Hardening checks observe, they do not gate.** The Gateway `X-Content-Type-Options` check prints a
  warning and never sets the failure flag, because a missing hardening header is not a
  "revision not serving" condition and must not fail the run or start the rollback loop
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).
- **On failure, walk each app that is not live back to its last healthy revision.** The loop iterates the full app
  list (five for Store at `MMCA.Store/.github/workflows/deploy.yml`, six for ADC at
  `MMCA.ADC/.github/workflows/deploy.yml`). Per app it first re-reads the newest revision and
  skips that app entirely when the revision is already Healthy, Running and holding 100% of the
  traffic (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a gate that failed for some other reason
  cannot undo a good activation. The consequence is that a tier-2 failure on a fleet whose newest
  revisions all activated rolls nothing back: the new code keeps serving, the run is red, and reverting
  is a manual decision. For the rest it selects the newest revision that is `active`,
  `Provisioned`, `Healthy` and not the newest by name, then issues
  `az containerapp revision copy --from-revision`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). Every app is attempted before any failure is
  reported (`MMCA.ADC/.github/workflows/deploy.yml`), so one bad app does not abandon the
  rest, and the `az` call is deliberately **not** piped: a pipeline would report `tail`'s exit status
  and every rollback would look successful (`MMCA.Store/.github/workflows/deploy.yml`).
- **A failed rollback escalates louder than a failed deploy.** Apps whose rollback failed accumulate
  in `rollback_failed`, and the step writes a "Smoke gate failed AND rollback incomplete" block into
  the job summary naming them, because a fleet split across revisions needs immediate manual attention
  and must never read as a clean auto-revert. Both repos count every app into one of four outcomes
  and always append a "Rollback summary: N rolled back, N skipped (newest revision live), N no
  candidate revision, N rollback failed" line to the job summary
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`); neither has a clean-revert message.
- **The run fails either way.** After the rollback loop the step exits 1
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so
  a reverted deploy is still a red run: recovery is automatic for an app whose newest revision is not
  live, and it is never silent.
- **What runs after the gate is housekeeping and cannot fail the deploy.** A build-cache purge is the
  job's final step and carries `continue-on-error: true`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a throttled or failed ACR purge can neither
  redden a good rollout nor reach the rollback path. Verification ends at the smoke gate.
- **Rollback is revision-only and never touches data or schema.** There is no down-migration step and
  no deploy-time `sqlcmd` backstop anywhere in the pipeline; each service self-applies its own
  migrations at startup as the sole migrator
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). Reverting the revision therefore leaves the new
  schema in place, which is exactly why ADR-057 requires every migration to be backward compatible
  one release back.

## Rationale
- **ARM success is the wrong success signal.** The smoke gate converts "the control plane accepted the
  template" into "the fleet is serving the revision this run built", which is the only claim a deploy
  should be green on. Neither repo rests on it as its only backend backstop: in both, the test gate is
  the pull request's required checks, because branch protection enforces admins and requires an
  up-to-date branch, so the merged tree is the PR-tested tree
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
  and the smoke gate is a second line of defence rather than the gate of record.
- **Activation is a different question from reachability, so it gets its own tier.** Every HTTP probe
  enters through the Gateway, and a healthy Gateway keeps answering from the previous backend
  revision when the new one never goes ready, so probes alone can only prove that *something* serves
  (`MMCA.ADC/.github/workflows/deploy.yml`). Asking the control plane which revision holds
  the traffic is the only check that distinguishes a shipped deploy from a silently skipped one.
- **Probing through the Gateway exercises the real path.** Hitting the public Gateway FQDN rather than
  each service directly proves ingress, YARP routing, service discovery and the target service's auth
  pipeline in one request; the probes that must return 401 are the ones that prove the auth pipeline.
  The probes are not what catches a service that cannot reach its database. That revision migrates
  before it maps any endpoint (`UseMmcaServiceHostAsync` in
  `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`) and its
  database checks gate `/health/ready` (`AddDatabaseHealthChecks` in
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`), so it never goes ready and
  tier 1 reports it. JWKS would not show it: the key set is built from configured key material with no
  database read (`RsaJwksProvider` in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/RsaJwksProvider.cs`), and the previous
  revision keeps answering the probe.
- **Revision-only rollback is the cheap half that is safe to automate.** Copying a previous revision
  changes no data or schema and is one control-plane call per app. It is not free of effects: each call
  creates a new revision, which starts the old code with its old settings (the Trade-offs name a case
  where that matters). Reverting data has neither property, so it stays a human decision
  backed by the drilled restore path (ADR-009) instead of being attempted by a workflow step at 2 a.m.
- **Single-revision mode keeps the failure model legible.** With no traffic splitting there is exactly
  one serving revision per app, so "roll back" has an unambiguous meaning and an app whose rollback
  call failed is named in the job summary, with a warning that the fleet may be split, rather than
  counted as reverted. Two other outcomes carry no such warning: an app with no rollback candidate (the listing trade-off below), and a fleet where
  some apps were skipped as live while others were rolled back (the split trade-off below).
- **Loud beats tidy.** Failing the run after a successful rollback, and escalating harder when the
  rollback itself failed, keeps a broken release visible; a workflow that self-healed quietly would let
  the same bad commit ship again.

## Trade-offs
- **Schema is never rolled back, so a bad migration is fix-forward only.** The image reverts and the
  database does not, so the previous release resumes against the new schema. This is the constraint
  ADR-057's expand/contract guard exists to keep survivable, and a half-applied migration still needs
  manual recovery (ADR-030). A destructive migration turns the rollback path itself into a broken
  release.
- **A partial activation failure splits the fleet, and the loop does not undo the split.** The split
  exists before the loop runs: the apps whose newest revision activated serve the new code, and each app
  whose newest revision did not is still served by its previous revision. The loop skips the first group
  and copies an old revision for the second, so the fleet stays split when every rollback call succeeds,
  and a failed call leaves its app on the old code as well. The job summary gets the "rollback
  incomplete" block only when `rollback_failed` is non-empty. Otherwise the summary shows the split only
  as its "rolled back" and "skipped" counts, and the app names are in the run's log: tier 1 emits an
  error annotation naming every app that did not activate, and the loop logs each app as it handles it
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). Nothing
  reconciles the fleet automatically: the remediation is manual.
- **A rollback is not verified.** An app counts as rolled back on the exit code of
  `az containerapp revision copy` alone. The loop then writes the summary and exits without re-reading
  the copied revision's health, running state or traffic
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a copy that
  is accepted but never goes ready is still reported as rolled back.
- **An old revision returns with its old settings.** Both runbooks name a case where that matters: a
  revision from before the Service Bus topology was declared in Bicep runs with provisioning on, and
  against an authorization rule without Manage its receiver retries provisioning forever and never
  consumes, until Manage is added back by hand. The only automatic rollback they name as reaching such a
  revision is that of the first deploy that declared the topology; past that deploy, the case applies to
  an old revision activated by hand (`MMCA.Store/infra/OPERATIONS.md`, `MMCA.ADC/infra/OPERATIONS.md`).
- **Smoke-test blind spots.** The tier-2 probes assert HTTP status codes on a handful of anonymous
  endpoints. The stale-code blind spot is closed: a green gate answered by the previous revision is
  now caught by tier 1 (`MMCA.Store/.github/workflows/deploy.yml`). The rest remain. A
  revision that returns 200 with wrong data, a broken broker consumer, a stalled outbox, a failing
  inter-service gRPC edge, the SignalR hub, and every authenticated write path are all invisible to the
  gate. Store never probes Catalog writes, and reaches the Stripe path only through the unsigned
  webhook POST that must be rejected with 400, never a signed delivery
  (`MMCA.Store/.github/workflows/deploy.yml`); ADC never probes the live layer beyond a 401.
- **The app list is hand-maintained.** `APPS` is a literal string
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a
  new container app added to Bicep is neither activation-checked nor rolled back until someone
  remembers to add it here.
- **A failed revision listing is indistinguishable from "nothing to roll back".** The `az revision
  list` call swallows errors into an empty string, which is also what a genuinely empty result looks
  like when no other revision is `active`, `Provisioned` and `Healthy`, and in neither repo does that
  app join `rollback_failed`. Both repos log "no candidate revision ... left on <current>" and count
  the app under "no candidate revision" in the rollback summary
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so the case is visible in both but
  still not separated from a listing failure.
- **Detection is slow, and the job-anchored deadline bounds when the rollback starts, not when it ends.** The
  activation gate runs first and can spend at least ten minutes before a single probe is sent (30 x 20s of
  sleep, plus one sequential `az containerapp revision list` per app on every pass); each failing probe then
  burns up to 12 attempts, and the probes run sequentially. A probe whose curl hits the full 15-second timeout
  costs about five minutes (12 x (15s + 10s)), while one that gets a wrong status code or a refused connection
  back at once costs about two minutes (12 x 10s of sleep), all inside a `timeout-minutes: 40` job
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). Both repos bound the
  activation tier on one shared budget (see the 2026-09-10 revision), and both stop the whole gate at a
  deadline of job start plus 40 minus `ROLLBACK_RESERVE_MINUTES` (5) minutes, the start stamped by the job's
  first step (Store `DEPLOY_JOB_START_EPOCH` in `MMCA.Store/.github/workflows/deploy.yml`; ADC
  `JOB_START_EPOCH` in `MMCA.ADC/.github/workflows/deploy.yml`). Past it, every activation pass and probe
  attempt counts as failed, so a slow-failing total outage reaches the rollback loop with about five minutes
  of the job left. Three limits remain. The check runs only at the start of a pass or an attempt, so a pass
  already under way finishes its sequential `az` reads and its 20-second sleep, a curl already in flight runs
  out its 15-second timeout and 10-second sleep, and the non-gating hardening curl (Store, ADC) is not checked
  at all. The deadline does not bound the steps before the smoke step (`arm-deploy` among them, Store, ADC),
  so when those steps end past minute 35 of the job the loop gets less than its reserve, and when they run
  past minute 40 the job ends with no rollback. And the five-minute reserve is sized by a comment (five or six
  apps, two revision reads plus one copy each; Store, ADC), not by measured `az` latency. When the start stamp
  is missing, Store warns and anchors the deadline at the smoke step's own start while ADC falls back to the
  same anchor silently. Either way the deadline becomes the smoke step's start plus 35 minutes, and every
  earlier step has already counted against the 40-minute job, so once those steps took more than five minutes
  (the normal case) the deadline falls after the job timeout and the protection is lost: a slow-failing outage
  is again cancelled inside the gate with no rollback.
- **Only a smoke-gate failure triggers a rollback, and only for an app whose newest revision is not
  live.** A regression that fails only the tier-2 probes, or that passes them and is found minutes
  later, is reverted by hand (a redeploy of the previous commit, a manual `revision copy`, or, in ADC and for a fault in the .NET 11 line only, a manual `deploy.yml` dispatch with
  `runtime=net10.0`, which rebuilds and redeploys all six images on the .NET 10 line until the next
  deploy, `MMCA.ADC/.github/workflows/deploy.yml`, ADR-141); there is no alert-driven
  auto-rollback wired to the SLO alerts (ADR-062). The `runtime=net10.0` path is unproven: it has not
  been exercised against production, and because the schema is never rolled back it would run EF Core
  10 against databases migrated by EF Core 11 (`MMCA.ADC/Directory.Packages.props`), a
  cross-major combination no gate covers. The .NET 10 line also runs no integration tier and no E2E
  (ADR-141, Consequences).

## Revision (2026-09-10)

**ADC's activation tier is now one shared budget over the whole fleet, matching Store.** The attempt
loop is the outer loop and the apps are iterated inside it: `for i in $(seq 1 30)` at
`MMCA.ADC/.github/workflows/deploy.yml` encloses `for app in $APPS`, the pass
collects a `pending` list and breaks on the first fully-activated sweep, and there is one
`sleep 20` per pass. Store's is the same shape
(`MMCA.Store/.github/workflows/deploy.yml` outer, inner, break, sleep).

The arithmetic is the point of the change, not the tidiness. A shared budget is 30 x 20s = about ten
minutes of activation polling regardless of how many apps are pending, so the ceiling no longer
scales with the fleet: ADC's six apps used to be able to spend roughly an hour there, against a
`timeout-minutes: 40` job (Store). A job killed at its timeout never reaches its
rollback loop, so the old shape could turn a failed activation into a deploy with no revert, which is
the failure this record exists to prevent. Both rollback loops are unchanged and reachable
(`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

## Revision (2026-10-01)

**Three current-state statements are corrected; the rollout and revision-only rollback model is unchanged.**
First, the Gateway is not readiness-gated on `/health/ready`: in both repos its readiness probe is `/alive`,
because its `/health/ready` fans out to every downstream and one failed downstream would mark the only Gateway
replica unready, while the Gateway has no JwtBearer warm-up task for readiness to wait on
(`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`). The backends and the UI still take readiness on
`/health/ready`. Second, Store's tier 2 gained a sixth probe: an unsigned `POST /Payments/webhook` through a
new `probe_post` helper that must return exactly 400, so a webhook that accepts an unauthenticated delivery or
a payment path that is not served fails the gate (`MMCA.Store/.github/workflows/deploy.yml`); the Trade-offs
blind-spot line no longer says Store never probes Stripe. Third, the Status line said both `deploy` jobs wait
on the same ten needs, which contradicted Context: Store waits on eleven and ADC on twelve
(`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).

## Revision (2026-10-06)

**No content correction: the rollout and revision-only rollback model, the eleven and twelve `deploy` needs,
the probe set and the rollback semantics all still match source.** The code references in this ADR were
re-checked against the source.

## Revision (2026-10-07)

**Re-verified against current source. No content correction: the rollout and revision-only rollback model, the
probe set, the rollback semantics and the seven and eight `deploy` needs
(`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`) all still match source.**

1. The 2026-10-06 revision's statement that the eleven and twelve `deploy` needs still match source is
   historical: the needs are now seven in Store and eight in ADC, as the third Status sentence and Context
   already record.
2. ADC's probe URLs are no longer held in separate variables: each probe passes its URL inline
   (`MMCA.ADC/.github/workflows/deploy.yml`, Store `MMCA.Store/.github/workflows/deploy.yml`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)

**Re-verified against current source. The rollout and revision-only rollback model, the seven and eight
`deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the probe
set, the shared 30 x 20s activation budget and the skip, selector and copy rules all still match source.**
Store's rollback reporting changed.

1. Store's rollback loop counts each app as rolled back, skipped (newest revision live), no
   candidate revision, or rollback failed, and always appends one "Rollback summary" line with the
   four counts to the job summary (`MMCA.Store/.github/workflows/deploy.yml`); it no
   longer has a clean-revert message. An app with no rollback candidate is logged as "no candidate
   revision ... left on <current>". The listing still swallows errors into an empty
   string and the app still does not join `rollback_failed`, so a failed listing and
   an empty one remain indistinguishable in Store too, but the case is no longer reported as a clean
   revert. ADC is unchanged: "no previous revision ... skipping" (`MMCA.ADC/.github/workflows/deploy.yml`)
   and "All apps rolled back to their previous revision" when `rollback_failed` is empty,
   which it also writes when every app was skipped as already serving. The Decision
   escalation bullet and the Trade-offs listing bullet now describe both repos, and the Rationale
   single-revision bullet no longer claims every post-failure state is either reverted or reported
   as split.
2. The Gateway `/alive` readiness rationale in source also gives a cost reason, which the Decision
   bullet now carries: a 30-second `/health/ready` probe sends an HTTP request to every downstream
   service every 30 seconds, which alone keeps their idle replicas off the Container Apps idle rate
   (`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`).
3. The ADR-030 citation for "a failed startup migration fails the new revision ... no automated
   down-migration" now points at `030-startup-sole-migrator.md`, and both CONTRIBUTING
   citations span the full revision-only statement, `MMCA.Store/CONTRIBUTING.md` and
   `MMCA.ADC/CONTRIBUTING.md`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

**Re-verified against current source. The rollout and revision-only rollback model, the seven and eight
`deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the probe
set, the shared 30 x 20s activation budget, the Gateway `/alive` readiness rationale and the skip, selector
and copy rules all still match source.** ADC's rollback reporting changed.

1. ADC's rollback loop now counts each app as rolled back, skipped (newest revision live), no
   candidate revision, or rollback failed (`MMCA.ADC/.github/workflows/deploy.yml`), writes
   the incomplete block only when `rollback_failed` is non-empty, and always tees one
   "Rollback summary" line with the four counts to the job summary, matching Store
   (`MMCA.Store/.github/workflows/deploy.yml`). ADC no longer has a clean-revert
   message, and an app with no rollback candidate is logged as "no candidate revision for <app>:
   left on <newest>" (`MMCA.ADC/.github/workflows/deploy.yml`). The listing still swallows
   errors into an empty string and the app still does not join `rollback_failed`, so
   a failed listing and an empty one remain indistinguishable in both repos. The Decision escalation
   bullet and the Trade-offs listing bullet now describe one shared behavior.
2. The ADR-057 citation for "revision-only", "nothing else" and "keeps serving traffic against the
   **new** schema" now spans `057-expand-contract-schema-evolution-gate.md`, and the ADR-030
   citation for "no automated down-migration" now spans `030-startup-sole-migrator.md`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)

**Re-verified against current source. No content correction: every container app in both repos still runs
`activeRevisionsMode: 'Single'`, every backend and the UI still take readiness on `/health/ready`, and the
Gateway still takes readiness on `/alive` for the fan-out, idle-rate and no-JwtBearer reasons the Decision
bullet gives.**

1. The ADR-057 citation for "revision-only", "nothing else" and "keeps serving traffic against the
   **new** schema" now spans `057-expand-contract-schema-evolution-gate.md` ("revision-only", "nothing else",
   "**new** schema"), and in both CONTRIBUTING citations the revision-only statement ends with "NEW schema"
   (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)

**Re-verified against current source. The rollout and revision-only rollback model, the seven and eight
`deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the probe
set and its 401/400 assertions, the shared 30 x 20s activation budget, the skip, selector and copy rules, the
four-outcome rollback summary and the Gateway `/alive` readiness rationale all still match source.**

1. The Trade-offs timeout bullet said the rollback loop is reachable inside the 40-minute job in both
   repos. The figures in source do not support that unconditionally: the activation tier can spend
   30 x 20s of sleep plus one `az containerapp revision list` per app on each pass, at least ten
   minutes (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), and each of the six tier-2 probes in
   either repo can spend 12 attempts of a 15-second curl timeout plus a 10-second sleep, about five
   minutes (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a total outage whose probes all
   hit the curl timeout spends at least 40 minutes in the gate alone, inside a
   `timeout-minutes: 40` job (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`) that also runs the rollout first. The bullet now
   says the loop is not reachable when all (or most) failing probes hit the full curl timeout, and
   separates the slow (about five minutes) and fast (about two minutes) per-probe costs.
2. The ADR-030 citation for "a failed startup migration fails the new revision ... no automated
   down-migration" now points at `030-startup-sole-migrator.md`, the ADR-057 citation for
   "revision-only", "nothing else" and "**new** schema" at
   `057-expand-contract-schema-evolution-gate.md` ("revision-only", "nothing else", "**new** schema"), and the ADC CONTRIBUTING citation at
   `MMCA.ADC/CONTRIBUTING.md` ("NEW schema"); the Store one is unchanged at
   `MMCA.Store/CONTRIBUTING.md`.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

**Re-verified against current source. The rollout and revision-only rollback model, the seven and eight
`deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the probe
set and its 401/400 assertions, the shared 30 x 20s activation budget, the skip, selector and copy rules and
the four-outcome rollback summary all still match source.** Both smoke steps gained a job-anchored deadline,
the Gateway readiness comments in both `main.bicep` files were rewritten.

1. Both smoke steps stop polling and probing at job start plus `JOB_TIMEOUT_MINUTES` (40) minus
   `ROLLBACK_RESERVE_MINUTES` (5) minutes, so a total outage whose probes all hit the curl timeout
   now fails the gate and reaches the rollback loop instead of running the job into its timeout,
   provided the job-start stamp is present (with no stamp the deadline is anchored at the smoke
   step's own start, and the protection is lost whenever the steps before it took more than five
   minutes) (Store `MMCA.Store/.github/workflows/deploy.yml`, checks, stamp; ADC `MMCA.ADC/.github/workflows/deploy.yml`, checks, stamp). The env names differ (`DEPLOY_JOB_TIMEOUT_MINUTES` and
   `DEPLOY_JOB_START_EPOCH` in Store, `JOB_TIMEOUT_MINUTES` and `JOB_START_EPOCH` in ADC), and only
   Store validates the stamp and warns before falling back. The Trade-offs timeout
   bullet now describes this deadline and the limits it leaves: a pass or curl already running when
   it passes, the unchecked hardening curl, pre-smoke steps (`arm-deploy` among them) that eat the
   reserve, a missing start stamp that loses it, and a reserve
   sized by a comment rather than a measurement. The Decision probe and tier 1 bullets now say each
   returns early, counted as failed, at the deadline.
2. The Gateway `/alive` readiness rationale follows the current bicep comments: `/alive` makes no
   downstream request, and the downstream checks (`AddGatewayDownstreamHealthChecks`) sit outside
   readiness on `/health`, so one failed downstream never marks the only Gateway replica unready;
   ADC's comment carries the idle-rate reason (`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)

**Re-verified against current source. No content correction: the rollout and revision-only rollback model, the
seven and eight `deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`,
`MMCA.ADC/.github/workflows/deploy.yml`), the probe set and its 401/400 assertions, the shared 30 x 20s
activation budget, the job-anchored smoke deadline and its silent fallback in ADC, the skip, selector and copy
rules, the four-outcome rollback summary and the Gateway `/alive` readiness rationale all still match
source.**

1. The ADR-057 citation for "revision-only", "nothing else" and "**new** schema" now spans
   `057-expand-contract-schema-evolution-gate.md` ("revision-only", "nothing else", "**new** schema"), and the ADR-030 citation for "a failed startup migration fails
   the new revision ... no automated down-migration" now points at
   `030-startup-sole-migrator.md`. Both CONTRIBUTING citations are unchanged
   (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

**Re-verified against current source. The rollout and revision-only rollback model, the seven and eight
`deploy` needs (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the probe
set and its 401/400 assertions, the shared 30 x 20s activation budget, the job-anchored smoke deadline and its
silent fallback in ADC, the skip, selector and copy rules, the four-outcome rollback summary and the Gateway
`/alive` readiness rationale all still match source.**

1. The Trade-offs bullet on regressions found after the gate now names a third by-hand path, which
   only ADC has: a manual `deploy.yml` dispatch with `runtime=net10.0` rebuilds all six images for
   the .NET 10 line and deploys them, and holds until the next deploy
   (`MMCA.ADC/.github/workflows/deploy.yml`, ADR-141). It switches the framework line, not
   the commit, and nothing triggers it automatically. The bullet also records that the path is
   unproven: not exercised against production, EF Core 10 against databases migrated by EF Core 11,
   and no integration or E2E tier on that line (ADR-141, Consequences).
2. The ADR-057 citation for "revision-only", "nothing else" and "**new** schema" now spans
   `057-expand-contract-schema-evolution-gate.md` ("revision-only", "nothing else", "**new** schema"), the ADR-030 citation points at
   `030-startup-sole-migrator.md`, and the CONTRIBUTING citations span
   `MMCA.Store/CONTRIBUTING.md` and `MMCA.ADC/CONTRIBUTING.md` ("NEW schema" in both).
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)

**Re-verified against current source. The single-revision rollout, the two-tier gate, the probe set and its
401/400 assertions, the skip, selector and copy rules and the four-outcome rollback summary are
unchanged.** What changed is how this record describes their consequences.

1. The Decision said the image is reverted whenever the verification fails. An app is rolled back only
   when its newest revision is not live, so a tier-2 failure on a fully activated fleet rolls nothing
   back and leaves the new code serving on a red run (the first guard of the rollback loop in
   `MMCA.Store/.github/workflows/deploy.yml` and `MMCA.ADC/.github/workflows/deploy.yml`). The Decision
   and the Trade-offs bullet on what triggers a rollback now say so, and the hardening-check bullet no
   longer speaks of a fleet-wide rollback. The Decision also says "revision only" instead of "image
   only", because `az containerapp revision copy` brings back the old revision's settings with its image.
2. The Trade-offs named only a failed rollback call as the cause of a split fleet. The split comes from a
   partial activation failure, exists before the loop runs, and remains when every call succeeds. In that
   case `rollback_failed` is empty, so the job summary has no "rollback incomplete" block and shows only
   the counts; the app names are in the tier 1 error annotation and the loop's log lines.
3. The Trade-offs now record that neither loop checks that a copied revision activates: the exit code of
   `az containerapp revision copy` is the only evidence behind "rolled back".
4. The Rationale called copying a revision idempotent, fast and side-effect-free. Each call creates a new
   revision that starts the old code with its old settings, and nothing in source measures its speed. The
   Rationale now rests on what holds (no data or schema change, one control-plane call per app), and the
   Trade-offs name the Service Bus topology case from both runbooks and its scope (`MMCA.Store/infra/OPERATIONS.md`,
   `MMCA.ADC/infra/OPERATIONS.md`).
5. The Rationale said a service that cannot reach its secrets or database fails JWKS before it fails a
   health probe. For the database the order is the reverse: the host migrates before it maps any endpoint
   (`UseMmcaServiceHostAsync`), every database check gates `/health/ready`
   (`AddDatabaseHealthChecks`), and `RsaJwksProvider` reads no database. Tier 1 catches that fault.

## Related
[ADR-057](057-expand-contract-schema-evolution-gate.md) (built on this model: revision-only rollback
is why every migration must be backward compatible one release back),
[ADR-030](030-startup-sole-migrator.md) (startup migration as sole migrator, the reason no schema
revert exists to automate), [ADR-025](025-startup-warmup-readiness.md) (the readiness gate that keeps
traffic off a cold revision during the rollout), [ADR-064](064-deploy-recency-gates.md) (the recency
gates that must be green before the rollout starts), [ADR-009](009-resilience-and-recovery-objectives.md)
(the drilled restore path that covers what revision rollback cannot),
[ADR-006](006-database-per-service.md) (per-service databases, so recovery blast radius is one
service), [ADR-062](062-slo-alerting-as-code.md) (post-deploy detection for regressions the smoke gate
misses).
