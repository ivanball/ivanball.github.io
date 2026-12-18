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
2026-12-18: anchors refreshed after both deploy workflows and both CONTRIBUTING files grew.

## Context
ADR-030 decides **who** applies a migration: every service host runs `DatabaseInitStrategy = Migrate`
and self-applies its pending EF Core migrations at startup as the sole migrator, with no deploy-step
`sqlcmd` backstop (`MMCA.Store/.github/workflows/deploy.yml:1991-2001`,
`MMCA.ADC/.github/workflows/deploy.yml:2278-2290`). It says nothing about what **shape** a migration
may take.

That gap is load-bearing because production rollback is **revision-only**. When the post-deploy smoke
gate fails, the deploy rolls back each container app whose newest revision is not live, copying its
newest healthy, active earlier revision with `az containerapp revision copy --from-revision`
(`MMCA.Store/.github/workflows/deploy.yml:2223`, `MMCA.ADC/.github/workflows/deploy.yml:2472`). An
app whose newest revision is already serving all traffic is skipped, so a smoke failure on a fleet
that activated fully rolls nothing back (`MMCA.Store/.github/workflows/deploy.yml:2192-2200`,
`:2202-2213`; `MMCA.ADC/.github/workflows/deploy.yml:2440-2445`, `:2449-2457`). For an app that is
rolled back, the copy reverts the **image** and nothing else:
the new revision already migrated the database on boot, and no down-migration runs. The previous
release therefore keeps serving traffic against the **new** schema, which is exactly the statement
both repos' CONTRIBUTING makes (`MMCA.Store/CONTRIBUTING.md:60-64`, `MMCA.ADC/CONTRIBUTING.md:60-65`).
A `DropColumn` shipped alongside the code that stopped reading it makes the rollback path a broken
release rather than a recovery.

The existing build-time gate does not cover this. `dotnet ef migrations has-pending-model-changes`
(`MMCA.Store/.github/workflows/deploy.yml:521-535`, `MMCA.ADC/.github/workflows/deploy.yml:602-617`)
asserts a migration **exists** for every model change; it has no opinion on whether that migration is
survivable one release back. The gate below is the shape rule that ADR-030 left open. It arrived in
MMCA.ADC with the 2026-07-19 security/resilience/ops review batch (commit `adee5058`, PR #38) and was
ported to MMCA.Store on 2026-07-25 (commit `1dfdc991`, PR #52).

## Decision
Schema changes follow **expand/contract**, and a CI step enforces the contract half.

- **Expand now, contract later, as a written rule.** Adding nullable columns, new tables and new
  indexes is safe in any release; destructive operations belong to a LATER release, once no revision
  that reads the old shape can still be rolled back to. Both CONTRIBUTING files name the contract step
  as `DropColumn` / `DropTable` / `DropIndex` / `RenameColumn` / `RenameTable`
  (`MMCA.Store/CONTRIBUTING.md:66-70`, `MMCA.ADC/CONTRIBUTING.md:67-70`) and describe the guard with
  the same five operations (`MMCA.Store/CONTRIBUTING.md:72-76`, op list `:74`;
  `MMCA.ADC/CONTRIBUTING.md:72-77`, op list `:74`), so the written rule matches what the guard below
  enforces.
- **A migration ADDED by a PR may not drop or rename without a marker.** The
  `Expand/contract migration guard (schema rollback safety)` step fails the build when a newly
  added migration's `Up()` matches
  `\.(DropColumn|DropTable|DropIndex|RenameColumn|RenameTable)\s*(<[^>]*>)?\s*\(` and the same `Up()`
  body does not carry the override marker (`MMCA.Store/.github/workflows/deploy.yml:537-595`, regex
  at `:587`; `MMCA.ADC/.github/workflows/deploy.yml:360-414`, regex at `:406`). Those five operations
  are the entire matched set. The renames are in it because EF emits them silently when a property or
  entity is renamed, and a rename breaks the old revision exactly like a drop (step comment
  `MMCA.Store/.github/workflows/deploy.yml:542-543` and `::error::` text `:589`;
  `MMCA.ADC/.github/workflows/deploy.yml:365-366` and `:408`).
- **The marker's documented format is one comment line:**
  `// EXPAND-CONTRACT-OVERRIDE: <why this drop is safe one release back>`
  (`MMCA.Store/CONTRIBUTING.md:78-80`, `MMCA.ADC/CONTRIBUTING.md:79-81`). What the step actually
  enforces is looser: `grep -q 'EXPAND-CONTRACT-OVERRIDE'` over the `Up()` body
  (`MMCA.Store/.github/workflows/deploy.yml:588`, `MMCA.ADC/.github/workflows/deploy.yml:407`), so the
  token must appear inside `Up()`, but the `//` prefix, the colon and the reason text are convention,
  not validation.
- **"Added by this PR" means git-added, base-relative, path-scoped.** The step runs no fetch of its
  own: the PR base is already local from the `build-and-test` checkout, whose `fetch-depth: 0` brings
  every branch (`MMCA.Store/.github/workflows/deploy.yml:336-339`, `:561-563`;
  `MMCA.ADC/.github/workflows/deploy.yml:355-357`, `:379-380`). It first checks that
  `origin/<base_ref>` resolves, failing closed when it does not (Store `:564-567`, ADC `:381-384`),
  then runs `git diff --diff-filter=A --name-only "origin/<base_ref>...HEAD"` limited to
  `Source/Hosting/MMCA.Store.Migrations.SqlServer.*/Migrations/*.cs` (respectively
  `MMCA.ADC.Migrations.SqlServer.*`) (`MMCA.Store/.github/workflows/deploy.yml:571-572`,
  `MMCA.ADC/.github/workflows/deploy.yml:390-391`). `*.Designer.cs` files are skipped explicitly
  (`MMCA.Store/.github/workflows/deploy.yml:583-585`, `MMCA.ADC/.github/workflows/deploy.yml:402-404`),
  the model snapshot is a modification rather than an addition so it never enters the list, and the
  dot before the wildcard means only per-module migration projects match. Today that is every
  migration project in both repos: `MMCA.Store.Migrations.SqlServer.{Catalog,Identity,Sales}` and
  `MMCA.ADC.Migrations.SqlServer.{Conference,Engagement,Identity,Notification}`
  (`MMCA.Store/Source/Hosting/`, `MMCA.ADC/Source/Hosting/`), so nothing in either tree sits outside
  the pathspec.
- **Only the `Up()` body is scanned.** The body is extracted with
  `awk '/protected override void Up\(/{flag=1} /protected override void Down\(/{flag=0} flag'`
  (`MMCA.Store/.github/workflows/deploy.yml:586`, `MMCA.ADC/.github/workflows/deploy.yml:405`), because
  every additive migration's `Down()` legitimately drops what `Up()` added and `Down()` never runs at
  startup: down-migration is explicit tooling only.
- **It is a merge gate, not a deploy gate.** The step lives in the `build-and-test` job, which both
  repos run only on `pull_request` (`MMCA.Store/.github/workflows/deploy.yml:326`,
  `MMCA.ADC/.github/workflows/deploy.yml:349`) and document as a required merge check
  (`MMCA.Store/CONTRIBUTING.md:37-38`, `MMCA.ADC/CONTRIBUTING.md:37-38`). Nothing re-checks the shape
  on the push to `main` that deploys. The step also carries the repo-wide change filter
  `if: needs.changes.outputs.code == 'true'`
  (`MMCA.Store/.github/workflows/deploy.yml:538`, `MMCA.ADC/.github/workflows/deploy.yml:361`), so a
  PR the `changes` job classifies as docs-only skips the guard entirely. That is not a hole: `code`
  starts false (`MMCA.Store/.github/workflows/deploy.yml:223`, `MMCA.ADC/.github/workflows/deploy.yml:218`)
  and the catch-all sets it true for any changed file the earlier cases do not claim (Store `:251`,
  ADC `:244`). Ordinary Markdown is ignored (Store `:244`, ADC `:235`), but a Markdown file a test
  reads sets it true (`PRIVACY.md`, `infra/OPERATIONS.md`, `Docs/ManualTestSuite/*.md`, plus
  `infra/DISASTER-RECOVERY.md` in MMCA.Store) (Store `:243`, ADC `:234`). Three non-Markdown
  ops-only repo files (`.github/CODEOWNERS`, `.github/dependabot.yml`, `.gitleaks.toml`) set nothing
  (Store `:246`, ADC `:238`), and `.github/coverage-baselines/*` sets it only on a `pull_request`
  (Store `:249-250`, ADC `:242-243`). An unknown push range or a failed range diff fails safe to
  `code=true` (`MMCA.Store/.github/workflows/deploy.yml:163-171`, `:174-183`;
  `MMCA.ADC/.github/workflows/deploy.yml:145-156`, `:159-170`). A PR that adds a migration `.cs`
  file reaches the catch-all, so it always sets `code` true and runs the guard.
- **The common legitimate override is an index rebuilt in place.** Adding INCLUDE columns emits a
  `DropIndex` immediately followed by a `CreateIndex` under the same name, which a one-release-back
  revision reads as a superset of what it expects (`MMCA.Store/CONTRIBUTING.md:82-84`; MMCA.ADC's
  CONTRIBUTING has no such paragraph). Adding a filter also drops and recreates the index under the
  same name within one migration, though not necessarily as adjacent operations. No CONTRIBUTING
  documents that case; ADR-095 does, for the soft-delete unique-index filter
  (`Website/docs-src/adr/095-soft-delete-unique-indexes.md:148-155`), and each marker argues it for
  its own index. The live markers say exactly that:
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260725133726_AddOutboxInboxRetentionIndexes.cs:13-17`
  (outbox pending index gains INCLUDE columns) and
  `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260720031638_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs:14-17`
  (unique index dropped at `:18` and recreated with an `[IsDeleted] = 0` filter at `:37-43`, two
  `AddColumn` operations between them). The second legitimate case is an index replaced by
  a wider composite with the same leading column, reasoned out in
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260725044543_AddOrderStatusAndCreatedOnIndexes.cs:13-17`.
  The third case, named in both CONTRIBUTING files, is a drop that targets a table introduced in the same PR (`MMCA.Store/CONTRIBUTING.md:75-76`,
  `MMCA.ADC/CONTRIBUTING.md:76-77`): the revision a rollback returns to never read it.
  `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261027040614_HashGuestAccessToken.cs:13-18`
  stretches the same reasoning to a column and its index rather than a table, arguing that the
  migration adding them ships in the same release and was never deployed on its own.
  A fourth shape fits none of those three: a deliberate contract change kept readable one release
  back by a column default. The 2026-11-30 `InboxConsumerAndOutboxDeadLetters` migrations (MMCA.Common
  v1.324.0 keys the inbox per handler) replace the unique `IX_InboxMessages_MessageId` with a unique
  `IX_InboxMessages_MessageId_Consumer`, and the marker argues the previous release still works
  because its rows carry `Consumer = ''`, the column default. The same marker says the two outbox
  indexes recreated under their old names carry `DeadLetteredOn` in place of `RetryCount` among the
  included columns, so they are not a superset either
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261130200527_InboxConsumerAndOutboxDeadLetters.cs:14-23`,
  drops at `:24`, `:29`, `:34`). Each of the seven migrations of that name in the two gated repos
  (four in MMCA.ADC, three in MMCA.Store) carries a marker; the eighth, in ungated MMCA.Helpdesk,
  carries none (see the adoption paragraph below). The INCLUDE-superset reasoning above does not cover this case;
  its safety rests on the argument each marker makes.
  Override markers sit in 15 MMCA.ADC and 11 MMCA.Store migration files today.

**Adoption is partial, and deliberately so at the deployed repos only.** MMCA.ADC and MMCA.Store both
run the gate, in identical form. **MMCA.Helpdesk does not have it**: none of its four CI jobs carries
an expand/contract step (`changes` at `MMCA.Helpdesk/.github/workflows/ci.yml:32`, `build-and-test`
at `:74`, `template-smoke` at `:213`, `postgresql-canary` at `:251`). It does carry the other half
of the build-time check: `build-and-test` installs `dotnet-ef` (`:171-180`) and runs the
`has-pending-model-changes` model-drift gate over every SQL Server migrations project, commented as
mirroring MMCA.ADC and MMCA.Store (`:182-197`), so a model change with no migration fails there,
while the shape of the migration is still unchecked. One job also runs migrations:
`postgresql-canary` installs `dotnet-ef` (`:293-304`) and then runs
`build/templates/canary-postgresql.ps1` (`:314-318`), which scaffolds an `InitialCreate` and applies
it against a real PostgreSQL service container
(`MMCA.Helpdesk/build/templates/canary-postgresql.ps1:197`, `:222`). That proves a generated seed
app migrates on a second engine; it says nothing about the shape of migrations this repo commits.
Helpdesk's own tree
already carries an unmarked `DropIndex` in an `Up()` body
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20260725121253_AddOutboxInboxRetentionIndexes.cs:13-16`),
and its `InboxConsumerAndOutboxDeadLetters` migration drops three indexes in `Up()` with no marker
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20261130191802_InboxConsumerAndOutboxDeadLetters.cs:14`,
`:19`, `:24`). Both are consistent: Helpdesk has no deploy workflow and therefore no revision-rollback model to
protect. **MMCA.Common does not have it either, and cannot**: the framework ships no consumer-facing
migrations, and there is no `Migrations` directory anywhere in the repo. The one real EF Core
migration it commits is a test fixture, `CreateMigrationProofTable`
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/CreateMigrationProofTable.cs:22-48`),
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
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261117131307_DropUserDeviceMetadataColumns.cs:17-21`).
  The gate passes it because the marker is present; the marker records an accepted risk rather than
  a safety argument.
- **Added-only, and pull-request-only.** A destructive statement appended to a migration file that is
  already on `main` is a modification, not an addition, and is never scanned; neither is anything that
  reaches `main` without a PR.
- **The diff fails closed, and the checkout it depends on is elsewhere in the file.** Neither repo
  wraps the diff in `|| true` any more: a base ref missing after the checkout prints an `::error::`
  and exits 1 before any diff runs, and so does an unresolvable diff
  (`MMCA.Store/.github/workflows/deploy.yml:560-575`,
  `MMCA.ADC/.github/workflows/deploy.yml:378-394`), and only a diff that resolves to an empty added
  list prints "No new migration files in this diff: expand/contract guard passes." and exits 0
  (`MMCA.Store/.github/workflows/deploy.yml:576-579`, `MMCA.ADC/.github/workflows/deploy.yml:395-398`).
  Both `build-and-test` checkouts now set `fetch-depth: 0`
  (`MMCA.Store/.github/workflows/deploy.yml:330-340`, `MMCA.ADC/.github/workflows/deploy.yml:353-358`),
  so the two repos run the same step against the same git object graph. The residual cost is that the
  gate's correctness lives in another step's `with:` block, directly above the guard in MMCA.ADC but
  about 200 lines above it in MMCA.Store (the OpenAPI, coverage and EF steps sit between them): drop the `fetch-depth` and every PR reds on a step that
  has nothing to do with the change, which is the deliberate direction for that failure to point. As
  accepted (2026-07-28) this record described the opposite. The diff was `$(git diff ... || true)` and
  the MMCA.Store checkout was shallow, so the step passed vacuously on every run from 2026-07-25 to
  2026-07-28, a three-day window in which a required check reported green without ever evaluating a
  migration (`MMCA.Store/.github/workflows/deploy.yml:332-335`; the MMCA.ADC guard cites the same
  window at `MMCA.ADC/.github/workflows/deploy.yml:387-389`).
- **It gates the migration, not the application.** Nothing verifies that the previous release's code
  tolerates the new schema; an expand migration that adds a required column the old revision never
  writes is invisible to the gate.
- **Partial adoption is a real gap for the reference app.** MMCA.Helpdesk is the seed developers copy,
  and the rule it teaches by example today is the unmarked drop.

## Revision (2026-10-01)
No decision or rationale changed. Both `deploy.yml` files grew, so every workflow citation is
re-anchored to the current lines: the startup-migrate note (`MMCA.Store/.github/workflows/deploy.yml:1366-1373`,
`MMCA.ADC/.github/workflows/deploy.yml:1474-1484`), the rollback call (Store `:1551`, ADC `:1640`), the
model-drift gate (Store `:411-425`, ADC `:430-444`), the guard step (Store `:427-478`, ADC `:234-282`)
with its diff, Designer skip, `Up()` extraction, regex and marker lines, the `pull_request` condition
(Store `:257`, ADC `:225`), the Markdown-only `code` filter (Store `:189-190`, ADC `:138-139`) and the
`fetch-depth: 0` checkouts (Store `:261-267`, ADC `:229-232`). The regex, the three-operation set and
the fail-closed behavior are unchanged. The one wording correction: in MMCA.Store the checkout now sits
about 160 lines above the guard rather than ninety.

## Revision (2026-10-06)
- No decision, rationale or behavior changed: the regex, the three-operation set, the `Up()`-only scan and
  the fail-closed diff are as recorded. Both `deploy.yml` files grew again, so the live-section anchors
  moved. MMCA.Store: guard step `:430-481` (diff `:457-458`, Designer skip `:469-471`, `Up()`
  extraction `:472`, regex `:473`, marker `:474`, fail-closed `:454-461`, empty list `:462-465`),
  `pull_request` condition `:260`, checkout `:264-270` with the vacuous-window comment at `:266-269`,
  step filter `:431`, Markdown-only filter `:192-193`, model-drift gate `:414-428`, startup-migrate
  note `:1421-1429`, rollback `:1606`. MMCA.ADC: model-drift gate `:435-449`, startup-migrate note
  `:1550-1559`, rollback `:1715`.
- The 2026-10-01 revision's statement that every workflow citation was re-anchored no longer holds for
  the lines it lists; those anchors stay as recorded on that date, and the current lines are above.
- Every anchor in the live sections was re-verified against current source on 2026-10-06; the MMCA.ADC
  guard-step anchors (`:225`, `:229-232`, `:234-282`, `:258-259`, `:270-275`, `:253-266`,
  `:138-139`) still hold.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or behavior changed: the regex, the
three-operation set, the `Up()`-only scan, the fail-closed diff, the Markdown-only `code` filter and
the revision-only rollback are as recorded. MMCA.Store's `deploy.yml` grew by one line above the
`build-and-test` job and shrank above the deploy phase, and MMCA.ADC's moved below its guard step, so
the live-section anchors moved again.

1. The Decision bullet's MMCA.Store regex anchor pointed at the Designer-skip `case` block rather than
   the regex; it now points at the `grep -qE` line (`MMCA.Store/.github/workflows/deploy.yml:474`).
   The 2026-10-06 revision's statement that every live-section anchor was re-verified on that date no
   longer holds for the lines listed below; those anchors stay as recorded there.
2. Anchors re-verified against current source: MMCA.Store guard step
   `MMCA.Store/.github/workflows/deploy.yml:431-482` (step filter `:432`, fail-closed `:454-462`,
   diff `:458-459`, empty list `:463-466`, Designer skip `:470-472`, `Up()` extraction `:473`, regex
   `:474`, marker `:475`), `pull_request` condition `:261`, checkout `:265-271` with the
   vacuous-window comment at `:267-270`, model-drift gate `:415-429`, startup-migrate note
   `:1308-1316`, rollback `:1493`; the Markdown-only filter `:192-193` still holds. MMCA.ADC:
   model-drift gate `MMCA.ADC/.github/workflows/deploy.yml:437-452`, startup-migrate note
   `:1442-1451`, rollback `:1607`; the guard-step anchors (`:225`, `:229-232`, `:234-282`,
   `:253-266`, `:258-259`, `:270-275`) and the Markdown-only filter `:138-139` still hold.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale or behavior changed: the regex, the
three-operation set, the `Up()`-only scan, the fail-closed diff, the Markdown-only `code` filter, the
merge-check placement and the revision-only rollback are as recorded, and the override markers and
migration project sets still hold. The deploy-phase anchors in both `deploy.yml` files, the MMCA.ADC
model-drift gate and both CONTRIBUTING files moved.

1. The Decision bullet on in-place index rebuilds attributed both the INCLUDE-column case and the
   filter case to `MMCA.Store/CONTRIBUTING.md:76-78` (that paragraph now sits at `:78-80`); it covers
   INCLUDE columns only, and MMCA.ADC's CONTRIBUTING has no equivalent. The filter case is now
   attributed to ADR-095 and to the markers that argue it
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260720031638_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs:14-17`),
   and the bullet no longer says the drop and recreate are adjacent for that case (`:18`, `:37`).
2. Anchors re-verified against current source: the startup-migrate note
   `MMCA.Store/.github/workflows/deploy.yml:1337-1347` and `MMCA.ADC/.github/workflows/deploy.yml:1456-1469`
   (no deploy-phase step invokes `sqlcmd`; its only uses are in the integration-test job, the
   install at Store `:622`, ADC `:677` and the SQL Server wait at Store `:644`, ADC `:697`),
   rollback Store `:1530`, ADC `:1625`, MMCA.ADC model-drift gate `:450-465` (MMCA.Store `:415-429`
   still holds), the rollback statement `MMCA.Store/CONTRIBUTING.md:58-61` and
   `MMCA.ADC/CONTRIBUTING.md:58-61`, the expand/contract bullets `:63-66` in both, the marker block
   `:74-76` in both, the in-place rebuild paragraph `MMCA.Store/CONTRIBUTING.md:78-80`; the merge check
   `:37-38` in both, the MMCA.Store guard-step anchors (`:431-482`, `:432`, `:458-459`, `:470-475`,
   `:261`, `:265-271`, `:192-193`) and the MMCA.ADC guard-step anchors (`:225`, `:229-232`,
   `:234-282`, `:258-259`, `:270-275`, `:138-139`) still hold.

## Revision (2026-10-26)
Re-verified against current source. The decision, the `Up()`-only scan, the marker check, the
fail-closed diff, the Markdown-only `code` filter, the merge-check placement and the revision-only
rollback are unchanged. What moved is the matched set (both guards now match five operations rather
than three), the rollback's reporting in MMCA.ADC, and the guard-step and rollback anchors in both
repos.

1. The guard regex in both repos is now
   `\.(DropColumn|DropTable|DropIndex|RenameColumn|RenameTable)\s*(<[^>]*>)?\s*\(`
   (`MMCA.Store/.github/workflows/deploy.yml:475`, `MMCA.ADC/.github/workflows/deploy.yml:275`),
   added on 2026-10-24 (MMCA.Store commit `4ee4e912`, PR #224; MMCA.ADC commit `9004ce8dd`, PR #290).
   The step comments (Store `:436-437`, ADC `:239-240`) and the `::error::` text (Store `:477`, ADC
   `:277`) give the reason: EF emits a rename silently, and a rename breaks the one-release-back
   revision exactly like a drop. The Decision bullet now names five operations, and the Trade-offs
   bullet no longer lists `RenameColumn` among the shapes that pass unflagged. The earlier revisions'
   statements that the three-operation set is unchanged stay as recorded on their dates.
2. Both CONTRIBUTING files still name only `DropColumn` / `DropTable` / `DropIndex`, both as the
   contract step and in the guard description (`MMCA.Store/CONTRIBUTING.md:66`, `:70`;
   `MMCA.ADC/CONTRIBUTING.md:66`, `:70`), so the documented rule lags the five operations the guard
   enforces. The Decision's first bullet now records that gap, and its second bullet's heading names
   renames alongside drops.
3. The Context paragraph said a smoke failure rolls every container app back. Both rollbacks skip an
   app whose newest revision is already live, so a smoke failure on a fleet that activated fully
   rolls nothing back (`MMCA.Store/.github/workflows/deploy.yml:1504-1508`, `:1517-1520`;
   `MMCA.ADC/.github/workflows/deploy.yml:1602-1604`, `:1608-1615`); the paragraph now says so. For an
   app that is rolled back the copy is still revision-only. In MMCA.ADC the rollback also gained
   per-app counters (`:1606`), a "no candidate revision" message (`:1639-1640`) and an always-printed
   summary line (`:1651`), on 2026-10-23 (commit `f61e9ecda`, PR #289), which moved its
   `revision copy` call from `:1625` to `:1631`.
4. Anchors re-verified against current source: MMCA.Store guard step
   `MMCA.Store/.github/workflows/deploy.yml:431-483` (step filter `:432`, fail-closed `:454-463`, diff
   `:459-460`, empty list `:464-467`, Designer skip `:471-473`, `Up()` extraction `:474`, regex `:475`,
   marker `:476`), startup-migrate note `:1338-1348`, rollback `:1531`; MMCA.ADC guard step
   `MMCA.ADC/.github/workflows/deploy.yml:234-283` (step filter `:235`, fail-closed `:252-263`, diff
   `:259-260`, empty list `:264-267`, Designer skip `:271-273`, `Up()` extraction `:274`, regex `:275`,
   marker `:276`), model-drift gate `:451-466`, startup-migrate note `:1457-1470`, rollback `:1631`.
   MMCA.Store's model-drift gate `:415-429`, `pull_request` condition `:261`, checkout `:265-271`
   (vacuous-window comment `:267-270`) and Markdown-only filter `:192-193`, MMCA.ADC's `:225`,
   `:229-232` and `:138-139`, and the CONTRIBUTING anchors (`:37-38`, `:58-61`, `:63-66`, `:74-76` in
   both, `MMCA.Store/CONTRIBUTING.md:78-80`) still hold. The MMCA.ADC fail-closed anchor changed
   scope rather than shifting: it now runs from `set -euo pipefail` through the `exit 1` block
   (`:252-263`, previously recorded as `:253-266`).

## Revision (2026-10-28)
Re-verified against current source. The decision, the five-operation regex
(`MMCA.Store/.github/workflows/deploy.yml:475`, `MMCA.ADC/.github/workflows/deploy.yml:275`), the
`Up()`-only scan, the marker check, the fail-closed diff, the merge-check placement and the
revision-only rollback are unchanged. What moved is the documentation in both CONTRIBUTING files.

1. Both CONTRIBUTING files now name `RenameColumn` and `RenameTable` alongside the three drops, both
   as the contract step (`MMCA.Store/CONTRIBUTING.md:67`, `MMCA.ADC/CONTRIBUTING.md:68`) and in the
   guard description (`MMCA.Store/CONTRIBUTING.md:72`, `MMCA.ADC/CONTRIBUTING.md:72`), added on
   2026-10-26 (MMCA.Store commit `013358fa`, PR #230; MMCA.ADC commit `73922be24`, PR #298). The
   Decision's first bullet no longer records a gap between the written rule and the guard. The
   2026-10-26 revision's item 2 and Status sentence stay as recorded on that date.
2. Anchors re-verified against current source: the rollback statement `MMCA.Store/CONTRIBUTING.md:58-62`
   and `MMCA.ADC/CONTRIBUTING.md:58-63` ("NEW schema" sits at `:62` in both; the sentence ends at Store `:62` and ADC `:63`),
   the expand/contract bullets Store `:64-68`, ADC `:65-68`, the guard paragraph Store `:70-74`, ADC
   `:70-75`, the marker block Store `:76-78`, ADC `:77-79`, and the in-place rebuild paragraph
   `MMCA.Store/CONTRIBUTING.md:80-82` (MMCA.ADC's CONTRIBUTING still has no such paragraph; its schema
   section ends at `:79`). The merge check `:37-38` in both still holds.

## Revision (2026-11-23)
Re-verified against current source. The decision, the five-operation regex, the `Up()`-only scan,
the marker check, the fail-closed diff, the merge-check placement, the revision-only rollback with
its live-app skip, the absence of a deploy-time `sqlcmd` backstop and the adoption picture are
unchanged. What moved is the wording of the change filter, two override cases the Decision did not
record, and every workflow anchor in both repos.

1. The Decision said `code` goes false only when every changed file is Markdown. The classifier
   starts `code=false`, sets it true for any non-Markdown file and also for the Markdown files a test
   reads (`PRIVACY.md`, `infra/OPERATIONS.md`, `Docs/ManualTestSuite/*.md`, and in MMCA.Store
   `infra/DISASTER-RECOVERY.md`) (`MMCA.Store/.github/workflows/deploy.yml:196`, `:211-213`;
   `MMCA.ADC/.github/workflows/deploy.yml:194`, `:210-212`), and an unknown push range or failed
   range diff fails safe to `code=true` (Store `:140-153`, ADC `:132-148`). The bullet now says so;
   a PR adding a migration `.cs` file still always runs the guard.
2. Both CONTRIBUTING files allow the marker for a drop that targets a table introduced in the
   same PR (`MMCA.Store/CONTRIBUTING.md:73-74`, `MMCA.ADC/CONTRIBUTING.md:75-76`), and
   `MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261027040614_HashGuestAccessToken.cs:13-18`
   extends that reasoning to a column and index added in the same, never separately deployed, release.
   The override bullet now names it as the third legitimate case and counts the marked migration
   files (11 in MMCA.ADC, 8 in MMCA.Store).
3. `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261117131307_DropUserDeviceMetadataColumns.cs:17-21`
   carries a marker on a contract step shipped in the same release as its expand step and states
   that a revision-only rollback leaves Identity user queries failing until a roll-forward. The
   Trade-offs bullet on the unvalidated marker now cites it as the live case of "state a reason",
   not "have a good one".
4. The 2026-10-26 revision credited the per-app counters, the "no candidate revision" message and
   the summary line to MMCA.ADC only. MMCA.Store's rollback has carried all three since 2026-10-19
   (commit `ce6ff7a5`, PR #213) (`MMCA.Store/.github/workflows/deploy.yml:1815`, `:1857`, `:1861`;
   MMCA.ADC `MMCA.ADC/.github/workflows/deploy.yml:2086`, `:2119`, `:2131`); this corrects that
   omission rather than recording a code change. The MMCA.ADC guard step's
   comment cites the same 2026-07-25 to 2026-07-28 vacuous window as MMCA.Store's checkout
   (`MMCA.ADC/.github/workflows/deploy.yml:337-339`).
5. Anchors re-verified against current source: MMCA.Store guard step
   `MMCA.Store/.github/workflows/deploy.yml:459-511` (step filter `:460`, rename comment `:464-465`,
   fail-closed `:482-491`, diff `:487-488`, empty list `:492-495`, Designer skip `:499-501`, `Up()`
   extraction `:502`, regex `:503`, marker `:504`, `::error::` text `:505`), `pull_request`
   condition `:286`, checkout `:290-296` (vacuous-window comment `:292-295`), model-drift gate
   `:443-457`, startup-migrate note `:1655-1665`, rollback live-app skip `:1821-1825` and
   `:1827-1838`, `revision copy` `:1848`, integration-test `sqlcmd` install `:725` and wait `:747`;
   MMCA.ADC guard step `MMCA.ADC/.github/workflows/deploy.yml:315-364` (step filter `:316`, rename
   comment `:320-321`, fail-closed `:333-344`, diff `:340-341`, empty list `:345-348`, Designer skip
   `:352-354`, `Up()` extraction `:355`, regex `:356`, marker `:357`, `::error::` text `:358`),
   `pull_request` condition `:306`, checkout `:310-313`, model-drift gate `:532-547`,
   startup-migrate note `:1937-1950`, rollback skip `:2088-2096`, `revision copy` `:2111`,
   integration-test `sqlcmd` install `:927` and wait `:947`; `MMCA.ADC/CONTRIBUTING.md` rollback
   `:59-64`, bullets `:66-69`, guard paragraph `:71-76` (op list `:73`), marker block `:78-80`
   (MMCA.Store's CONTRIBUTING anchors and the merge check `:37-38` in both still hold); Helpdesk
   `template-smoke` `MMCA.Helpdesk/.github/workflows/ci.yml:138`, `postgresql-canary` `:180`,
   `dotnet-ef` install `:219-225`, canary run `:241-245`; the Common fixture
   `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests.MigrationsFixture/CreateMigrationProofTable.cs:22-48`
   (attribute through `Up()`); and the ADR-095 filter case at
   `Website/docs-src/adr/095-soft-delete-unique-indexes.md:143-150`.

## Revision (2026-12-06)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the
`Up()`-only scan, the fail-closed diff, the merge-check placement, the revision-only rollback with
its live-app skip and the absence of a deploy-time `sqlcmd` backstop are unchanged. What moved is how
the guard obtains its base, the classification in the docs-only filter, one override case the
Decision did not record, the MMCA.Helpdesk adoption picture, and every workflow anchor in all three
repos.

1. The Decision said the step fetches the PR base. Neither guard fetches: the base comes from the
   checkout's all-branches `fetch-depth: 0` (`MMCA.Store/.github/workflows/deploy.yml:336-339`,
   `:561-563`; `MMCA.ADC/.github/workflows/deploy.yml:355-357`, `:379-380`), and a new check ahead of
   the diff fails closed with an `::error::` when `origin/<base>` does not resolve (Store
   `:564-567`, ADC `:381-384`). The Decision bullet and the Trade-offs fail-closed bullet now say so.
2. The docs-only `code` filter no longer sets `code` for every non-Markdown file:
   `.github/CODEOWNERS`, `.github/dependabot.yml` and `.gitleaks.toml` set nothing
   (`MMCA.Store/.github/workflows/deploy.yml:246`, `MMCA.ADC/.github/workflows/deploy.yml:238`), and
   `.github/coverage-baselines/*` sets it only on a `pull_request` (Store `:249-250`, ADC
   `:242-243`). A migration `.cs` file still reaches the catch-all (Store `:251`, ADC `:244`), so the
   guard still runs on every PR that adds one; the Decision bullet now describes the classifier as it
   stands.
3. The 2026-11-30 `InboxConsumerAndOutboxDeadLetters` migrations (three in MMCA.Store, four in
   MMCA.ADC) each carry a marker for a change none of the three recorded cases covers: a unique
   index replaced by a different unique key, kept compatible one release back by a `Consumer = ''`
   column default, plus two outbox indexes recreated with one INCLUDE column swapped rather than
   added
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261130200527_InboxConsumerAndOutboxDeadLetters.cs:14-23`,
   `DropIndex` at `:24`, `:29`, `:34`). The override bullet now records it as a fourth case and
   counts the marked files: 15 in MMCA.ADC and 11 in MMCA.Store (MMCA.Helpdesk has none).
4. MMCA.Helpdesk's `build-and-test` now installs `dotnet-ef` and runs the `has-pending-model-changes`
   model-drift gate (`MMCA.Helpdesk/.github/workflows/ci.yml:171-180`, `:182-197`). It still has no
   expand/contract step in any of its four jobs; the adoption paragraph now records the model-drift
   half.
5. Anchors re-verified against current source: MMCA.Store `build-and-test` job
   `MMCA.Store/.github/workflows/deploy.yml:320` (`pull_request` condition `:326`, checkout
   `:330-340`, vacuous-window comment `:332-335`, `fetch-depth: 0` `:339`), guard step `:537-595`
   (step filter `:538`, rename comment `:542-543`, fail-closed `:560-575`, diff `:571-572`, empty
   list `:576-579`, Designer skip `:583-585`, `Up()` extraction `:586`, regex `:587`, marker `:588`,
   `::error::` text `:589`), model-drift gate `:521-535`, `changes` filter (`code=false` `:223`,
   test-read Markdown `:243`, `*.md` `:244`, fail-safe `:163-171` and `:174-183`), integration-test
   `sqlcmd` install `:832` and wait `:850`, startup-migrate note `:1948-1958`, rollback comment
   `:2149-2157`, live-app skip `:2159-2170`, `revision copy` `:2180`; MMCA.ADC `build-and-test` job
   `MMCA.ADC/.github/workflows/deploy.yml:344` (`pull_request` condition `:349`, checkout
   `:353-358`, `fetch-depth: 0` `:357`), guard step `:360-414` (step filter `:361`, rename comment
   `:365-366`, fail-closed `:378-394`, vacuous-window comment `:387-389`, diff `:390-391`, empty list
   `:395-398`, Designer skip `:402-404`, `Up()` extraction `:405`, regex `:406`, marker `:407`,
   `::error::` text `:408`), model-drift gate `:602-617`, `changes` filter (`code=false` `:218`,
   test-read Markdown `:234`, `*.md` `:235`, fail-safe `:145-156` and `:159-170`), integration-test
   `sqlcmd` install `:1030` and wait `:1046`, startup-migrate note `:2199-2212`, rollback comment
   `:2365-2367`, skip `:2371-2378`, `revision copy` `:2394`; MMCA.Helpdesk `changes`
   `MMCA.Helpdesk/.github/workflows/ci.yml:32`, `build-and-test` `:74`, `template-smoke` `:213`,
   `postgresql-canary` `:251`, canary `dotnet-ef` install `:293-304`, canary run `:314-318`.
   `canary-postgresql.ps1:197` and `:222` and the CONTRIBUTING anchors still hold as cited in the
   live sections.

## Revision (2026-12-08)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the
`Up()`-only scan, the revision-only rollback with its live-app skip and the absence of a deploy-time
`sqlcmd` backstop are unchanged in both repos. What moved is the MMCA.ADC deploy workflow, which grew
ahead of its migration and rollback steps, and one MMCA.Store integration-test anchor.

1. Anchors re-verified against current source: MMCA.ADC startup-migrate note
   `MMCA.ADC/.github/workflows/deploy.yml:2233-2245` (Phase 4 header `:2232`), rollback comment
   `:2395-2400` (after the `::error::` smoke-failure line `:2394`), live-app skip (Guard 1)
   `:2404-2412` (skip echo `:2409`), `revision copy` `:2427`, integration-test `sqlcmd` install
   `:1047` and wait `:1067`; MMCA.Store integration-test `sqlcmd` wait
   `MMCA.Store/.github/workflows/deploy.yml:854`. Still holding as cited: MMCA.Store startup-migrate
   note `:1948-1958`, rollback comment `:2149-2157`, live-app skip `:2159-2170`, `revision copy`
   `:2180`, model-drift gate `:521-535`, guard step `:537` (regex `:587`, marker `:588`, `::error::`
   `:589`); MMCA.ADC guard step `:360` (regex `:406`, marker `:407`, `::error::` `:408`) and
   model-drift gate `:602`.

## Revision (2026-12-18)
Re-verified against current source. The decision, the five-operation regex, the marker grep, the
`Up()`-only scan, the fail-closed diff, the docs-only filter, the revision-only rollback with its
live-app skip and the absence of a deploy-time `sqlcmd` backstop are unchanged in both repos. What
moved is the deploy phase of both `deploy.yml` files, the schema section of both CONTRIBUTING files
and the ADR-095 bullet the Decision cites.

1. Anchors re-verified against current source: MMCA.Store startup-migrate note
   `MMCA.Store/.github/workflows/deploy.yml:1991-2001`, rollback comment `:2192-2200`, live-app skip
   `:2202-2213`, `revision copy` `:2223`; MMCA.ADC startup-migrate note
   `MMCA.ADC/.github/workflows/deploy.yml:2278-2290`, rollback comment `:2440-2445`, live-app skip
   (Guard 1) `:2449-2457`, `revision copy` `:2472`; `MMCA.Store/CONTRIBUTING.md` rollback statement
   `:60-64`, expand/contract bullets `:66-70`, guard paragraph `:72-76` (op list `:74`), same-PR
   table case `:75-76`, marker block `:78-80`, in-place rebuild paragraph `:82-84`;
   `MMCA.ADC/CONTRIBUTING.md` rollback statement `:60-65`, bullets `:67-70`, guard paragraph `:72-77`
   (op list `:74`), same-PR table case `:76-77`, marker block `:79-81` (it still has no in-place
   rebuild paragraph); and the ADR-095 filter case at
   `Website/docs-src/adr/095-soft-delete-unique-indexes.md:148-155`. Still holding as cited: the
   guard step (regex Store `:587`, ADC `:406`; marker Store `:588`, ADC `:407`) and the override
   marker counts (15 migration files in MMCA.ADC, 11 in MMCA.Store).

## Related
ADR-030 (decides that each service self-applies its migrations at startup, which is precisely why a
rolled-back revision meets the new schema; this ADR constrains what those migrations may contain),
ADR-006 (database-per-service bounds a bad migration to one service's database), ADR-009 (a drilled
restore is the backstop when a schema change cannot be rolled forward), ADR-010 (the message-contract
sibling: additive changes stay compatible, breaking ones need a parallel path), ADR-015 (the
invariant-over-discipline posture this gate applies to schema).
