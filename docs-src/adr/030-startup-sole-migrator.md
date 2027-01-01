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
`main.bicep`, `deploy.yml` and host `Program.cs` changes moved the cited lines. Revised 2027-01-01:
with sample data on (local and E2E only), ADC's Conference seeding runs under a distributed lock,
because the unique-violation tolerance cannot protect sample rows that have no unique key; the
`minReplicas: 1` reasons are attributed to the app that states each.

## Context
Under database-per-service (ADR-006), each service owns its own database and its own migrations project,
so *something* must apply pending migrations on every deploy. The framework's
`DatabaseInitializationExtensions` offers two strategies via `ApplicationSettings.DatabaseInitStrategy`,
acting per physical data source:

- `"Migrate"`, the default: auto-apply pending EF Core migrations at startup (the code documents this
  as the default in every environment, production included, and multi-replica safe:
  `MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`).
- `"None"`, the guard for a deployment that applies migrations out of band: validate that no migrated
  source has unapplied migrations and throw a per-source breakdown if any is behind.

Any other value is a configuration mistake and stops startup before a single source is created
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`, the
check itself, its message in `UnknownStrategy`). The setting governs
migrations only: a source no migrations pipeline owns (Cosmos, or PostgreSQL or SQLite with no
migrations assembly declared) is created with EF's `EnsureCreated` ahead of the strategy switch, because
it has no migration to apply and nothing else would ever create it; a tenant's own copy of
such a source is created the same way under either strategy (`"Migrate"`, `"None"` through `ApplyNoneStrategyToTenantAsync`).

Both production apps run `"Migrate"` in production, the framework default, rather than the
out-of-band `"None"` posture (whose guard methods are still headed "Production guard", `DatabaseInitializationExtensions.cs`). The choice was bought with an incident, so it
deserves to be recorded.

## Decision
In Azure Container Apps, **every service host runs `ApplicationSettings__DatabaseInitStrategy = Migrate`
in production and is the sole migrator of its own database**: it applies its pending EF Core migrations
at startup, before the new revision serves traffic. There is deliberately **no** separate deploy-step
migration (no `sqlcmd` / `dotnet ef database update` apply in `deploy.yml`).

- **Set in prod for every service.** `MMCA.Store/infra/main.bicep` (Identity/Catalog/Sales)
  and `MMCA.ADC/infra/main.bicep` (Identity/Conference/Engagement/Notification) all set
  `DatabaseInitStrategy = 'Migrate'`.
- **Concurrent replicas serialize on EF's migrations lock.** "Sole migrator" means the service is the only
  thing that migrates its database, not that one replica does. Every service runs `minReplicas: 1` but scales
  above it (Store `MMCA.Store/infra/main.bicep`, max 2; ADC `MMCA.ADC/infra/main.bicep`, max
  `conferenceScaledMaxReplicas`, 2 or 4 in conference mode, or a fixed max 2 for Notification), so several replicas can run
  startup initialization at once. Each calls `MigrateAsync`; every replica but one waits on EF's migrations
  lock (`__EFMigrationsLock`), and migration plus seeding run under a five-minute command timeout so that wait
  does not trip the 30-second default
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`, where the
  timeout is raised and then restored in the `finally`). In production the container's startup probe is the
  tighter bound: it polls `/alive` with `initialDelaySeconds: 5`, `periodSeconds: 5` and `failureThreshold:
  30` (about 155 seconds), and the host does not listen until initialization finishes, so a replica still
  waiting on the lock after that window is restarted before the five-minute timeout is reached (ADC
  `MMCA.ADC/infra/main.bicep`; Store `MMCA.Store/infra/main.bicep`). Seeding tolerates the overlap through the
  Common `DbSeeder` base: its `SaveToleratingConcurrentSeedAsync` treats a unique or primary-key violation on
  save as another replica having seeded those rows and, when the failure carries a `DbUpdateException`,
  detaches every Added, Modified or Deleted entry of each context the failed save touched, the seed rows and
  the outbox rows the save captured
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs`). The
  violation is classified by the unit of work's `IUniqueConstraintViolationDetector` when it exposes one, else
  by `SqlServerUniqueConstraintViolationDetector`. Both apps' seeders save through it: ADC's
  `ConferenceModuleDbSeeder`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`
  and its partial `ConferenceModuleDbSeeder.Events.cs`, which holds the event steps), Store's Catalog and Sales seeders
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/DbContexts/Seeding/CatalogModuleDbSeeder.cs`,
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Persistence/DbContexts/Seeding/SalesModuleDbSeeder.cs`),
  and both Identity seeders by deriving Common's `IdentityModuleDbSeederBase`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs`).
  The `minReplicas: 1` floor is not a race guard: ADC's bicep calls it a cost floor
  (`MMCA.ADC/infra/main.bicep`), Store's says it keeps a warm replica for the migrate-on-startup path
  (`MMCA.Store/infra/main.bicep`), and ADR-003 makes the outbox scale-out safe independently.
- **Sample data is seeded under a distributed lock.** The tolerance above works only for rows a unique index
  or a fixed primary key protects. ADC's sample speakers, sponsors, partners and activities have neither, so
  when `Seeding:IncludeSampleConferenceData` is true `ConferenceModuleSeeder.SeedAsync` runs the whole
  Conference seeder under an `IDistributedLock` (`SampleSeedLockKey`, five-minute time to live, two-minute
  wait): one replica seeds, the next waits and finds the rows. A replica whose wait runs out seeds anyway,
  so it still starts with its data. The lock spans replicas only when a Redis multiplexer is registered;
  otherwise it is process-local
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`). Only the AppHost
  sets the flag (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), for local runs and E2E. Production
  leaves it unset, takes no lock, and relies on the unique-violation tolerance alone
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`).
- **No deploy-step backstop, on purpose.** Both `deploy.yml` files carry an explicit comment that there
  is *no external `sqlcmd` migration backstop* and that each service is the **sole migrator**
  (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`).
  Both comments go on to describe the concurrent-replica case the same way this Decision does:
  Store's says several replicas can start together and the startup `Migrate()` is serialized by
  `__EFMigrationsLock`, the others waiting under the long initialization timeout;
  ADC's says every service scales out past one replica, EF Core serializes `MigrateAsync` with an
  `sp_getapplock` migrations lock, and `minReplicas: 1` is a cost floor, not a race guard. The
  `sqlcmd` that *is* installed in the pipeline is a `SELECT 1` readiness probe for the CI SQL Server
  container in the `integration-tests` job, not a migration apply (Store `deploy.yml`, probe; ADC `deploy.yml`, probe).
- **Build-time drift gate, not a runtime apply.** CI runs
  `dotnet ef migrations has-pending-model-changes` (Store `deploy.yml`, ADC `deploy.yml`) so a
  model that has drifted from its migrations fails the build, but that gate only *detects*; it never
  applies anything. The container does the applying. The gate sits in `build-and-test`, which runs on
  pull requests only (Store `deploy.yml`, ADC `deploy.yml`), so a deploy dispatched by hand does
  not re-run it.
- **This takes the framework default rather than the out-of-band `"None"` posture.** The framework
  documents `"Migrate"` as the default in every environment, production included
  (`ApplicationSettings.cs`), so the apps keep one fewer moving part by not running a separate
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
  deployment that applies migrations out of band (`ApplicationSettings.cs`), so with the
  `"Migrate"` default an unintended or destructive migration applies on the next deploy with no
  separate apply step to catch it. The apps accept this; the build-time model-drift gate
  is the compensating control, together with the expand/contract migration guard, which fails a pull
  request adding a migration that contains `DropColumn`/`DropTable`/`DropIndex` or a
  `RenameColumn`/`RenameTable` (a rename breaks the old revision exactly like a drop) unless its
  `Up()` body carries an `EXPAND-CONTRACT-OVERRIDE` marker (a marker elsewhere in the file does not
  count; Store step `deploy.yml`, `Up()` extraction, regex; ADC step
  `deploy.yml`, extraction, regex), and the per-service blast radius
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
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs` (`UseMmcaServiceHostAsync`)
ahead of `app.RunAsync()`),
ADR-003 (the outbox lease that makes scale-out safe on the dispatch side),
ADR-009 (RTO/RPO + drilled restore is the recovery backstop for a bad migration).

## Revision (2026-08-07)
The sole-migrator decision **extends to seed data**: the same startup owner that applies the schema
also runs the module seeders, in the same call, on the same boot. The Decision above covered
migrations only, so the seeding half of that startup pipeline is recorded here, together with the
trade-off it carries.

1. **Seeding runs after the strategy switch, unconditionally.** `InitializeDatabaseAsync` ends with
   `moduleLoader.SeedAllAsync(...)` placed *outside* the `DatabaseInitStrategy` switch
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`, switch). Every enabled module's `IModuleSeeder` therefore runs on every boot, in every
   environment, under both strategies including the production `"None"` guard: choosing `"None"`
   opts out of applying migrations, not out of seeding. `ModuleLoader.SeedAllAsync` just walks its
   seeder list in module registration order and awaits each one
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`; the list is
   built only for enabled modules). Nothing on that path consults the hosting
   environment, and the service hosts call the extension method straight after `builder.Build()`
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`; `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), so production re-seeds on
   every revision.
2. **Idempotency is delegated entirely to each seeder.** There is no framework-side ledger for seed
   data: no `__EFMigrationsHistory` equivalent, no marker row, no "already seeded" flag. The loop
   above simply invokes; a seeder that inserts blindly inserts again on the next boot. Each seeder
   owns the guard: `ConferenceModuleDbSeeder` opens each step with an `ExistsAsync` probe and returns
   early when the row is present, matching the pre-rename event name too so a database seeded before
   the rename stays idempotent
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`).
3. **Deterministic seed identifiers are what make that guard cheap.** The `DbSeeder` base converts an
   integer seed id to the module's identifier type: `int` passes through, and a `Guid` alias is
   manufactured by writing the int into a zeroed 16-byte span, so the same seed integer yields the
   same Guid on every boot, host and machine
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs`).
   Re-running a seeder against a populated database collides with the existing keys by construction
   instead of minting new ones.
4. **The accepted trade-off is the same bargain as auto-migrate-on-boot.** One owner, one mechanism,
   one fewer moving part, paid for with a correctness obligation on the seeder author rather than on
   the pipeline: a seeder that omits its existence check ships duplicate rows to production on the
   next deploy and no gate here will catch it. Volume-sensitive seed data is held back by
   configuration, not by the framework: ADC's sample browse data sits behind
   `Seeding:IncludeSampleConferenceData`, which production leaves unset, so prod databases receive
   only the real events and questions
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`).
   ADR-059 records how the loader discovers and orders those seeders; this record owns the policy of
   running them in production on every boot.

## Revision (2026-10-01)
No decision or rationale changed: every service host still sets `DatabaseInitStrategy = 'Migrate'` in
production and remains the sole migrator of its database. The Context now records two framework
facts that had moved under it: PostgreSQL joins Cosmos and SQLite as an engine whose migrationless
source is created with `EnsureCreated` ahead of the strategy switch
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`), and
a tenant's own copy of such a source is created under either strategy, not only under `"Migrate"`. The Decision notes that the model-drift gate runs on pull requests only, and
the Trade-offs name the expand/contract migration guard as a second build-time control beside it.
Refreshed citations: the strategy check, both `main.bicep` setting lines,
both `deploy.yml` sole-migrator comments and drift-gate steps. Separately, the startup path the
2026-08-07 revision describes is now reached through `InitializeDatabaseUnlessDesignTimeAsync`, which
skips initialization and seeding only for build-time OpenAPI generation in Development;
production still migrates and re-seeds on every boot.

## Revision (2026-10-06)
No decision changed; every service still migrates and seeds itself at startup. Corrections to the
2026-08-07 revision, whose text stays as recorded:

- **Seeding is default-scope only, after a tenant pass.** `InitializeDatabaseAsync` now runs a
  tenant-database pass after the strategy switch and before seeding, and `SeedAllAsync` runs on the
  default scope only, never per tenant
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`, switch). It still sits outside the switch, so `"None"` still seeds.
- **The environment is consulted once, at the host entry point.** The hosts now call
  `app.InitializeDatabaseUnlessDesignTimeAsync(moduleHost)`, which checks
  `IsDevelopment()` together with the OpenAPI design-time switch; outside that build-time
  run the path is environment-independent, so production still re-seeds every revision. The call
  follows `builder.Build()` after a few lines rather than immediately (ADC Identity
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, Conference, Engagement, Notification; Store Identity
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, Catalog, Sales).
- **Seeder probes now key on a stable identity first.** `ConferenceModuleDbSeeder` checks the
  Sessionize code or a fixed key before the (pre-rename) name, with `ignoreQueryFilters: true` so a
  soft-deleted seed row counts as present
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`).
  Not every step opens with `ExistsAsync`: the sample-data `SeedSampleEventLinksAsync` does not.
- `ModuleLoader.SeedAllAsync` is in `MMCA.Common/Source/Core/MMCA.Common.Application/Modules/ModuleLoader.cs`;
  a disabled module is skipped before its seeder is added.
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
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`, `RaiseCommandTimeouts`). In production the container startup probe
   (`/alive`, about 155 seconds: ADC `MMCA.ADC/infra/main.bicep`, Store
   `MMCA.Store/infra/main.bicep`) restarts a replica that is still waiting before
   that timeout is reached, so only waits under that window are survived. The Decision's "One
   applier per revision" bullet is replaced accordingly, and the Trade-offs bullet on rolling updates now names the wait.
2. **`minReplicas: 1` is a floor, not a ceiling.** Store's three services scale to 2
   (`MMCA.Store/infra/main.bicep`); ADC's Identity, Conference and Engagement scale to
   `conferenceScaledMaxReplicas` (2, or 4 in conference mode) and Notification to 2
   (`MMCA.ADC/infra/main.bicep`). Store's scale-out predates this
   ADR (Store commit `a472db8e`, 2026-04-12), so the earlier claim that migration serialization is
   the only correctness reason left for `minReplicas: 1` did not hold when written; the floor is a
   cost choice (`MMCA.ADC/AGENTS.md` states the same).
3. **ADC's Conference seeder tolerates a concurrent seed.** `ConferenceModuleDbSeeder` saves each
   step through `SaveToleratingConcurrentSeedAsync`, which treats a SQL Server unique or primary-key
   violation as another replica having seeded the same rows and detaches every Added, Modified or
   Deleted entry of the failing context, including the outbox rows the save captured
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`). Its first probe is now in `SeedCloudAiConferenceEventAsync` (`ExistsAsync` with
   `ignoreQueryFilters: true`); `SeedSampleEventLinksAsync` still has no
   `ExistsAsync` and relies on the link-add calls rejecting an existing link. Store's seeders have
   no such handling (`CatalogModuleDbSeeder.cs`, `SalesModuleDbSeeder.cs`).
4. **Related now names how traffic is kept off a migrating replica.** Initialization completes
   before the host starts listening (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`
   ahead of `app.RunAsync()`), so the replica is not reachable at all until it finishes;
   ADR-025's readiness gate is not what holds it back. ADR-003 joins Related for the outbox side of
   scale-out safety.
5. The code references in this ADR were re-checked against the source. The closing `minReplicas=1`
   single-applier sentence of ADC's `deploy.yml` sole-migrator comment is stale.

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
   (`MMCA.Store/.github/workflows/deploy.yml`). ADC's says every service scales out past
   one replica, EF Core serializes `MigrateAsync` with an `sp_getapplock` migrations lock, and
   `minReplicas: 1` is a cost floor, not a race guard (`MMCA.ADC/.github/workflows/deploy.yml`).
   The Decision's "No deploy-step backstop" bullet now cites both comments as agreeing with the
   concurrent-replica bullet above it instead of setting their last sentence aside.
2. The code references in this ADR were re-checked against the source. The `/alive` startup probes are still
   5/5/30, and the host call sites are all still ahead of `app.RunAsync()`.

## Revision (2026-10-26)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, scales above `minReplicas: 1`
(Store to 2; ADC to `conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2` at
`MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup probe at 5/5/30, and
initializes before it listens. ADC's Conference seeder still tolerates a concurrent seed by detaching every
Added, Modified or Deleted entry of the failing context.

1. The code references in this ADR were re-checked against the source. The host call sites are all still ahead
   of `app.RunAsync()`.

## Revision (2026-10-28)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, has no deploy-step migration
backstop, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2` at `MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup
probe at 5/5/30, and initializes before it listens. What changed is the scope of the expand/contract guard.

1. **The expand/contract guard also catches renames.** Both guards match
   `DropColumn|DropTable|DropIndex|RenameColumn|RenameTable` in a new migration's `Up()` body (the
   text from `protected override void Up(` to `protected override void Down(`) and fail unless that
   same `Up()` body carries an `EXPAND-CONTRACT-OVERRIDE` marker, on the stated ground that a rename
   breaks the old revision exactly like a drop (`MMCA.Store/.github/workflows/deploy.yml`, `MMCA.ADC/.github/workflows/deploy.yml`). The Trade-offs bullet now lists all five
   operations.
2. The code references in this ADR were re-checked against the source. The host call sites are all still ahead
   of `app.RunAsync()`.

## Revision (2026-11-23)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, has no deploy-step migration
backstop, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2`, in `MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup
probe at 5/5/30, and initializes before it listens. What changed is where concurrent-seed tolerance lives and
how hosts reach initialization.

1. **Concurrent-seed tolerance is a framework base, not a Conference seeder feature.**
   `SaveToleratingConcurrentSeedAsync` and its violation handling live in the Common `DbSeeder` base
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs`, detach); the violation is classified by the unit of work's
   `IUniqueConstraintViolationDetector` when it exposes one, else by
   `SqlServerUniqueConstraintViolationDetector`, rather than by a SQL
   Server-only check. Store's seeders no longer save with a plain `SaveChangesAsync`: Catalog saves
   through the helper at
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/DbContexts/Seeding/CatalogModuleDbSeeder.cs`
   and Sales at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Persistence/DbContexts/Seeding/SalesModuleDbSeeder.cs`;
   both apps' Identity seeders derive Common's `IdentityModuleDbSeederBase`, which saves through it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/IdentityModuleDbSeederBase.cs`).
   ADC's `ConferenceModuleDbSeeder` derives `DbSeeder`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/Seeding/ConferenceModuleDbSeeder.cs`)
   and calls the inherited helper. The Decision's
   concurrent-replica bullet now says so.
2. **Hosts reach initialization through `UseMmcaServiceHostAsync`.** No ADC or Store service calls
   `InitializeDatabaseUnlessDesignTimeAsync` directly; each calls `await
   app.UseMmcaServiceHostAsync(host)`, which checks the host's OpenAPI registration first, then runs
   `InitializeDatabaseUnlessDesignTimeAsync(host.ModuleHost)`, then maps the default endpoints
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostApplicationExtensions.cs`). Initialization still completes before `app.RunAsync()`: ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, Conference, Engagement, Notification; Store Identity
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`, Catalog, Sales. Related now cites the Conference call site.
3. **The warm-replica floor is cited where source states it.** The cost-floor wording sits in
   `MMCA.ADC/infra/main.bicep` and `MMCA.ADC/.github/workflows/deploy.yml`, and Store's
   bicep says `minReplicas: 1` keeps a warm replica for the migrate-on-startup path
   (`MMCA.Store/infra/main.bicep`); `MMCA.ADC/AGENTS.md` carries no such text.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, has no deploy-step migration
backstop, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2`, in `MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup
probe at 5/5/30, and initializes before it listens. What changed is how the framework documents the two
strategies and the precise scope of the seeder's detach.

1. **The framework no longer recommends `"None"` for production.** `ApplicationSettings` documents
   `"Migrate"` as the default that applies pending migrations at startup in every environment,
   production included, and as multi-replica safe, and `"None"` as the posture for a deployment that
   applies migrations out of band
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Settings/ApplicationSettings.cs`); the
   strategy switch's comment says the same
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`).
   The `"None"` guard methods are still headed "Production guard". The Context and
   the Decision now say the apps run the framework default rather than override a "None for
   production" recommendation.
2. **The seeder detach is scoped to the failed save's contexts.** `DiscardFailedSave` walks the
   exception chain for a `DbUpdateException` and detaches every Added, Modified or Deleted entry of
   each distinct context among that exception's entries; when no `DbUpdateException` is present,
   nothing is detached
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Seeding/DbSeeder.cs`, loop). The Decision's concurrent-replica bullet now says so.
3. The code references in this ADR were re-checked against the source. The Conference seeder still derives
   `DbSeeder`, and the host call sites are all still ahead of `app.RunAsync()`.

## Revision (2026-12-08)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, has no deploy-step migration
backstop, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2`, in `MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup
probe at 5/5/30, and initializes before it listens. The two further `conferenceScaledMaxReplicas` scale blocks
and `/alive` startup probes in ADC's bicep belong to the database-free Gateway and UI front-door apps
(`gatewayApp`, `uiApp`), which set no `DatabaseInitStrategy` and so stay out of the Decision's list.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, is the sole migrator and seeder of its own database, has no deploy-step migration
backstop, scales above `minReplicas: 1` (Store to 2; ADC to `conferenceScaledMaxReplicas`, still
`conferenceMode ? 4 : 2`, in `MMCA.ADC/infra/main.bicep`, and Notification to 2), keeps the `/alive` startup
probe at 5/5/30, and initializes before it listens.

1. The code references in this ADR were re-checked against the source. ADC's front-door apps (`gatewayApp`,
   `uiApp`) set no `DatabaseInitStrategy`; `ModuleLoader.SeedAllAsync` skips a disabled module and adds an
   enabled module's seeder; the host call sites are all still ahead of `app.RunAsync()`.

## Revision (2027-01-01)
Re-verified against current source. Unchanged: every service host still sets `DatabaseInitStrategy =
'Migrate'` in production, and the service replicas still scale above `minReplicas: 1` (Store to 2; ADC to
`conferenceScaledMaxReplicas`, still `conferenceMode ? 4 : 2`, in `MMCA.ADC/infra/main.bicep`, and
Notification to 2). What changed is how ADC seeds its sample data, and three statements about seeding and
the replica floor are made exact.

1. **Sample-data seeding takes a distributed lock.** `ConferenceModuleSeeder.SeedAsync`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModuleSeeder.cs`) runs the
   Conference seeder under an `IDistributedLock` when `Seeding:IncludeSampleConferenceData` is true, because
   sample speakers, sponsors, partners and activities have no unique key for
   `SaveToleratingConcurrentSeedAsync` to trip on. Sample sessions have fixed primary keys and the speaker
   links have unique indexes, so the tolerance already covers those. Production leaves the flag unset and
   takes no lock. The Decision carries this as its own bullet.
2. **The Conference seeder is two partial files.** The event steps and their Sessionize-code probes are in
   `ConferenceModuleDbSeeder.Events.cs`, beside `ConferenceModuleDbSeeder.cs`; the Decision names both and
   no longer counts the save calls.
3. **Stable-identity probes cover events, questions and sessions only.** This narrows the 2026-10-06
   revision: the sample speaker, sponsor, partner and activity probes key on the name alone, so a renamed
   sample row is seeded again on the next start.
4. **Deterministic seed identifiers are not universal.** This narrows item 3 of the 2026-08-07 revision:
   in ADC and Store only Store's `CatalogModuleDbSeeder` calls `DbSeeder.GetId`. ADC creates its events and
   its sample speakers, sponsors, partners and activities with a null id, so a repeated insert mints a new
   key; the unique `SessionizeCode` index (`EventConfiguration`) stops a duplicate event, and the existence
   probes plus the lock in item 1 guard the other four.
5. **The `minReplicas: 1` reasons are attributed separately.** ADC's bicep states the cost floor, Store's
   the warm replica for the migrate-on-startup path. Neither floor guards a race: both `deploy.yml` comments
   say the migrations lock serializes concurrent replicas.
