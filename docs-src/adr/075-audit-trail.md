# ADR-075: Audit Trail (Same-Transaction Field-Level Change History)

## Status
Accepted (2026-08-13; corrected 2026-08-14: the adoption sweep and the `ApplicationDbContext` line
citations). The implementation lands in the MMCA.Common "enterprise capability wave" release
and is opt-in at three gates: `AddAuditTrail(configuration)` registers the interceptor, the settings, the
reader and the retention job, `AuditTrail:Enabled` (default false) maps the table and turns capture on, and
an entity is audited only when it carries the `IAuditedEntity` marker. Absent registration the interceptor
is not resolved and, while `AuditTrail:Enabled` is off, the whole feature is a no-op; turning it on
without the registration fails startup.
Revised 2026-09-07 (Store pins the reverse `[Pii]` convention with a fitness test, and deployed SQL
auditing backstops the in-database trail).
Revised 2026-09-25 (both apps' SQL auditing now records UPDATE and DELETE statements against the trail
table, by different means, and the code anchors are refreshed).
Revised 2026-10-01 (retention has no fallback: without the scheduler nothing is purged; see Revision below).
Revised 2026-10-06: inserts and deletes write one summary row, a store-generated key is fixed up by an `UPDATE` after the save, and ADC's trail-DML auditing therefore fires on routine inserts too.
Revised 2026-10-07: the key fix-up issues one filtered `UPDATE` per pending row rather than one statement covering all of them, `AuditTrailSettings` also carries `DataSource` (the engine the reader queries), and anchors are refreshed after the v1.233.0 release.
Revised 2026-10-21: redaction also covers `[Sensitive]` properties, `IAuthUser` credentials and encrypted columns, the reverse `[Pii]` rule lives in the shared `PiiConventionTestsBase` that Store, ADC and Helpdesk subclass, a fixed-up key equal to the captured one skips its `UPDATE`, and anchors are refreshed.
Revised 2026-10-26: the key fix-up writes the resolved key to the tracked trail row after each `UPDATE` and syncs its snapshot so that write is not saved again, and the reader and interceptor anchors are refreshed.
Revised 2026-10-28: anchors refreshed after later ADC and Store `infra/main.bicep` changes moved the SQL-auditing anchors, and ADC's `User` `[IdValueGenerated]` anchor moved one line.
Revised 2026-11-12: the framework ships an opt-in viewer (the `AuditHistoryControllerBase` endpoint, the `audit:view` permission and the `AuditHistoryPanel`), the read DTO moved to Shared as `AuditHistoryEntryDTO`, and the earlier "no controller and no UI" position is recorded under Alternatives rejected as revisited.
Revised 2026-11-23: redaction also covers every column of an owned value object behind a `[Pii]` navigation and the `ITwoFactorUserState` credentials (with `IsTwoFactorEnabled` kept readable), ADC's audited `Ticket` also takes the store-generated-key `UPDATE`, and anchors are refreshed after the later Common, Store and ADC releases.
Revised 2026-12-06: the key fix-up is batched (one `CASE`-valued `UPDATE` per up to 256 rows) and commits with the insert in a transaction the context opens when the caller has none (unless automatic transactions are switched off), the tracked key sync runs once after the last batch, the table is mapped by `AuditTrailModelContributor` (ADR-148) instead of a `ConfigureAuditTrail` method, `AuditTrailWriter` also writes app-defined event rows, and anchors are refreshed.
Revised 2026-12-08: the Decision now also names the existing ambient `System.Transactions` case in which the context opens no fix-up transaction of its own, and anchors are refreshed after `ApplicationDbContext` was split into partial files by concern.
Revised 2026-12-18: the origin-signing interceptor ([ADR-150](150-authenticated-origin-on-background-hops.md)) runs between the domain-event interceptor and the trail, absent registration is a no-op only while `AuditTrail:Enabled` is off (`AuditTrail:Enabled=true` without `AddAuditTrail` fails startup), Store's viewer also serves `ProductVariant` and `InventoryItem`, and anchors are refreshed.
Revised 2026-12-19 (v1.347.0): the reader, the endpoint and the UI service take an order choice (`AuditHistoryOrder`), newest first by default and oldest first on request; see the Revision of that date below.
Revised 2026-12-20 (v1.348.0): the reader and the explicit-event writer use the database that holds the entity (the configured `Default` is the fallback), and `RetentionDays` accepts `0`, which turns the purge off; see the Revision of that date below.
Revised 2026-12-23 (MMCA.Common v1.352.0): the retention job also deletes view-as grants past their own
retention; see Revision (2026-12-23).

## Context
The framework already answers "who touched this row last". Every `AuditableBaseEntity` carries
`CreatedOn/By` and `LastModifiedOn/By`, stamped by `AuditSaveChangesInterceptor` on the way into
`SaveChangesAsync`. What it cannot answer is "what changed". The stamps are a single overwrite: the
current value of `LastModifiedBy` erases the previous one, so a row that has been edited nine times
carries the ninth editor and nothing else. Soft-delete (ADR-005) preserves the row, not its history.

That gap becomes concrete the moment a regulated or contested question arrives: which administrator moved
this ticket's priority, what the price was before yesterday's edit, whether a role assignment predates or
postdates an incident. Every consumer in the workspace has the same gap and none of them has built the
same answer, which is exactly the shape of a framework concern rather than an application one.

Several questions had no recorded answer:

- **Where does the capture run?** A repository decorator sees intent but not the change tracker's diff.
  An application-layer handler sees the command, not the properties EF actually marked modified. A
  database trigger sees the diff and nothing else: no user, no correlation id, no PII knowledge.
- **Does the trail commit with the data or beside it?** A trail written after the commit can be lost by a
  crash in the window; a trail written to a different database cannot share the transaction at all.
- **What happens to personal data?** A change trail is precisely the store that outlives the erasure of
  the row it describes, so a naive old-value capture would recreate the personal data that ADR-005 exists
  to remove.
- **What stops it from swamping the database?** Auditing every entity in a shipped framework would put
  every consumer's write path on a multiplier they never asked for.

## Decision

### A `SaveChangesInterceptor` of its own, resolved optionally, running last
`AuditTrailSaveChangesInterceptor` (Infrastructure `Persistence/AuditTrail/`) joins the interceptors
`ApplicationDbContext.OnConfiguring` already passes to `optionsBuilder.AddInterceptors`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:19`,
where `AuditSaveChangesInterceptor` and `DomainEventSaveChangesInterceptor` are resolved with
`GetRequiredService` (`:26-27`) and the tenant, origin-signing and audit-trail interceptors with
`GetService` (`:34`, `:45`, `:55`)). The trail's is added on its own at `:57`, which is followed by the
flag recording that the trail is registered (`:58`): a host that never calls `AddAuditTrail` resolves
null, nothing is added to the pipeline, and the feature costs nothing. Such a host must also leave
`AuditTrail:Enabled` off: turning it on without the `AddAuditTrail` call fails startup with a message
naming the call, through the `AddInfrastructure` startup tripwire
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:107-114`,
registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:289-291`).

**Registration order is execution order and it is load-bearing.** The sequence is
`AuditSaveChangesInterceptor` (stamps `CreatedBy/On` and `LastModifiedBy/On`), then
`TenantSaveChangesInterceptor` (ADR-073, stamps `TenantId`), then `DomainEventSaveChangesInterceptor`
(writes the outbox rows), then `OriginSigningSaveChangesInterceptor`
([ADR-150](150-authenticated-origin-on-background-hops.md)), then `AuditTrailSaveChangesInterceptor`
last, so the diff it captures sees the final stamped values rather than a half-populated entity. The
signing interceptor touches only newly added outbox and internal-command rows
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs:54`,
`:66`), which are not audited entities, so it does not change what the trail captures. The audit-trail
rows the last interceptor adds are themselves never audited. `DesignTimeDbContextHelper` registers four
of the five, all but the origin-signing one
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs:166-167`,
`:173`, `:180`). Only the two `GetRequiredService` interceptors are hard requirements for `dotnet ef`; the
context resolves the other three with `GetService` (`.../ApplicationDbContext.Model.cs:34`, `:45`,
`:55`), so a design-time context builds without the origin-signing one, and omitting the tenant or
audit-trail one would still work too (the helper's own comment says so for the audit-trail one,
`DesignTimeDbContextHelper.cs:175-177`).

### `AuditTrailEntry` is deliberately not an auditable entity
The entity (Infrastructure `Persistence/AuditTrail/AuditTrailEntry.cs`) does **not** implement
`IAuditableEntity`, mirroring `OutboxMessage`. It therefore has no audit stamps of its own and no
soft-delete query filter. Its columns are `Id` (Guid), `EntityType`, `EntityKey`, `PropertyName`,
`OldValue` and `NewValue` (string, nullable), `Operation` (`Added` / `Modified` / `Deleted`), `ChangedBy`,
`ChangedOn`, `CorrelationId`, and a nullable `TenantId` populated when tenancy is active. The
interceptor writes the three change operations; `AuditTrailWriter` (`IAuditTrailWriter`, always
registered by `AddInfrastructure` and inert until the trail is enabled and mapped,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:143`, comment `:140-142`) writes explicit
app-defined event rows shaped like a summary row, whose `Operation` is any name of up to 16 characters
(`.../AuditTrail/AuditTrailWriter.cs:36`, `:43`, `:60-65`, `:86`; documented on the entity at
`.../AuditTrail/AuditTrailEntry.cs:4-7`).

### Capture is a change-tracker diff committed in the caller's transaction
`SavingChangesAsync` walks `ChangeTracker.Entries()` and keeps the entities carrying the marker
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:218`,
`:239`, `:268-271`). For a `Modified` entity it compares `OriginalValue` against `CurrentValue` for each
modified property and adds one row per property whose value actually changed, skipping concurrency tokens
and properties flagged modified but holding an equal value (`:344-373`, skips at `:346` and `:353`); a
changed owned value object is captured as `navigation.property` rows, including on an owner left
`Unchanged` (`:277`, `:298-302`, `:449`). Clearing an optional owned reference to null leaves no owned
entry and is not recorded (`:384-385`). An `Added` or `Deleted` entity writes a single summary row with a
null `PropertyName` (`:305-314`; `.../AuditTrail/AuditTrailEntry.cs:19-25`). Every row goes through
`context.Set<AuditTrailEntry>().Add(...)` (`:502`) into the same `SaveChanges` call as the data, so it
commits or rolls back with it: the outbox mechanic of ADR-003, applied to a different payload. One
exception: an inserted entity with a store-generated key has only a temporary key at capture, so after
the save the interceptor rewrites that row's `EntityKey` (`:316-322`). The fix-up is batched: one
statement per chunk of up to `KeyFixUpBatchSize` (256) rows (`:114`), as `ExecuteUpdateAsync` on the
async save path (`:563-570`, statement `:566-569`) and `ExecuteUpdate` on the sync one (`:583-589`,
statement `:586-588`), each restricted to the chunk's row ids and setting a `CASE` on the row id so
every row gets its own key, with the chunk padded to a power of two to bound the number of statement
shapes (`BuildKeyFixUp`, `:657-679`, padding `:659-664`). A row whose resolved key already equals the
captured one is dropped before batching (`TakeKeyFixes`, `:640-642`), so an audited save inserting N
such entities adds at most N / 256 statements, rounded up. The fix-up runs inside the save's
transaction (doc `:544-553`): the caller's when one is open (a transaction on the context or an ambient
`System.Transactions` one), otherwise one `ApplicationDbContext` opens for exactly this case before the
save (`NeedsKeyFixUpTransaction`, `.../DbContexts/ApplicationDbContext.SaveChanges.cs:99-105`, open and
ambient checks `:102-103`, pending-key check `:105`, used at `:48` async and `:84` sync), so the trail
row and its key commit together. That context-opened transaction is skipped when the engine is not
relational or the caller set `AutoTransactionBehavior.Never` (`:101`, `:104`); in the second case the
fix-up commits after the data save, so a crash in that window leaves the row holding the temporary key.
After the last batch the interceptor writes each resolved key to the tracked `AuditTrailEntry`, so the
in-memory instance matches the stored row (`CompleteKeyFixUp`, `:689-702`, call `:693`; `SyncTrackedKey`
`:710`, write `:713`). When the row is no longer `Added` it also sets that property's original value and
clears its modified flag, so the write is not saved again by a later save on the same context
(`:722-724`); while the row is still `Added` (the deferred acceptance under the context-opened
transaction) it leaves the snapshot alone, since accepting the row after the commit takes the value
(`:715-720`). `CompleteKeyFixUp` then marks the staged capture as no longer pending (`:698-701`).

Two mechanics are copied verbatim from `DomainEventSaveChangesInterceptor`:

- **A `DiscardAbandonedCapture` equivalent.** `EnableRetryOnFailure` re-runs `SavingChanges` against a
  change tracker that still holds the previous attempt's Added rows, so without an explicit discard one
  transient SQL fault writes the trail twice.
- **Mutation through `Add` only.** The save runs under `DetectChangesOnce` with automatic change detection
  off, so anything that relies on a later detection pass to be noticed is not noticed.

### PII is redacted at capture, never at read
A redacted property records `PiiRedactor.RedactedToken`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs:22`, the class at `:19`) for both the
old and the new value. Four things are redacted (`AuditTrailSaveChangesInterceptor.cs:776-779`, the same
check on the scalar and the owned path, `:358` and `:443`): a property carrying `[Pii]`, a property
carrying `[Sensitive]`, the credential members of an entity implementing `IAuthUser` or
`ITwoFactorUserState`, found through the interface map with no marker needed (`:139`, `:814-841`,
except `IsTwoFactorEnabled`, which stays readable as account state, `:848-849`), and any column mapped
through `EncryptedStringConverter`, which reaches the interceptor as decrypted plaintext and is redacted
with no attribute needed (`:779`; class doc `:51-63`). On the owned path a fifth condition applies:
when the owner's navigation itself carries `[Pii]`, every value column of the owned entry is redacted
whether or not the owned type marks its own members (`:402`, `:443`, `:415-417`; class doc `:44-50`). The trail
stores the fact that a personal or secret field changed, and never its contents.
Redacting on the way out instead would leave clear-text personal data at rest in a store that by
construction survives the erasure of the row it describes.

### Opt-in is a marker interface, plus a settings section
`IAuditedEntity` (Domain) is an empty marker. An entity is audited because someone wrote the interface on
it, which is what keeps volume a deliberate decision rather than a framework-imposed tax.
`AuditTrailSettings` binds section `AuditTrail` (`Enabled` default false, `RetentionDays` default 90 and
bounded `[Range(0, 3650)]`, where `0` turns the purge off, and `DataSource` default `SQLServer`, the
engine whose `Default` database serves a read or an explicit write that the entity's own database
does not;
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:26`,
`:49-50`, `:61`; captured at `AuditTrailReader.cs:49` and consumed at `:76`) through the ADR-070 fail-fast chain, which runs
`ValidateDataAnnotations` plus `ValidateOnStart` (`DependencyInjection.Jobs.cs:115-118`). Cosmos is
documented as unsupported for `DataSource` (`AuditTrailSettings.cs:58-59`) but not validated: the property
carries no validation attribute (`:61`). `AddAuditTrail(configuration)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs:113`) registers the
interceptor (`:122`) and the settings together, plus the table's `AuditTrailModelContributor` (`:126`),
`IAuditTrailReader` (`:128`) and `AuditTrailCleanupJob` (`:133`).

### The table lives in every relational source that adopts it
The table is an optional table contributed through the model-contributor extension point (ADR-148):
`AuditTrailModelContributor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailModelContributor.cs:17`)
runs in the `AfterEntityPasses` phase (`:20`), applies only when `AuditTrail:Enabled` is true (`:23`),
and maps a `dbo.AuditTrailEntries` table (`:29`) with two indexes: `IX_AuditTrailEntries_Entity` on
`(EntityType, EntityKey, ChangedOn)` for the read path (`:40-41`) and `IX_AuditTrailEntries_ChangedOn`
for the retention sweep (`:46-47`). `ApplicationDbContext` resolves the contributors when it is
configured, for relational engines only and ordered by phase
(`.../DbContexts/ApplicationDbContext.Model.cs:64-68`), and `OnModelCreating` (`:158`) applies them by
phase (`:163`, `:180`, `ApplyModelContributors` `:189`).
A same-transaction write requires the table in the same database as
the data, which is the outbox precedent (ADR-006) and the reason the trail is not one central store.
Cosmos skips it: the `CosmosDbContext` `OnModelCreating` override
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:119`) does
not call the base, and no contributor runs there (`:139-142`). The interceptor's model check then makes
capture a no-op there too (`AuditTrailSaveChangesInterceptor.cs:223-226`).

### Retention is the framework's first scheduled job
`AuditTrailCleanupJob` ships as the first `IScheduledJob` (ADR-074), purging rows older than
`RetentionDays`. The framework dogfoods its own scheduler rather than shipping a second periodic
mechanism. There is no fallback: the job runs only when the host also calls `AddScheduledJobs` and sets
`Scheduler:Enabled`, and without that the trail still records but nothing is purged (view-as grants included, see Revision 2026-12-23), `RetentionDays` is
inert and pruning is the operator's job
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs:102-106`).
A host can also switch the purge off on purpose: with `RetentionDays` set to `0` the job returns before
it computes a cutoff and logs that cleanup is disabled
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailCleanupJob.cs:77-81`,
the cutoff at `:83`), the meaning `0` already has for the outbox, internal-command and refresh-session
windows.

### The read surface is one interface, exposed by an opt-in endpoint and panel
`IAuditTrailReader` (Application) with an Infrastructure implementation querying by
`(EntityType, EntityKey)`, which is exactly the index. It returns one page of `AuditHistoryEntryDTO`,
newest first, with `page` 1-based and `pageSize` clamped to 1..500
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailReader.cs:20`, `:33-37`, `:40`).
The DTO lives in Shared (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auditing/AuditHistoryEntryDTO.cs:1`,
`:13`), the same type the UI panel renders
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auditing/AuditHistoryPanel.razor.cs:5`, `:24`),
and carries the trail row's columns except `TenantId` (`AuditHistoryEntryDTO.cs:15-54`). It replaces
`MMCA.Common.Application.Auditing.AuditTrailEntryDTO`, a Breaking entry (`MMCA.Common/CHANGELOG.md:1304`, under 1.289.0 at `:1300`)
with its mechanical fix in `MMCA.Common/UPGRADING.md:920-930`.

Exposure is opt-in in three further pieces, each of which a host can leave out:

- **Endpoint.** `AuditHistoryControllerBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AuditHistoryControllerBase.cs:48`)
  serves `GET {prefix}/{entity}/{key}?page=&pageSize=`, where `entity` is the entity's simple type name,
  case-insensitive, and the 200 body is a bare array with no total (`:29-32`, `:93`); `page` is at least 1
  and `pageSize` 1 to 500, default 50 (`:102-103`). A host derives it in one line, supplying the route,
  the API version and the entity types it serves (`:19-27`, constructor `:69`). Only audited entities can
  be served: a type that does not implement `IAuditedEntity`, or two types sharing a simple name, throws
  `ArgumentException` at construction (`:142-146`). A request naming an entity the controller does not
  serve answers 404 `AuditHistory.UnknownEntity`, and a blank key 400 `AuditHistory.KeyRequired`, neither
  reaching the reader (`:51`, `:54`, `:106-122`). The class carries
  `[HasPermission(AdministrationPermissions.ViewAuditTrail)]` (`:47`), so every derived controller
  inherits the gate. The reader reads each entity's history from the database that holds the entity,
  so one controller serves entities held in different databases of the same host, and a
  database-per-service host still mounts its own controller for the entities it owns (`:45-48`).
- **Permission.** `audit:view` is a framework permission
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs:46`) that a
  host grants the way it grants its own, through `PermissionRegistryBuilder.Grant` or a stored grant row
  (`:3-7`); a host that mounts the endpoint but grants the permission to no role serves an endpoint that
  denies everyone (`:10-13`).
- **Panel.** `AuditHistoryPanel` (`AuditHistoryPanel.razor.cs:22`) renders the entries as a table over a
  required `FetchPage` delegate, 20 rows a page with "Load more" (`:11-20`, `:40-45`). It checks no
  permission itself: its contract is that the page places it inside an authorization check on the audit
  permission (`:12-13`). `AddAuditHistoryUI()` registers its client, `IAuditHistoryUIService`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs:437-439`;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auditing/IAuditHistoryUIService.cs:11`, `:24`),
  and nothing else in the framework calls it (`DependencyInjection.cs:432-433`).

A host that adopts none of the three exposes no audit endpoint and renders no history; the reader stays
an injectable read a consumer may wrap in its own query instead (`IAuditTrailReader.cs:11-14`).

Adoption in the consumer sweep is seven relational sources, each with its own migration: ADC's Identity,
Conference and Engagement services (its Notification service does not call `AddAuditTrail` and has no
trail migration), Store's Catalog, Sales and Identity services (Store is database-per-service, so each
adopts separately rather than sharing one database), and Helpdesk's Tickets.

The viewer is adopted in all three consumers:

- **Store** mounts one `AuditHistoryController` per service: Catalog serves `Product`,
  `ProductVariant` and `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/AuditHistoryController.cs:18`,
  `:21`), Sales `Order`, `ShoppingCart` and `InventoryItem`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/AuditHistoryController.cs:19`, `:22`)
  and Identity `User` and `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AuditHistoryController.cs:18`,
  `:21`). It grants `audit:view` to Admin only
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Authorization/CatalogPermissionGrants.cs:31`,
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Authorization/SalesPermissionGrants.cs:31`,
  `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Authorization/IdentityPermissionGrants.cs:35-37`;
  pinned, Admin yes and Customer no, by
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/AuditHistoryPermissionTests.cs:30`,
  `:35`) and renders the panel on the product and order detail pages behind a permission-claim check
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductDetail.razor:209`, check
  `ProductDetail.razor.cs:129`;
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/OrderDetail.razor:122`, check
  `OrderDetail.razor.cs:142`).
- **ADC** mounts one per service: Identity serves `User`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/AuditHistory/AuditHistoryController.cs:17`,
  `:20`), Conference `Event`, `Session` and `Speaker`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/AuditHistory/AuditHistoryController.cs:19`,
  `:22`) and Engagement `CheckIn`, `PointsEntry` and `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/AuditHistoryController.cs:19`,
  `:22`). It grants `audit:view` to Organizer only, never ContentEditor, once, in the map the
  token-minting host reads
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissionGrants.cs:33-35`,
  `:42-50`; the test pins that Organizer holds it and Attendee does not, and has no fact for
  ContentEditor,
  `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AuditViewGrantTests.cs:20-36`), and renders
  the panel on the event and session detail pages
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventDetail.razor:209-212`,
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionDetail.razor:206-209`).
- **Helpdesk** mounts the endpoint only, for `Ticket`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/AuditHistoryController.cs:22`,
  `:29-30`). The seed ships without an identity issuer, so the controller is `[AllowAnonymous]` until one
  is added, since the inherited gate would otherwise deny every caller (`:24-28`), and its UI renders no
  panel.

## Rationale
- **`IAuditableEntity` is a statement about a business row, and an audit row is not one.** The interface
  means "this row stamps who created and last modified it and participates in soft-delete". An audit row
  has no author beyond the write that produced it, so the stamps would be noise; it must never be
  soft-deleted, because a soft-deleted audit row is a rewritten history that a query filter quietly hides;
  and it would recurse if the stamping interceptor touched it, since stamping is itself a change.
  `OutboxMessage` made the same call for the same three reasons, and matching it keeps one rule for
  infrastructure rows rather than two.
- **The change tracker is the only place the diff actually exists.** EF has already resolved which
  properties changed and holds both values; a decorator above it would have to re-read the row to
  reconstruct what EF discarded, and a database trigger would have the values but none of the identity,
  correlation or `[Pii]` context that makes the row useful.
- **Same-transaction is the difference between a trail and a hint.** A trail written after the commit is
  lost by a crash in the window, and a trail that can be lost is one nobody can rely on in the argument it
  exists to settle. The outbox has run this exact mechanic in production for the whole life of the
  framework, so this is a proven path rather than a new one.
- **Running last is what makes the captured values final.** Capturing before the stamp interceptor
  would record a stale `LastModifiedBy` on rows the same save is about to correct (the trail's own
  `TenantId` comes from the context's current tenant, so it does not depend on order), which is worse than not capturing at all: a wrong history reads exactly like a right
  one.
- **Redacting at capture is the only version that survives erasure.** ADR-005 anonymizes a row in place on
  a data-subject request. If the trail held the old clear-text value, erasure would delete the data from
  the row and leave it in the history, so the compliance path would be defeated by the audit path.
- **Opt-in per entity keeps the cost proportional to the value.** A framework that audited everything
  would multiply every consumer's write volume for rows nobody will ever ask about. The marker makes the
  cost a per-entity decision made by the team that knows which rows get argued over.
- **Reusing the scheduler proves the scheduler.** Retention is a real recurring job with a real failure
  mode, so making it the first `IScheduledJob` exercises ADR-074 in the framework's own code rather than
  waiting for a consumer to be the first to find out.

## Trade-offs
- **Write amplification is real and it is on the caller's latency path.** An update that changes twenty
  properties writes twenty rows inside the caller's transaction (an insert or a delete writes one summary
  row), so an audited save is slower than an
  unaudited one, and the trail is not a beside-the-request concern the way a background publish is.
- **A per-source table makes cross-database history a fan-out.** "What happened to this user across the
  whole system" is a query against ADC's three audited databases, and the framework does not ship that
  query.
- **Values are strings, so a reader gets a rendering rather than a value.** A decimal, an enum and a date
  all arrive as text formatted at capture time, and a large column is stored at whatever length it had.
- **Redact-at-capture is irreversible, which is the point and also a limit.** A redacted field's old
  value (`[Pii]`, `[Sensitive]`, an `IAuthUser` or `ITwoFactorUserState` credential or an encrypted
  column) is gone from the trail
  forever, so the trail can never answer "what was this email address before it changed".
- **The marker is per entity, not per property.** Opting an entity in captures every changed property it
  has except its concurrency token, including the ones nobody wanted a history of; a redacted property
  still gets a row, with the redacted token in both value columns.
- **Nothing enforces the interceptor ordering.** It is registration order held by review, with no fitness
  test asserting it, and another interceptor inserted in the wrong position silently changes what the
  trail sees rather than failing anything.
- **Retention is a purge, not an archive.** Rows past `RetentionDays` are deleted with no cold-storage
  path in v1, so the answer to a question older than the window is that there is no answer. The one
  alternative is all or nothing: `RetentionDays` `0` keeps every row, and with it every value the
  trail ever recorded (see the Revision of 2026-12-20 for what that costs).
- **Cosmos-backed sources get no trail at all.** The engine that cannot join the transaction is simply
  skipped, so a consumer's audit coverage is decided by ADR-018 placement rather than by intent.
- **An opt-in viewer means the capability is invisible until a host adopts it.** Rows accumulate from the
  day `AddAuditTrail` is called; nobody sees them until the host derives an `AuditHistoryControllerBase`
  controller, grants `audit:view` to a role and renders `AuditHistoryPanel` on a page, or writes its own
  surface over `IAuditTrailReader`.
- **The panel leaves authorization to its page.** It checks no permission itself
  (`AuditHistoryPanel.razor.cs:12-13`), so a page that renders it unguarded shows an empty, failing panel
  to a user the endpoint refuses; the endpoint's class-level gate (`AuditHistoryControllerBase.cs:47`), not
  the panel, is what protects the data.

## Alternatives rejected
- **Ship no controller and no UI, leaving the read surface to each consumer** (the original position: a
  change history carries real authorization and presentation opinions, and consumers hold those
  opinions). Revisited on 2026-11-12: every consumer that wanted to see the trail would write the same
  read-only, paged, permission-gated endpoint over the same reader, so the framework now ships that
  endpoint, its permission and a panel, each opt-in (see the Decision). The authorization opinion stays
  with the consumer: the framework names one permission and the host decides which roles hold it, or
  none (`AdministrationPermissions.cs:9-13`).

## Revision (2026-09-07)
Two additions from the 2026-09-07 security review.

1. **The `[Pii]` convention is now checked in both directions** (SEC-Store-19 / SEC-Store-24). The
   shared base already obliged a `[Pii]` property's entity to be anonymizable. Store adds the reverse
   assertion: whatever `Anonymize()` actually overwrites must carry `[Pii]`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/PiiConventionTests.cs:76`),
   with a companion test that every anonymizable domain entity is covered by a sample so the first
   test cannot pass vacuously (`:55`). This catches the failure mode the forward rule cannot: a field
   the erasure path overwrites but the attribute does not cover keeps its pre-erasure value in the
   audit trail's `OldValue` for the full retention window (`:106`), which is an erasure promise
   broken by the record that exists to prove erasure happened.
2. **The trail is backstopped by database-level auditing** (SEC-Store-21). The application owns its
   own trail table, so an actor with write access to the database can edit the evidence. Both apps
   deploy SQL auditing to the Log Analytics workspace, and both record `UPDATE` and `DELETE`
   statements against the trail table there, outside the application's reach, by different means
   (see the 2026-09-25 revision below). That makes the trail tamper-evident, not tamper-proof: the
   same credential can still rewrite the table, but a rewrite leaves a trace somewhere that
   credential cannot reach.

## Revision (2026-09-25): both apps record trail DML, by different means
Revision item 2 above previously held for Store only: ADC's server-level audit carried no statement
auditing, so a rewrite of `dbo.AuditTrailEntries` by the shared admin login left no record. Both apps
now record trail DML, each shaped by its own volume decision.

- **Store: statement auditing at the server.** `sqlAuditingSettings`
  (`MMCA.Store/infra/main.bicep:894`) lists `BATCH_COMPLETED_GROUP` plus the two authentication groups
  (`:875-878`), routed through a `SQLSecurityAuditEvents` diagnostic setting on the master database
  (`:852`). The rationale, including why the batch group is the only way to cover the trail table at
  server scope, is at `:822-846`. The batch group records every statement, so the workspace daily cap
  is sized for it (`MMCA.Store/infra/foundation.bicep:57`, `dailyQuotaGb: 3`).
- **ADC: object-scoped auditing per database.** The server-level policy `sqlServerAuditing`
  (`MMCA.ADC/infra/main.bicep:872`) stays authentication, principal, role, permission and schema-change
  groups only (`:878-885`), with no statement group, for volume (`:863-869`). A database-level policy,
  `auditTrailDmlAuditing` (`:1026`), adds `UPDATE ON dbo.AuditTrailEntries BY public` and
  `DELETE ON dbo.AuditTrailEntries BY public` (`:1034-1035`) on the three databases that carry the trail
  (`auditTrailDatabaseNames`, `:1004`), each with its own `SQLSecurityAuditEvents` diagnostic setting
  (`auditTrailDiagnostics`, `:968`). The rationale is at `:938-961`. Because the trail is append-only in
  normal operation, these actions fire on tampering and on the retention purge only, and the daily cap
  is unchanged. `SqlAuditConventionTests`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs:12`)
  pins both actions in `main.bicep` (`:17`) and the database list (`:36`).

## Revision (2026-10-01): retention has no fallback, and the current-state text matches the code
- **Retention runs on the scheduler or not at all.** The Decision previously named a
  `PeriodicBackgroundService` subclass as the fallback for a host without the scheduler. No such class
  exists: `AddAuditTrail` registers `AuditTrailCleanupJob` as a scheduled job
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs:124`), and without
  `AddScheduledJobs` plus `Scheduler:Enabled` nothing is purged and `RetentionDays` is inert (`:97-101`).
- **Opt-in is three gates, not two.** `AuditTrail:Enabled` defaults to false
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:26`)
  and gates both the table (`.../ApplicationDbContext.cs:333`, `:852`) and capture, since the interceptor
  returns when the model has no `AuditTrailEntry`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:183`).
  `AddAuditTrail` also registers `IAuditTrailReader` (`DependencyInjection.Jobs.cs:119`).
- **The table carries a second index**, `IX_AuditTrailEntries_ChangedOn`, for the retention sweep
  (`.../ApplicationDbContext.cs:876-877`).
- **The ordering rationale no longer claims a null `TenantId`.** The trail row's `TenantId` is read from
  the context's current tenant (`AuditTrailSaveChangesInterceptor.cs:194`), not from the stamped entity,
  so only the stale `LastModifiedBy` half depends on running last.
- **A `[Pii]` property is captured, redacted.** The Trade-offs entry previously said only non-PII
  properties are captured; every changed property gets a row, a personal one with the redacted token on
  both sides (`AuditTrailSaveChangesInterceptor.cs:303`).
- Anchors refreshed: `ApplicationDbContext.cs` interceptor block `:298-323`, `OnModelCreating` `:417`,
  `ConfigureAuditTrail` `:436` / `:850`; `CosmosDbContext.cs` `SupportsOutbox` `:121`; `AddAuditTrail` now
  cited in `DependencyInjection.Jobs.cs:108`. The bicep anchors in the 2026-09-25 revision have since moved
  (Store `MMCA.Store/infra/main.bicep:885`, ADC `MMCA.ADC/infra/main.bicep:846` and `:1003`) and are left
  as recorded there; the auditing content is unchanged.

## Revision (2026-10-06): row shape, the key fix-up, and current anchors
- **Only an update writes one row per changed property.** An `Added` or `Deleted` entity writes a single
  summary row with a null `PropertyName`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:265-274`),
  concurrency tokens and flagged-but-equal values are skipped (`:305`, `:312`), and owned value-object
  changes are captured as `navigation.property` rows (`:394`). The Decision and Trade-offs now say so.
- **The trail is not strictly append-only.** An inserted entity with a store-generated key gets its row's
  `EntityKey` rewritten by an `ExecuteUpdate` after the save (`:276-282`, `:507-509`), outside the
  transaction when none is open. ADC's audited `User`, `Event`, `CheckIn` and `PointsEntry` carry
  `[IdValueGenerated]` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:33`,
  `.../Conference/MMCA.ADC.Conference.Domain/Events/Event.cs:23`,
  `.../Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs:27`,
  `.../Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs:30`), which makes their keys
  store-generated on SQL Server
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs:103-104`).
  So the 2026-09-25 statement that ADC's `UPDATE ON dbo.AuditTrailEntries BY public` action
  (`MMCA.ADC/infra/main.bicep:1034`) fires on tampering and the retention purge only no longer holds: it
  also fires on every insert of those entities. The actual audit volume was not measured.
- **`dotnet ef` needs only the two required interceptors.** The design-time helper registers all four,
  but omitting the tenant or audit-trail one would still work (`DesignTimeDbContextHelper.cs:162-164`).
- **Cosmos no longer cites `SupportsOutbox`**, which does not exist; the skip is the `OnModelCreating`
  override that does not call the base (`CosmosDbContext.cs:119`, `:139-140`).
- **Current locations for anchors recorded in older revisions.** `ApplicationDbContext.cs`: interceptor
  block `:297-322`, `OnModelCreating` `:416`, `ConfigureAuditTrail` call `:435` and method `:847`, flag
  `:332` checked at `:849`, indexes `:867-868` and `:873-874`. `AuditTrailSaveChangesInterceptor.cs`: the
  no-`AuditTrailEntry` gate `:184`, `TenantId` from the context `:195`, both sides redacted at `:324-325`
  (scalar) and `:395-396` (owned). Store `MMCA.Store/infra/main.bicep`: `sqlAuditingSettings` `:885`,
  `BATCH_COMPLETED_GROUP` `:895`, the two authentication groups `:896-897`, `sqlAuditDiagnostics` `:871`
  (category `:878`), rationale `:841-865`. ADC `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing` `:872`,
  groups `:879-885`, `auditTrailDiagnostics` `:1010`, rationale `:979-1003`, `auditTrailDatabaseNames`
  `:1004`, `auditTrailDmlAuditing` `:1026` (the 2026-10-01 note's `:846` and `:1003` were wrong).
- Every anchor in the live sections was re-verified against current source.

## Revision (2026-10-07): per-row key fix-up, the reader's data source, and current anchors
Re-verified against current source. The capture mechanics, the row shape, the opt-in gates, the
redaction rule, the Cosmos skip and both apps' SQL-auditing content are unchanged; no fitness test
asserts interceptor ordering (none in `MMCA.Common.Testing.Architecture` references an interceptor) and
no controller or UI in ADC, Store or Helpdesk `Source/` consumes `IAuditTrailReader`, so those Decision
and Trade-offs statements stand. What moved is one description, one omitted setting, the design-time
omission note and the anchors.

1. **The key fix-up is one statement per row, not one for all rows.** The Decision previously described
   a single set-based `ExecuteUpdate`. The interceptor loops over the pending rows and issues one
   `UPDATE` per row, filtered by that row's `Id`: `ExecuteUpdateAsync` on the async path
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:498`,
   `:507-509`) and `ExecuteUpdate` on the sync path (`:541-543`). Each one is set-based in the sense the
   method's own doc comment uses (it bypasses the change tracker, `:482-484`). This matches ADC's bicep note of "one UPDATE per row" (`MMCA.ADC/infra/main.bicep:1012-1016`).
2. **`AuditTrailSettings` has a third property.** `DataSource` (default `SQLServer`) names the engine
   whose `Default` database `IAuditTrailReader` queries
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:46`,
   consumed at `AuditTrailReader.cs:53`). Cosmos is documented as unsupported (`:44`) but not
   validated, since the property has no validation attribute and `AddAuditTrail` runs only
   `ValidateDataAnnotations` plus `ValidateOnStart` (`DependencyInjection.Jobs.cs:110-113`); `RetentionDays` is bounded `[Range(1, 3650)]` (`:37`). The
   Decision now lists all three.
3. **The design-time omission note cites the context, not only the helper.** The helper's comment covers
   the audit-trail interceptor alone (`DesignTimeDbContextHelper.cs:162-164`); the tenant interceptor's
   optional resolution is `ApplicationDbContext.cs:305`.
4. Anchors re-verified against current source: `ApplicationDbContext.cs` interceptor block `:297-322`
   (`GetRequiredService` `:297-298`, `GetService` `:305` and `:319`, `AddInterceptors` `:321`), flag
   `:332`, `OnModelCreating` `:417`, `ConfigureAuditTrail` call `:436` and method `:848`, flag checked
   `:850`, `ToTable` `:857`, `IX_AuditTrailEntries_Entity` `:868-869`, `IX_AuditTrailEntries_ChangedOn`
   `:874-875` (the 2026-10-06 list's `:416`, `:435`, `:847`, `:849`, `:867-868`, `:873-874` were correct
   when recorded and moved down one line when Common #518 added a comment line at `:391`); `AuditTrailEntry.cs` row-shape paragraph `:18-22`; ADC `MMCA.ADC/infra/main.bicep`:
   `sqlServerAuditing` `:888`, groups `:895-901`, server volume rationale `:879-887`, trail-DML
   rationale `:995-1023`, `auditTrailDatabaseNames` `:1024`, `auditTrailDiagnostics` `:1030`,
   `auditTrailDmlAuditing` `:1046`, `UPDATE` and `DELETE` actions `:1054-1055`. The older anchors in the
   dated revisions above are left as recorded.

## Revision (2026-10-21): wider redaction, the shared reverse `[Pii]` rule, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up, the opt-in gates, the Cosmos skip and both apps' SQL-auditing content are
unchanged. What moved is the redaction description, the home of the reverse `[Pii]` rule, two
capture-mechanics details, and the anchors.

1. **Redaction covers more than `[Pii]`.** `IsRedacted`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:636-639`)
   also redacts `[Sensitive]` properties and the `IAuthUser` credential members (`:668-691`), and any
   column mapped through `EncryptedStringConverter` with no attribute at all (`:639`). The Decision and
   the two Trade-offs entries that named `[Pii]` alone now list all four or refer to a redacted property
   generically.
2. **The reverse `[Pii]` rule is framework-wide, not Store-only.** The 2026-09-07 revision describes a
   Store test. The rule now lives in the shared base
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs:43`,
   `PropertiesOverwrittenByAnonymize_MustCarryPii`, with `EveryAnonymizableDomainEntity_IsCoveredBySample`
   at `:37`). Store's `Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs:25`
   subclasses it and supplies only the samples (`:33-48`) plus a non-vacuity guard (`:55`), with the
   `OldValue` retention rationale in its class doc (`:9-11`). ADC
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs`) and Helpdesk
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`) subclass the
   same base.
3. **Two capture details are now stated.** Clearing an optional owned reference to null is not recorded
   (`AuditTrailSaveChangesInterceptor.cs:366-367`), and the key fix-up skips a row whose resolved key
   already equals the captured one (`:525-528`, `:559-562`), so N audited inserts add at most N `UPDATE`
   statements.
4. Anchors re-verified against current source: `ApplicationDbContext.cs` interceptor block `:297-322`,
   flag `:332`, `OnModelCreating` `:417`, `ConfigureAuditTrail` call `:436` and method `:854`, flag
   checked `:856`, `ToTable` `:863`, `IX_AuditTrailEntries_Entity` `:874-875`,
   `IX_AuditTrailEntries_ChangedOn` `:880-881`; `AuditTrailSaveChangesInterceptor.cs` `CaptureChanges`
   `:201`, model gate `:206-209`, `DiscardAbandonedCapture` call `:211` (method `:481`), filter `:221`
   with `ShouldAudit` `:250-253`, `Unchanged` owner `:259` routed at `:280-283`, summary row `:287-296`,
   pending key `:302-304`, modified loop `:326-355`, `navigation.property` name `:418`, `Add` `:470`,
   `ResolveGeneratedKeysAsync` loop `:522-537` with `ExecuteUpdateAsync` `:531-533`, `ExecuteUpdate`
   `:565-567`; `PiiRedactor.cs` class `:24`, token `:27`. The bicep anchors in the dated revisions above
   are left as recorded.

## Revision (2026-10-26): the tracked key sync, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up and its skip rule, the redaction rule, the opt-in gates, the Cosmos skip
and both apps' SQL-auditing content are unchanged. What moved is one omitted capture detail and the
anchors.

1. **The key fix-up also syncs the tracked trail row.** After each per-row `UPDATE`, `SyncTrackedKey`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:580`,
   doc `:574-579`, called at `:537` and `:570`) writes the resolved key to the tracked
   `AuditTrailEntry` (`:583`), so the in-memory instance matches the stored row, then sets its original
   value and clears `IsModified` (`:584-585`), so that write is not itself saved again by a later save
   on the same context. The Decision now says so.
2. Anchors re-verified against current source: `AuditTrailSaveChangesInterceptor.cs` `IsRedacted`
   `:637-640` (called at `:340` scalar and `:412` owned), `EncryptedStringConverter` check `:640`,
   `CredentialPropertyNames` `:669-692`, class doc `:49-59`, `ResolveGeneratedKeysAsync` loop
   `:523-538` with the `ExecuteUpdateAsync` statement `:532-535`, the sync `ExecuteUpdate` statement
   `:566-568`, key-skip `:525-529` and `:559-563` (the 2026-10-21 list's `:522-537`, `:565-567`,
   `:636-639` and `:668-691` moved down one line; its
   `ExecuteUpdateAsync` `:531-533` moved down one line and now also spans the `.ConfigureAwait(false)`
   line `:535`; its key-skip `:525-528` and `:559-562` cited only the `if` blocks, now at `:526-529` and
   `:560-563`, and the new ranges also take in the `resolvedKey` line `:525` and `:559` that the
   comparison reads); `AuditTrailReader.cs` settings captured
   `:45`, `DataSource` consumed `:67` (the earlier `:53` is a method parameter). The anchors in the
   dated revisions above, including the bicep ones, are left as recorded.

## Revision (2026-10-28): current SQL-auditing and store-generated-key anchors
Re-verified against current source. The capture mechanics, the row shape, the per-row key fix-up, the
redaction rule, the opt-in gates, the Cosmos skip and both apps' SQL-auditing content are unchanged:
Store still audits statements at the server through the batch group, and ADC still pairs an
authentication-and-privilege server policy with object-scoped `UPDATE` and `DELETE` actions on the trail
table in its three trail-carrying databases. Only anchors moved, and no earlier revision records the
current bicep ones.

1. Anchors re-verified against current source: ADC `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing`
   `:1070`, groups `:1076-1084` (entries `:1077-1083`, no statement group), server volume rationale
   `:1061-1069`, trail-DML rationale `:1180-1207` (the "one UPDATE per row" note and when each action
   fires at `:1199-1200`), `auditTrailDatabaseNames` `:1208` (`ADC_Identity`, `ADC_Conference`,
   `ADC_Engagement` at `:1209-1211`), `auditTrailDiagnostics` `:1214` (category `:1222`),
   `auditTrailDmlAuditing` `:1230`, `UPDATE` and `DELETE ON dbo.AuditTrailEntries BY public`
   `:1238-1239`. Store `MMCA.Store/infra/main.bicep`: `sqlAuditingSettings` `:968`, groups `:977-981`
   (`BATCH_COMPLETED_GROUP` `:978`, the two authentication groups `:979-980`, inline comment
   `:974-976`), `sqlAuditDiagnostics` `:954` (category `SQLSecurityAuditEvents` `:961`), rationale
   `:917-948` with the batch-group and no-per-table-filter cost note at `:942-948`;
   `MMCA.Store/infra/foundation.bicep:57` (`dailyQuotaGb: 3`) is unchanged. ADC `[IdValueGenerated]`:
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:34` (the 2026-10-06
   revision's `:33` moved down one line); `Event.cs:23`, `CheckIn.cs:27` and `PointsEntry.cs:30` are
   unchanged. The anchors in the dated revisions above, including the 2026-09-07 Store
   `Governance/PiiConventionTests.cs` ones superseded by the 2026-10-21 revision, are left as recorded.

## Revision (2026-11-23): fuller redaction rule, Ticket's key fix-up, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up and its skip rule, the tracked key sync, the opt-in gates, the Cosmos skip,
the opt-in viewer and both apps' SQL-auditing content are unchanged. What moved is the redaction
description, one omitted adopter of the key fix-up, and the anchors.

1. **Redaction has a fifth condition and a second credential interface.** On the owned path, a `[Pii]`
   navigation on the owner redacts every value column of the owned entry
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:434`,
   remark `:405-409`, class doc `:43-47`). The credential set is resolved through both `IAuthUser` and
   `ITwoFactorUserState` (`:138`, `:697-724`), with `IsTwoFactorEnabled` deliberately kept readable as
   account state (`:731-732`), and `[Sensitive]` properties are folded into the same set (`:719-721`).
   The Decision and the irreversibility Trade-off now say so.
2. **ADC's `Ticket` also takes the key fix-up.** `Ticket` is audited and carries `[IdValueGenerated]`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs:29-30`) and is
   served by Engagement's audit-history endpoint
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/AuditHistoryController.cs:22`),
   so ADC's trail-table `UPDATE` action fires on its inserts as well as on those of `User`, `Event`,
   `CheckIn` and `PointsEntry`, which the 2026-10-06 revision lists.
3. Anchors re-verified against current source: `ApplicationDbContext.cs` interceptor block `:385-409`
   (`GetRequiredService` `:385-386`, tenant `GetService` `:393` with `AddInterceptors` `:395` and `:399`,
   audit-trail `GetService` `:407`, `AddInterceptors` `:409`), flag `:420`, `OnModelCreating` `:530`,
   `ConfigureAuditTrail` call `:571` and method `:1003`, flag checked `:1005`, `ToTable` `:1012`,
   `IX_AuditTrailEntries_Entity` `:1023-1024`, `IX_AuditTrailEntries_ChangedOn` `:1029-1030`;
   `DesignTimeDbContextHelper.cs` registrations `:149-150`, `:156`, `:168`, omission comment
   `:163-165`; `AuditTrailSaveChangesInterceptor.cs` `CaptureChanges` `:210`, model gate `:215-218`,
   `DiscardAbandonedCapture` call `:220` (method `:502`), filter `:230` with `ShouldAudit` `:259-262`,
   `Unchanged` owner `:268` routed at `:289-293`, summary row `:296-305`, pending key `:311-313`,
   modified loop `:335-364` (skips `:337`, `:344`), owned-null remark `:375-376`, `navigation.property`
   name `:440`, `Add` `:492`, async fix-up loop `:544-559` (skip `:546-550`, `ExecuteUpdateAsync`
   `:553-556`, `SyncTrackedKey` call `:558`), sync loop `:578-592` (skip `:580-584`, `ExecuteUpdate`
   `:587-589`, call `:591`), `SyncTrackedKey` `:602-608` (write and snapshot `:605-607`), `IsRedacted`
   `:659-662` (called `:349` scalar, `:434` owned; converter check `:662`), class doc `:49-61`;
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs` `AddAuditHistoryUI` `:397-399`,
   nothing-else note `:392-393`; `MMCA.Common/CHANGELOG.md:515` (1.289.0) and
   `MMCA.Common/UPGRADING.md:293-303`; Store `ProductDetail.razor:209` (guard `:206`, check
   `ProductDetail.razor.cs:129`) and `OrderDetail.razor:122` (guard `:119`, check `OrderDetail.razor.cs:142`
   and `:176`); Store `MMCA.Store/infra/main.bicep`: `sqlAuditingSettings` `:1174`,
   `BATCH_COMPLETED_GROUP` `:1184`, the two authentication groups `:1185-1186`, inline comment
   `:1180-1182`, `sqlAuditDiagnostics` `:1160` (category `:1167`), rationale `:1124-1154` with the cost
   note at `:1148-1154`, and `MMCA.Store/infra/foundation.bicep:57` (`dailyQuotaGb: 3`) unchanged; ADC
   `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing` `:1227`, groups `:1233-1241` (no statement group),
   server volume rationale `:1218-1226`, trail-DML rationale `:1339-1364` (the "one UPDATE per row" note
   `:1356`), `auditTrailDatabaseNames` `:1365` (`:1366-1368`), `auditTrailDiagnostics` `:1371` (category
   `:1379`), `auditTrailDmlAuditing` `:1387`, `UPDATE` and `DELETE` actions `:1395-1396`; ADC
   `[IdValueGenerated]` on `User.cs:37`, with `Event.cs:23`, `CheckIn.cs:27` and `PointsEntry.cs:30`
   unchanged. The anchors in the dated revisions above are left as recorded.

## Revision (2026-12-06): batched key fix-up in a transaction, the model contributor, the explicit writer, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture of the
change rows, the row shape, the redaction rule, the opt-in gates, the Cosmos skip, the opt-in viewer
and both apps' SQL-auditing content are unchanged. What moved is the key fix-up mechanics, the home of
the table mapping, one omitted writer, and the anchors.

1. **The key fix-up is batched and transactional.** The Decision previously described one `UPDATE` per
   pending row that commits after the data save when no transaction is open. The interceptor now issues
   one `ExecuteUpdate` per chunk of up to 256 rows
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs:114`,
   async `:563-570`, sync `:583-589`), setting a `CASE` on the row id padded to a power of two
   (`:657-679`), and drops unchanged keys before batching (`:640-642`). With no open transaction,
   `ApplicationDbContext` opens one for a save that stages a store-generated key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:286-292`,
   used at `:235-236` and `:271-272`), so the trail row and its key commit together; the exceptions are
   a non-relational engine and `AutoTransactionBehavior.Never` (`:288`, `:291`).
2. **The tracked key sync runs once, after the last batch.** `CompleteKeyFixUp` (`:689-702`) calls
   `SyncTrackedKey` per fix (`:693`, method `:710`) and clears the staged capture's pending flag
   (`:698-701`); the snapshot write (`:722-724`) is skipped while the row is still `Added` under the
   deferred acceptance (`:717-720`).
3. **The table comes from a model contributor.** `ConfigureAuditTrail` no longer exists. The mapping and
   both indexes live in `AuditTrailModelContributor`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailModelContributor.cs:17`,
   `:20`, `:23`, `:29`, `:40-41`, `:46-47`), registered by `AddAuditTrail`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs:125`) and applied by
   `OnModelCreating` (`ApplicationDbContext.cs:647`, `:652`, `:669`, `:678`) for relational engines only
   (`:553-556`). The design-time helper adds the same contributor when asked
   (`DesignTimeDbContextHelper.cs:194-195`). ADR-148 is added to Related.
4. **The trail has an explicit writer as well as the interceptor.** `AuditTrailWriter` (registered at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:137`) writes app-defined
   event rows whose `Operation` is any name of up to 16 characters (`AuditTrailWriter.cs:43`,
   `:60-65`, `:86`; `AuditTrailEntry.cs:4-7`), and the interceptor's retry discard leaves those rows in
   place (`AuditTrailSaveChangesInterceptor.cs:530-533`). The Decision now names it.
5. Anchors re-verified against current source: `ApplicationDbContext.cs` `OnConfiguring` `:515`
   (`GetRequiredService` `:522-523`, tenant `GetService` `:530` with `AddInterceptors` `:532` and
   `:536`, audit-trail `GetService` `:544`, `AddInterceptors` `:546`, registered flag `:547`);
   `DesignTimeDbContextHelper.cs` registrations `:166`, `:167`, `:173`, `:180`, omission comment
   `:175-177`; `AuditTrailSaveChangesInterceptor.cs` `CaptureChanges` `:218`, model gate `:223-226`,
   `DiscardAbandonedCapture` call `:228` (method `:513`), filter `:239` with `ShouldAudit` `:268-271`,
   `Unchanged` owner `:277` routed at `:298-302`, summary row `:305-314`, pending key `:320-322`
   (comment `:316-319`), modified loop `:344-373` (skips `:346`, `:353`), owned-null remark `:384-385`,
   owned `[Pii]` navigation `:402` and `:443` (remark `:415-417`), `navigation.property` name `:449`,
   `Add` `:502`, fix-up doc `:544-553`, `IsRedacted` `:776-779` (called `:358` scalar, `:443` owned;
   converter check `:779`), `CredentialCache` `:139`, `CredentialPropertyNames` `:814-841`,
   `IsTwoFactorEnabled` exemption `:848-849`, class doc `:44-63`; `AuditTrailEntry.cs` row-shape
   paragraph `:19-25`; `DependencyInjection.Jobs.cs` `AddAuditTrail` `:112`, validation chain
   `:114-117`, interceptor `:121`, reader `:127`, cleanup job `:132`, retention note `:101-105`;
   `CosmosDbContext.cs` `:119`, `:139-142`; `PiiRedactor.cs` class `:19`, token `:22`;
   `IAuditTrailReader.cs:20`; `AuditHistoryEntryDTO.cs:13`;
   `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs` `AddAuditHistoryUI`
   `:408-410`, nothing-else note `:403-404`; `MMCA.Common/CHANGELOG.md:1127` (1.289.0 at `:1123`) and
   `MMCA.Common/UPGRADING.md:661-671`; Store `MMCA.Store/infra/main.bicep`: `sqlAuditingSettings`
   `:1425`, `BATCH_COMPLETED_GROUP` `:1435`, `sqlAuditDiagnostics` `:1409`;
   `MMCA.Store/infra/foundation.bicep`: `dailyQuotaGb` is now a parameter defaulting to 3 (`:15`),
   assigned at `:64`; ADC `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing` `:1453`, the "one UPDATE per
   row" note `:1600` (now stale against the batched fix-up), `auditTrailDatabaseNames` `:1609`,
   `auditTrailDiagnostics` `:1615`, `auditTrailDmlAuditing` `:1633`, `UPDATE` and `DELETE` actions
   `:1641-1642`; ADC `[IdValueGenerated]` on `User.cs:38` and `PointsEntry.cs:28`. The anchors in the
   dated revisions above are left as recorded.

## Revision (2026-12-08): the split context, the ambient-transaction case, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the batched key fix-up, the redaction rule, the opt-in gates, the Cosmos skip, the opt-in viewer
and both apps' SQL-auditing content are unchanged. What moved is the home of the context code (now a
partial class split by concern) and the anchors. The ADR also catches up with one existing detail of
when the context opens its own fix-up transaction (the ambient-transaction check below predates the
2026-12-06 revision, which did not name it).

1. **The context opens no fix-up transaction under an ambient one either.** `NeedsKeyFixUpTransaction`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.SaveChanges.cs:99-105`)
   requires that the trail is registered (`:100`), the engine is relational (`:101`), the context has no
   current transaction (`:102`), there is no ambient `System.Transactions` transaction (`:103`), automatic
   transactions are not switched off (`:104`) and a store-generated key is pending (`:105`). The Decision
   previously said only "the caller's when one is open"; it now names the ambient case as well.
2. Anchors re-verified against current source: `ApplicationDbContext.Model.cs` `OnConfiguring` `:19`
   (`GetRequiredService` `:26-27`, tenant `GetService` `:34` with `AddInterceptors` `:36` and `:40`,
   audit-trail `GetService` `:48`, `AddInterceptors` `:50`, registered flag `:51`), contributor
   resolution `:57-61`, `OnModelCreating` `:151` (phases `:156`, `:173`), `ApplyModelContributors`
   `:182`; `ApplicationDbContext.SaveChanges.cs` `NeedsKeyFixUpTransaction` `:99-105`, called at `:48`
   (async) and `:84` (sync); `DependencyInjection.Jobs.cs` `AddAuditTrail` `:113`, validation chain
   `:115-118`, interceptor `:122`, contributor `:126`, reader `:128`, cleanup job `:133`, retention note
   `:102-106`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs` `AuditTrailWriter`
   `:143` (comment `:140-142`); `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`
   `AddAuditHistoryUI` `:437-439` (registration `:439`), nothing-else note `:432-433`;
   `AuditHistoryEntryDTO.cs` namespace `:1`, record `:13`, members `:15-54` (`ChangedOn` `:51`,
   `CorrelationId` `:54`, no `TenantId`); `MMCA.Common/CHANGELOG.md:1196` (1.289.0 at `:1192`) and
   `MMCA.Common/UPGRADING.md:740-750`; ADC `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing` `:1460`,
   the trail-DML note `:1607` (it still says "one UPDATE per row", stale against the batched fix-up),
   `auditTrailDatabaseNames` `:1616`, `auditTrailDiagnostics` `:1622`, `auditTrailDmlAuditing` `:1640`,
   `UPDATE` and `DELETE` actions `:1648-1649`. The anchors in the dated revisions above are left as
   recorded.

## Revision (2026-12-18): a fifth interceptor, the startup tripwire, two more types in Store's viewer, and current anchors
Re-verified against current source. The trail still runs last, and the same-transaction capture, the row
shape, the batched key fix-up, the redaction rule, the Cosmos skip and both apps' SQL-auditing content
are unchanged. What moved is the interceptor sequence, what an enabled but unregistered trail does, the
types Store's viewer serves, and the anchors.

1. **Five interceptors, the trail still last.** `OriginSigningSaveChangesInterceptor`
   ([ADR-150](150-authenticated-origin-on-background-hops.md)) is resolved with `GetService` after the
   domain-event interceptor and before the trail
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:45`,
   `:47`). It signs only added outbox and internal-command rows
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs:54`,
   `:66`), so the captured diff is unaffected. `DesignTimeDbContextHelper` does not register it. The
   Decision now says so, and Related gains an ADR-150 entry. The ordering Trade-off and the ADR-073
   entry under Related are reworded so that neither depends on the old count or adjacency.
2. **An enabled trail that was never registered fails startup.** The Status and the Decision described
   absent registration as a plain no-op. That holds only while `AuditTrail:Enabled` is off: when it is
   true and `AddAuditTrail` was not called, the startup tripwire fails the host and names the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:107-114`,
   registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:289-291`;
   `MMCA.Common/CHANGELOG.md:140`, under 1.339.0).
3. **Store's viewer serves two more audited types.** Catalog adds `ProductVariant`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/AuditHistoryController.cs:21`;
   marker at
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs:24`) and
   Sales adds `InventoryItem`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/AuditHistoryController.cs:22`;
   marker at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs:22`).
4. Anchors re-verified against current source: `ApplicationDbContext.Model.cs` audit-trail `GetService`
   `:55`, `AddInterceptors` `:57`, registered flag `:58`, contributor resolution `:64-68`,
   `OnModelCreating` `:158` (phases `:163`, `:180`), `ApplyModelContributors` `:189`
   (`GetRequiredService` `:26-27` and the tenant `GetService` `:34` are unchanged);
   `MMCA.Common/CHANGELOG.md:1304` (1.289.0 at `:1300`) and `MMCA.Common/UPGRADING.md:920-930`; Store's
   Sales `AuditHistoryController.cs` route `:19`; ADC `SessionDetail.razor:206-209`; ADC
   `MMCA.ADC/infra/main.bicep`: `sqlServerAuditing` `:1479` (groups `:1485-1493`, no statement group),
   the trail-DML note `:1627` (it still says "one UPDATE per row", stale against the batched fix-up),
   `auditTrailDatabaseNames` `:1636`, `auditTrailDiagnostics` `:1642`, `auditTrailDmlAuditing`
   `:1660`, `UPDATE` and `DELETE` actions `:1668-1669`; Store `MMCA.Store/infra/main.bicep`:
   `sqlAuditDiagnostics` `:1410`, `sqlAuditingSettings` `:1426`, `BATCH_COMPLETED_GROUP` `:1436`, the
   two authentication groups `:1437-1438`. The anchors in the dated revisions above are left as
   recorded.

## Revision (2026-12-19): the history can be read oldest first
Capture, the row shape, redaction and retention are unchanged. What moved is the read.

1. **An order choice.** `AuditHistoryOrder`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auditing/AuditHistoryOrder.cs:9`) has two values,
   `NewestFirst` (the default, `:12`) and `OldestFirst` (`:15`). `IAuditTrailReader.GetForEntityAsync`
   takes it (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailReader.cs:51`, the
   parameter at `:56`), and the reader orders by `ChangedOn` then `Id` in the asked direction before
   paging
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailReader.cs:86-87`),
   so page 1 of an oldest-first read holds the earliest changes. An undefined value throws (`:56`).
2. **The endpoint and the client.** `AuditHistoryControllerBase.GetHistoryAsync` binds `order` from the
   query string
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AuditHistoryControllerBase.cs:116`);
   a missing value means newest first, an unknown name fails model binding, and an undefined number is
   refused with a 400 carrying `AuditHistory.OrderInvalid` (`:61`, `:139`) before the reader is called.
   `IAuditHistoryUIService.GetPageAsync` takes the same value and adds `&order=OldestFirst` only for
   that choice
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auditing/AuditHistoryService.cs:45`), so a
   newest-first request is the URL it always was. `AuditHistoryPanel` is unchanged: it renders entries
   in the order its fetcher returns them and appends each further page below.
3. **Replaced, not overloaded.** The three members each gained the parameter before the cancellation
   token; no second overload is kept. A caller that passes the token by position, and a Moq setup or
   verification, adds the order argument (`MMCA.Common/UPGRADING.md`).
4. **Why.** A history that reads as a story (a ticket from the moment it was opened) needs the earliest
   change first. Without the choice a consumer had to read every page and sort again in memory.

## Revision (2026-12-20): the trail is read and written where the entity lives, and retention can be switched off
Capture, the row shape and redaction are unchanged. Two things moved.

1. **Reader and writer follow the entity.** The interceptor has always written a change row into the
   database of the entity that changed, which is what makes the write atomic. The reader and the
   explicit-event writer looked only in the `Default` database of the engine named by
   `AuditTrail:DataSource`, so in a host that splits its modules across databases the history of an
   entity outside `Default` read as empty. One internal rule now serves both, `AuditTrailSource.FindContext`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSource.cs:34`, `:46`): the entity type name is looked up in the entity data source
   registry (`:55`), and when that database's model maps the trail table its context is used (`:58`);
   otherwise the configured `Default` is (`:65`), and when that maps no trail table either the read is
   empty and the write records nothing. `AuditTrailReader` and `AuditTrailWriter` take the registry as
   an optional last constructor argument (`AuditTrailReader.cs:41`, `AuditTrailWriter.cs:45`) and call
   the rule at `AuditTrailReader.cs:76` and `AuditTrailWriter.cs:78`. Sharing one rule is the point:
   an explicit event is always written where the history of the same entity is read.
2. **What that changes for a host.** A single-database host sees nothing, because every source
   collapses onto `Default`. In a multi-database host an explicit event for an entity outside `Default`
   (the personal-data export's `Exported` row for the user entity is the framework's own case) is now
   written beside that entity; rows such a host wrote to `Default` before stay there and no longer show
   in that entity's history. One limit is stated in the code rather than solved: the registry knows an
   entity by its configuration class, so an audited entity mapped without one of its own is read from
   `Default`, which is the wrong database when its parent lives elsewhere (`AuditTrailSource.cs:28-33`).
3. **Retention `0` means keep for ever.** `RetentionDays` is bounded `[Range(0, 3650)]`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:49-50`). With `0` the cleanup job returns before it computes a cutoff
   (`AuditTrailCleanupJob.cs:77-81`), so the value can never be read as "older than now", and it logs
   `Audit trail cleanup disabled` on each run (`:146-147`). The default stays 90, and the values just
   outside the range still fail start-up validation.
4. **What retention `0` costs, stated plainly.** The retention window is the backstop for a value that
   reached the trail before it was classified: a property the erasure path overwrites but `[Pii]` does
   not cover keeps its earlier value in the trail until the row ages out (Revision 2026-09-07 and the
   reverse `[Pii]` rule narrow that gap; they do not close it). With the purge off, that value is kept
   indefinitely. A host that sets `0` therefore owns two things the framework no longer does for it:
   removing a data subject's trail rows on erasure, and the growth of the table. The setting's own
   documentation says so (`AuditTrailSettings.cs:38-45`), and so does `MMCA.Common/PRIVACY.md`.
5. **Why allow it at all.** A system whose history is itself the record (a regulated archive, a
   ledger the business must be able to produce years later) cannot accept a purge, and before this
   the only way to get that was to leave the scheduler off, which also switches off every other
   scheduled job. `0` makes it a decision about the trail alone.

**Evidence.** `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/AuditTrail/AuditTrailPerSourceTests.cs`
holds two SQLite databases with different rows for the same entity type and key, so the rows that come
back say which database was used; it also pins the fallback to `Default` when the entity's own database
maps no trail table. `AuditTrailRetentionOffTests.cs` in the same folder seeds rows up to ten years old
and finds them all after a run with `RetentionDays` `0`, and pins `-1` and `3651` as refused.

## Revision (2026-12-23)
`AuditTrailCleanupJob` now also calls `ViewAsGrantRetention`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/ViewAsGrantRetention.cs`), which deletes view-as
grants older than `ViewAs:RetentionDays` (ADR-137). It runs first and follows that setting only:
`AuditTrail:Enabled` false and `AuditTrail:RetentionDays` 0 are choices about the change history and do not
stop it. On a host that does not hold the grant table the store answers without a query. The gate stays
the one this record describes: `AddAuditTrail`, `AddScheduledJobs` and `Scheduler:Enabled`.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the same-transaction write this copies wholesale, including the
retry-discard and the `Add`-only mutation rule),
[ADR-005](005-soft-delete-vs-erasure.md) (soft-delete, `[Pii]` and erasure: why the trail redacts at
capture and why its rows are purged rather than soft-deleted),
[ADR-073](073-multi-tenancy-model.md) (an interceptor that runs before this one, and the
source of the nullable `TenantId` column), [ADR-074](074-recurring-job-scheduler.md) (the scheduler that
runs the retention purge, and its first consumer),
[ADR-070](070-fail-fast-configuration-contract.md) (the validating chain `AuditTrailSettings` binds
through), [ADR-006](006-database-per-service.md) (why the table is created per relational source rather
than once), [ADR-018](018-polyglot-persistence.md) (the engine axis, and why a Cosmos-backed source opts
out), [ADR-035](035-optimistic-concurrency.md) (the `RowVersion` token that makes a diffed update
deterministic: without it two concurrent writers can produce a history that never happened),
[ADR-148](148-model-contributors-for-optional-framework-tables.md) (the model-contributor extension
point that maps the trail table),
[ADR-150](150-authenticated-origin-on-background-hops.md) (the origin-signing interceptor that runs
between the outbox write and this one).
