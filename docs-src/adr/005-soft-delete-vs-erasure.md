# ADR-005: Soft-Delete vs. Right-to-Erasure

## Status
Accepted. Updated 2026-06-27 (documented the `[Pii]` → `IAnonymizable` build-time guard and `PiiRedactor`).
Updated 2026-08-26 (`DeletedOn`/`DeletedBy` stamps, the `DeleteChildren` cascade helper, and a
hard-delete fitness rule).
Updated 2026-09-07 (a pseudonymous key kept through anonymization must not appear on an
anonymous surface; Store's public review list is served through a contract that declares none).
Updated 2026-10-01 (corrected the `DeleteChildren` composition description; citations refreshed).
Revised 2026-10-06: Store's public review contract carries no reviewer name either, and the interceptor and controller anchors were refreshed.
Revised 2026-10-19: the framework guard runs in both directions (a reverse rule and a sample-coverage fact in `PiiConventionTestsBase`, v1.246.0), and ADC and Store both adopt it. Same date: ADC's `Speaker` becomes `IAnonymizable` with a `[Pii]` email that the cross-service `UserDeleted` erasure anonymizes before unlinking.
Revised 2026-10-21: ADC's Engagement module records each erased account in an `ErasedUser` row and refuses a later question, vote or upvote from it after the `UserDeleted` erasure ran; other Engagement write paths keyed to the caller's id (bookmark create, badge, room check-in, sponsor visit) run no such check.
Revised 2026-10-26: ADC's `ErasedUserGuard` now runs in seven Engagement write handlers keyed to the caller's id (bookmark create, badge, room check-in and sponsor visit joined question, vote and upvote), so the late-write residual of the 2026-10-21 revision is closed for those paths; the leaderboard opt-in, also keyed to the caller's id, does not call it and still lets an erased account that never opted in publish a fresh row, and the staff-driven check-ins do not call it either.
Revised 2026-10-28: the leaderboard opt-in now calls `ErasedUserGuard` before it publishes a row and the shared points awarder turns an award to an erased account into a no-op (ADC #296), so the leaderboard residual is closed; only the staff-driven check-ins stay unguarded.
Revised 2026-11-23: the staff manual check-in, the ticket claim and both ticket-linking services now call ADC's `ErasedUserGuard` (twelve per-account calls plus one batch read), the badge-scan check-in is the one staff path without it, and the hard-delete fitness base always allows six named framework erasers beside the repo's own list.
Revised 2026-11-24: the hard-delete rule reads IL through the testing package's own metadata reader instead of Mono.Cecil (MMCA.Common 1.318.0, [ADR-015](015-architecture-fitness-functions.md) Amendment (2026-11-24)); the Decision's wording is corrected in place.
Revised 2026-12-06: ADC's badge-scan check-in now calls `ErasedUserGuard` too (fifteen per-account calls plus one batch read, the ticket reassign and badge regeneration included), the hard-delete base allows a seventh framework eraser (the inbox revoke) and also bans a parameterless `IgnoreQueryFilters()` outside a repo allowlist, the outbox cleanup runs three sweeps on separate windows, and the `[Pii]` guard gains a name-based marking fact that ADC and Store adopt.
Revised 2026-12-20 (MMCA.Common 1.348.0): a removed aggregate root can be restored through an opt-in generic handler and a fail-closed controller base, and the audit-trail purge can be switched off with `AuditTrail:RetentionDays` `0`, which a host must weigh against erasure; see the Revision of that date at the end.
Amended 2026-12-07 (MMCA.Common 1.339.0): `[Pii]` is a data classification (`PiiAttribute` derives from `DataClassificationAttribute`, so `MMCA.Common.Domain` takes `Microsoft.Extensions.Compliance.Abstractions`), and `AddServiceDefaults()` turns on log redaction that erases a marked member logged through a source-generated logger; ad-hoc logging, destructuring and interpolated messages stay uncovered. Decision 4's diagnostics sentence is corrected in place. See Amendment (2026-12-07, MMCA.Common 1.339.0) at the end.
## Context
The framework's default deletion model is **soft-delete**: `AuditableBaseEntity.Delete()` sets `IsDeleted = true` and EF Core global query filters exclude the row from normal queries. The row (including any personal data it holds) stays in the database indefinitely, which is exactly what audit, referential integrity, and "undelete" (BR-135) require.

This conflicts with data-subject **erasure** rights (GDPR Art. 17 right-to-be-forgotten, CCPA deletion): when a person requests deletion, their personal data must actually be removed or anonymized, not merely hidden. Soft-delete alone is therefore non-compliant for personal data, and a consumer app's published privacy policy (e.g. a "we delete your data within 30 days" promise) cannot be honored by soft-delete.

A second source of retained personal data is the **outbox**: processed `OutboxMessage` rows hold serialized event payloads that may contain personal data and were previously never purged (ADR-003).

## Decision
Separate the two concerns and provide an extension point for each, rather than overloading soft-delete:

1. **Soft-delete stays the default** for lifecycle/state management (hide + retain + undelete). It is explicitly *not* a privacy mechanism. Three things make the lifecycle half complete rather than merely a flag:
   - **The deletion is stamped like any other audit fact.** `IAuditableEntity` carries `DeletedOn` and `DeletedBy` beside `CreatedOn/By` and `LastModifiedOn/By` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditableEntity.cs:26,29`, implemented at `.../Entities/AuditableBaseEntity.cs:39,45`), so "when was this deleted, and by whom" is answerable from the row rather than from an audit-trail lookup (ADR-075). The domain does not write them: the clock and the current user live in infrastructure, so `AuditSaveChangesInterceptor` stamps them from the `IsDeleted` **transition** (`.../MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:125-144`, called at `:87` and `:96`, prior value read at `:121-123`) and clears them on the reverse one (`Undelete`, BR-135, `AuditableBaseEntity.cs:91`). Driving it from the transition rather than from the value is what keeps a later update to an already-deleted row from re-stamping it, exactly as `CreatedOn/By` survive every update (`AuditSaveChangesInterceptor.cs:15-19`, `:126-128`, early return at `:137-140`, `CreatedOn/By` pinned at `:91-92`; the domain-side note at `AuditableBaseEntity.cs:62-65`).
   - **Cascading to children is a framework helper, not a loop per aggregate.** `AuditableAggregateRootEntity.DeleteChildren<TChild, TChildId>(children)` (`.../Domain/Entities/AuditableAggregateRootEntity.cs:274-293`) deletes every still-active child and aggregates the failures into one `Result` via `Result.Combine` (ADR-013, `:292`). Already-deleted children are skipped rather than reported, so re-deleting a parent is idempotent with respect to its children instead of surfacing an `AlreadyDeleted` error a caller cannot act on (`:284-287`, reasoning at `:252-256`). An aggregate composes it as `Result.Combine(DeleteChildren<OrderLine, OrderLineIdentifierType>(_lines), base.Delete())` (`:262-263`), so a failing child fails the whole cascade's `Result`. Both arguments are evaluated before `Combine` runs (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs:134`), so the root's in-memory `IsDeleted` is set even when a child fails; what keeps the cascade atomic is that the caller does not save a failed `Result`.
   - **A hard delete is a reviewable exception, enforced by a fitness rule.** `ArchitectureRules.HardDeletesOnlyInAllowedTypes` (`.../Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.SoftDelete.cs:62`, surfaced through `.../Bases/Domain/SoftDeleteEnforcementTestsBase.cs:17,89-93`) fails the build when EF Core's erasing members (`DbSet.Remove`/`RemoveRange`, `DbContext.Remove`/`RemoveRange`, `ExecuteDelete`/`ExecuteDeleteAsync`: `ArchitectureRules.SoftDelete.cs:10-11`, scoped to the entity-set declaring types at `:18-24`) are called from a type outside the allowlist, which is the short list of places where erasing a row IS the requirement: retention purge jobs, outbox and audit-trail cleanup, and the erasure handlers below (`:26-34`). The allowlist has two parts. The base always allows seven named MMCA.Common.Infrastructure erasers, so a consumer scanning the framework assemblies does not re-list them and a new framework eraser fails Common's own run until it is reviewed: the `EFRepository` set-based delete, the internal-command purge, the `BatchedDelete` loop every retention sweep goes through, the permission-grant, view-as-grant and passkey stores, and the inbox recorder's revoke of a false inbox row (ADR-021) (`SoftDeleteEnforcementTestsBase.cs:19-69`, the inbox entry at `:68`). The repo adds its own types through `AllowedHardDeleteTypes`, which is empty by default and therefore bans hard deletes outside the framework outright (`:73-80`); the fact passes both lists together (`:93`). The same base runs a second fact for the read side: a read of soft-deleted rows must name the filter it drops (`IgnoreQueryFilters(["SoftDelete"])`), because the parameterless `IgnoreQueryFilters()` drops the tenant filter too (`:95-101`, with its own repo allowlist `AllowedParameterlessIgnoreQueryFiltersTypes`, empty by default, `:82-87`); the framework's read repository honors it by dropping only the soft-delete filter (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:108-109`). Neither a type-dependency rule nor reflection can see a call inside a method body, so the rule reads IL through the testing package's own metadata reader and matches callees by full name, which keeps the testing package's zero-reference stance toward EF Core (`ArchitectureRules.SoftDelete.cs:36-43`, the callee test at `:124`). It sees only direct calls: a hard delete reached through a repo-owned interface is caught at the implementing type, so that implementation goes on the allowlist and the abstraction stays usable (`:51-56`).
2. **Erasure is an explicit, additive capability.** Aggregates that store personal data implement `IAnonymizable` (`MMCA.Common.Domain.Interfaces`). An application-layer erasure handler loads the aggregate, calls `Anonymize()` (idempotent, returns `Result`), and saves: overwriting personal fields in place so foreign keys and the audit trail survive. Fields that must remain retrievable are persisted through the AES-256-GCM `EncryptedStringConverter`. An erasure that runs on a consuming side reaches only the rows that exist when it runs, while an access token outlives the account it was issued for, so a consumer can record the erasure and refuse later writes from that id on each write path that checks the record (ADC Engagement's `ErasedUser`, which twelve Engagement write handlers, the shared badge-regeneration helper, the points awarder and the two ticket-linking services check, Revisions 2026-10-26, 2026-10-28, 2026-11-23 and 2026-12-06).
3. **Outbox retention is bounded.** `OutboxCleanupService` runs three sweeps across every relational data source, each on its own window, so event payloads are not retained indefinitely: processed outbox rows older than `Outbox:RetentionDays` (default 7; `0` keeps processed rows forever and switches off only this sweep), dead-lettered outbox rows on `Outbox:DeadLetterRetentionDays` (which falls back to `RetentionDays` when it is `0`), and, where the inbox is enabled, inbox rows older than `Inbox:RetentionDays` (default 30) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs:17-34`, `:62-74`; `.../Outbox/Administration/OutboxSettings.cs:69-77`; `.../Persistence/Inbox/InboxSettings.cs:33`).
4. **A build-time guard backs the per-entity opt-in.** Domain properties holding data-subject personal data are marked `[Pii]` (`MMCA.Common.Domain.Attributes.PiiAttribute`, property-targeted). A fitness function (`ArchitectureRules.EntitiesWithPiiImplementAnonymizable`, surfaced through `PiiConventionTestsBase`) **fails the build** if any Domain entity declaring a `[Pii]` property does not implement `IAnonymizable`, so "this aggregate holds personal data but has no erasure path" is caught by tooling, not by review. The marker is also a data classification (`PiiAttribute.PiiClassification`), so a `[Pii]` member of an object logged through a source-generated logger (`[LoggerMessage]` with `[LogProperties]`) is erased by the redaction `AddServiceDefaults()` turns on; a value passed to an ad-hoc `Log*` call, destructured by a logging library or interpolated into a message is not classified and is written as it is (Amendment 2026-12-07). The companion `PiiRedactor` (`MMCA.Common.Domain.Privacy`) is the shared type check and placeholder the audit trail writes for marked members (ADR-075). The same base also runs the guard in reverse: whatever `Anonymize()` overwrites must carry `[Pii]` (Revision 2026-10-19). A third, marking fact starts from unmarked members: every string property of a module Domain type whose name contains `Email`, `Phone` or `Address`, or ends in a person-name suffix such as `FirstName` or `FullName`, must carry `[Pii]` unless a repo allowlist entry gives a written reason, with a floor, 0 by default, that a repo raises so the scan cannot pass vacuously (ADC 16, Store 11; `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs:11-15`, `:31-37`, `:75`, `:82`, `:97-105`; Revision 2026-12-06).

The framework provides the **extension points** (`IAnonymizable`, `OutboxCleanupService`, `PiiRedactor`) and a **build-time guard** (the `[Pii]` → `IAnonymizable` fitness rule); each consumer app owns the **policy**: which properties are `[Pii]`, the erasure orchestration/endpoint (data-subject request handling), and any data-subject access/export endpoint, because the personal-data model lives in the consumer (e.g. ADC's `User`).

## Rationale
- **Right tool per concern**: soft-delete answers "is this record active?"; erasure answers "has this person's data been removed?". Conflating them (e.g. hard-deleting inside `Delete()`) would break audit, undelete, and referential integrity.
- **Audit-preserving**: anonymize-in-place keeps the row and its audit fields, satisfying both erasure and accountability obligations simultaneously.
- **Idempotent + Result-based**: matches the framework's domain conventions and tolerates retried erasure requests.
- **Bounded retention**: the cleanup service closes the "outbox grows forever / retains PII forever" gap noted in ADR-003 without changing delivery semantics.

## Trade-offs
- Erasure is opt-in per entity, but the opt-in is **guarded**: an aggregate exposing a `[Pii]`-marked property that does not implement `IAnonymizable` fails the architecture fitness test, so the "holds personal data but is not erasable" gap surfaces at build time rather than in a manual personal-data inventory. The residual risk shifts to *marking*, and the marking fact narrows it to what a name convention cannot see: a string property named like an email, phone, address or person's name fails the build when unmarked, but a non-string member (a value object such as an `Email` type) or a member with an unconventional name is still invisible to the guard (`PiiConventionTestsBase.cs:22-23`), so consumers still own the discipline of applying `[Pii]` to those data-subject fields.
- Anonymization is irreversible by design and is not the same operation as undelete.
- The late-write guard is per write path, not per account: ADC Engagement refuses in the twelve handlers that call `ErasedUserGuard` (question, vote, upvote, bookmark create, badge, room check-in, sponsor visit, leaderboard opt-in and ticket claim, all keyed to the caller's id, plus the staff manual check-in, which checks the attendee's id from the request, the badge-scan check-in, which checks the scanned badge's owner and answers a refusal as an unknown badge, and the ticket reassign, which checks the new holder and answers a refusal as no account) and in the shared badge-regeneration helper; the shared points awarder and the ticket linker turn an award or a link to an erased account into a no-op, and the roster's existing-account linker skips erased accounts through one batch read, so any write that takes a user id without calling it stays open to a token that outlives its account (Revisions 2026-11-23 and 2026-12-06). The guard is the second line of defence: the shared deleted-user marker already answers 401 on every host while it is readable (ADR-047), so a write reaches the guard only when the best-effort marker write failed or the shared cache read failed open within the access token's remaining lifetime (Revisions 2026-10-21, 2026-10-26 and 2026-10-28).
- The framework cannot, on its own, make a consumer compliant: the consumer must still wire the erasure handler, the data-subject request flow, and access/export. This ADR provides the extension points, not the policy.
- The default 7-day outbox retention is a **behavior change**: consumers upgrading the framework begin purging processed outbox rows older than 7 days unless they set `Outbox:RetentionDays = 0`. That setting keeps processed rows only: dead-lettered rows are then kept forever only when `Outbox:DeadLetterRetentionDays` is also `0`, and the inbox sweep runs on its own `Inbox:RetentionDays` window.
- The `DeletedOn`/`DeletedBy` stamps are **two new nullable columns on every auditable table**, so adopting the framework version that introduced them costs one scaffolded migration per consumer database. They are additive (expand only, no ADR-057 override needed) and they are not backfilled: rows soft-deleted before the migration keep null stamps forever, so the pair answers "who deleted this" only from that point on.
- The fitness rule turns "we soft-delete, mostly" into a **reviewed inventory**, not into a guarantee. It sees direct IL calls in the assemblies the repo's architecture map registers, so raw SQL, a stored procedure, or a delete issued from an unmapped assembly is invisible to it, and an allowlist entry covers every erasing call in the named type rather than the one that was reviewed.

## Revision (2026-09-07)
Anonymization keeps the row and its foreign keys: `Anonymize()` overwrites the personal fields and
leaves the entity's relationships intact, because the aggregate still has to hang off the order and
the customer it belongs to. That is deliberate, and it creates one rule this record did not state.

**A pseudonymous key retained through anonymization must never be projected onto an anonymous
surface.** A customer id or an order id is not personal data on its own, but on a public list it
re-attaches every "anonymized" row to the same subject, and to that subject's other rows, for any
reader. Anonymization that a caller can undo by grouping is not anonymization.

Store's anonymous review list is the worked case (SEC-Store-07 / SEC-Store-18). The read is served
through `PublicProductReviewDTO`
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Reviews/PublicProductReviewDTO.cs:30`),
which declares the product id, rating, title, body, reviewer name, status and timestamps (`:33-60`)
and no `CustomerId` and no `OrderId`. The controller closes the anonymous paged endpoint over that
type rather than over the owner-facing DTO
(`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.API/Controllers/ReviewsController.cs:58`,
`:94-99`), and the caller's `sortColumn` is validated against the same type (`:107`), so the public
shape bounds both what is returned and what can be ordered on.

## Revision (2026-10-01)
No decision changed. One description in Decision 1 was corrected: it said composing
`Result.Combine(DeleteChildren<...>(_lines), base.Delete())` aborts the cascade "before the root is
touched". `Result.Combine` takes `params ReadOnlySpan<Result>`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs:124`), so both arguments are
evaluated first and `base.Delete()` sets the root's `IsDeleted` in memory even when a child fails;
the failure surfaces through the combined `Result`, and the caller not saving it is what keeps the
cascade atomic (the framework's own wording at
`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:260-261` claims
only that a failing child aborts the cascade). Citations refreshed: `AuditSaveChangesInterceptor.cs`
(`:116-130`, `:73`, `:82`, `:108-109`, `:15-19`, `:123-126`), `AuditableAggregateRootEntity.cs`
(`:275-294`, `:293`, `:285-288`, `:253-257`, `:264`), and the fitness-rule paths, which moved under
`Rules/Domain/` and `Bases/Domain/` with their line anchors unchanged.

## Revision (2026-10-06)
No decision changed. Two facts recorded in the 2026-09-07 Revision were corrected against source:
- `PublicProductReviewDTO` carries **no reviewer name**, not only no `CustomerId` and no `OrderId`:
  its doc says so (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Shared/Reviews/PublicProductReviewDTO.cs:8`,
  `:16-18`, an anonymous visitor never sees a byline, so on the cached list the name only leaked).
  It declares the id, row version, product id, rating, title, body, status and the two timestamps
  (`:33-57`); the type is still declared at `:30`.
- In `ReviewsController.cs` the public query service is the constructor parameter at `:57`, the
  anonymous paged endpoint is `:88-99` (`[AllowAnonymous]` at `:89`, signature at `:93-99`, the
  public query service called at `:105`), and `sortColumn` is validated by
  `QueryFieldService.Validate<PublicProductReviewDTO>` at `:101` (`:107` only defaults it to
  `CreatedOn`).

Anchors were re-verified against current source. The interceptor anchors in Decision 1 moved
(`AuditSaveChangesInterceptor.cs:125-144`, `:87`, `:96`, `:121-123`, `:126-128`, `:91-92`; `:15-19`
unchanged), which supersedes the interceptor list recorded in the 2026-10-01 Revision; the
`AuditableBaseEntity.cs` and `AuditableAggregateRootEntity.cs` anchors are unchanged.

## Revision (2026-10-19)
No decision changed. The build-time guard in Decision 4 now runs in **both directions**, from the
framework rather than from one consumer (MMCA.Common v1.246.0):
- **Forward** (unchanged): `EntitiesWithPiiProperties_ShouldImplement_IAnonymizable`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs:34`).
- **Reverse**: `PropertiesOverwrittenByAnonymize_MustCarryPii` (`PiiConventionTestsBase.cs:43-44`,
  implemented by `ArchitectureRules.PropertiesOverwrittenByAnonymizeCarryPii` at
  `.../Rules/Governance/ArchitectureRules.Anonymization.cs:49`) builds each sample, runs
  `Anonymize()`, and fails on every string or reference property whose value moved without a `[Pii]`
  marker, because an unmarked overwritten field keeps its pre-erasure value in clear as an audit-trail
  `OldValue` (ADR-075). Value types and collections are out of scope (`:40-46`).
- **Coverage**: `EveryAnonymizableDomainEntity_IsCoveredBySample` (`PiiConventionTestsBase.cs:37-40`,
  `ArchitectureRules.Anonymization.cs:12`) fails when a concrete `IAnonymizable` type in a module
  Domain assembly has no sample, so a new erasable entity cannot escape the reverse rule. Samples come
  from the overridable `AnonymizableSamples` table, empty by default (`PiiConventionTestsBase.cs:31`),
  so a repo with no anonymizable module entity passes unchanged.

Both apps adopt it. Store moved its hand-written reverse rule into the base and keeps only its four
samples (`ProductReview`, `Customer`, `User`, `Order`) plus a non-vacuity guard
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs:33-48`,
`:55-61`). ADC supplies two samples: a `User` built as an external account with every device field
filled, and a `Speaker` with every profile field and the user link filled
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs:23-30`,
`:31-41`). The reverse rule found six fields ADC's `Anonymize()` overwrote without a marker; `DeviceFormFactor`,
`DevicePlatform`, `DeviceModel`, `DeviceManufacturer`, `DeviceType` and `LoginProvider` now carry
`[Pii]` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:85`, `:89`, `:93`,
`:97`, `:105`, `:109`), and a data-only migration redacts their existing audit-trail rows
(`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261019200206_RedactAuditTrailDeviceAndProviderValues.cs:26-29`).

ADC's `Speaker` is the second anonymizable entity. It implements `IAnonymizable`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs:28`) with one
`[Pii]` field, the organizer-held `Email` (`:40-41`). `Anonymize()` (`:330`) replaces it with
`deleted-{Id}@anonymized.invalid` (`:337`) and keeps the name, biography and the rest of the profile,
because those are the published event program rather than account data; a speaker with no email, or
already carrying the placeholder, is a no-op. The erasure reaches it across services: Identity's
`UserDeleted` integration event is consumed in Conference by `UserDeletedSpeakerErasureHandler`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserDeletedSpeakerErasureHandler.cs:40`),
which anonymizes every speaker linked to the erased account and then unlinks it (`:66`, `:74`) in
one save, since the link is the only way to find the speaker. A data-only migration redacts the
speaker email values already in the Conference audit trail
(`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261019232613_RedactAuditTrailSpeakerEmailValues.cs:24-27`).
Two paths cannot bring the address back. The Sessionize sync never writes an email: a new speaker is
created with none and an update passes the stored value through
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/SpeakerSyncStrategy.cs:126`,
`:163`). And the BR-207 auto-link matches only a provider-verified email
(`.../Users/IntegrationEventHandlers/UserRegisteredHandler.cs:99`), which an address on the reserved
`.invalid` domain can never be, so the placeholder cannot re-attach the profile to anyone.

The Trade-offs residual narrows accordingly: a field that `Anonymize()` overwrites can no longer go
unmarked. A personal-data field that the erasure never touches is still invisible to both directions,
so marking discipline remains the consumer's for those.

## Revision (2026-10-21)
Re-verified against current source. Decisions 1, 3 and 4 are unchanged; Decision 2 gains one
sentence and the Trade-offs one bullet, both recording the late-write guard on the consuming side
of the `UserDeleted` erasure in ADC and its limits.

1. **ADC Engagement keeps an `ErasedUser` record per erased account.** The aggregate holds the user
   id and the erasure time only, no name, email or other personal data
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/ErasedUsers/ErasedUser.cs:19`,
   `:22`, `:25`, rationale at `:8-16`), with a unique index on `UserId`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/ErasedUsers/ErasedUserConfiguration.cs:29-30`;
   table added by `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/Migrations/20261020142915_AddErasedUsers.cs:15`).
   One consumer of `UserDeleted` writes it, `UserDeletedSessionQuestionsHandler`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs:33`),
   in the same save as the question-text erasure and upvote deletion (`:72`, `:79`), stamped with
   the event's `DeletedOn` (`:106`). `RecordErasureAsync` (`:94`) checks for an existing record
   first (`:101`) and adds one only when absent (`:112`), so a redelivery writes nothing and a
   concurrent duplicate fails the unique index and is retried into that state.
2. **The write handlers check it.** `ErasedUserGuard.EnsureNotErasedAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/ErasedUsers/ErasedUserGuard.cs:26`)
   asks whether a record exists for the caller (`:33`) and fails with `Error.Forbidden` (`:38`)
   under the code `Engagement.AccountErased` (`:18`). Three handlers call it before writing:
   submitting a question (`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:66-68`),
   toggling an upvote (`.../SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs:33-35`)
   and casting a poll vote (`.../LivePolls/UseCases/CastVote/CastVoteHandler.cs:36-38`). Without
   it, a question, vote or upvote that the erased account's still-valid access token sends after
   the erasure ran would carry the erased user id (and, for a question, free text) that no erasure
   revisits.
3. **Coverage elsewhere.** No other ADC handler reads `ErasedUser`. The leaderboard opt-in relies
   on its own terminal marker instead: an erased, soft-deleted opt-in row refuses reactivation with
   `Points.AccountErased`
   (`.../Points/UseCases/SetLeaderboardParticipation/SetLeaderboardParticipationHandler.cs:92-97`).
   Four Engagement write paths keyed to the caller's id run no check at all. Two of them recreate
   rows the erasure removes: `UserDeletedBookmarksHandler` soft-deletes the account's bookmarks
   (`.../UserSessionBookmarks/IntegrationEventHandlers/UserDeletedBookmarksHandler.cs:46`), yet
   `CreateBookmarkHandler` creates or reactivates one for `command.UserId`
   (`.../UserSessionBookmarks/UseCases/Create/CreateBookmarkHandler.cs:56`); and
   `UserDeletedBadgeHandler` soft-deletes the attendee badge
   (`.../CheckIns/IntegrationEventHandlers/UserDeletedBadgeHandler.cs:46`), yet
   `GetOrCreateMyBadgeHandler` mints one for the caller
   (`.../CheckIns/UseCases/GetOrCreateMyBadge/GetOrCreateMyBadgeHandler.cs:29`, `:41`). The room
   check-in and sponsor-visit handlers also write under the caller's id
   (`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs:58`,
   `.../CheckIns/UseCases/RecordSponsorVisit/RecordSponsorVisitHandler.cs:50`). These paths are
   reachable only behind the first line of defence failing: the erasure writes the shared
   deleted-user marker, best effort, for the 15-minute access-token lifetime
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs:166`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs:32`), and
   `SoftDeletedUserMiddleware` answers 401 on every host, Engagement included, while it reads
   that marker
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs:105-111`),
   failing open when the shared cache read throws (`:95-103`). So a still-valid token can bring
   back an erased bookmark or badge row for the erased id only when the marker write failed or the
   cache read failed open before that token lapsed; the `ErasedUser` guard exists to close that
   same residual for questions, votes and upvotes.
   Store has no equivalent record or guard (no match in `MMCA.Store/Source`).

## Revision (2026-10-26)
Re-verified against current source. Decisions 1, 3 and 4 are unchanged. The late-write guard
recorded in the 2026-10-21 Revision now covers seven Engagement write handlers keyed to the
caller's id, though not the leaderboard opt-in, so Decision 2's closing sentence and the matching
Trade-offs bullet were updated; the 2026-10-21 Revision itself stays as written.

1. **Seven handlers call `ErasedUserGuard`.** Besides question, upvote and vote
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:66-68`,
   `.../SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs:33-35`,
   `.../LivePolls/UseCases/CastVote/CastVoteHandler.cs:36-38`), the guard now runs before creating
   or reactivating a bookmark (`.../UserSessionBookmarks/UseCases/Create/CreateBookmarkHandler.cs:32-34`),
   minting the attendee badge (`.../CheckIns/UseCases/GetOrCreateMyBadge/GetOrCreateMyBadgeHandler.cs:40-42`),
   recording a room check-in (`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs:66-68`)
   and recording a sponsor visit (`.../CheckIns/UseCases/RecordSponsorVisit/RecordSponsorVisitHandler.cs:58-60`).
   The guard's own doc names the same set (`.../ErasedUsers/ErasedUserGuard.cs:7-14`), as do the
   erasure handler that writes the record
   (`.../SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs:17-19`,
   `:85-87`) and the aggregate (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/ErasedUsers/ErasedUser.cs:8-17`).
   An erased bookmark or badge therefore cannot come back under the erased id even when the shared
   deleted-user marker is unreadable, which closes the residual item 3 of the 2026-10-21 Revision
   described for those four paths.
2. **The leaderboard opt-in does not call it.** `SetLeaderboardParticipationHandler` writes under
   the caller's id
   (`.../Points/UseCases/SetLeaderboardParticipation/SetLeaderboardParticipationHandler.cs:46-50`)
   and still relies on its own terminal marker, refusing only a soft-deleted row whose name the
   erasure replaced (`:91-97`). The erasure only erases rows that already exist
   (`.../Points/IntegrationEventHandlers/UserDeletedPointsHandler.cs:66-84`) and creates none, so
   for an account that never opted in a still-valid token can create a fresh opt-in under the
   erased id (`SetLeaderboardParticipationHandler.cs:105-109`, saved at `:114`) carrying the
   display name resolved from the token's claims (`:67`). That residual stays open, behind the same
   first line of defence as before.
3. **Staff-driven check-ins do not call it.** `ManualCheckInHandler` and `CheckInAttendeeHandler`
   write a check-in under an attendee's id taken from the command or the scanned badge
   (`.../CheckIns/UseCases/ManualCheckIn/ManualCheckInHandler.cs:44`,
   `.../CheckIns/UseCases/CheckInAttendee/CheckInAttendeeHandler.cs:64`), not under the caller's id,
   and nothing on that path reads `ErasedUser`, so an organizer naming an erased attendee's id in a
   manual check-in records it under that id. Both are organizer-only operations; the residual is
   recorded here rather than closed.
4. Anchors re-verified against current source: `AuditableAggregateRootEntity.cs` moved
   (`DeleteChildren` at `:273-292`, `Result.Combine` at `:291`, the already-deleted skip at
   `:283-286`, its reasoning at `:252-255`, the compose example at `:262`), which supersedes the
   `AuditableAggregateRootEntity.cs` anchors in the 2026-10-01 and 2026-10-06 Revisions (the
   framework wording cited there at `:260-261` is now `:258-259`); `Result.cs:124` unchanged. Later
   anchors in the dated Revisions moved as follows and are recorded here rather than edited there:
   `UserDeletedSessionQuestionsHandler.cs` class `:34`, `RecordErasureAsync` call `:73`, save `:80`,
   declaration `:96`, existence check `:103`, `DeletedOn` stamp `:108`, add `:114`; `ErasedUser.cs`
   class `:20`, `UserId` `:23`, `ErasedOn` `:26`; ADC `User.cs` `[Pii]` markers `:86`, `:90`, `:94`,
   `:98`, `:106`, `:110`; `SpeakerSyncStrategy.cs` pass-through of the stored email `:162` (`:126`
   unchanged); `UserDeletedSpeakerErasureHandler.cs` class `:50`, `Anonymize()` `:79`,
   `UnlinkUser()` `:87`, single save `:99`. `ErasedUserGuard.cs:18`, `:26`, `:33`, `:38`,
   `ErasedUserConfiguration.cs:29-30` and `20261020142915_AddErasedUsers.cs:15` are unchanged.

## Revision (2026-10-28)
Re-verified against current source. Decisions 1, 3 and 4 are unchanged. The leaderboard residual
recorded in item 2 of the 2026-10-26 Revision is closed (ADC #296), so Decision 2's closing sentence
and the matching Trade-offs bullet were updated; the 2026-10-26 Revision itself stays as written.

1. **The leaderboard opt-in calls `ErasedUserGuard`.** `SetLeaderboardParticipationHandler` runs
   the guard at the top of the join path
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/UseCases/SetLeaderboardParticipation/SetLeaderboardParticipationHandler.cs:71-74`,
   reasoning at `:68-70`), before it resolves the display name from the token (`:76`) and before it
   reactivates or creates a row, so an erased account that never opted in can no longer publish a
   fresh public row under the erased id. Leaving the board stays unguarded on purpose, since it is
   the erasure's own direction (`:69-70`). The terminal marker on an erased row (`:100-106`) still
   refuses reactivation as a second check.
2. **Points awards to an erased account are a no-op.** The shared `PointsAwarder` calls the guard
   before writing a ledger entry
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/Services/PointsAwarder.cs:57`)
   and returns success without writing when it refuses (`:54-61`), so every points adapter that
   comes through it, the Conference feedback event included, is covered by one check and an
   integration-event handler is not retried by the broker. The guard therefore has nine call
   sites: eight write handlers and this service.
3. Staff-driven check-ins are unchanged: `ManualCheckInHandler` and `CheckInAttendeeHandler` still
   do not call the guard (no `EnsureNotErasedAsync` match in either file), so item 3 of the
   2026-10-26 Revision still describes current code.
4. Anchors re-verified against current source: the seven handler call sites recorded in the
   2026-10-26 Revision are unchanged (`CreateBookmarkHandler.cs:32`, `ToggleUpvoteHandler.cs:33`,
   `SubmitQuestionHandler.cs:66`, `CastVoteHandler.cs:36`, `RecordSponsorVisitHandler.cs:58`,
   `GetOrCreateMyBadgeHandler.cs:40`, `RecordRoomCheckInHandler.cs:66`). In
   `SetLeaderboardParticipationHandler.cs` the anchors of the dated Revisions moved and are recorded
   here rather than edited there: caller id `:47-51`, display name `:76`, terminal marker `:100-106`
   (the 2026-10-21 Revision's `:92-97` and the 2026-10-26 Revision's `:91-97`), create `:114-118`,
   save `:123`. The shared deleted-user marker write in
   `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`
   starts at `:167` (inside the `try` at `:165`, best-effort catch `:171-174`), not `:166` as the
   2026-10-21 Revision records; the behavior is unchanged.

## Revision (2026-11-23)
Re-verified against current source. Decisions 3 and 4 are unchanged. Decision 1's hard-delete
bullet now records the framework's built-in allowlist, and Decision 2's closing sentence and the
matching Trade-offs bullet record the wider guard coverage in ADC Engagement; the dated Revisions
stay as written.

1. **The guard has twelve per-account call sites and one batch caller.**
   `ErasedUserGuard.EnsureNotErasedAsync`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/ErasedUsers/ErasedUserGuard.cs:26`)
   runs in ten handlers and two services. Nine handlers are keyed to the caller's id: the eight of
   the 2026-10-28 Revision plus the ticket claim
   (`.../Tickets/UseCases/ClaimTicket/ClaimTicketHandler.cs:56`). The two services are the points
   awarder (`.../Points/Services/PointsAwarder.cs:57`) and the ticket linker, which returns zero
   linked tickets for an erased account rather than failing (`.../Tickets/Services/TicketLinker.cs:56-58`).
   The roster's existing-account linker reads the erased ids for a whole batch through
   `GetErasedUserIdsAsync` (`ErasedUserGuard.cs:54`, called at
   `.../Tickets/Services/ExistingAccountLinker.cs:75`) and counts an erased account as having no
   account (`:84`).
2. **Staff check-ins: the manual one is guarded, the badge scan is not.** `ManualCheckInHandler`
   now checks the attendee's id taken from the request before writing
   (`.../CheckIns/UseCases/ManualCheckIn/ManualCheckInHandler.cs:41-48`), so an organizer working
   from a stale roster cannot record a check-in under an erased id. `CheckInAttendeeHandler` does not
   call the guard; it writes under the scanned badge's `UserId`
   (`.../CheckIns/UseCases/CheckInAttendee/CheckInAttendeeHandler.cs:64`) after resolving the badge
   through the read repository (`:50-58`), whose reads keep the soft-delete filter unless a caller
   passes `ignoreQueryFilters`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:96-115`,
   parameter at `:100`, filter bypass at `:107-108`). The erasure soft-deletes the account's badge
   (`.../CheckIns/IntegrationEventHandlers/UserDeletedBadgeHandler.cs:46`) and minting a new one is
   guarded (`GetOrCreateMyBadgeHandler.cs:40`), so the scan of an erased attendee's badge fails as
   not found; the residual is limited to a badge whose erasure did not run. This supersedes item 3
   of the 2026-10-26 and 2026-10-28 Revisions.
3. **The hard-delete fitness base carries a framework allowlist.** `SoftDeleteEnforcementTestsBase`
   always allows six named erasers in MMCA.Common.Infrastructure (the generic `EFRepository`,
   `InternalCommandAdministration`, `BatchedDelete`, `EFPermissionGrantStore`, `EFViewAsGrantStore`,
   `EFPasskeyCredentialStore`:
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs:25-62`)
   and passes them together with the repo's `AllowedHardDeleteTypes` (`:75-79`). That repo list is
   still empty by default, which now means no hard delete outside the framework (`:71-73`), not none
   at all.
4. **ADC's anonymizable set grew and `User` lost its device fields.** The five device properties
   whose `[Pii]` markers the 2026-10-19 Revision records are no longer on ADC's `User`; the columns
   were dropped by
   `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261117131307_DropUserDeviceMetadataColumns.cs`.
   `User` carries `[Pii]` at
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:55`, `:59`, `:63`,
   `:93`, `:97`, `:111` and `:172`. ADC now has four `IAnonymizable` entities: `User`, `Speaker`
   (`.../Conference.Domain/Speakers/Speaker.cs:28`), `Ticket`
   (`.../Engagement.Domain/Tickets/Ticket.cs:30`) and `TicketImportRun`
   (`.../Engagement.Domain/Tickets/TicketImportRun.cs:26`), and its fitness test supplies a sample
   for each (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs:27`,
   `:34`, `:45`, `:57`). Store's four samples and its non-vacuity guard are unchanged
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs:33-48`,
   `:55-61`).
5. **The deleted-user marker lasts 20 minutes, not 15.** `SoftDeletedUserCache.MarkerDuration` is
   20 minutes
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs:41`), the value
   `MarkDeletedAsync` writes with (`:91`); `MarkerDurationFor` (`:51`) sizes a marker to an access
   token lifetime plus a 5-minute clock skew (`:22`), never shorter than `MarkerDuration` (`:54`).
   The 2026-10-21 Revision's "15-minute access-token lifetime" for the marker is superseded. The
   middleware also fails open on a host with no validator (Engagement among them) after a cache
   miss
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/SoftDeletedUserMiddleware.cs:117-125`),
   which is consistent with the Trade-offs bullet.
6. Anchors re-verified against current source: `AuditableBaseEntity.cs` `Undelete` `:91` and the
   domain-side note `:62-65`; `AuditableAggregateRootEntity.cs` `DeleteChildren` `:274-293`,
   `Result.Combine` `:292`, already-deleted skip `:284-287`, reasoning `:252-256`, compose example
   `:262-263`, the framework's "a failing child aborts the whole cascade" wording `:259-260` (the
   2026-10-26 Revision records `:258-259`); `Result.cs:124` unchanged;
   `SoftDeleteEnforcementTestsBase.cs` class `:17`, repo allowlist doc `:66-72`, fact `:75-79`;
   `RecordRoomCheckInHandler.cs:67` (the 2026-10-28 Revision records `:66`), the other six handler
   anchors of that Revision unchanged; `Speaker.cs` `Anonymize()` `:337`, placeholder `:344`;
   `PublicProductReviewDTO.cs` type `:35`; `ReviewsController.cs` public query service `:58`,
   `[AllowAnonymous]` `:88`, `Validate<PublicProductReviewDTO>` `:100`, `CreatedOn` default `:106`;
   `DeleteUserHandlerBase.cs` marker write `:214` with its best-effort catch at `:216`;
   `SoftDeletedUserMiddleware.cs` cache-read fail-open `:98-106`, marker 401 `:108-115`.

## Revision (2026-12-06)
Re-verified against current source. Decision 1's stamp bullet is unchanged and its cascade bullet's
`Result.Combine` anchor was corrected in place (item 7); its hard-delete bullet, Decision 2's closing sentence, Decisions 3 and 4, and three Trade-offs bullets
record what moved. The dated Revisions stay as written.

1. **The badge-scan check-in is guarded; the guard has fifteen per-account call sites and one
   batch caller.** `CheckInAttendeeHandler` now calls `ErasedUserGuard.EnsureNotErasedAsync` on the
   scanned badge's `UserId`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/CheckIns/UseCases/CheckInAttendee/CheckInAttendeeHandler.cs:65`)
   and answers a refusal with the same `BadgeNotFound` as an unknown credential (`:66-69`, reasoning
   at `:61-64`), which supersedes item 2 of the 2026-11-23 Revision. Twelve handlers call the guard
   directly: the nine keyed to the caller's id, the staff manual check-in
   (`.../CheckIns/UseCases/ManualCheckIn/ManualCheckInHandler.cs:44`), the badge scan, and the
   ticket reassign, which checks the new holder's id and maps a refusal to `AccountNotFound`
   (`.../Tickets/UseCases/ReassignTicket/ReassignTicketHandler.cs:114-117`). Three shared call
   sites complete the set: the badge-regeneration helper
   (`.../CheckIns/UseCases/RegenerateBadge/BadgeRegeneration.cs:28`, called by
   `RegenerateAttendeeBadgeHandler.cs:31` and `RegenerateMyBadgeHandler.cs:31`), the points awarder
   (`.../Points/Services/PointsAwarder.cs:65`, success no-op `:65-69`) and the ticket linker
   (`.../Tickets/Services/TicketLinker.cs:56`). The batch read stays `GetErasedUserIdsAsync`
   (`.../ErasedUsers/ErasedUserGuard.cs:54`, called at `.../Tickets/Services/ExistingAccountLinker.cs:75`).
   This supersedes the counts in item 1 of the 2026-11-23 Revision.
2. **The hard-delete base allows seven framework erasers and runs a second fact.**
   `FrameworkHardDeleteTypes`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Domain/SoftDeleteEnforcementTestsBase.cs:25-69`)
   adds `MMCA.Common.Infrastructure.Persistence.Inbox.EfInboxRecorder` (`:68`), the inbox revoke of
   ADR-021, to the six of the 2026-11-23 Revision item 3. `IgnoreQueryFilters_ShouldNameTheFilter_NotDropEveryFilter`
   (`:99-101`) fails a parameterless `IgnoreQueryFilters()` outside the repo's
   `AllowedParameterlessIgnoreQueryFiltersTypes` (`:87`, empty by default), so a read that drops a
   filter must name the one it drops (`IgnoreQueryFilters(["SoftDelete"])` keeps the tenant filter;
   the rule does not check which filter is named); `EFReadRepository`
   drops only that filter
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFReadRepository.cs:108-109`).
3. **Outbox cleanup runs three sweeps on separate windows.** `OutboxCleanupService` purges processed
   outbox rows on `Outbox:RetentionDays`, dead-lettered rows on `Outbox:DeadLetterRetentionDays`
   (falling back to `RetentionDays` when `0`), and, where the inbox is enabled, inbox rows on
   `Inbox:RetentionDays`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs:17-34`,
   `:62-74`). The defaults are 7 days processed
   (`.../Outbox/Administration/OutboxSettings.cs:77`) and 30 days inbox
   (`.../Persistence/Inbox/InboxSettings.cs:33`), and `RetentionDays = 0` switches off only the
   processed sweep (`OutboxSettings.cs:69-74`), so Decision 3's "set `0` to disable" was rewritten.
4. **The `[Pii]` guard gains a marking fact, adopted by both apps.** `PersonalDataMembers_ShouldCarry_PiiAttribute`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/PiiConventionTestsBase.cs:103-105`)
   requires `[Pii]` on every string property of a module Domain type whose name contains `Email`,
   `Phone` or `Address` or ends in a person-name suffix (`:31-37`), unless
   `UnmarkedPersonalDataAllowList` names it with a reason (`:75`); a non-vacuity fact holds the scan
   to `MinimumPersonalDataMembers` (`:82`, `:97-101`). Value objects and unconventional names stay
   outside it (`:22-23`), which is the narrower residual the first Trade-offs bullet now states. ADC
   overrides the allowlist and a floor of 16
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs:90`,
   `:105`); Store a floor of 11 and its allowlist
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Privacy/PiiConventionTests.cs:33`,
   `:41`).
5. **ADC has five `IAnonymizable` entities.** The fifth is `LeaderboardOptIn`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/LeaderboardOptIn.cs:23`,
   its `[Pii]` name at `:39`). `User` qualifies through `IErasableUser`, which extends
   `IAnonymizable` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IErasableUser.cs:22`). ADC's
   fitness test supplies a sample for each: `User` `:32`, `Speaker` `:40`, `Ticket` `:51`,
   `TicketImportRun` `:63`, `LeaderboardOptIn` `:76` (ADC `PiiConventionTests.cs`). ADC's `User`
   carries eight `[Pii]` markers
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:57`, `:61`, `:65`,
   `:88`, `:100`, `:104`, `:118`, `:181`). This supersedes item 4 of the 2026-11-23 Revision.
6. **The deleted-user marker is sized by the writer, with 20 minutes as the floor.** Erasure writes
   through `ISoftDeletedUserMarkerWriter`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs:207`,
   inside the `try` at `:205`, best-effort catch `:209-212`, after the save at `:199`).
   `SoftDeletedUserMarkerWriter` writes with `SoftDeletedUserCache.MarkerDurationFor` of the host's
   access-token lifetime
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUsers/SoftDeletedUserMarkerWriter.cs:16-21`)
   through `MarkDeletedForAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs:100`, which throws
   `InvalidOperationException` when the marker does not land, `:118`). `MarkerDuration` (20 minutes,
   `:44`) is therefore a floor: `MarkerDurationFor` (`:54`) returns the token lifetime plus the
   5-minute `DefaultClockSkew` (`:25`) when that is longer (`:56-57`). This supersedes item 5 of the
   2026-11-23 Revision, whose `MarkDeletedAsync` on the cache no longer exists.
7. Anchors re-verified against current source: `Result.cs:134` (the 2026-10-01, 2026-10-26 and
   2026-11-23 Revisions record `:124`); `SoftDeleteEnforcementTestsBase.cs` class `:17`, repo
   allowlist doc `:73-79` and property `:80`, fact `:89-93`; `ErasedUserGuard.cs:26`, `:54` and
   `ExistingAccountLinker.cs:75` unchanged; handler call sites
   `CreateBookmarkHandler.cs:32`, `CastVoteHandler.cs:36`, `GetOrCreateMyBadgeHandler.cs:40`,
   `SetLeaderboardParticipationHandler.cs:71` and `ManualCheckInHandler.cs:44` unchanged,
   `ToggleUpvoteHandler.cs:39`, `SubmitQuestionHandler.cs:67`, `RecordSponsorVisitHandler.cs:60`,
   `RecordRoomCheckInHandler.cs:71` and `ClaimTicketHandler.cs:58` moved (the first three
   have moved since item 6 of the 2026-11-23 Revision recorded them unchanged; `ClaimTicketHandler.cs`
   is recorded at `:56` in item 1 of that Revision); `PiiConventionTestsBase.cs`
   forward `:84-85`, coverage `:87-91`, reverse `:93-95`, `AnonymizableSamples` `:47`; `Speaker.cs`
   `IAnonymizable` `:30`, `[Pii]` `Email` `:42`, `Anonymize()` `:356`, placeholder `:363`;
   `UserDeletedSpeakerErasureHandler.cs` class `:51`, `Anonymize()` `:77`, `UnlinkUser()` `:86`,
   single save `:97`; `SpeakerSyncStrategy.cs` create with a null email `:135` (links `Update` also
   null, `:146-149`) and the stored-email pass-through `:190`; `UserRegisteredHandler.cs`
   verified-email check `:103`; `EFReadRepository.cs` `FirstOrDefaultAsync` `:96-116`, parameter
   `:101`, filter bypass `:108-109`; `SoftDeletedUserMiddleware.cs` cache-read fail-open `:99-107`,
   marker 401 `:109-116`, no-validator fail-open `:118-126`; `ErasedUser.cs` class `:21`, `UserId`
   `:24`, `ErasedOn` `:27`, `ErasedUserConfiguration.cs` unique index `:32-33`; Store
   `PiiConventionTests.cs` samples `ProductReview` `:64`, `Customer` `:67`, `User` `:70`, `Order`
   `:73` in the table at `:61-76` and the non-vacuity fact at `:83`; `PublicProductReviewDTO.cs`
   type `:35`, properties `:50-74`; `ReviewsController.cs` public query service `:57`,
   `[AllowAnonymous]` `:87`, `Validate<PublicProductReviewDTO>` `:99`, `CreatedOn` default `:105`.

## Amendment (2026-12-07, MMCA.Common 1.339.0): `[Pii]` is a data classification, and logs redact it
**Decision.** The `[Pii]` marker also protects logs. `PiiAttribute` derives from
`DataClassificationAttribute` and carries one classification, `PiiAttribute.PiiClassification`
(taxonomy `MMCA`, value `Pii`)
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/PiiAttribute.cs:37`, taxonomy `:40`,
classification `:57`), so `MMCA.Common.Domain` takes one package,
`Microsoft.Extensions.Compliance.Abstractions`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/MMCA.Common.Domain.csproj:22-26`). `AddServiceDefaults()`
turns redaction on for every host that calls it
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:52`): `EnableRedaction()` on the logging
pipeline and `ErasingRedactor` as the fallback for every classification
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Logging/LogRedactionExtensions.cs:39-43`). A `[Pii]`
member of an object logged through a `[LoggerMessage]` method with `[LogProperties]` therefore reaches
every provider (console, Serilog, OpenTelemetry) with its value erased. The constructor, the property
target and every existing `[Pii]` fitness rule are unchanged, so no entity changes.

**Why the attribute carries the classification.** The extended logging source generator recognizes a
classified member only through an attribute derived from `DataClassificationAttribute`, read at compile
time (the reasoning is recorded beside the package reference, `MMCA.Common.Domain.csproj:22-25`). A mapping
from `[Pii]` to a classification registered in the service defaults would run after the generator had
already emitted the member as an ordinary tag, so it would have nothing to redact. The one package the
Domain layer takes is a marker type with no behavior, which keeps Domain free of the logging stack.

**Erasing, never hashing, by default.** A hashing redactor would keep values correlatable across log
lines but needs a managed key. A host that wants correlation maps `PiiAttribute.PiiClassification` to a
redactor of its own with an `AddRedaction(...)` call, which composes with the defaults
(`LogRedactionExtensions.cs:16-21`, `PiiAttribute.cs:51-57`).

**Limits.** Coverage is source-generated logging only
(`PiiAttribute.cs:28-35`, `LogRedactionExtensions.cs:23-29`):
- the project declaring the `[LoggerMessage]` method must reference
  `Microsoft.Extensions.Telemetry.Abstractions` directly, because its generator does not flow
  transitively;
- a marked value passed to an ad-hoc `logger.Log*` call, destructured by a logging library,
  interpolated into a message string or serialized by hand carries no classification and is written as
  it is;
- a host that never calls `AddServiceDefaults()` gets no redaction.

The audit trail's redaction at capture (ADR-075) and the erasure guard of Decision 4 are unchanged.
Decision 4's sentence that credited `PiiRedactor` with masking members on the way to a log or
telemetry attribute is corrected in place: `PiiRedactor` keeps `HasPii` and `RedactedToken` only, and
the log path is this classification.

**Evidence.** `MMCA.Common/Tests/Hosting/MMCA.Common.Aspire.Tests/Logging/LogRedactionTests.cs:19`
logs a `[Pii]` property through the generator with the service defaults and finds its tag erased while
an unmarked property stays readable; the control at `:31` runs the same pipeline with redaction off
and finds the value in clear. Recorded in `MMCA.Common/CHANGELOG.md` and `MMCA.Common/UPGRADING.md`
under 1.339.0 (Breaking: privacy).

## Revision (2026-12-20): restoring a removed root is an opt-in generic use case, and trail retention can be switched off
The Decision is unchanged: soft-delete is lifecycle (hide, retain, undelete) and erasure is separate.
What moved is that the "undelete" half now has a generic write path, and that one retention window of
Decision 3's family can be turned off.

1. **Restore stays the aggregate's decision.** `AuditableBaseEntity.Undelete()` is protected
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:91`), and an aggregate
   that wants to be restorable publishes it through `IReactivatable.Reactivate()`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IReactivatable.cs:19`, `:25`). The generic
   handler is constrained to that interface (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Restore/RestoreEntityHandler.cs:58`), so an aggregate that
   never published `Reactivate()` cannot be closed over it at all, and it is registered only by an
   explicit `AddEntityRestore` call
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Crud.cs:151`), never by
   `AddEntityCrud`. Soft-deletable does not imply restorable.
2. **The handler.** `RestoreEntityHandler` loads the row in one tracked query with only the soft-delete
   filter lifted (`:118`, `:140`), so the tenant filter stays in force, runs the overridable
   `OnRestoringAsync` (`:155`), calls the aggregate's `Reactivate()` (`:97`) and saves. A missing or
   out-of-scope id answers not found; an active row is refused by the aggregate itself. The
   `OnRestoringAsync` hook exists for one known case: unique indexes cover active rows only, so
   another row may have taken a removed row's natural key, and only the aggregate's own module can
   say which properties form that key.
3. **The removed rows can be read.** `GetRemovedEntitiesHandler` returns one page of removed rows,
   newest removal first then by id, each as `RemovedEntityDTO` (the mapped row plus `DeletedOn` and
   `DeletedBy`), page size capped at 500 (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Restore/GetRemovedEntitiesHandler.cs:42`, `:56`, `:116-119`). The
   stamps Decision 1 added are what make that list useful: who removed it, and when.
4. **The controller base is fail-closed.** `RemovedEntityControllerBase` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Restore/RemovedEntityControllerBase.cs:74`) mounts
   `GET {prefix}` and `POST {prefix}/{id}/restore` (`:132`, `:163`), the latter honoring
   `Idempotency-Key` (`:164`). It is a separate controller, so a row scope declared on the aggregate's
   own controller by overriding a read hook is invisible to it; the handlers apply the scope of a
   registered `IEntityScopeProvider` only. With none registered both actions answer 403
   `Restore.RowScopeRequired` and call no handler (`:88`, `:195`), unless the derived controller
   overrides `AllowUnscopedRestore` (`:109`), the same shape as the CSV export's `AllowUnscopedExport`.
   The base carries `[Authorize]` only (`:73`); the permission is the derived controller's attribute.
5. **Two limits a host must know.** A caller that sends the command or the query directly, without the
   controller, has no fail-closed gate. And because the soft-delete filter is lifted for the whole
   query, a scope predicate that reads other soft-deletable rows (a membership, a parent reached
   through a navigation) sees their removed rows too and must test `IsDeleted` on them itself.
6. **Restore is not un-erasure.** A restored row comes back as it was stored. A row the erasure path
   anonymized comes back anonymized; nothing here recovers personal data, and nothing should.
7. **Trail retention can be switched off.** `AuditTrail:RetentionDays` accepts `0`, which turns the
   audit-trail purge off ([ADR-075](075-audit-trail.md), Revision 2026-12-20). That is a decision
   inside this ADR's subject: the trail redacts `[Pii]` values at capture, but a property the erasure
   path overwrites and `[Pii]` does not cover keeps its earlier value in the trail until the row ages
   out, and with the purge off it never does. A host that sets `0` owns the removal of a data
   subject's trail rows on erasure.

**Evidence.** `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/UseCases/Crud/Restore/` pins the
single tracked load, the lifted filter, the scope, the refusals that save nothing and the shape of the
removed-rows specification; `MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Restore/RemovedEntityControllerBaseTests.cs`
pins the 403 with no handler call, the opt-in and the provider case. Not proven by a test: the
removed-rows read through a real database provider.
