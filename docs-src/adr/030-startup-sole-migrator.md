# ADR-030: Each Service Self-Applies Its Migrations at Startup (Sole Migrator)

## Status
Accepted (2026-06-27). Revised 2026-08-07: the sole migrator also runs the module seeders on every
boot. Revised 2026-10-01: PostgreSQL and tenant copies join the migrationless `EnsureCreated` path.
Revised 2026-10-06: seeding runs on the default scope only, after a tenant-database pass, and the
startup path consults the environment for the build-time OpenAPI skip. Revised 2026-10-07: concurrent
replicas of one service are a supported case (EF's migrations lock plus a five-minute initialization
command timeout), so `minReplicas: 1` is not a single-applier guarantee. Revised 2026-10-21: both
`deploy.yml` sole-migrator comments now describe concurrent replicas serializing on the migrations
lock, so the Decision cites them as agreeing rather than stale; anchors refreshed. Revised
2026-10-26: anchors refreshed after later ADC and Store changes moved `main.bicep`, the Conference
seeder and the host `Program.cs` lines. Revised 2026-10-28: the expand/contract guard the
Trade-offs name also blocks `RenameColumn`/`RenameTable`; anchors refreshed. Revised 2026-11-23:
concurrent-seed tolerance lives in the Common `DbSeeder` base and covers Store's seeders too, hosts
reach startup initialization through `UseMmcaServiceHostAsync`, and anchors are refreshed. Revised
2026-12-06: the framework now documents `"Migrate"` as its default in every environment, production
included, so the apps follow it rather than override it; the seeder detach scope is stated exactly
(each context the failed save touched, only when the failure carries a `DbUpdateException`); anchors
refreshed. Revised 2026-12-08: anchors refreshed after later ADC `main.bicep` and `deploy.yml`
changes moved the cited lines. Revised 2026-12-18: anchors refreshed after later ADC and Store
`main.bicep`, `deploy.yml` and host `Program.cs` changes moved the cited lines.

## Context
Under database-per-service (ADR-006), each service owns its own database and its own migrations project,
so *something* must apply pending migrations on every deploy. The framework's
`DatabaseInitializationExtensions` offers two strategies via `ApplicationSettings.DatabaseInitStrategy`,
acting per physical data source:

- `"Migrate"`, the default: auto-apply pending EF Core migrations at startup (the code documents this
  as the default in every environment, production included, and multi-replica safe:
  `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:38-40`).
- `"None"`, the guard for a deployment that applies migrations out of band: validate that no migrated
  source has unapplied migrations and throw a per-source breakdown if any is behind (`:41-42`).

Any other value is a configuration mistake and stops startup before a single source is created
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:63`, the
check itself at `:291-298`, its message in `UnknownStrategy` at `:303-304`). The setting governs
migrations only: a source no migrations pipeline owns (Cosmos, or PostgreSQL or SQLite with no
migrations assembly declared) is created with EF's `EnsureCreated` ahead of the strategy switch, because
it has no migration to apply and nothing else would ever create it (`:75-105`); a tenant's own copy of
such a source is created the same way under either strategy (`"Migrate"` at `:232-242`, `"None"` at
`:243-246` through `ApplyNoneStrategyToTenantAsync`, `:311-325`).

Both production apps run `"Migrate"` in production, the framework default, rather than the
out-of-band `"None"` posture (whose guard methods are still headed "Production guard",
`DatabaseInitializationExtensions.cs:328`, `:355`). The choice was bought with an incident, so it
deserves to be recorded.

## Decision
In Azure Container Apps, **every service host runs `ApplicationSettings__DatabaseInitStrategy = Migrate`
in production and is the sole migrator of its own database**: it applies its pending EF Core migrations
at startup, before the new revision serves traffic. There is deliberately **no** separate deploy-step
migration (no `sqlcmd` / `dotnet ef database update` apply in `deploy.yml`).

- **Set in prod for every service.** `MMCA.Store/infra/main.bicep:2472,2688,2837` (Identity/Catalog/Sales)
  and `MMCA.ADC/infra/main.bicep:2783,3066,3223,3402` (Identity/Conference/Engagement/Notification) all set
  `DatabaseInitStrategy = 'Migrate'`.
- **Concurrent replicas serialize on EF's migrations lock.** "Sole migrator" means the service is the
  only thing that migrates its database, not that one replica does. Every service runs
  `minReplicas: 1` but scales above it (Store `MMCA.Store/infra/main.bicep:2578,2715,2896`, max 2; ADC
  `MMCA.ADC/infra/main.bicep:2966,3133,3299`, max `conferenceScaledMaxReplicas`, 2 or 4 in conference
  mode, `:245`, and `:3499`, max 2), so several replicas can run startup initialization at once. Each
  calls `MigrateAsync`; every replica but one waits on EF's migrations lock (`__EFMigrationsLock`), and
  migration plus seeding run under a five-minute command timeout so that wait does not trip the
  30-second default
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:33-37`,
  raised at `:107-111`, restored in the `finally` at `:140-146`). In production the container's
  startup probe is the tighter bound: it polls `/alive` with `initialDelaySeconds: 5`,
  `periodSeconds: 5` and `failureThreshold: 30` (about 155 seconds), and the host does not listen
  until initialization finishes, so a replica still waiting on the lock after that window is
  restarted before the five-minute timeout is reached (ADC `MMCA.ADC/infra/main.bicep:2939-2946`,
  with the same block at `:3106-3113`, `:3272-3279` and `:3453-3460`; Store
  `MMCA.Store/infra/main.bicep:2572,2709,2890`). Seeding tolerates the overlap through the Common
  `DbSeeder` base: its `SaveToleratingConcurrentSeedAsync` treats a unique or primary-key violation
  on save as another replica having seeded those rows and, when the failure carries a
  `DbUpdateException`, detaches every Added, Modified or Deleted entry of each context the failed
  save touched, the seed rows and the outbox rows the save captured
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs:79-97`,
  detach at `:111-134`). The violation is classified by the unit of work's
  `IUniqueConstraintViolationDetector` when it exposes one, else by
  `SqlServerUniqueConstraintViolationDetector` (`:67-70`, `:100-102`). Both apps' seeders save
  through it: ADC's `ConferenceModuleDbSeeder`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:147`,
  the first of nine calls), Store's Catalog and Sales seeders
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/DbContexts/Seeding/CatalogModuleDbSeeder.cs:65,90,134`,
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Persistence/DbContexts/Seeding/SalesModuleDbSeeder.cs:136`),
  and both Identity seeders by deriving Common's `IdentityModuleDbSeederBase`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs:131`).
  The `minReplicas: 1` floor is a warm-replica cost choice, not a race guard (ADC
  `MMCA.ADC/infra/main.bicep:1556-1558`; Store `MMCA.Store/infra/main.bicep:2633`; ADR-003 makes the
  outbox scale-out safe independently).
- **No deploy-step backstop, on purpose.** Both `deploy.yml` files carry an explicit comment that there
  is *no external `sqlcmd` migration backstop* and that each service is the **sole migrator**
  (`MMCA.Store/.github/workflows/deploy.yml:1991-2001`, `MMCA.ADC/.github/workflows/deploy.yml:2277-2290`).
  Both comments go on to describe the concurrent-replica case the same way this Decision does:
  Store's says several replicas can start together and the startup `Migrate()` is serialized by
  `__EFMigrationsLock`, the others waiting under the long initialization timeout (`:1997-2000`);
  ADC's says every service scales out past one replica, EF Core serializes `MigrateAsync` with an
  `sp_getapplock` migrations lock, and `minReplicas: 1` is a cost floor, not a race guard
  (`:2285-2288`). The
  `sqlcmd` that *is* installed in the pipeline is a `SELECT 1` readiness probe for the CI SQL Server
  container in the `integration-tests` job, not a migration apply (Store `deploy.yml:832-848`, probe
  `:854`; ADC `deploy.yml:1047-1061`, probe `:1067`).
- **Build-time drift gate, not a runtime apply.** CI runs
  `dotnet ef migrations has-pending-model-changes` (Store `deploy.yml:531`, ADC `deploy.yml:613`) so a
  model that has drifted from its migrations fails the build, but that gate only *detects*; it never
  applies anything. The container does the applying. The gate sits in `build-and-test`, which runs on
  pull requests only (Store `deploy.yml:326`, ADC `deploy.yml:349`), so a deploy dispatched by hand does
  not re-run it.
- **This takes the framework default rather than the out-of-band `"None"` posture.** The framework
  documents `"Migrate"` as the default in every environment, production included
  (`ApplicationSettings.cs:38-40`), so the apps keep one fewer moving part by not running a separate
  apply step.
- **It came from a real incident.** A previous `sqlcmd` migration backstop in `deploy.yml` *raced* the
  container's own startup `Migrate()` on a fresh per-service database, creating a table without its
  `__EFMigrationsHistory` row and wedging Store's first per-service deploy. The fix (recorded inline in
  both `deploy.yml`) was to delete the backstop and let the service be the sole migrator.

## Rationale
- **One migrator, one mechanism.** The code that owns the schema applies the schema; there is no second
  tool to keep in lockstep and no ordering race between a deploy step and container boot: exactly the
  failure the incident exposed.
- **Database-per-service keeps each migration small and scoped.** A boot-time apply touches only one
  service's database, so it is fast and its blast radius is one service.
- **Idempotent re-runs.** EF Core's `__EFMigrationsHistory` table means an already-applied migration is
  skipped, so a restart or redeploy that re-enters startup migration is a no-op.

## Trade-offs
- **Auto-migrate in production means a bad migration ships itself.** `"None"` is the posture for a
  deployment that applies migrations out of band (`ApplicationSettings.cs:41-42`), so with the
  `"Migrate"` default an unintended or destructive migration applies on the next deploy with no
  separate apply step to catch it. The apps accept this; the build-time model-drift gate
  is the compensating control, together with the expand/contract migration guard, which fails a pull
  request adding a migration that contains `DropColumn`/`DropTable`/`DropIndex` or a
  `RenameColumn`/`RenameTable` (a rename breaks the old revision exactly like a drop) unless its
  `Up()` body carries an `EXPAND-CONTRACT-OVERRIDE` marker (a marker elsewhere in the file does not
  count; Store step `deploy.yml:537`, `Up()` extraction at `:586`, regex at `:587`; ADC step
  `deploy.yml:360`, extraction at `:405`, regex at `:406`), and the per-service blast radius
  bounds the damage.
- **A failed startup migration fails the new revision.** ACA keeps traffic on the previous revision
  (readiness gating, ADR-025), but a *half-applied* migration still needs manual recovery: there is no
  automated down-migration.
- **Rolling updates briefly overlap two revisions, and replicas wait on each other.** Replicas starting
  together serialize on the migrations lock, so a long migration delays every waiting replica's startup
  (in production the startup probe restarts a replica still waiting after about 155 seconds, well
  inside the five-minute initialization timeout), and during a rollout the old
  and new revisions coexist for a window; a long migration can delay the new revision's readiness.
- **Recovery is per database.** Backups/restore are per service (ADR-006 / ADR-009), so rolling back a
  bad migration is a per-database operation, not an app-wide one.

## Related
ADR-006 (database-per-service: why each service owns and migrates its own database),
ADR-025 (readiness gating; a still-migrating replica is not yet listening at all, because
initialization completes before the host starts, e.g.
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:384` (`UseMmcaServiceHostAsync`)
ahead of `app.RunAsync()` at `:395`),
ADR-003 (the outbox lease that makes scale-out safe on the dispatch side),
ADR-009 (RTO/RPO + drilled restore is the recovery backstop for a bad migration).

## Revision (2026-08-07)
The sole-migrator decision **extends to seed data**: the same startup owner that applies the schema
also runs the module seeders, in the same call, on the same boot. The Decision above covered
migrations only, so the seeding half of that startup pipeline is recorded here, together with the
trade-off it carries.

1. **Seeding runs after the strategy switch, unconditionally.** `InitializeDatabaseAsync` ends with
   `moduleLoader.SeedAllAsync(...)` placed *outside* the `DatabaseInitStrategy` switch
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:111`,
   switch at `:92-102`). Every enabled module's `IModuleSeeder` therefore runs on every boot, in every
   environment, under both strategies including the production `"None"` guard: choosing `"None"`
   opts out of applying migrations, not out of seeding. `ModuleLoader.SeedAllAsync` just walks its
   seeder list in module registration order and awaits each one
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs:255-261`; the list is
   built only for enabled modules at `:118-121`). Nothing on that path consults the hosting
   environment, and the service hosts call the extension method straight after `builder.Build()`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:312`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:374`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:310`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:242`;
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:255`,
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:264`,
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:276`), so production re-seeds on
   every revision.
2. **Idempotency is delegated entirely to each seeder.** There is no framework-side ledger for seed
   data: no `__EFMigrationsHistory` equivalent, no marker row, no "already seeded" flag. The loop
   above simply invokes; a seeder that inserts blindly inserts again on the next boot. Each seeder
   owns the guard: `ConferenceModuleDbSeeder` opens each step with an `ExistsAsync` probe and returns
   early when the row is present, matching the pre-rename event name too so a database seeded before
   the rename stays idempotent
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:66-79`).
3. **Deterministic seed identifiers are what make that guard cheap.** The `DbSeeder` base converts an
   integer seed id to the module's identifier type: `int` passes through, and a `Guid` alias is
   manufactured by writing the int into a zeroed 16-byte span, so the same seed integer yields the
   same Guid on every boot, host and machine
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs:20-38`).
   Re-running a seeder against a populated database collides with the existing keys by construction
   instead of minting new ones.
4. **The accepted trade-off is the same bargain as auto-migrate-on-boot.** One owner, one mechanism,
   one fewer moving part, paid for with a correctness obligation on the seeder author rather than on
   the pipeline: a seeder that omits its existence check ships duplicate rows to production on the
   next deploy and no gate here will catch it. Volume-sensitive seed data is held back by
   configuration, not by the framework: ADC's sample browse data sits behind
   `Seeding:IncludeSampleConferenceData`, which production leaves unset, so prod databases receive
   only the real events and questions
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs:24-29`).
   ADR-059 records how the loader discovers and orders those seeders; this record owns the policy of
   running them in production on every boot.

## Revision (2026-10-01)
No decision or rationale changed: every service host still sets `DatabaseInitStrategy = 'Migrate'` in
production and remains the sole migrator of its database. The Context now records two framework
facts that had moved under it: PostgreSQL joins Cosmos and SQLite as an engine whose migrationless
source is created with `EnsureCreated` ahead of the strategy switch
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:70-98`), and
a tenant's own copy of such a source is created under either strategy, not only under `"Migrate"`
(`:199-211`, `:249-263`). The Decision notes that the model-drift gate runs on pull requests only, and
the Trade-offs name the expand/contract migration guard as a second build-time control beside it.
Refreshed citations: the strategy check (`:57`, `:229-236`, `:241-242`), both `main.bicep` setting lines,
both `deploy.yml` sole-migrator comments and drift-gate steps. Separately, the startup path the
2026-08-07 revision describes is now reached through `InitializeDatabaseUnlessDesignTimeAsync`, which
skips initialization and seeding only for build-time OpenAPI generation in Development (`:144-160`);
production still migrates and re-seeds on every boot.

## Revision (2026-10-06)
No decision changed; every service still migrates and seeds itself at startup. Corrections to the
2026-08-07 revision, whose text stays as recorded:

- **Seeding is default-scope only, after a tenant pass.** `InitializeDatabaseAsync` now runs a
  tenant-database pass after the strategy switch and before seeding, and `SeedAllAsync` runs on the
  default scope only, never per tenant
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:117-124`,
  switch at `:105-115`). It still sits outside the switch, so `"None"` still seeds.
- **The environment is consulted once, at the host entry point.** The hosts now call
  `app.InitializeDatabaseUnlessDesignTimeAsync(moduleHost)` (`:146-162`), which checks
  `IsDevelopment()` together with the OpenAPI design-time switch (`:153`); outside that build-time
  run the path is environment-independent, so production still re-seeds every revision. The call
  follows `builder.Build()` after a few lines rather than immediately (ADC Identity
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:353`, Conference `:443`,
  Engagement `:321`, Notification `:266`; Store Identity
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:296`, Catalog `:317`, Sales `:296`).
- **Seeder probes now key on a stable identity first.** `ConferenceModuleDbSeeder` checks the
  Sessionize code or a fixed key before the (pre-rename) name, with `ignoreQueryFilters: true` so a
  soft-deleted seed row counts as present
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:80-97`).
  Not every step opens with `ExistsAsync`: the sample-data `SeedSampleEventLinksAsync` (`:319`) does not.
- `ModuleLoader.SeedAllAsync` is now at
  `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs:266-272`; a disabled module
  skips at `:123`, before its seeder is added (`:129-132`).
- Anchors in Context, Decision and Trade-offs were re-verified against current source and refreshed
  (strategy check, migrationless and tenant paths, both `main.bicep` setting lines, both `deploy.yml`
  sole-migrator comments, drift-gate and expand/contract steps).

## Revision (2026-10-07)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the only thing that migrates and seeds its own
database, and has no deploy-step migration backstop. What moved is the single-applier premise: the
v1.233.0 framework release designs startup initialization for several replicas of one service
starting together. That premise never held for Store, whose three services have scaled to 2
replicas since before this ADR was accepted; ADC's services also scale above one replica.

1. **Concurrent replicas are a supported case.** Migration and seeding now run inside a try/finally
   that raises each relational source's command timeout to `InitializationCommandTimeout` (five
   minutes) and restores it afterwards, so a replica waiting on EF's migrations lock
   (`__EFMigrationsLock`) behind another replica's migration does not fail at the 30-second default
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:33-37`,
   `:108-145`, `RaiseCommandTimeouts` at `:257-281`). In production the container startup probe
   (`/alive`, about 155 seconds: ADC `MMCA.ADC/infra/main.bicep:1886-1894`, Store
   `MMCA.Store/infra/main.bicep:1585,1709,1854`) restarts a replica that is still waiting before
   that timeout is reached, so only waits under that window are survived. The Decision's "One
   applier per revision" bullet is replaced accordingly, and the Trade-offs bullet on rolling updates now names the wait.
2. **`minReplicas: 1` is a floor, not a ceiling.** Store's three services scale to 2
   (`MMCA.Store/infra/main.bicep:1591,1715,1860`); ADC's Identity, Conference and Engagement scale to
   `conferenceScaledMaxReplicas` (2, or 4 in conference mode) and Notification to 2
   (`MMCA.ADC/infra/main.bicep:192`, `:1914,2067,2202`, `:2388`). Store's scale-out predates this
   ADR (Store commit `a472db8e`, 2026-04-12), so the earlier claim that migration serialization is
   the only correctness reason left for `minReplicas: 1` did not hold when written; the floor is a
   cost choice (`MMCA.ADC/AGENTS.md:64` states the same).
3. **ADC's Conference seeder tolerates a concurrent seed.** `ConferenceModuleDbSeeder` saves each
   step through `SaveToleratingConcurrentSeedAsync`, which treats a SQL Server unique or primary-key
   violation as another replica having seeded the same rows and detaches every Added, Modified or
   Deleted entry of the failing context, including the outbox rows the save captured
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:68`,
   `:574-594`). Its first probe is now in `SeedCloudAiConferenceEventAsync` (`:91`, `ExistsAsync` with
   `ignoreQueryFilters: true` at `:105-109`); `SeedSampleEventLinksAsync` (`:334-358`) still has no
   `ExistsAsync` and relies on the link-add calls rejecting an existing link. Store's seeders have
   no such handling (`CatalogModuleDbSeeder.cs:55,79,122`, `SalesModuleDbSeeder.cs:118`).
4. **Related now names how traffic is kept off a migrating replica.** Initialization completes
   before the host starts listening (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:445`
   ahead of `app.RunAsync()` at `:475`), so the replica is not reachable at all until it finishes;
   ADR-025's readiness gate is not what holds it back. ADR-003 joins Related for the outbox side of
   scale-out safety.
5. Anchors re-verified against current source: the strategy check (`DatabaseInitializationExtensions.cs:63`,
   `:290-297`, message `:302-303`); migrationless and tenant paths (`:76-106`, `:231-239`, `:242-245`,
   `:310-324`); the strategy switch `:118-128`, tenant pass `:130-131` and default-scope `SeedAllAsync`
   `:137`; `InitializeDatabaseUnlessDesignTimeAsync` at `:167-183` with its design-time check at `:174`;
   both `main.bicep` setting lines (`MMCA.ADC/infra/main.bicep:1773,2008,2144,2298`; Store unchanged at
   `:1521,1690,1825`); both `deploy.yml` sole-migrator comments (Store `:1308-1316`, ADC `:1442-1451`,
   whose closing `minReplicas=1` single-applier sentence is stale),
   the `sqlcmd` readiness probe (Store `:621-643`, ADC `:663-683`), the drift-gate commands (Store
   `:425`, ADC `:448`), the `build-and-test` pull-request condition (Store `:261`, ADC `:225`) and the
   expand/contract steps (Store `:431-482`, ADC `:234-282`); the host call sites, now ADC Conference
   `:445` and Engagement `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:322`, the
   others unchanged.

## Revision (2026-10-21)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1`, and initializes
before it listens. What moved is the wording of the two `deploy.yml` comments the Decision cites.

1. **The `deploy.yml` sole-migrator comments no longer claim a single applier.** The closing
   `minReplicas=1` single-applier sentence the 2026-10-07 revision called stale is gone from both
   files. Store's comment now says several replicas can start together (`minReplicas 1`,
   `maxReplicas 2`) and the startup `Migrate()` is serialized by `__EFMigrationsLock`, the other
   replicas waiting under the long initialization command timeout
   (`MMCA.Store/.github/workflows/deploy.yml:1343-1347`). ADC's says every service scales out past
   one replica, EF Core serializes `MigrateAsync` with an `sp_getapplock` migrations lock, and
   `minReplicas: 1` is a cost floor, not a race guard (`MMCA.ADC/.github/workflows/deploy.yml:1464-1469`).
   The Decision's "No deploy-step backstop" bullet now cites both comments as agreeing with the
   concurrent-replica bullet above it instead of setting their last sentence aside.
2. Anchors re-verified against current source: both `main.bicep` setting lines
   (`MMCA.Store/infra/main.bicep:1610,1781,1917`; `MMCA.ADC/infra/main.bicep:1923,2164,2300,2454`);
   the scale blocks (Store `:1682,1806,1954`; ADC `:2070,2223,2358` and Notification `:2544`, with
   `conferenceScaledMaxReplicas` still at `MMCA.ADC/infra/main.bicep:192`); the `/alive` startup
   probes, still 5/5/30 (ADC `:2043-2050`, `:2196-2203`, `:2331-2338`, `:2498-2505`; Store
   `:1676,1800,1948`); both `deploy.yml` sole-migrator comments (Store `:1337-1347`, ADC
   `:1456-1469`); the `sqlcmd` install steps and `SELECT 1` probes (Store `:622-638`, `:644`; ADC
   `:677-691`, `:697`); the drift-gate commands (Store `:425`, ADC `:461`); the `build-and-test`
   pull-request condition (Store `:261`, ADC `:225`) and the expand/contract steps (Store `:431`,
   ADC `:234-282`), both unchanged; the host call sites, all still ahead of `app.RunAsync()`: ADC
   Identity `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:358` (`:387`),
   Conference `:447` (`:478`), Engagement `:323` (`:364`), Notification `:267` (`:310`); Store
   Identity `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:304` (`:356`),
   Catalog `:317` (`:365`), Sales `:306` (`:338`).

## Revision (2026-10-26)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2` at `MMCA.ADC/infra/main.bicep:192`, and Notification to 2), keeps the
`/alive` startup probe at 5/5/30, and initializes before it listens. ADC's Conference seeder still
tolerates a concurrent seed by detaching every Added, Modified or Deleted entry of the failing
context. Only line numbers moved.

1. Anchors re-verified against current source: both `main.bicep` setting lines
   (`MMCA.Store/infra/main.bicep:1616,1787,1923`; `MMCA.ADC/infra/main.bicep:1959,2200,2336,2490`);
   the scale blocks (Store `:1688,1812,1960`; ADC `:2106,2259,2394` and Notification `:2580`); the
   `/alive` startup probes (ADC `:2079-2086`, `:2232-2239`, `:2367-2374`, `:2534-2541`; Store
   `:1682,1806,1954`); the Conference seeder's violation detector
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:83`)
   and `SaveToleratingConcurrentSeedAsync` (`:603-623`, called at `:155`, `:197`, `:246`, `:289`,
   `:360`, `:386`, `:466`, `:522`, `:593`); the host call sites, all still ahead of
   `app.RunAsync()`: ADC Identity `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:369`
   (`:398`), Conference `:458` (`:489`), Engagement `:334` (`:375`), Notification `:278` (`:321`);
   Store Identity `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:315` (`:367`),
   Catalog `:328` (`:376`), Sales `:317` (`:349`).

## Revision (2026-10-28)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2` at `MMCA.ADC/infra/main.bicep:192`,
and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and initializes before it
listens. What moved is the scope of the expand/contract guard, plus line numbers.

1. **The expand/contract guard also catches renames.** Both guards match
   `DropColumn|DropTable|DropIndex|RenameColumn|RenameTable` in a new migration's `Up()` body (the
   text from `protected override void Up(` to `protected override void Down(`) and fail unless that
   same `Up()` body carries an `EXPAND-CONTRACT-OVERRIDE` marker, on the stated ground that a rename
   breaks the old revision exactly like a drop (`MMCA.Store/.github/workflows/deploy.yml:474-477`,
   `MMCA.ADC/.github/workflows/deploy.yml:274-277`). The Trade-offs bullet now lists all five
   operations.
2. Anchors re-verified against current source: both `main.bicep` setting lines
   (`MMCA.Store/infra/main.bicep:1617,1788,1924`; `MMCA.ADC/infra/main.bicep:1956,2197,2333,2487`);
   the scale blocks (Store `:1689,1813,1961`; ADC `:2103,2256,2391` and Notification `:2577`); the
   `/alive` startup probes (ADC `:2076-2083`, `:2229-2236`, `:2364-2371`, `:2531-2538`; Store
   `:1683,1807,1955`); both `deploy.yml` sole-migrator comments (Store `:1338-1348`, concurrent text
   `:1344-1347`; ADC `:1457-1470`, concurrent text `:1466-1468`); the `sqlcmd` install steps and
   `SELECT 1` probes (Store `:623-639`, `:645`; ADC `:678-692`, `:698`); the drift-gate commands
   (Store `:425`, ADC `:462`); the expand/contract steps (Store `:431-483`, ADC `:234-283`); the
   host call sites, all still ahead of `app.RunAsync()`: ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:370` (`:399`), Conference `:458`
   (`:489`), Engagement `:335` (`:376`), Notification `:278` (`:321`); Store Identity
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:315` (`:367`), Catalog `:328`
   (`:376`), Sales `:317` (`:349`).

## Revision (2026-11-23)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2`, now at `MMCA.ADC/infra/main.bicep:214`,
and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and initializes before it
listens. What moved is where concurrent-seed tolerance lives and how hosts reach initialization.

1. **Concurrent-seed tolerance is a framework base, not a Conference seeder feature.**
   `SaveToleratingConcurrentSeedAsync` and its violation handling live in the Common `DbSeeder` base
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs:72-90`,
   detach at `:103-126`); the violation is classified by the unit of work's
   `IUniqueConstraintViolationDetector` when it exposes one, else by
   `SqlServerUniqueConstraintViolationDetector` (`:61-63`, `:93-95`), rather than by a SQL
   Server-only check. Store's seeders no longer save with a plain `SaveChangesAsync`: Catalog saves
   through the helper at
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/DbContexts/Seeding/CatalogModuleDbSeeder.cs:63,88,132`
   and Sales at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Persistence/DbContexts/Seeding/SalesModuleDbSeeder.cs:136`;
   both apps' Identity seeders derive Common's `IdentityModuleDbSeederBase`, which saves through it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs:131`).
   ADC's `ConferenceModuleDbSeeder` derives `DbSeeder`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs:43`)
   and calls the inherited helper at `:146`, `:188`, `:237`, `:280`, `:351`, `:377`, `:457`, `:513` and `:584`. The Decision's
   concurrent-replica bullet now says so.
2. **Hosts reach initialization through `UseMmcaServiceHostAsync`.** No ADC or Store service calls
   `InitializeDatabaseUnlessDesignTimeAsync` directly; each calls `await
   app.UseMmcaServiceHostAsync(host)`, which checks the host's OpenAPI registration first, then runs
   `InitializeDatabaseUnlessDesignTimeAsync(host.ModuleHost)`, then maps the default endpoints
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:43`,
   `:50`, `:53`, `:55`). Initialization still completes before `app.RunAsync()`: ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:323` (`:353`), Conference `:375`
   (`:386`), Engagement `:246` (`:278`), Notification `:145` (`:170`); Store Identity
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:141` (`:151`), Catalog `:118`
   (`:130`), Sales `:154` (`:162`). Related now cites the Conference call site.
3. **The warm-replica floor is cited where source states it.** The cost-floor wording sits in
   `MMCA.ADC/infra/main.bicep:1288` and `MMCA.ADC/.github/workflows/deploy.yml:1948`, and Store's
   bicep says `minReplicas: 1` keeps a warm replica for the migrate-on-startup path
   (`MMCA.Store/infra/main.bicep:2069`); `MMCA.ADC/AGENTS.md` carries no such text (its
   migrations bullet is at `:78`).
4. Anchors re-verified against current source: both `main.bicep` setting lines
   (`MMCA.Store/infra/main.bicep:1931,2119,2255`; `MMCA.ADC/infra/main.bicep:2233,2489,2628,2794`);
   the scale blocks (Store `:2020,2144,2311`; ADC `:2394,2548,2696` and Notification `:2887`); the
   `/alive` startup probes (ADC `:2367-2374`, `:2521-2528`, `:2669-2676`, `:2841-2848`; Store
   `:2014,2138,2305`); both `deploy.yml` sole-migrator comments (Store `:1655-1665`, concurrent
   text `:1661-1664`; ADC `:1937-1950`, concurrent text `:1945-1948`); the `sqlcmd` install steps
   and `SELECT 1` probes in `integration-tests` (Store `:725-741`, `:747`; ADC `:927-941`, `:947`);
   the drift-gate commands (Store `:453`, ADC `:543`) and the `build-and-test` pull-request
   condition (Store `:286`, ADC `:306`); the expand/contract steps (Store `:459`, extraction `:502`,
   regex `:503`; ADC `:315`, `:355`, `:356`).

## Revision (2026-12-06)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2`, now at `MMCA.ADC/infra/main.bicep:234`,
and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and initializes before it
listens. What moved is how the framework documents the two strategies and the precise scope of the
seeder's detach, plus line numbers.

1. **The framework no longer recommends `"None"` for production.** `ApplicationSettings` documents
   `"Migrate"` as the default that applies pending migrations at startup in every environment,
   production included, and as multi-replica safe, and `"None"` as the posture for a deployment that
   applies migrations out of band
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs:38-42`); the
   strategy switch's comment says the same
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:115-116`).
   The `"None"` guard methods are still headed "Production guard" (`:328`, `:355`). The Context and
   the Decision now say the apps run the framework default rather than override a "None for
   production" recommendation.
2. **The seeder detach is scoped to the failed save's contexts.** `DiscardFailedSave` walks the
   exception chain for a `DbUpdateException` and detaches every Added, Modified or Deleted entry of
   each distinct context among that exception's entries; when no `DbUpdateException` is present,
   nothing is detached
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs:104-134`,
   loop at `:113-133`). The Decision's concurrent-replica bullet now says so.
3. Anchors re-verified against current source: the strategy check (`DatabaseInitializationExtensions.cs:63`,
   `EnsureKnownStrategy` `:291-298`, `UnknownStrategy` message `:303-304`); migrationless and tenant
   paths (`:75-105`, `:232-242`, `:243-246`, `ApplyNoneStrategyToTenantAsync` `:311-325`); the
   initialization timeout (`:33-37`, raised at `:107-111`, restored at `:140-146`); both `main.bicep`
   setting lines (`MMCA.Store/infra/main.bicep:2432,2643,2789`;
   `MMCA.ADC/infra/main.bicep:2699,2978,3131,3306`); the scale blocks (Store `:2534,2668,2844`; ADC
   `:2882,3045,3207` and Notification `:3403`); the `/alive` startup probes (ADC `:2855-2862`,
   `:3018-3025`, `:3180-3187`, `:3357-3364`; Store `:2528,2662,2838`); the warm-replica floor (ADC
   `MMCA.ADC/infra/main.bicep:1531-1532`, Store `MMCA.Store/infra/main.bicep:2588`, ADC
   `MMCA.ADC/.github/workflows/deploy.yml:2210`); `SaveToleratingConcurrentSeedAsync`
   (`DbSeeder.cs:79-97`, detector fallback documented at `:67-70` and implemented at `:100-102`); the
   Conference seeder's calls (`ConferenceModuleDbSeeder.cs:147`, `:189`, `:238`, `:281`, `:349`,
   `:375`, `:455`, `:511`, `:582`, still deriving `DbSeeder` at `:43`); Store's Catalog seeder
   (`CatalogModuleDbSeeder.cs:65,90,134`; Sales unchanged at `:136`); `UseMmcaServiceHostAsync`
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs:44`, then
   `:51`, `:54`, `:56`); the host call sites, all still ahead of `app.RunAsync()`: ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:300` (`:328`), Conference `:380`
   (`:391`), Engagement `:255` (`:295`), Notification `:152` (`:177`); Store Identity
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:142` (`:152`), Catalog `:119`
   (`:131`), Sales `:155` (`:163`); both `deploy.yml` sole-migrator comments (Store `:1948-1958`,
   concurrent text `:1954-1957`; ADC `:2199-2212`, concurrent text `:2207-2210`); the `sqlcmd`
   install steps and `SELECT 1` probes in `integration-tests` (Store `:832-848`, `:854`; ADC
   `:1030-1044`, `:1050`); the drift-gate commands (Store `:531`, ADC `:613`) and the
   `build-and-test` pull-request condition (Store `:326`, ADC `:349`); the expand/contract steps
   (Store `:537`, extraction `:586`, regex `:587`; ADC `:360`, `:405`, `:406`).

## Revision (2026-12-08)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2`, now at `MMCA.ADC/infra/main.bicep:241`,
and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and initializes before it
listens. Only ADC line numbers moved. The two further `conferenceScaledMaxReplicas` scale blocks
and `/alive` startup probes in ADC's bicep belong to the database-free Gateway and UI front-door apps
(`gatewayApp` at `:3434`, `uiApp` at `:3597`), which set no `DatabaseInitStrategy` and so stay out of
the Decision's list.

1. Anchors re-verified against current source: the ADC `main.bicep` setting lines
   (`MMCA.ADC/infra/main.bicep:2718,2997,3150,3325`); the ADC scale blocks (`:2901,3064,3226` and
   Notification `:3422`); the ADC `/alive` startup probes (`:2874-2881`, `:3037-3044`,
   `:3199-3206`, `:3376-3383`); the ADC warm-replica floor comment (`:1537-1539`); the ADC
   `deploy.yml` sole-migrator comment (`MMCA.ADC/.github/workflows/deploy.yml:2232-2245`,
   concurrent text `:2240-2243`); the ADC `sqlcmd` install step and `SELECT 1` probe in
   `integration-tests` (`:1047-1061`, `:1067`). The `DatabaseInitializationExtensions.cs` anchors
   the live sections cite (`:33-37`, `:63`, `:75-105`, `:107-111`, `:140-146`, `:232-246`,
   `:291-298`, `:303-304`, `:311-325`, `:328`, `:355`) are unchanged.

## Revision (2026-12-18)
Re-verified against current source. Unchanged: every service host still sets
`DatabaseInitStrategy = 'Migrate'` in production, is the sole migrator and seeder of its own
database, has no deploy-step migration backstop, scales above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2`, now at `MMCA.ADC/infra/main.bicep:245`,
and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and initializes before it
listens. Only line numbers moved.

1. Anchors re-verified against current source: both `main.bicep` setting lines
   (`MMCA.Store/infra/main.bicep:2472,2688,2837`; `MMCA.ADC/infra/main.bicep:2783,3066,3223,3402`);
   the scale blocks (Store `:2578,2715,2896`; ADC `:2966,3133,3299` and Notification `:3499`); the
   `/alive` startup probes (ADC `:2939-2946`, `:3106-3113`, `:3272-3279`, `:3453-3460`; Store
   `:2572,2709,2890`); the warm-replica floor comments (ADC `:1556-1558`, Store `:2633`); the ADC
   front-door apps that set no `DatabaseInitStrategy` (`gatewayApp` at `:3511`, `uiApp` at `:3681`);
   both `deploy.yml` sole-migrator comments (`MMCA.Store/.github/workflows/deploy.yml:1991-2001`,
   concurrent text `:1997-2000`; `MMCA.ADC/.github/workflows/deploy.yml:2277-2290`, concurrent text
   `:2285-2288`); `ModuleLoader.SeedAllAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs:233-239`, a disabled
   module skipped at `:117-122`, an enabled module's seeder added at `:127-130`); the host call
   sites, all still ahead of `app.RunAsync()`: ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:300` (`:328`), Conference `:384`
   (`:395`), Engagement `:255` (`:295`), Notification `:152` (`:177`); Store Identity
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:142` (`:152`), Catalog `:120`
   (`:132`), Sales `:169` (`:177`). The other anchors the live sections cite
   (`DatabaseInitializationExtensions.cs`, `ApplicationSettings.cs`, `DbSeeder.cs`, the module
   seeders, and the `deploy.yml` `sqlcmd`, drift-gate and expand/contract lines) are unchanged.
