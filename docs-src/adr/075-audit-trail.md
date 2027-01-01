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
Revised 2026-12-25 (MMCA.Common v1.356.0): the items of an owned collection are recorded under their owner, and
redaction covers a marked property of any visibility; see Revision (2026-12-25).
Revised 2026-12-28 (MMCA.Common v1.359.0): the explicit writer can record an event with a note and says whether it was
written; see Revision (2026-12-28).
Revised 2027-01-01: Helpdesk has an identity issuer, so its history endpoint sits behind `audit:view` (Administrator only) and its UI renders the panel, on a page that does not check the permission; its Identity database carries the trail table too, the panel fetches again when the entity's version changes and shows "System" for a change without a user, and the Decision now states the read order choice.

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
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`, where `AuditSaveChangesInterceptor` and `DomainEventSaveChangesInterceptor` are resolved with
`GetRequiredService` and the tenant, origin-signing and audit-trail interceptors with
`GetService`). The trail's is added on its own, which is followed by the
flag recording that the trail is registered: a host that never calls `AddAuditTrail` resolves
null, nothing is added to the pipeline, and the feature costs nothing. Such a host must also leave
`AuditTrail:Enabled` off: turning it on without the `AddAuditTrail` call fails startup with a message
naming the call, through the `AddInfrastructure` startup tripwire
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`).

**Registration order is execution order and it is load-bearing.** The sequence is
`AuditSaveChangesInterceptor` (stamps `CreatedBy/On` and `LastModifiedBy/On`), then
`TenantSaveChangesInterceptor` (ADR-073, stamps `TenantId`), then `DomainEventSaveChangesInterceptor`
(writes the outbox rows), then `OriginSigningSaveChangesInterceptor`
([ADR-150](150-authenticated-origin-on-background-hops.md)), then `AuditTrailSaveChangesInterceptor`
last, so the diff it captures sees the final stamped values rather than a half-populated entity. The
signing interceptor touches only newly added outbox and internal-command rows
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs`), which are not audited entities, so it does not change what the trail captures. The audit-trail
rows the last interceptor adds are themselves never audited. `DesignTimeDbContextHelper` registers four
of the five, all but the origin-signing one
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`). Only the two `GetRequiredService` interceptors are hard requirements for `dotnet ef`; the
context resolves the other three with `GetService` (`.../ApplicationDbContext.Model.cs`), so a design-time context builds without the origin-signing one, and omitting the tenant or
audit-trail one would still work too (the helper's own comment says so for the audit-trail one, `DesignTimeDbContextHelper.cs`).

### `AuditTrailEntry` is deliberately not an auditable entity
The entity (Infrastructure `Persistence/AuditTrail/AuditTrailEntry.cs`) does **not** implement
`IAuditableEntity`, mirroring `OutboxMessage`. It therefore has no audit stamps of its own and no
soft-delete query filter. Its columns are `Id` (Guid), `EntityType`, `EntityKey`, `PropertyName`,
`OldValue` and `NewValue` (string, nullable), `Operation` (`Added` / `Modified` / `Deleted`), `ChangedBy`,
`ChangedOn`, `CorrelationId`, and a nullable `TenantId` populated when tenancy is active. The
interceptor writes the three change operations; `AuditTrailWriter` (`IAuditTrailWriter`, always
registered by `AddInfrastructure` and inert until the trail is enabled and mapped, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) writes explicit
app-defined event rows shaped like a summary row, whose `Operation` is any name of up to 16 characters
(`.../AuditTrail/AuditTrailWriter.cs`; documented on the entity at
`.../AuditTrail/AuditTrailEntry.cs`). An event recorded with a note (`RecordWithNoteAsync`) also has the note's name in
`PropertyName` and the note in `NewValue`.

### Capture is a change-tracker diff committed in the caller's transaction
`SavingChangesAsync` walks `ChangeTracker.Entries()` and keeps the entities carrying the marker
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`). For a `Modified` entity it compares `OriginalValue` against `CurrentValue` for each
modified property and adds one row per property whose value actually changed, skipping concurrency tokens
and properties flagged modified but holding an equal value; a
changed owned value object is captured as `navigation.property` rows, including on an owner left
`Unchanged`. An item added to, edited in or removed from an owned collection is captured the same way,
as `navigation[key].property` rows under the owner's `EntityType` and `EntityKey`, such as
`Lines[42].Sku`, so two items changed in one save can be told apart
(`.../AuditTrail/AuditTrailSaveChangesInterceptor.Owned.cs`). Every such row has the operation `Modified`,
because it is a change of the owner: an added item has null old values and a removed one null new values, and
an item removed and added again under the same key is one edit. The key is left out of the name when it is
itself redacted, or when the `[Pii]` navigation's item key is a value the application assigned. Clearing an
optional owned reference to null leaves no owned
entry and is not recorded, and neither is a value object nested inside another owned type. An `Added` or `Deleted` entity writes a single summary row with a
null `PropertyName` (`.../AuditTrail/AuditTrailEntry.cs`). Every row goes through
`context.Set<AuditTrailEntry>().Add(...)` into the same `SaveChanges` call as the data, so it
commits or rolls back with it: the outbox mechanic of ADR-003, applied to a different payload. One
exception: an inserted entity with a store-generated key has only a temporary key at capture, so after
the save the interceptor rewrites that row's `EntityKey`. An item added to an owned collection under a
store-generated key gets the same treatment: its rows are named without the key at capture, and the fix-up
writes the full `PropertyName`. The fix-up is batched: one
statement per column and chunk of up to `KeyFixUpBatchSize` (256) rows, as `ExecuteUpdateAsync` on the
async save path and `ExecuteUpdate` on the sync one, each restricted to the chunk's row ids and
setting a `CASE` on the row id so
every row gets its own key, with the chunk padded to a power of two to bound the number of statement
shapes (`BuildKeyFixUp`, padding). A row whose resolved key already equals the
captured one is dropped before batching (`TakeKeyFixes`), so an audited save inserting N
such entities adds at most N / 256 statements, rounded up. The fix-up runs inside the save's
transaction: the caller's when one is open (a transaction on the context or an ambient
`System.Transactions` one), otherwise one `ApplicationDbContext` opens for exactly this case before the
save (`NeedsKeyFixUpTransaction`, `.../DbContexts/ApplicationDbContext.SaveChanges.cs`, open and
ambient checks, pending-key check, used by async and sync), so the trail
row and its key commit together. That context-opened transaction is skipped when the engine is not
relational or the caller set `AutoTransactionBehavior.Never`; in the second case the
fix-up commits after the data save, so a crash in that window leaves the row holding the temporary key.
After the last batch the interceptor writes each resolved key to the tracked `AuditTrailEntry`, so the
in-memory instance matches the stored row (`CompleteKeyFixUp`, call; `SyncTrackedKey`, write). When the row is no longer `Added` it also sets that property's original value and
clears its modified flag, so the write is not saved again by a later save on the same context; while the row is still `Added` (the deferred acceptance under the context-opened
transaction) it leaves the snapshot alone, since accepting the row after the commit takes the value. `CompleteKeyFixUp` then marks the staged capture as no longer pending.

Two mechanics are copied verbatim from `DomainEventSaveChangesInterceptor`:

- **A `DiscardAbandonedCapture` equivalent.** `EnableRetryOnFailure` re-runs `SavingChanges` against a
  change tracker that still holds the previous attempt's Added rows, so without an explicit discard one
  transient SQL fault writes the trail twice.
- **Mutation through `Add` only.** The save runs under `DetectChangesOnce` with automatic change detection
  off, so anything that relies on a later detection pass to be noticed is not noticed.

### PII is redacted at capture, never at read
A redacted property records `PiiRedactor.RedactedToken`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Privacy/PiiRedactor.cs`, the class) for both the
old and the new value. Four things are redacted (`AuditTrailSaveChangesInterceptor.cs`, the same
check on the scalar and the owned path): a property carrying `[Pii]`, a property
carrying `[Sensitive]`, the credential members of an entity implementing `IAuthUser` or
`ITwoFactorUserState`, found through the interface map with no marker needed (except `IsTwoFactorEnabled`, which stays readable as account state), and any column mapped
through `EncryptedStringConverter`, which reaches the interceptor as decrypted plaintext and is redacted
with no attribute needed (class doc). On the owned path a fifth condition applies:
when the owner's navigation itself carries `[Pii]`, every value column of the owned entry is redacted
whether or not the owned type marks its own members (class doc). A marked property is found whatever its
visibility, since an internal or private property can be a mapped column too. The trail
stores the fact that a personal or secret field changed, and never its contents.
Redacting on the way out instead would leave clear-text personal data at rest in a store that by
construction survives the erasure of the row it describes.

### Opt-in is a marker interface, plus a settings section
`IAuditedEntity` (Domain) is an empty marker. An entity is audited because someone wrote the interface on
it, which is what keeps volume a deliberate decision rather than a framework-imposed tax.
`AuditTrailSettings` binds section `AuditTrail` (`Enabled` default false, `RetentionDays` default 90 and
bounded `[Range(0, 3650)]`, where `0` turns the purge off, `DataSource` default `SQLServer`, the
engine whose `Default` database serves a read or an explicit write that the entity's own database
does not; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`; captured at `AuditTrailReader.cs` and consumed) through the ADR-070 fail-fast chain, which runs
`ValidateDataAnnotations` plus `ValidateOnStart` (`DependencyInjection.Jobs.cs`). Cosmos is
documented as unsupported for `DataSource` (`AuditTrailSettings.cs`) but not validated: the property
carries no validation attribute. `AddAuditTrail(configuration)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) registers the
interceptor and the settings together, plus the table's `AuditTrailModelContributor`,
`IAuditTrailReader` and `AuditTrailCleanupJob`.

### The table lives in every relational source that adopts it
The table is an optional table contributed through the model-contributor extension point (ADR-148):
`AuditTrailModelContributor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailModelContributor.cs`)
runs in the `AfterEntityPasses` phase, applies only when `AuditTrail:Enabled` is true,
and maps a `dbo.AuditTrailEntries` table with two indexes: `IX_AuditTrailEntries_Entity` on
`(EntityType, EntityKey, ChangedOn)` for the read path and `IX_AuditTrailEntries_ChangedOn`
for the retention sweep. `ApplicationDbContext` resolves the contributors when it is
configured, for relational engines only and ordered by phase
(`.../DbContexts/ApplicationDbContext.Model.cs`), and `OnModelCreating` applies them by
phase (`ApplyModelContributors`).
A same-transaction write requires the table in the same database as
the data, which is the outbox precedent (ADR-006) and the reason the trail is not one central store.
Cosmos skips it: the `CosmosDbContext` `OnModelCreating` override
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs`) does
not call the base, and no contributor runs there. The interceptor's model check then makes
capture a no-op there too (`AuditTrailSaveChangesInterceptor.cs`).

### Retention is the framework's first scheduled job
`AuditTrailCleanupJob` ships as the first `IScheduledJob` (ADR-074), purging rows older than
`RetentionDays`. The framework dogfoods its own scheduler rather than shipping a second periodic
mechanism. There is no fallback: the job runs only when the host also calls `AddScheduledJobs` and sets
`Scheduler:Enabled`, and without that the trail still records but nothing is purged (view-as grants included, see Revision 2026-12-23), `RetentionDays` is
inert and pruning is the operator's job
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`).
A host can also switch the purge off on purpose: with `RetentionDays` set to `0` the job returns before
it computes a cutoff and logs that cleanup is disabled
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailCleanupJob.cs`, the cutoff), the meaning `0` already has for the outbox, internal-command and refresh-session
windows.

### The read surface is one interface, exposed by an opt-in endpoint and panel
`IAuditTrailReader` (Application) with an Infrastructure implementation querying by
`(EntityType, EntityKey)`, which is exactly the index. It returns one page of `AuditHistoryEntryDTO`,
newest first by default or oldest first when asked (`AuditHistoryOrder`, applied before paging), with
`page` 1-based and `pageSize` clamped to 1..500
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailReader.cs`).
An owned value object or an owned item has no history of its own: its rows carry the owner's type and key, so
they come back in the owner's history, and `PropertyName` says which item and column each one is about.
The DTO lives in Shared (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auditing/AuditHistoryEntryDTO.cs`), the same type the UI panel renders
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auditing/AuditHistoryPanel.razor.cs`),
and carries the trail row's columns except `TenantId` (`AuditHistoryEntryDTO.cs`). It replaces
`MMCA.Common.Application.Auditing.AuditTrailEntryDTO`, a Breaking entry (`MMCA.Common/CHANGELOG.md`, under 1.289.0)
with its mechanical fix in `MMCA.Common/UPGRADING.md`.

Exposure is opt-in in three further pieces, each of which a host can leave out:

- **Endpoint.** `AuditHistoryControllerBase`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AuditHistoryControllerBase.cs`)
  serves `GET {prefix}/{entity}/{key}?page=&pageSize=&order=`, where `entity` is the entity's simple type name,
  case-insensitive, and the 200 body is a bare array with no total; `page` is at least 1
  and `pageSize` 1 to 500, default 50, and `order` is `NewestFirst` (the default) or `OldestFirst`,
  matched without regard to case, an undefined name or number being refused with a 400. A host derives it in one line, supplying the route,
  the API version and the entity types it serves. Only audited entities can
  be served: a type that does not implement `IAuditedEntity`, or two types sharing a simple name, throws
  `ArgumentException` at construction. A request naming an entity the controller does not
  serve answers 404 `AuditHistory.UnknownEntity`, and a blank key 400 `AuditHistory.KeyRequired`, neither
  reaching the reader. The class carries
  `[HasPermission(AdministrationPermissions.ViewAuditTrail)]`, so every derived controller
  inherits the gate. The reader reads each entity's history from the database that holds the entity,
  so one controller serves entities held in different databases of the same host, and a
  database-per-service host still mounts its own controller for the entities it owns.
- **Permission.** `audit:view` is a framework permission
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs`) that a
  host grants the way it grants its own, through `PermissionRegistryBuilder.Grant` or a stored grant row; a host that mounts the endpoint but grants the permission to no role serves an endpoint that
  denies everyone.
- **Panel.** `AuditHistoryPanel` (`AuditHistoryPanel.razor.cs`) renders the entries as a table over a
  required `FetchPage` delegate, 20 rows a page with "Load more". A page that passes the optional
  `EntityVersion` (the row version as text, for example) gets the history fetched again when that value
  changes, so a change made on the same page shows without reopening it. A change made without a user reads
  "System", in the "Changed by" column and in the before and after values of `LastModifiedBy` and
  `DeletedBy`; the recorded values stay as they are. The panel checks no
  permission itself: its contract is that the page places it inside an authorization check on the audit
  permission. `AddAuditHistoryUI()` registers its client, `IAuditHistoryUIService`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auditing/IAuditHistoryUIService.cs`),
  and nothing else in the framework calls it (`DependencyInjection.cs`).

A host that adopts none of the three exposes no audit endpoint and renders no history; the reader stays
an injectable read a consumer may wrap in its own query instead (`IAuditTrailReader.cs`).

Adoption is per relational source, each with its own migration: ADC's Identity,
Conference and Engagement services (its Notification service does not call `AddAuditTrail` and has no
trail migration), Store's Catalog, Sales and Identity services (Store is database-per-service, so each
adopts separately rather than sharing one database), and Helpdesk's Tickets and Identity databases, both
behind the one `AddAuditTrail` call of its single API host. `Ticket` is Helpdesk's only `IAuditedEntity`, so
the interceptor captures no changes in its Identity database.

The viewer is adopted in all three consumers:

- **Store** mounts one `AuditHistoryController` per service: Catalog serves `Product`,
  `ProductVariant` and `ProductReview`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/AuditHistoryController.cs`), Sales `Order`, `ShoppingCart` and `InventoryItem`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/AuditHistoryController.cs`)
  and Identity `User` and `Customer`
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AuditHistoryController.cs`). It grants `audit:view` to Admin only
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Authorization/CatalogPermissionGrants.cs`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Authorization/SalesPermissionGrants.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Shared/Authorization/IdentityPermissionGrants.cs`; pinned, Admin yes and Customer no, by
  `MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Api/AuditHistoryPermissionTests.cs`) and renders the panel on the product and order detail pages behind a permission-claim check
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.UI/Pages/Products/ProductDetail.razor`, check
  `ProductDetail.razor.cs`; `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.UI/Pages/Orders/OrderDetail.razor`, check
  `OrderDetail.razor.cs`).
- **ADC** mounts one per service: Identity serves `User`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/AuditHistory/AuditHistoryController.cs`), Conference `Event`, `Session` and `Speaker`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/AuditHistory/AuditHistoryController.cs`) and Engagement `CheckIn`, `PointsEntry` and `Ticket`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/AuditHistoryController.cs`). It grants `audit:view` to Organizer only, never ContentEditor, once, in the map the
  token-minting host reads
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Authorization/IdentityPermissionGrants.cs`; the test pins that Organizer holds it and Attendee does not, and has no fact for
  ContentEditor, `MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Api/AuditViewGrantTests.cs`), and renders
  the panel on the event and session detail pages
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventDetail.razor`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionDetail.razor`).
- **Helpdesk** mounts one controller, for `Ticket`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/AuditHistoryController.cs`),
  behind the inherited gate. Its Identity module grants `audit:view` to Administrator and not to Member
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Shared/Users/IdentityPermissions.cs`, `Grant`).
  The UI renders the panel, oldest first, on a page of its own at `/tickets/{Id}/history`
  (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/TicketPages/TicketHistory.razor`). It
  does not call `AddAuditHistoryUI()`: its own `HelpdeskApiClient` is registered as
  `IAuditHistoryUIService` (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`). The page does not
  follow the panel's contract: it requires a signed-in visitor but makes no `audit:view` check, and the
  ticket detail page shows its History button to everyone (`TicketDetail.razor`), so a Member can open the
  page and gets a panel whose fetch the endpoint refuses with a 403. An application scaffolded without
  sign-in has no issuer, so there the controller is `[AllowAnonymous]`
  (`MMCA.Helpdesk/build/templates/without-sign-in/audit-history-attribute.txt`) and the page renders the panel
  for any visitor.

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
  (`AuditHistoryPanel.razor.cs`), so a page that renders it unguarded shows an empty, failing panel
  to a user the endpoint refuses, which is what Helpdesk's history page does for a Member; the endpoint's
  class-level gate (`AuditHistoryControllerBase.cs`), not the panel, is what protects the data.

## Alternatives rejected
- **Ship no controller and no UI, leaving the read surface to each consumer** (the original position: a
  change history carries real authorization and presentation opinions, and consumers hold those
  opinions). Revisited on 2026-11-12: every consumer that wanted to see the trail would write the same
  read-only, paged, permission-gated endpoint over the same reader, so the framework now ships that
  endpoint, its permission and a panel, each opt-in (see the Decision). The authorization opinion stays
  with the consumer: the framework names one permission and the host decides which roles hold it, or
  none (`AdministrationPermissions.cs`).

## Revision (2026-09-07)
Two additions from the 2026-09-07 security review.

1. **The `[Pii]` convention is now checked in both directions** (SEC-Store-19 / SEC-Store-24). The
   shared base already obliged a `[Pii]` property's entity to be anonymizable. Store adds the reverse
   assertion: whatever `Anonymize()` actually overwrites must carry `[Pii]`
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Governance/PiiConventionTests.cs`),
   with a companion test that every anonymizable domain entity is covered by a sample so the first
   test cannot pass vacuously. This catches the failure mode the forward rule cannot: a field
   the erasure path overwrites but the attribute does not cover keeps its pre-erasure value in the
   audit trail's `OldValue` for the full retention window, which is an erasure promise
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
  (`MMCA.Store/infra/main.bicep`) lists `BATCH_COMPLETED_GROUP` plus the two authentication groups, routed through a `SQLSecurityAuditEvents` diagnostic setting on the master database. The rationale, including why the batch group is the only way to cover the trail table at
  server scope, is. The batch group records every statement, so the workspace daily cap
  is sized for it (`MMCA.Store/infra/foundation.bicep`, `dailyQuotaGb: 3`).
- **ADC: object-scoped auditing per database.** The server-level policy `sqlServerAuditing`
  (`MMCA.ADC/infra/main.bicep`) stays authentication, principal, role, permission and schema-change
  groups only, with no statement group, for volume. A database-level policy,
  `auditTrailDmlAuditing`, adds `UPDATE ON dbo.AuditTrailEntries BY public` and
  `DELETE ON dbo.AuditTrailEntries BY public` on the three databases that carry the trail
  (`auditTrailDatabaseNames`), each with its own `SQLSecurityAuditEvents` diagnostic setting
  (`auditTrailDiagnostics`). Because the trail is append-only in
  normal operation, these actions fire on tampering and on the retention purge only, and the daily cap
  is unchanged. `SqlAuditConventionTests`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs`)
  pins both actions in `main.bicep` and the database list.

## Revision (2026-10-01): retention has no fallback, and the current-state text matches the code
- **Retention runs on the scheduler or not at all.** The Decision previously named a
  `PeriodicBackgroundService` subclass as the fallback for a host without the scheduler. No such class
  exists: `AddAuditTrail` registers `AuditTrailCleanupJob` as a scheduled job
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), and without
  `AddScheduledJobs` plus `Scheduler:Enabled` nothing is purged and `RetentionDays` is inert.
- **Opt-in is three gates, not two.** `AuditTrail:Enabled` defaults to false
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`)
  and gates both the table (`.../ApplicationDbContext.cs`) and capture, since the interceptor
  returns when the model has no `AuditTrailEntry`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`).
  `AddAuditTrail` also registers `IAuditTrailReader` (`DependencyInjection.Jobs.cs`).
- **The table carries a second index**, `IX_AuditTrailEntries_ChangedOn`, for the retention sweep
  (`.../ApplicationDbContext.cs`).
- **The ordering rationale no longer claims a null `TenantId`.** The trail row's `TenantId` is read from
  the context's current tenant (`AuditTrailSaveChangesInterceptor.cs`), not from the stamped entity,
  so only the stale `LastModifiedBy` half depends on running last.
- **A `[Pii]` property is captured, redacted.** The Trade-offs entry previously said only non-PII
  properties are captured; every changed property gets a row, a personal one with the redacted token on
  both sides (`AuditTrailSaveChangesInterceptor.cs`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-06): row shape, the key fix-up, and current anchors
- **Only an update writes one row per changed property.** An `Added` or `Deleted` entity writes a single
  summary row with a null `PropertyName`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`),
  concurrency tokens and flagged-but-equal values are skipped, and owned value-object
  changes are captured as `navigation.property` rows. The Decision and Trade-offs now say so.
- **The trail is not strictly append-only.** An inserted entity with a store-generated key gets its row's
  `EntityKey` rewritten by an `ExecuteUpdate` after the save, outside the
  transaction when none is open. ADC's audited `User`, `Event`, `CheckIn` and `PointsEntry` carry
  `[IdValueGenerated]` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`, `.../Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`, `.../Engagement/MMCA.ADC.Engagement.Domain/CheckIns/CheckIn.cs`, `.../Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs`), which makes their keys
  store-generated on SQL Server
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`).
  So the 2026-09-25 statement that ADC's `UPDATE ON dbo.AuditTrailEntries BY public` action
  (`MMCA.ADC/infra/main.bicep`) fires on tampering and the retention purge only no longer holds: it
  also fires on every insert of those entities. The actual audit volume was not measured.
- **`dotnet ef` needs only the two required interceptors.** The design-time helper registers all four,
  but omitting the tenant or audit-trail one would still work (`DesignTimeDbContextHelper.cs`).
- **Cosmos no longer cites `SupportsOutbox`**, which does not exist; the skip is the `OnModelCreating`
  override that does not call the base (`CosmosDbContext.cs`).
- The code references in this ADR were re-checked against the source.
- Every anchor in the live sections was re-verified against current source.

## Revision (2026-10-07): per-row key fix-up, the reader's data source, and current anchors
Re-verified against current source. The capture mechanics, the row shape, the opt-in gates, the
redaction rule, the Cosmos skip and both apps' SQL-auditing content are unchanged; no fitness test
asserts interceptor ordering (none in `MMCA.Common.Testing.Architecture` references an interceptor) and
no controller or UI in ADC, Store or Helpdesk `Source/` consumes `IAuditTrailReader`, so those Decision and
Trade-offs statements stand. What moved is one description, one omitted setting and the design-time omission
note.

1. **The key fix-up is one statement per row, not one for all rows.** The Decision previously described
   a single set-based `ExecuteUpdate`. The interceptor loops over the pending rows and issues one
   `UPDATE` per row, filtered by that row's `Id`: `ExecuteUpdateAsync` on the async path
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`) and `ExecuteUpdate` on the sync path. Each one is set-based in the sense the
   method's own doc comment uses (it bypasses the change tracker). This matches ADC's bicep note of "one UPDATE per row" (`MMCA.ADC/infra/main.bicep`).
2. **`AuditTrailSettings` has a third property.** `DataSource` (default `SQLServer`) names the engine
   whose `Default` database `IAuditTrailReader` queries
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`, consumed at `AuditTrailReader.cs`). Cosmos is documented as unsupported but not
   validated, since the property has no validation attribute and `AddAuditTrail` runs only
   `ValidateDataAnnotations` plus `ValidateOnStart` (`DependencyInjection.Jobs.cs`); `RetentionDays` is bounded `[Range(1, 3650)]`. The
   Decision now lists all three.
3. **The design-time omission note cites the context, not only the helper.** The helper's comment covers
   the audit-trail interceptor alone (`DesignTimeDbContextHelper.cs`); the tenant interceptor's
   optional resolution is `ApplicationDbContext.cs`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21): wider redaction, the shared reverse `[Pii]` rule, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up, the opt-in gates, the Cosmos skip and both apps' SQL-auditing content are
unchanged. What moved is the redaction description, the home of the reverse `[Pii]` rule and two
capture-mechanics details.

1. **Redaction covers more than `[Pii]`.** `IsRedacted`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`)
   also redacts `[Sensitive]` properties and the `IAuthUser` credential members, and any
   column mapped through `EncryptedStringConverter` with no attribute at all. The Decision and
   the two Trade-offs entries that named `[Pii]` alone now list all four or refer to a redacted property
   generically.
2. **The reverse `[Pii]` rule is framework-wide, not Store-only.** The 2026-09-07 revision describes a
   Store test. The rule now lives in the shared base
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs`, `PropertiesOverwrittenByAnonymize_MustCarryPii`, with `EveryAnonymizableDomainEntity_IsCoveredBySample`). Store's `Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs`
   subclasses it and supplies only the samples plus a non-vacuity guard, with the
   `OldValue` retention rationale in its class doc. ADC
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs`) and Helpdesk
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/ArchitectureTests.cs`) subclass the
   same base.
3. **Two capture details are now stated.** Clearing an optional owned reference to null is not recorded
   (`AuditTrailSaveChangesInterceptor.cs`), and the key fix-up skips a row whose resolved key
   already equals the captured one, so N audited inserts add at most N `UPDATE`
   statements.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26): the tracked key sync, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up and its skip rule, the redaction rule, the opt-in gates, the Cosmos skip and
both apps' SQL-auditing content are unchanged. What moved is one omitted capture detail.

1. **The key fix-up also syncs the tracked trail row.** After each per-row `UPDATE`, `SyncTrackedKey`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`) writes the resolved key to the tracked
   `AuditTrailEntry`, so the in-memory instance matches the stored row, then sets its original
   value and clears `IsModified`, so that write is not itself saved again by a later save
   on the same context. The Decision now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28): current SQL-auditing and store-generated-key anchors
Re-verified against current source. The capture mechanics, the row shape, the per-row key fix-up, the
redaction rule, the opt-in gates, the Cosmos skip and both apps' SQL-auditing content are unchanged:
Store still audits statements at the server through the batch group, and ADC still pairs an
authentication-and-privilege server policy with object-scoped `UPDATE` and `DELETE` actions on the trail table
in its three trail-carrying databases.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23): fuller redaction rule, Ticket's key fix-up, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the per-row key fix-up and its skip rule, the tracked key sync, the opt-in gates, the Cosmos skip,
the opt-in viewer and both apps' SQL-auditing content are unchanged. What moved is the redaction description
and one omitted adopter of the key fix-up.

1. **Redaction has a fifth condition and a second credential interface.** On the owned path, a `[Pii]`
   navigation on the owner redacts every value column of the owned entry
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`, remark, class doc). The credential set is resolved through both `IAuthUser` and
   `ITwoFactorUserState`, with `IsTwoFactorEnabled` deliberately kept readable as
   account state, and `[Sensitive]` properties are folded into the same set.
   The Decision and the irreversibility Trade-off now say so.
2. **ADC's `Ticket` also takes the key fix-up.** `Ticket` is audited and carries `[IdValueGenerated]`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Tickets/Ticket.cs`) and is
   served by Engagement's audit-history endpoint
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/AuditHistoryController.cs`),
   so ADC's trail-table `UPDATE` action fires on its inserts as well as on those of `User`, `Event`,
   `CheckIn` and `PointsEntry`, which the 2026-10-06 revision lists.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06): batched key fix-up in a transaction, the model contributor, the explicit writer, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture of the
change rows, the row shape, the redaction rule, the opt-in gates, the Cosmos skip, the opt-in viewer
and both apps' SQL-auditing content are unchanged. What moved is the key fix-up mechanics, the home of the
table mapping and one omitted writer.

1. **The key fix-up is batched and transactional.** The Decision previously described one `UPDATE` per
   pending row that commits after the data save when no transaction is open. The interceptor now issues
   one `ExecuteUpdate` per chunk of up to 256 rows
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.cs`, async, sync), setting a `CASE` on the row id padded to a power of two, and drops unchanged keys before batching. With no open transaction,
   `ApplicationDbContext` opens one for a save that stages a store-generated key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`, used), so the trail row and its key commit together; the exceptions are
   a non-relational engine and `AutoTransactionBehavior.Never`.
2. **The tracked key sync runs once, after the last batch.** `CompleteKeyFixUp` calls
   `SyncTrackedKey` per fix and clears the staged capture's pending flag; the snapshot write is skipped while
   the row is still `Added` under the
   deferred acceptance.
3. **The table comes from a model contributor.** `ConfigureAuditTrail` no longer exists. The mapping and
   both indexes live in `AuditTrailModelContributor`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailModelContributor.cs`), registered by `AddAuditTrail`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) and applied by
   `OnModelCreating` (`ApplicationDbContext.cs`) for relational engines only. The design-time helper adds the same contributor when asked
   (`DesignTimeDbContextHelper.cs`). ADR-148 is added to Related.
4. **The trail has an explicit writer as well as the interceptor.** `AuditTrailWriter` (registered at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) writes app-defined
   event rows whose `Operation` is any name of up to 16 characters (`AuditTrailWriter.cs`; `AuditTrailEntry.cs`), and the interceptor's retry discard leaves those rows in
   place (`AuditTrailSaveChangesInterceptor.cs`). The Decision now names it.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08): the split context, the ambient-transaction case, and current anchors
Re-verified against current source. The interceptor ordering, the same-transaction capture, the row
shape, the batched key fix-up, the redaction rule, the opt-in gates, the Cosmos skip, the opt-in viewer
and both apps' SQL-auditing content are unchanged. What moved is the home of the context code (now a partial
class split by concern). The ADR also catches up with one existing detail of when the context opens its own
fix-up transaction (the ambient-transaction check below predates the 2026-12-06 revision, which did not name
it).

1. **The context opens no fix-up transaction under an ambient one either.** `NeedsKeyFixUpTransaction`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.SaveChanges.cs`)
   requires that the trail is registered, the engine is relational, the context has no
   current transaction, there is no ambient `System.Transactions` transaction, automatic
   transactions are not switched off and a store-generated key is pending. The Decision
   previously said only "the caller's when one is open"; it now names the ambient case as well.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18): a fifth interceptor, the startup tripwire, two more types in Store's viewer, and current anchors
Re-verified against current source. The trail still runs last, and the same-transaction capture, the row
shape, the batched key fix-up, the redaction rule, the Cosmos skip and both apps' SQL-auditing content are
unchanged. What moved is the interceptor sequence, what an enabled but unregistered trail does, and the types
Store's viewer serves.

1. **Five interceptors, the trail still last.** `OriginSigningSaveChangesInterceptor`
   ([ADR-150](150-authenticated-origin-on-background-hops.md)) is resolved with `GetService` after the
   domain-event interceptor and before the trail
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`). It signs only added outbox and internal-command rows
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OriginSigningSaveChangesInterceptor.cs`), so the captured diff is unaffected. `DesignTimeDbContextHelper` does not register it. The
   Decision now says so, and Related gains an ADR-150 entry. The ordering Trade-off and the ADR-073
   entry under Related are reworded so that neither depends on the old count or adjacency.
2. **An enabled trail that was never registered fails startup.** The Status and the Decision described
   absent registration as a plain no-op. That holds only while `AuditTrail:Enabled` is off: when it is
   true and `AddAuditTrail` was not called, the startup tripwire fails the host and names the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`; `MMCA.Common/CHANGELOG.md`, under 1.339.0).
3. **Store's viewer serves two more audited types.** Catalog adds `ProductVariant`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/AuditHistoryController.cs`; marker at
   `MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs`) and
   Sales adds `InventoryItem`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/AuditHistoryController.cs`; marker at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-19): the history can be read oldest first
Capture, the row shape, redaction and retention are unchanged. What moved is the read.

1. **An order choice.** `AuditHistoryOrder`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auditing/AuditHistoryOrder.cs`) has two values,
   `NewestFirst` (the default) and `OldestFirst`. `IAuditTrailReader.GetForEntityAsync`
   takes it (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IAuditTrailReader.cs`, the
   parameter), and the reader orders by `ChangedOn` then `Id` in the asked direction before
   paging
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailReader.cs`),
   so page 1 of an oldest-first read holds the earliest changes. An undefined value throws.
2. **The endpoint and the client.** `AuditHistoryControllerBase.GetHistoryAsync` binds `order` from the
   query string
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AuditHistoryControllerBase.cs`);
   a missing value means newest first, an unknown name fails model binding, and an undefined number is
   refused with a 400 carrying `AuditHistory.OrderInvalid` before the reader is called.
   `IAuditHistoryUIService.GetPageAsync` takes the same value and adds `&order=OldestFirst` only for
   that choice
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auditing/AuditHistoryService.cs`), so a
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
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSource.cs`): the entity type name is looked up in the entity data source
   registry, and when that database's model maps the trail table its context is used;
   otherwise the configured `Default` is, and when that maps no trail table either the read is
   empty and the write records nothing. `AuditTrailReader` and `AuditTrailWriter` take the registry as
   an optional last constructor argument (`AuditTrailReader.cs`, `AuditTrailWriter.cs`) and call
   the rule at `AuditTrailReader.cs` and `AuditTrailWriter.cs`. Sharing one rule is the point:
   an explicit event is always written where the history of the same entity is read.
2. **What that changes for a host.** A single-database host sees nothing, because every source
   collapses onto `Default`. In a multi-database host an explicit event for an entity outside `Default`
   (the personal-data export's `Exported` row for the user entity is the framework's own case) is now
   written beside that entity; rows such a host wrote to `Default` before stay there and no longer show
   in that entity's history. One limit is stated in the code rather than solved: the registry knows an
   entity by its configuration class, so an audited entity mapped without one of its own is read from
   `Default`, which is the wrong database when its parent lives elsewhere (`AuditTrailSource.cs`).
3. **Retention `0` means keep for ever.** `RetentionDays` is bounded `[Range(0, 3650)]`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`). With `0` the cleanup job returns before it computes a cutoff
   (`AuditTrailCleanupJob.cs`), so the value can never be read as "older than now", and it logs
   `Audit trail cleanup disabled` on each run. The default stays 90, and the values just
   outside the range still fail start-up validation.
4. **What retention `0` costs, stated plainly.** The retention window is the backstop for a value that
   reached the trail before it was classified: a property the erasure path overwrites but `[Pii]` does
   not cover keeps its earlier value in the trail until the row ages out (Revision 2026-09-07 and the
   reverse `[Pii]` rule narrow that gap; they do not close it). With the purge off, that value is kept
   indefinitely. A host that sets `0` therefore owns two things the framework no longer does for it:
   removing a data subject's trail rows on erasure, and the growth of the table. The setting's own
   documentation says so (`AuditTrailSettings.cs`), and so does `MMCA.Common/PRIVACY.md`.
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

## Revision (2026-12-25)
Re-verified against MMCA.Common v1.356.0. The table, the opt-in gates and the reader are unchanged. Two
capture rules are wider, and one refusal of the endpoint now matches this record.

1. **Owned collections are recorded.** Only owned value objects were. An item added to, edited in or removed
   from an owned collection of an audited entity now writes one `Modified` row per changed column, under the
   owner's type and key and named with the item's own key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSaveChangesInterceptor.Owned.cs`,
   `CaptureOwnedItems`, `OwnedColumnName`). An owner left `Unchanged` whose only change is a removed item is
   captured too (`OwnedDependents.HaveChanges`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/OwnedDependents.cs`). An inserted
   or deleted owner still writes its one summary row, with no row per item. An item key the database generates is
   filled in after the insert, by the key fix-up and inside the save's transaction
   (`HasPendingGeneratedKeys`, `TakeKeyFixes`). A reader needs no change: the rows are in the owner's history.
2. **Redaction sees non-public properties.** `[Sensitive]` and `[Pii]` on an internal or private property now
   redact its value; `CredentialPropertyNames` walks every declared property of the type and its base classes
   (`AuditTrailSaveChangesInterceptor.cs`). Rows written before the upgrade are not rewritten.
3. **A blank key answers with its documented code.** The `key` parameter of
   `AuditHistoryControllerBase.GetHistoryAsync` is `string?`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/AuditHistoryControllerBase.cs`), so a
   blank route segment reaches the action and gets the 400 `AuditHistory.KeyRequired` the Decision names.

## Revision (2026-12-28)
MMCA.Common v1.359.0. The table, the capture and the reader are unchanged, and there is no migration.

1. **An event can carry a note.** `IAuditTrailWriter.RecordWithNoteAsync` writes the note's name (up to 128 characters)
   to `PropertyName` and the note to `NewValue`. It answers `false` when the trail is off, so an action that must leave
   a record can refuse to run. The removal of a second factor by staff is the first caller
   ([ADR-116](116-identity-completions-opt-in.md), item 15).
2. **A note is a person's own words and nothing redacts it.** `[Pii]` redaction works on marked properties. The
   note goes with the row when the retention purge deletes it.

## Revision (2027-01-01)
Re-verified against current source. The capture, the row shape, redaction, retention, the reader and the
endpoint are unchanged. What moved is Helpdesk's adoption and the framework's panel, and the Decision catches
up with the read order of the 2026-12-19 revision.

1. **Helpdesk's viewer is gated and has a page.** The Decision described an endpoint with `[AllowAnonymous]`
   and no panel. `AuditHistoryController`
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/AuditHistoryController.cs`) now
   inherits the `audit:view` gate, `IdentityPermissions.Grant`
   (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Shared/Users/IdentityPermissions.cs`) gives the
   permission to Administrator, and `TicketHistory.razor`
   (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Components/Pages/TicketPages/TicketHistory.razor`) renders
   the panel oldest first. The anonymous controller remains only in an application scaffolded without sign-in.
2. **Helpdesk's page does not check the permission.** A current limitation: `TicketHistory.razor` is
   `[Authorize]` only, and the History button on `TicketDetail.razor` is unconditional. A Member reaches a
   failing panel and no data, because the endpoint answers 403
   (`MMCA.Helpdesk/Tests/Integration/MMCA.Helpdesk.Integration.Tests/Tickets/TicketsSignInEndToEndTests.cs`,
   `Member_ReadingTheChangeHistory_Gets403`). The Decision and the panel Trade-off now say so.
3. **Helpdesk's Identity database carries the trail table.** Its `InitialCreate` migration
   (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Identity/`) creates `AuditTrailEntries`
   with both indexes. The Decision names both databases and no longer carries a count of adopting sources.
4. **The Decision states the order choice.** The reader and the endpoint take `AuditHistoryOrder`, newest first
   by default (`AuditHistoryControllerBase.GetHistoryAsync`, `IAuditTrailReader.GetForEntityAsync`).
5. **The panel follows the entity and names the system.** `AuditHistoryPanel`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auditing/AuditHistoryPanel.razor.cs`) takes an
   optional `EntityVersion` since MMCA.Common v1.362.0 and fetches page 1 again when it changes
   (`OnParametersSetAsync`); a null value never triggers a fetch. The ADC and Store pages pass the entity's row
   version, and Helpdesk's history page passes none. Since v1.363.0 the before and after values of
   `LastModifiedBy` and `DeletedBy` read "System" instead of "0" when no user made the change (`ValueText`).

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
