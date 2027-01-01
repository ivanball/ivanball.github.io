# ADR-057: Expand/Contract Schema Evolution Enforced as a CI Gate

## Status
Accepted (2026-07-28). Revised 2026-08-01: the diff now fails **closed** in both repos (the `|| true`
is gone and MMCA.Store's `build-and-test` checkout sets `fetch-depth: 0`), so the fail-open trade-off
recorded on acceptance is now history rather than current behavior. Revised 2026-09-19: the
combined-archive migration projects the pathspec carve-out described have been deleted (both repos
are per-module migration projects only), the guard steps are additionally gated on
`needs.changes.outputs.code`, MMCA.Helpdesk's CI now has four jobs and one of them applies a
migration in a generated seed app, and MMCA.Common now commits one real EF Core migration as a test
fixture. The decision itself is unchanged. Revised 2026-10-07: anchors refreshed after the v1.233.0 release, and the
Decision's MMCA.Store regex anchor corrected to the regex line. Revised 2026-10-21: the filter case of
an in-place index rebuild is attributed to the MMCA.ADC override marker rather than to MMCA.Store's
CONTRIBUTING (which documents INCLUDE columns only), and anchors refreshed. Revised 2026-10-26: the
guard in both repos now also flags `RenameColumn` and `RenameTable` (five operations, not three),
which both CONTRIBUTING files do not yet document; the rollback is described as skipping any app
whose newest revision is live; and anchors refreshed. Revised 2026-10-28: both CONTRIBUTING files
now document all five guarded operations (the renames included), so the written rule no longer lags
the guard; and the CONTRIBUTING anchors refreshed. Revised 2026-11-23: the docs-only `code` filter
is described as source classifies it (test-read Markdown counts as code, an unknown push range
fails safe), the same-release override case and a live marker that excuses a drop which is NOT safe
one release back are recorded, and anchors refreshed. Revised 2026-12-06: the guard fails closed on a
missing base ref before it diffs and takes the base from the checkout's all-branches fetch rather
than fetching it; the docs-only filter now leaves three ops-only repo files out of `code` and counts
coverage baselines only on a pull request; the 2026-11-30 per-handler inbox migrations are recorded
as an override case the INCLUDE-superset reasoning does not cover; MMCA.Helpdesk now runs the
model-drift gate but still not the shape guard; and anchors refreshed. Revised 2026-12-08: anchors
refreshed after the MMCA.ADC deploy workflow grew ahead of the migration and rollback steps. Revised
2026-12-18: anchors refreshed after both deploy workflows and both CONTRIBUTING files grew. Revised
2027-01-01: a redundant index dropped with no replacement is recorded as an override case, the
Markdown files a test reads are described as counting as code on a pull request only, and
MMCA.Helpdesk's CI is described with six jobs, three of which apply migrations and none of which
checks their shape.

## Context
ADR-030 decides **who** applies a migration: every service host runs `DatabaseInitStrategy = Migrate`
and self-applies its pending EF Core migrations at startup as the sole migrator, with no deploy-step
`sqlcmd` backstop (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). It says nothing about what **shape** a migration
may take.

That gap is load-bearing because production rollback is **revision-only**. When the post-deploy smoke
gate fails, the deploy rolls back each container app whose newest revision is not live, copying its
newest healthy, active earlier revision with `az containerapp revision copy --from-revision`
(`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). An
app whose newest revision is already serving all traffic is skipped, so a smoke failure on a fleet
that activated fully rolls nothing back (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`). For an app that is
rolled back, the copy reverts the **image** and nothing else:
the new revision already migrated the database on boot, and no down-migration runs. The previous
release therefore keeps serving traffic against the **new** schema, which is exactly the statement
both repos' CONTRIBUTING makes (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`).
A `DropColumn` shipped alongside the code that stopped reading it makes the rollback path a broken
release rather than a recovery.

The existing build-time gate does not cover this. `dotnet ef migrations has-pending-model-changes`
(`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`)
asserts a migration **exists** for every model change; it has no opinion on whether that migration is
survivable one release back. The gate below is the shape rule that ADR-030 left open. It arrived in
MMCA.ADC with the 2026-07-19 security/resilience/ops review batch (commit `adee5058`, PR #38) and was
ported to MMCA.Store on 2026-07-25 (commit `1dfdc991`, PR #52).

## Decision
Schema changes follow **expand/contract**, and a CI step enforces the contract half.

- **Expand now, contract later, as a written rule.** Adding nullable columns, new tables and new indexes is
  safe in any release; destructive operations belong to a LATER release, once no revision that reads the old
  shape can still be rolled back to. Both CONTRIBUTING files name the contract step as `DropColumn` /
  `DropTable` / `DropIndex` / `RenameColumn` / `RenameTable` (`MMCA.Store/CONTRIBUTING.md`,
  `MMCA.ADC/CONTRIBUTING.md`) and describe the guard with the same five operations (in those same two files),
  so the written rule matches what the guard below enforces.
- **A migration ADDED by a PR may not drop or rename without a marker.** The
  `Expand/contract migration guard (schema rollback safety)` step fails the build when a newly
  added migration's `Up()` matches
  `\.(DropColumn|DropTable|DropIndex|RenameColumn|RenameTable)\s*(<[^>]*>)?\s*\(` and the same `Up()`
  body does not carry the override marker (`MMCA.Store/.github/workflows/deploy.yml`, regex; `MMCA.ADC/.github/workflows/deploy.yml`, regex). Those five operations
  are the entire matched set. The renames are in it because EF emits them silently when a property or
  entity is renamed, and a rename breaks the old revision exactly like a drop (step comment
  `MMCA.Store/.github/workflows/deploy.yml` and `::error::` text; `MMCA.ADC/.github/workflows/deploy.yml`).
- **The marker's documented format is one comment line:**
  `// EXPAND-CONTRACT-OVERRIDE: <why this drop is safe one release back>`
  (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`). What the step actually
  enforces is looser: `grep -q 'EXPAND-CONTRACT-OVERRIDE'` over the `Up()` body
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so the
  token must appear inside `Up()`, but the `//` prefix, the colon and the reason text are convention,
  not validation.
- **"Added by this PR" means git-added, base-relative, path-scoped.** The step runs no fetch of its
  own: the PR base is already local from the `build-and-test` checkout, whose `fetch-depth: 0` brings
  every branch (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`). It first checks that
  `origin/<base_ref>` resolves, failing closed when it does not (Store, ADC),
  then runs `git diff --diff-filter=A --name-only "origin/<base_ref>...HEAD"` limited to
  `Source/Hosting/MMCA.Store.Migrations.SqlServer.*/Migrations/*.cs` (respectively
  `MMCA.ADC.Migrations.SqlServer.*`) (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). `*.Designer.cs` files are skipped explicitly
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
  the model snapshot is a modification rather than an addition so it never enters the list, and the
  dot before the wildcard means only per-module migration projects match. Today that is every
  migration project in both repos: `MMCA.Store.Migrations.SqlServer.{Catalog,Identity,Sales}` and
  `MMCA.ADC.Migrations.SqlServer.{Conference,Engagement,Identity,Notification}`
  (`MMCA.Store/Source/Hosting/`, `MMCA.ADC/Source/Hosting/`), so nothing in either tree sits outside
  the pathspec.
- **Only the `Up()` body is scanned.** The body is extracted with
  `awk '/protected override void Up\(/{flag=1} /protected override void Down\(/{flag=0} flag'`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), because
  every additive migration's `Down()` legitimately drops what `Up()` added and `Down()` never runs at
  startup: down-migration is explicit tooling only.
- **It is a merge gate, not a deploy gate.** The step lives in the `build-and-test` job, which both
  repos run only on `pull_request` (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`) and document as a required merge check
  (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`). Nothing re-checks the shape
  on the push to `main` that deploys. The step also carries the repo-wide change filter
  `if: needs.changes.outputs.code == 'true'`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), so a
  PR the `changes` job classifies as docs-only skips the guard entirely. That is not a hole: `code`
  starts false (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`)
  and the catch-all sets it true for any changed file the earlier cases do not claim (Store, ADC). Ordinary Markdown is ignored (Store, ADC), but on a `pull_request` a Markdown
  file a test reads sets it true (`PRIVACY.md`, `infra/OPERATIONS.md`, `Docs/ManualTestSuite/*.md`, plus
  `infra/DISASTER-RECOVERY.md` in MMCA.Store) (Store, ADC). Three non-Markdown
  ops-only repo files (`.github/CODEOWNERS`, `.github/dependabot.yml`, `.gitleaks.toml`) set nothing
  (Store, ADC), and `.github/coverage-baselines/*` sets it only on a `pull_request`
  (Store, ADC). An unknown push range or a failed range diff fails safe to
  `code=true` (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`). A PR that adds a migration `.cs`
  file reaches the catch-all, so it always sets `code` true and runs the guard.
- **The common legitimate override is an index rebuilt in place.** Adding INCLUDE columns emits a
  `DropIndex` immediately followed by a `CreateIndex` under the same name, which a one-release-back
  revision reads as a superset of what it expects (`MMCA.Store/CONTRIBUTING.md`; MMCA.ADC's
  CONTRIBUTING has no such paragraph). Adding a filter also drops and recreates the index under the
  same name within one migration, though not necessarily as adjacent operations. No CONTRIBUTING
  documents that case; ADR-095 does, for the soft-delete unique-index filter
  (`Website/docs-src/adr/095-soft-delete-unique-indexes.md`), and each marker argues it for
  its own index. The live markers say exactly that:
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260725133726_AddOutboxInboxRetentionIndexes.cs`
  (outbox pending index gains INCLUDE columns) and
  `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260720031638_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`
  (unique index dropped and recreated with an `[IsDeleted] = 0` filter, two
  `AddColumn` operations between them). The second legitimate case is an index replaced by
  a wider composite with the same leading column, reasoned out in
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260725044543_AddOrderStatusAndCreatedOnIndexes.cs`.
  A close relative is an index dropped with no replacement because an existing one already covers it:
  `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/Migrations/20261226150351_DropPointsEntryUserIndex.cs`
  drops `IX_PointsEntry_UserId`, and its marker argues that the unique index on
  `(UserId, ActivityType, SubjectKey)` starts with the same column and has the same filter, so the
  previous release's per-user read still seeks.
  The third case, named in both CONTRIBUTING files, is a drop that targets a table introduced in the same PR (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`): the revision a rollback returns to never read it.
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261027040614_HashGuestAccessToken.cs`
  stretches the same reasoning to a column and its index rather than a table, arguing that the
  migration adding them ships in the same release and was never deployed on its own.
  A fourth shape fits none of those three: a deliberate contract change kept readable one release
  back by a column default. The 2026-11-30 `InboxConsumerAndOutboxDeadLetters` migrations (MMCA.Common
  v1.324.0 keys the inbox per handler) replace the unique `IX_InboxMessages_MessageId` with a unique
  `IX_InboxMessages_MessageId_Consumer`, and the marker argues the previous release still works
  because its rows carry `Consumer = ''`, the column default. The same marker says the two outbox
  indexes recreated under their old names carry `DeadLetteredOn` in place of `RetryCount` among the
  included columns, so they are not a superset either
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261130200527_InboxConsumerAndOutboxDeadLetters.cs`, drops). Each of the seven migrations of that name in the two gated repos
  (four in MMCA.ADC, three in MMCA.Store) carries a marker; the eighth, in ungated MMCA.Helpdesk,
  carries none (see the adoption paragraph below). The INCLUDE-superset reasoning above does not cover this case;
  its safety rests on the argument each marker makes.
  The full set of live overrides is whatever a search for `EXPAND-CONTRACT-OVERRIDE` under each repo's
  `Source/Hosting/*/Migrations/` returns.

**Adoption is partial, and deliberately so at the deployed repos only.** MMCA.ADC and MMCA.Store both
run the gate, in identical form. **MMCA.Helpdesk does not have it**: none of its six CI jobs carries
an expand/contract step (`changes`, `build-and-test`, `integration-tests`, `template-smoke`,
`postgresql-canary` and `integration-canary` in `MMCA.Helpdesk/.github/workflows/ci.yml`). It does carry the other half
of the build-time check: `build-and-test` installs `dotnet-ef` and runs the
`has-pending-model-changes` model-drift gate over every SQL Server migrations project, commented as
mirroring MMCA.ADC and MMCA.Store, so a model change with no migration fails there,
while the shape of the migration is still unchecked. Three jobs also apply
migrations, all of them advisory (`continue-on-error`) and skipped on a docs-only pull request. A push
to `main` has no base ref for the `changes` job to compare with, so it counts as code and runs them.
`integration-tests` boots the real API host, whose `DatabaseInitStrategy` is `Migrate`, so the
migrations this repo commits are applied to throwaway SQL Server databases that the fixture drops
afterwards
(`MMCA.Helpdesk/Tests/Integration/MMCA.Helpdesk.Integration.Tests/Infrastructure/HelpdeskIntegrationTestFixture.cs`).
`integration-canary` runs `build/templates/canary-integration.ps1`, which generates an app, creates its
first migrations, adds a second business module with a first migration of its own, and runs the app's
integration tests against SQL Server
(`MMCA.Helpdesk/build/templates/canary-integration.ps1`).
`postgresql-canary` installs `dotnet-ef` and then runs
`build/templates/canary-postgresql.ps1`, which scaffolds an `InitialCreate` and applies
it against a real PostgreSQL service container
(`MMCA.Helpdesk/build/templates/canary-postgresql.ps1`). Together they prove
that the committed migrations apply to an empty database and that a generated app migrates on both
engines; none of them says anything about whether a migration is survivable one release back.
Helpdesk's own tree
already carries an unmarked `DropIndex` in an `Up()` body
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20260725121253_AddOutboxInboxRetentionIndexes.cs`),
and its `InboxConsumerAndOutboxDeadLetters` migration drops three indexes in `Up()` with no marker
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20261130191802_InboxConsumerAndOutboxDeadLetters.cs`). Both are consistent: Helpdesk has no deploy workflow and therefore no revision-rollback model to
protect. **MMCA.Common does not have it either, and cannot**: the framework ships no consumer-facing
migrations, and there is no `Migrations` directory anywhere in the repo. The one real EF Core
migration it commits is a test fixture, `CreateMigrationProofTable`
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/CreateMigrationProofTable.cs`),
a single additive `CreateTable` against the framework's SQLite context, kept in its own tiny library
outside the test assembly so that only tests naming that assembly as their migrations assembly ever
see it. Nothing a consumer deploys applies it. Consumer migrations still create the shared
`OutboxMessages` / `InboxMessages` tables the framework defines, so a framework-driven shape change
lands as an added migration in each consumer, which is where the gate sees it.

## Rationale
- **Rollback is one-way for schema, so the check belongs where the drop is still cheap.** The only
  moment a destructive migration can be reconsidered for free is the PR that adds it; after the deploy
  the options are roll forward or restore (ADR-009).
- **A grep is enough, and cheap enough to always run.** The gate needs no database, no EF invocation
  and no new tool; it is a diff plus two greps inside a job that already runs on every PR, so it costs
  seconds and cannot itself become a flaky gate.
- **An override that carries a reason beats a bypass label.** The marker lives in the migration file
  next to the operation it excuses, so the next reader of that migration gets the argument for why the
  drop was safe, rather than a green check whose reasoning died with the PR thread.
- **Up-only scanning keeps the false-positive rate at zero.** Every additive migration's `Down()`
  drops what it added; scanning both bodies would flag essentially every migration and the gate would
  be disabled within a week.
- **Invariant over discipline.** This is the same posture as the architecture fitness functions
  (ADR-015) and the integration-event schema rule (ADR-010): a compatibility convention that a code
  review is expected to catch is a convention that eventually ships broken.

## Trade-offs
- **Five operations, not a model of compatibility.** `AlterColumn` narrowing a type or flipping a
  column to NOT NULL, `DropForeignKey`, `DropPrimaryKey`, `DropSchema` and a raw
  `migrationBuilder.Sql("DROP ...")` all pass unflagged. The gate catches the common destructive
  shapes, not every one.
- **The marker is per-migration and unvalidated.** One occurrence anywhere in `Up()` exempts every
  destructive operation in that `Up()`, and nothing checks that the text after the token is a real
  reason, so the gate ultimately enforces "state a reason", not "have a good one". A live marker
  shows the limit: it exempts a contract step shipped in the SAME release as its expand step and says
  outright that a revision-only rollback of that release leaves Identity user queries failing until
  a roll-forward
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261117131307_DropUserDeviceMetadataColumns.cs`).
  The gate passes it because the marker is present; the marker records an accepted risk rather than
  a safety argument.
- **Added-only, and pull-request-only.** A destructive statement appended to a migration file that is
  already on `main` is a modification, not an addition, and is never scanned; neither is anything that
  reaches `main` without a PR.
- **The diff fails closed, and the checkout it depends on is elsewhere in the file.** Neither repo
  wraps the diff in `|| true` any more: a base ref missing after the checkout prints an `::error::`
  and exits 1 before any diff runs, and so does an unresolvable diff
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), and only a diff that resolves to an empty added
  list prints "No new migration files in this diff: expand/contract guard passes." and exits 0
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).
  Both `build-and-test` checkouts now set `fetch-depth: 0`
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
  so the two repos run the same step against the same git object graph. The residual cost is that the
  gate's correctness lives in another step's `with:` block, directly above the guard in MMCA.ADC but
  about 200 lines above it in MMCA.Store (the OpenAPI, coverage and EF steps sit between them): drop the `fetch-depth` and every PR reds on a step that
  has nothing to do with the change, which is the deliberate direction for that failure to point. As
  accepted (2026-07-28) this record described the opposite. The diff was `$(git diff ... || true)` and
  the MMCA.Store checkout was shallow, so the step passed vacuously on every run from 2026-07-25 to
  2026-07-28, a three-day window in which a required check reported green without ever evaluating a
  migration (`MMCA.Store/.github/workflows/deploy.yml`; the MMCA.ADC guard cites the same
  window at `MMCA.ADC/.github/workflows/deploy.yml`).
- **It gates the migration, not the application.** Nothing verifies that the previous release's code
  tolerates the new schema; an expand migration that adds a required column the old revision never
  writes is invisible to the gate.
- **Partial adoption is a real gap for the reference app.** MMCA.Helpdesk is the seed developers copy,
  and the rule it teaches by example today is the unmarked drop.

## Revision (2026-10-01)
No decision or rationale changed. The regex, the three-operation set and the fail-closed behavior are
unchanged. The one wording correction: in MMCA.Store the checkout now sits about 160 lines above the guard
rather than ninety.

## Revision (2026-10-06)
- No decision, rationale or behavior changed: the regex, the three-operation set, the `Up()`-only scan and the
  fail-closed diff are as recorded.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or behavior changed: the regex, the three-operation
set, the `Up()`-only scan, the fail-closed diff, the Markdown-only `code` filter and the revision-only
rollback are as recorded.

1. The Decision bullet's MMCA.Store regex citation pointed at the Designer-skip `case` block rather than the
   regex; it now points at the `grep -qE` line (`MMCA.Store/.github/workflows/deploy.yml`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or behavior changed: the regex, the three-operation
set, the `Up()`-only scan, the fail-closed diff, the Markdown-only `code` filter, the merge-check placement
and the revision-only rollback are as recorded, and the override markers and migration project sets still
hold.

1. The Decision bullet on in-place index rebuilds attributed both the INCLUDE-column case and the filter case
   to `MMCA.Store/CONTRIBUTING.md`; it covers INCLUDE columns only, and MMCA.ADC's CONTRIBUTING has no
   equivalent. The filter case is now attributed to ADR-095 and to the markers that argue it
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260720031638_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`),
   and the bullet no longer says the drop and recreate are adjacent for that case.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the `Up()`-only scan, the marker check, the fail-closed
diff, the Markdown-only `code` filter, the merge-check placement and the revision-only rollback are unchanged.
What moved is the matched set (both guards now match five operations rather than three), and the rollback's
reporting in MMCA.ADC.

1. The guard regex in both repos is now
   `\.(DropColumn|DropTable|DropIndex|RenameColumn|RenameTable)\s*(<[^>]*>)?\s*\(`
   (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`),
   added on 2026-10-24 (MMCA.Store commit `4ee4e912`, PR #224; MMCA.ADC commit `9004ce8dd`, PR #290).
   The step comments (Store, ADC) and the `::error::` text (Store, ADC) give the reason: EF emits a rename silently, and a rename breaks the one-release-back
   revision exactly like a drop. The Decision bullet now names five operations, and the Trade-offs
   bullet no longer lists `RenameColumn` among the shapes that pass unflagged. The earlier revisions'
   statements that the three-operation set is unchanged stay as recorded on their dates.
2. Both CONTRIBUTING files still name only `DropColumn` / `DropTable` / `DropIndex`, both as the
   contract step and in the guard description (`MMCA.Store/CONTRIBUTING.md`; `MMCA.ADC/CONTRIBUTING.md`), so the documented rule lags the five operations the guard
   enforces. The Decision's first bullet now records that gap, and its second bullet's heading names
   renames alongside drops.
3. The Context paragraph said a smoke failure rolls every container app back. Both rollbacks skip an app whose
   newest revision is already live, so a smoke failure on a fleet that activated fully rolls nothing back
   (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`); the paragraph now
   says so. For an app that is rolled back the copy is still revision-only. In MMCA.ADC the rollback also
   gained per-app counters, a "no candidate revision" message and an always-printed summary line, on
   2026-10-23 (commit `f61e9ecda`, PR #289).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the five-operation regex
(`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), the
`Up()`-only scan, the marker check, the fail-closed diff, the merge-check placement and the
revision-only rollback are unchanged. What moved is the documentation in both CONTRIBUTING files.

1. Both CONTRIBUTING files now name `RenameColumn` and `RenameTable` alongside the three drops, both
   as the contract step (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`) and in the
   guard description (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`), added on
   2026-10-26 (MMCA.Store commit `013358fa`, PR #230; MMCA.ADC commit `73922be24`, PR #298). The
   Decision's first bullet no longer records a gap between the written rule and the guard. The
   2026-10-26 revision's item 2 and Status sentence stay as recorded on that date.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the five-operation regex, the `Up()`-only scan, the marker
check, the fail-closed diff, the merge-check placement, the revision-only rollback with its live-app skip, the
absence of a deploy-time `sqlcmd` backstop and the adoption picture are unchanged. What moved is the wording
of the change filter and two override cases the Decision did not record.

1. The Decision said `code` goes false only when every changed file is Markdown. The classifier
   starts `code=false`, sets it true for any non-Markdown file and also for the Markdown files a test
   reads (`PRIVACY.md`, `infra/OPERATIONS.md`, `Docs/ManualTestSuite/*.md`, and in MMCA.Store
   `infra/DISASTER-RECOVERY.md`) (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`), and an unknown push range or failed
   range diff fails safe to `code=true` (Store, ADC). The bullet now says so;
   a PR adding a migration `.cs` file still always runs the guard.
2. Both CONTRIBUTING files allow the marker for a drop that targets a table introduced in the
   same PR (`MMCA.Store/CONTRIBUTING.md`, `MMCA.ADC/CONTRIBUTING.md`), and
   `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261027040614_HashGuestAccessToken.cs`
   extends that reasoning to a column and index added in the same, never separately deployed, release.
   The override bullet now names it as the third legitimate case and counts the marked migration
   files (11 in MMCA.ADC, 8 in MMCA.Store).
3. `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261117131307_DropUserDeviceMetadataColumns.cs`
   carries a marker on a contract step shipped in the same release as its expand step and states
   that a revision-only rollback leaves Identity user queries failing until a roll-forward. The
   Trade-offs bullet on the unvalidated marker now cites it as the live case of "state a reason",
   not "have a good one".
4. The 2026-10-26 revision credited the per-app counters, the "no candidate revision" message and
   the summary line to MMCA.ADC only. MMCA.Store's rollback has carried all three since 2026-10-19
   (commit `ce6ff7a5`, PR #213) (`MMCA.Store/.github/workflows/deploy.yml`; MMCA.ADC `MMCA.ADC/.github/workflows/deploy.yml`); this corrects that
   omission rather than recording a code change. The MMCA.ADC guard step's
   comment cites the same 2026-07-25 to 2026-07-28 vacuous window as MMCA.Store's checkout
   (`MMCA.ADC/.github/workflows/deploy.yml`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the `Up()`-only
scan, the fail-closed diff, the merge-check placement, the revision-only rollback with its live-app skip and
the absence of a deploy-time `sqlcmd` backstop are unchanged. What moved is how the guard obtains its base,
the classification in the docs-only filter, one override case the Decision did not record, and the
MMCA.Helpdesk adoption picture.

1. The Decision said the step fetches the PR base. Neither guard fetches: the base comes from the
   checkout's all-branches `fetch-depth: 0` (`MMCA.Store/.github/workflows/deploy.yml`; `MMCA.ADC/.github/workflows/deploy.yml`), and a new check ahead of
   the diff fails closed with an `::error::` when `origin/<base>` does not resolve (Store, ADC). The Decision bullet and the Trade-offs fail-closed bullet now say so.
2. The docs-only `code` filter no longer sets `code` for every non-Markdown file:
   `.github/CODEOWNERS`, `.github/dependabot.yml` and `.gitleaks.toml` set nothing
   (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`), and
   `.github/coverage-baselines/*` sets it only on a `pull_request` (Store, ADC). A migration `.cs` file still reaches the catch-all (Store, ADC), so the
   guard still runs on every PR that adds one; the Decision bullet now describes the classifier as it
   stands.
3. The 2026-11-30 `InboxConsumerAndOutboxDeadLetters` migrations (three in MMCA.Store, four in
   MMCA.ADC) each carry a marker for a change none of the three recorded cases covers: a unique
   index replaced by a different unique key, kept compatible one release back by a `Consumer = ''`
   column default, plus two outbox indexes recreated with one INCLUDE column swapped rather than
   added
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261130200527_InboxConsumerAndOutboxDeadLetters.cs`, `DropIndex`). The override bullet now records it as a fourth case and
   counts the marked files: 15 in MMCA.ADC and 11 in MMCA.Store (MMCA.Helpdesk has none).
4. MMCA.Helpdesk's `build-and-test` now installs `dotnet-ef` and runs the `has-pending-model-changes`
   model-drift gate (`MMCA.Helpdesk/.github/workflows/ci.yml`). It still has no
   expand/contract step in any of its four jobs; the adoption paragraph now records the model-drift
   half.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the `Up()`-only
scan, the revision-only rollback with its live-app skip and the absence of a deploy-time `sqlcmd` backstop are
unchanged in both repos. What moved is the MMCA.ADC deploy workflow, which grew ahead of its migration and
rollback steps.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the
`Up()`-only scan, the fail-closed diff, the docs-only filter, the revision-only rollback with its
live-app skip and the absence of a deploy-time `sqlcmd` backstop are unchanged in both repos. What
moved is the deploy phase of both `deploy.yml` files, the schema section of both CONTRIBUTING files
and the ADR-095 bullet the Decision cites.

1. The override marker counts still hold as cited (15 migration files in MMCA.ADC, 11 in MMCA.Store), and
   `MMCA.ADC/CONTRIBUTING.md` still has no in-place rebuild paragraph.

## Revision (2027-01-01)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the
`Up()`-only scan, the fail-closed diff, the merge-check placement and the revision-only rollback are
unchanged in both repos. What moved is one override case the Decision did not record, the event
condition on one arm of the docs-only filter, and the MMCA.Helpdesk CI picture.

1. `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/Migrations/20261226150351_DropPointsEntryUserIndex.cs`
   carries a marker for dropping `IX_PointsEntry_UserId` with no replacement, because the existing
   unique `(UserId, ActivityType, SubjectKey)` index covers the same read. The override bullet now
   records it beside the wider-composite case, and says how to list the live markers instead of
   counting them.
2. The Markdown files a test reads set `code` true only when the event is a `pull_request`, the same
   condition as the coverage baselines (the `changes` job in `MMCA.Store/.github/workflows/deploy.yml`
   and `MMCA.ADC/.github/workflows/deploy.yml`). The Decision bullet now says so. The guard is
   unaffected, because `build-and-test` runs only on a `pull_request`.
3. `MMCA.Helpdesk/.github/workflows/ci.yml` has six jobs, adding `integration-tests` and
   `integration-canary` to the four recorded before, and three of them apply migrations rather than
   one. `integration-tests` applies the migrations this repo commits. None of the six carries an
   expand/contract step, so the adoption conclusion stands; the adoption paragraph now describes the
   jobs as they are.

## Related
ADR-030 (decides that each service self-applies its migrations at startup, which is precisely why a
rolled-back revision meets the new schema; this ADR constrains what those migrations may contain),
ADR-006 (database-per-service bounds a bad migration to one service's database), ADR-009 (a drilled
restore is the backstop when a schema change cannot be rolled forward), ADR-010 (the message-contract
sibling: additive changes stay compatible, breaking ones need a parallel path), ADR-015 (the
invariant-over-discipline posture this gate applies to schema).
