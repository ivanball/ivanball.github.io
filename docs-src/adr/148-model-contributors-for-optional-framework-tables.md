# ADR-148: Model Contributors for Optional Framework Tables (the Base Context Stays Closed)

## Status
Accepted (2026-11-30). Released in MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md:427`, the entry at
`:451`); the generated EF model of every framework table is unchanged by it, so no consumer needed a
migration for this change. Builds on [ADR-006](006-database-per-service.md) (one sealed context class per
engine, one instance per database) and [ADR-018](018-polyglot-persistence.md) (relational engines beside
Cosmos DB). Revised 2026-12-06: the context is 1111 lines at v1.338.0 (890 at v1.324.0), and the
rationale now says that a new framework table still adds an `Enable*` flag to `DesignTimeDbContextOptions`
and an `AddContributorWhen` line to the design-time helper; the decision is unchanged. Revised
2026-12-08: `ApplicationDbContext` is a five-file partial class split by concern since v1.340.0, so
the size text gives the current files and the partial-classes alternative now records that split
(contributors still own every optional table's mapping); anchors refreshed after v1.340.0. Revised
2026-12-18: the steps for the next optional framework table now name the hand-listed tests that go with
it, and the context size is restated at v1.346.0; anchors refreshed at v1.346.0.

## Context
Nine framework features own an optional table: the job store, the change trail, refresh sessions,
stored permission grants, view-as grants, feature-flag overrides, passkeys, machine clients and webhook
subscriptions. Each table must appear only in the model of the database its feature names, and only
when the host turned the feature on, so that every other database's model and migrations stay
byte-identical.

Up to MMCA.Common v1.323.0 each of them was wired into `ApplicationDbContext` by hand. The context held
one `_xxxTableEnabled` field per feature, resolved in `OnConfiguring` through one `Resolve*Gate` method
per feature (six of them, at `ApplicationDbContext.cs:1075-1147` in that release, called at `:431-441`),
one `if (_xxxTableEnabled) Configure*(modelBuilder)` branch per feature in `OnModelCreating`, and a
nine-bit `ModelGateMask` that the model cache key read so that differently opted-in hosts in one process
did not share a cached model (`:198-207`). `DesignTimeDbContextHelper` repeated the same per-feature
wiring for `dotnet ef`. The file was 1222 lines at v1.323.0. Every new optional table therefore edited
the base context in four places and the design-time helper in a fifth, and a missed bit in the mask
would hand one host another host's model without any test failing.

The question this record answers is how an optional table joins the model of the one context class per
engine without that class knowing the feature exists.

## Decision
**An optional table is an `IModelContributor` registered by its feature's own `AddX` call. The base
context runs whatever contributors apply to its physical source and knows none of them by name.**

### The extension point
`IModelContributor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/IModelContributor.cs:40`)
has three members:

- **`Phase`** (`:46`), a `ModelContributorPhase`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ModelContributorPhase.cs:8`):
  `BeforeEntityPasses` (`:16`) runs beside the module entity configurations, so the soft-delete filter,
  the tenant filter and the concurrency-token passes see the contributed entity (the phase for an
  auditable or tenant-owned table); `AfterEntityPasses` (`:23`) runs after those passes and after the
  outbox, inbox and internal-command tables, so no pass touches it. Contributors sharing a phase run in
  registration order (`IModelContributor.cs:43-44`).
- **`AppliesTo(PhysicalDataSource)`** (`:56`): whether the contribution belongs in this context's model,
  typically "the feature is enabled and this is the database its settings name". It is the gate the old
  `Resolve*Gate` methods were.
- **`Configure(ModelBuilder, DataSource)`** (`:67`): adds the mapping. It must be a pure function of the
  contributor's type and the engine it is handed (`:58-60`): anything a host's settings change belongs in
  `AppliesTo` or in a distinct contributor type (`:27-33`).

`ApplicationDbContext.OnConfiguring` resolves every registered contributor from the root provider, keeps
the ones whose `AppliesTo` accepts the context's physical source, and orders them by phase with a stable
sort (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:64-68`,
held in `_modelContributors` at `ApplicationDbContext.cs:68`). `OnModelCreating`
(`ApplicationDbContext.Model.cs:158`) runs the `BeforeEntityPasses` set (`:163`), the three entity
passes (`:165-167`), the outbox, inbox and internal-command tables (`:169-176`), then the
`AfterEntityPasses` set (`:180`), through one loop (`ApplyModelContributors`, `:189-196`). The context
is a `public abstract partial class` (`ApplicationDbContext.cs:29`) in five files split by concern:
`ApplicationDbContext.cs` (198 lines), `.Model.cs` (240), `.FrameworkTables.cs` (226),
`.QueryFilters.cs` (163) and `.SaveChanges.cs` (326), 1153 lines in all at v1.346.0.

### Which feature registers which contributor
Each contributor is registered as a singleton by the call that turns its feature on, so the registration
is the opt-in:

| Table | Contributor phase | Registered by |
|---|---|---|
| Stored permission grants | After (`.../Persistence/Auth/PermissionGrantModelBuilderExtensions.cs:87`) | `AddStoredPermissionGrants` (`.../DependencyInjection.Auth.cs:185`, registration at `:193-194`) |
| Feature-flag overrides | Before (`.../Persistence/FeatureFlags/FeatureFlagOverrideModelBuilderExtensions.cs:89`) | `AddReloadableFeatureFlags` (`.../DependencyInjection.FeatureFlags.cs:49`, at `:73`) |
| Job store | After (`.../Scheduling/ScheduledJobModelContributor.cs:22`) | `AddScheduledJobs` (`.../DependencyInjection.Jobs.cs:37`, at `:52`) |
| Change trail | After (`.../Persistence/AuditTrail/AuditTrailModelContributor.cs:20`) | `AddAuditTrail` (`.../DependencyInjection.Jobs.cs:113`, at `:126`) |
| Machine clients | Before (`.../Persistence/MachineClients/MachineClientModelBuilderExtensions.cs:74`) | `AddMachineClients` (`.../DependencyInjection.MachineClients.cs:38`, at `:50`) |
| Webhook subscriptions | Before (`.../Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs:77`) | `AddWebhooks` (`.../Webhooks/WebhookServiceCollectionExtensions.cs:69`, at `:80`) |
| Refresh sessions | After (`.../Persistence/Auth/RefreshSessionModelBuilderExtensions.cs:143`) | `AddInfrastructure` (`.../DependencyInjection.cs:60`, at `:202-203`) |
| View-as grants | After (`.../Persistence/Auth/ViewAsGrantModelBuilderExtensions.cs:76`) | `AddInfrastructure` (at `:229-230`) |
| Passkeys | After (`.../Persistence/Auth/PasskeyCredentialModelBuilderExtensions.cs:75`) | `AddInfrastructure` (at `:240-241`) |

All paths are under `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/`. The three `AddInfrastructure`
contributors are registered unconditionally and decide in `AppliesTo` from their settings (for example
`RefreshSessions:Enabled` and `RefreshSessions:DataSourceName`, bound at `.../DependencyInjection.cs:193-196`
and named beside the registration at `:199-201`).
`TryAddEnumerable` keeps a repeated `AddX` from registering a contributor twice; the feature-flag call
uses its contributor's descriptor as its own "already registered" marker
(`.../DependencyInjection.FeatureFlags.cs:59-65`).

### The model cache key carries the contributor types
`DataSourceModelCacheKeyFactory.Create` keys EF's process-wide model cache on the context type, the
source name, `ModelContributorKey`, the strongly typed identifier key and the design-time flag
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/DataSourceModelCacheKeyFactory.cs:26-33`).
`ModelContributorKey` is the assembly-qualified type names of the applying contributors in application
order (`ApplicationDbContext.cs:99-100`), which replaces the nine-bit gate mask. Types, never instance
state, which is sound only because `Configure` may depend on nothing but its type and the engine
(`ApplicationDbContext.cs:90-97`): every model difference a setting makes shows up as a type joining or
leaving the key. `ModelCacheKeyGateTests`
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/ModelCacheKeyGateTests.cs:50`)
proves the key moves with every framework contributor.

### Design time
`DesignTimeDbContextHelper` registers the framework's contributors from the existing `Enable*` flags of
`DesignTimeDbContextOptions`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs:192-209`,
through `AddContributorWhen` at `:237`), then a host's own contributors after them (`:211-215`). A host
adds its own through `DesignTimeDbContextOptions.ModelContributors` and `AddModelContributor(...)`
(`.../Design/DesignTimeDbContextOptions.cs:264`, `:269`), constructed over the same settings it binds at
runtime, because a contributor registered at runtime but missing at design time makes the scaffolded
migrations and the running model disagree (`:257-263`). No consumer registers a contributor of its own
today.

### Relational engines only
Cosmos DB never runs the base model pipeline, so `OnConfiguring` resolves no contributors there and the
Cosmos cache key is never split by them (`ApplicationDbContext.Model.cs:61-68`; `IModelContributor.cs:36-37`).

### The gate: the model is proved unchanged, not argued
`FrameworkModelSnapshotTests`
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DbContexts/ModelSnapshots/FrameworkModelSnapshotTests.cs:35`)
serializes the design-time model of the framework tables, with every annotation, for SQL Server,
PostgreSQL and SQLite in three configurations each (no optional table, every optional table on the
`Default` source, every optional table on a named source; `:41-51`, `:54-69`) and compares it with a
committed golden per runtime: eighteen golden files beside the test, regenerated only deliberately with
`MMCA_UPDATE_MODEL_SNAPSHOTS=1` (`:26`). The goldens were generated before the refactor and are
byte-identical after it (`MMCA.Common/CHANGELOG.md:628`). Three guard facts sit beside them: the
every-table configuration really maps all nine tables (`:80-96`), the job table stays out of a named
source (`:98-109`), and registering the contributors in reverse produces the same golden, so a host's
`AddX` order cannot change its model (`:111-122`).

## Rationale
- **The base context is closed to new optional tables.** A tenth table is a new contributor and a
  registration in its feature's `AddX`; `ApplicationDbContext`, the cache key factory and the
  design-time helper's host-contributor loop need no edit. A framework table also adds an `Enable*`
  flag to `DesignTimeDbContextOptions`, an `AddContributorWhen` line to the helper's explicit list and a
  regenerated golden (see Consequences); at design time a host table needs only
  `AddModelContributor(...)`, beside its runtime registration.
- **The gate lives with the feature.** Which database a table belongs to is the feature's setting, and
  `AppliesTo` sits beside the mapping it gates, instead of a `Resolve*Gate` method in a file that has to
  know every feature's settings type.
- **The cache key cannot fall out of step.** The mask was a second list of the same nine features that
  had to be kept in sync by hand; the type list is derived from the contributors that actually applied.
- **One context per engine is untouched.** Contributors change how the one model is assembled, not how
  many context classes exist or which database a context targets, so ADR-006 holds as written.

## Trade-offs
- **One more indirection when reading the model.** The tables a source maps are no longer visible in
  `OnModelCreating`; a reader follows the registrations in the table above, or runs the snapshot test.
- **Runtime and design time are two registration paths.** A host contributor added at runtime but not
  through `AddModelContributor` produces migrations that miss its table. The framework's own are kept
  in step by the `Enable*` flags and the goldens; a host's are kept in step only by its own
  pending-model-changes check.
- **A hand-assembled service provider maps less.** A context built from a provider that registered a
  feature's settings but not its contributor no longer maps that table (`MMCA.Common/UPGRADING.md`,
  [1.324.0] section). That is the intended semantics (the registration is the opt-in) but it broke one
  consumer test that copied settings alone.
- **`Configure` must stay pure.** A contributor that read a setting inside `Configure` would let a second,
  differently configured host in the same process receive the first host's cached model. The
  interface remarks state the rule and the `ModelContributorKey` remarks restate it
  (`ApplicationDbContext.cs:90-97`); no analyzer or fitness test enforces it.

## Alternatives rejected
- **A context class per feature** (weighed 2026-11-30). Each optional table in its own context would
  keep the base class small, but it breaks ADR-006's one sealed context class per engine and one
  instance per database: a single database would be written through several contexts, the outbox and
  the unit of work would no longer share a transaction with the feature's writes, and migrations would
  split per feature. Revisit only if ADR-006 itself changes.
- **A partial file of `ApplicationDbContext` per feature** (weighed 2026-11-30). Giving each optional
  table its own partial file, holding its field, gate and configure call, would still edit the base
  type for every new table and could not be extended by a host from another assembly, because a
  partial class cannot span assemblies. The context is a partial class today
  (`ApplicationDbContext.cs:29`), but split by concern since v1.340.0 (model assembly, framework
  tables, query filters, save pipeline; `MMCA.Common/CHANGELOG.md:131`), a moves-only change to file
  layout. No partial file maps an optional table: `ApplicationDbContext.FrameworkTables.cs` holds the
  always-mapped outbox, inbox and internal-command tables (`:63`, `:138`, `:182`), and every optional
  table's mapping and gate still arrive through a contributor.
- **EF `IEntityTypeConfiguration` assembly scanning** (weighed 2026-11-30). Scanning would find the
  mappings without a registration, but a configuration class cannot express the per-source gate (the
  table belongs in one database and only when the feature is enabled), cannot choose a phase relative to
  the soft-delete and tenant passes, and would put every scanned table into every source's model.
  Revisit if EF adds a per-model gate to configuration discovery.

## Consequences
- Consumers needed no migration for this change; the consumer upgrade notes cover only a test or tool
  that builds a context from a hand-assembled provider (`MMCA.Common/UPGRADING.md`, [1.324.0] section).
- The next optional framework table follows the table above: a contributor class beside its mapping, a
  `TryAddEnumerable` registration in its `AddX`, an `Enable*` flag and an `AddContributorWhen` line in the
  design-time helper, and a regenerated, reviewed golden. Four test classes list the framework's tables
  by hand and are extended with it:
  - `ModelCacheKeyGateTests`: an entry in `ContributorOf` and `AllGates` (`:63-80`), without which
    `EveryFrameworkContributor_IsCoveredByTheKeyTheory` (`:170-178`) fails, and a case in the `OpenGate`
    switch (`:277-312`), whose default arm throws for a gate it does not know.
  - `FrameworkModelSnapshotTests`: the new flag (`:191-199`), without which the goldens never map the
    table, and the table name in `AllOnDefault_MapsEveryOptionalTable` (`:91-95`).
  - `DependencyInjectionModelContributorTests`
    (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionModelContributorTests.cs`):
    a row for the registering call, either in `OptInCalls` (`:32-39`) with its `Invoke` case
    (`:100-112`) or, for a contributor `AddInfrastructure` registers, among the inline rows
    (`:56-58`). In the second case the `HaveCount(7)` assertion (`:96`) fails until it is raised.
  - `DeleteBehaviorConventionTests`
    (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Domain/DeleteBehaviorConventionTests.cs`):
    the new flag in `SqlServerWithEveryOptionalTable` (`:149-157`).

  Only the first class is guarded by a reflection fact. A missing snapshot flag, table name, opt-in row
  or delete-behavior flag leaves the suite green with the new table unchecked there.

## Revision (2026-12-06)
Re-verified against current source. The decision, the phase order, the cache key, the nine
contributors and their phases and registering calls are unchanged; line anchors moved as
`ApplicationDbContext` grew, and two statements were made precise.

1. The context line count is now dated: 890 lines at v1.324.0, 1111 lines at v1.338.0 (`wc -l` of
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`).
2. The Rationale's "the design-time helper's loop need no edit" now names the host-contributor loop
   (`.../Design/DesignTimeDbContextHelper.cs:211-215`) and agrees with Consequences: a new framework
   table adds an `AddContributorWhen` line to the explicit list at `:192-209`, an `Enable*` flag on
   `DesignTimeDbContextOptions` (`.../Design/DesignTimeDbContextOptions.cs:41-157`) and a regenerated
   golden.
3. Anchors re-verified against current source: contributor resolution `ApplicationDbContext.cs:553-557`
   (guard comment `:550-552`), `OnModelCreating` `:647`, Before set `:652`, entity passes `:654-656`,
   outbox/inbox/internal-command `:659-665`, After set `:669`, `ApplyModelContributors` `:678-685`,
   `ModelContributorKey` `:114-115`, purity note `:105-112`; refresh-session phase
   `RefreshSessionModelBuilderExtensions.cs:143`; `AddStoredPermissionGrants`
   `DependencyInjection.Auth.cs:183` (registration `:191-192`); `AddInfrastructure` registrations
   `DependencyInjection.cs:196-197`, `:223-224`, `:234-235`, refresh-session settings `:187-188` and
   `:193-195`; the model-contributors CHANGELOG entry `MMCA.Common/CHANGELOG.md:451` (under
   `[1.324.0]` at `:427`).

## Revision (2026-12-08)
Re-verified against current source. The decision, the phase order, the cache key, the nine
contributors, their phases and their registering calls are unchanged. What moved is the layout of the
context: v1.340.0 split `ApplicationDbContext` into five partial files by concern (a moves-only change,
`MMCA.Common/CHANGELOG.md:23`), so the size text and the partial-classes alternative are restated and
every context anchor is re-pointed.

1. The size text now describes the current files instead of one `wc -l` count: a
   `public abstract partial class` (`ApplicationDbContext.cs:29`) in `ApplicationDbContext.cs` (198
   lines), `.Model.cs` (233), `.FrameworkTables.cs` (226), `.QueryFilters.cs` (163) and
   `.SaveChanges.cs` (326), 1146 lines in all at v1.341.0. The historical counts (1222 at v1.323.0, 890
   at v1.324.0, 1111 at v1.338.0) stand where earlier sections give them.
2. The rejected alternative is restated as "a partial file of `ApplicationDbContext` per feature".
   The context is partial today, but split by concern (model assembly, framework tables, query
   filters, save pipeline); no partial file maps an optional table, since
   `ApplicationDbContext.FrameworkTables.cs` maps only the always-present outbox, inbox and
   internal-command tables (`:63`, `:138`, `:182`), so contributors remain the extension point. The
   earlier "Revisit never" line no longer describes the code, because the class did become partial.
3. The `Configure` purity trade-off now says the rule is stated in the interface remarks and restated
   in the `ModelContributorKey` remarks (`ApplicationDbContext.cs:90-97`); no analyzer or fitness test
   enforces it (no analyzer, architecture rule or test in `MMCA.Common` checks what `Configure`
   reads).
4. Anchors re-verified against current source: contributor resolution
   `ApplicationDbContext.Model.cs:57-61` (guard comment `:54-56`, the Cosmos anchor `:54-61`),
   `OnModelCreating` `:151`, Before set `:156`, entity passes `:158-160`, outbox/inbox/internal-command
   `:162-169`, After set `:173`, `ApplyModelContributors` `:182-189`; `_modelContributors`
   `ApplicationDbContext.cs:68` (remarks `:52-67`), `ModelContributorKey` `:99-100`, purity note
   `:90-97`; `AddAuditTrail` `DependencyInjection.Jobs.cs:113` (registration `:126`);
   `AddInfrastructure` `DependencyInjection.cs:60` with registrations `:202-203`, `:229-230`,
   `:240-241`, refresh-session settings bound at `:193-196` and named at `:199-201`; the
   model-contributors CHANGELOG entry `MMCA.Common/CHANGELOG.md:520` (under `[1.324.0]` at `:496`).
   The Status paragraph's first sentence keeps its as-written CHANGELOG anchors (`:427`, `:451`),
   which now read `:496` and `:520`.

## Revision (2026-12-18)
Re-verified against current source. The decision, the phase order, the cache key, the nine
contributors, their phases and their registering calls are unchanged. What moved is the list of steps
for the next framework table, which gains its test edits, the dated context size, and line anchors.

1. Consequences now names the tests a tenth framework contributor extends. A reflection fact over the
   Infrastructure assembly fails while the contributor has no row in the cache-key theory
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/ModelCacheKeyGateTests.cs:170-178`,
   rows at `:63-80`), and the theory throws until the gate has an `OpenGate` case (`:309-310`). The
   snapshot test opens each optional table by setting its `Enable*` flag
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DbContexts/ModelSnapshots/FrameworkModelSnapshotTests.cs:191-199`)
   and lists the table names in its guard fact (`:91-95`). `DependencyInjectionModelContributorTests`
   (`:32-39`, `:56-58`, `:96`, `:100-112`) and `DeleteBehaviorConventionTests` (`:149-157`) list the
   registering calls and the flags by hand as well.
2. The size text is restated at v1.346.0: `ApplicationDbContext.Model.cs` is 240 lines and the five files
   total 1153. The seven added lines, in v1.343.0, attach `OriginSigningSaveChangesInterceptor`
   (`ApplicationDbContext.Model.cs:43-48`), which every `AddInfrastructure` host registers
   (`DependencyInjection.Jobs.cs:155`); a context built without `AddInfrastructure` runs without it. It
   is a save interceptor and not a change to how optional tables are mapped.
3. Anchors re-verified against current source: contributor resolution
   `ApplicationDbContext.Model.cs:64-68` (guard comment `:61-63`, the Cosmos anchor `:61-68`),
   `OnModelCreating` `:158`, Before set `:163`, entity passes `:165-167`, outbox/inbox/internal-command
   `:169-176`, After set `:180`, `ApplyModelContributors` `:189-196`; `AddStoredPermissionGrants`
   `DependencyInjection.Auth.cs:185` (registration `:193-194`); `AddWebhooks`
   `WebhookServiceCollectionExtensions.cs:69` (registration `:80`); the partial-split CHANGELOG entry
   `MMCA.Common/CHANGELOG.md:131` (under `[1.340.0]` at `:122`) and the model-contributors entry `:628`
   (under `[1.324.0]` at `:604`). The Status paragraph's first sentence keeps its as-written CHANGELOG
   anchors (`:427`, `:451`), which now read `:604` and `:628`.

## Related
[ADR-006](006-database-per-service.md) (one context class per engine, which this record keeps),
[ADR-018](018-polyglot-persistence.md) (why Cosmos DB is out of scope),
[ADR-073](073-multi-tenancy-model.md) (the tenant pass a `BeforeEntityPasses` contributor's entity
joins), [ADR-116](116-identity-completions-opt-in.md), [ADR-137](137-read-only-view-as-support-access.md),
[ADR-139](139-passkeys-webauthn-opt-in-sign-in.md), [ADR-140](140-machine-clients-oauth-client-credentials.md)
and [ADR-142](142-outbound-webhooks-and-delivery-lane.md) (features whose tables are contributors).
