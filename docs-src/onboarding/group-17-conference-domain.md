# 17. ADC Conference - Domain Model & Module Contracts

**What this chapter covers.** This is the heart of the Atlanta Developers Conference application, the
**Conference bounded context**, the largest and richest domain in MMCA.ADC. It models everything an
organizer curates and an attendee browses: the **Event** (the conference itself, with its rooms,
speaker roster, and venue details), the **Session** (a talk on the schedule), the **Speaker**, the
**Sponsor** (the sold sponsorship and expo-booth record), the **Partner** (the community organization
or venue host that supports the event without buying a package), the **Activity** (the party, coffee
connect, or closing ceremony that is deliberately not a session), the **Category**/**CategoryItem**
taxonomy (tracks, levels, session formats), the **Question**/answer machinery that captures structured
metadata about events, sessions, and speakers, and the **SessionAsset** (the deck, handout, or
external link published against a talk). Ten aggregate roots (one of them an AI scorecard),
nine child entities, the static **invariant** classes that guard their business rules, the eighteen
**domain events** the aggregates raise, a pure **domain service** that coordinates the
cross-aggregate cascade delete, and, in the module's `MMCA.ADC.Conference.Shared` project, the **DTO
contracts**, the cross-module **service interfaces** the Engagement and Identity modules call, the **integration
events** that keep the User-to-Speaker link and the engagement points ledger consistent across
services, and the **decision-support** read models that power the organizer's session-selection
dashboard. The detailed per-type sections follow; this overview shows how the pieces fit and how a
single change flows through them.

This chapter is almost entirely an *instantiation* of the framework taught in groups 1 through 14,
applied to a real, non-trivial domain. If a pattern here looks unfamiliar, it was introduced upstream
and is only cross-referenced now: the [`Result`](group-01-result-error-handling.md#result) pattern
(G01), the
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
entity hierarchy, the [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute)
marker, the [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity) change-history opt-in,
the [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable) restore marker, and
[`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (G02), the
[`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) /
[`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
event bases and the outbox spine (G04), the
[`INavigationPopulator<in TEntity>`](group-11-navigation-populators.md#inavigationpopulatorin-tentity)
cross-container eager-loading extension point (G11), and the
[`IModule`](group-14-module-system-composition.md#imodule) composition system (G14). The lens this
chapter most strongly embodies is `[Rubric §4, Domain-Driven Design]` (does the model mirror the
business: aggregates, value objects, invariants, ubiquitous language?): this is the codebase's most
complete DDD specimen, and it is worth reading slowly, because the same shapes repeat across every
aggregate.

## Two packages, one bounded context

The Conference context spans two of the module's projects, and the split is deliberate Clean
Architecture (`[Rubric §3, Clean Architecture]`). **`MMCA.ADC.Conference.Domain`** holds the
behavior-rich aggregates, their invariants, their domain events, and the domain service: the ring
that knows nothing about EF Core, ASP.NET, or serialization.
**`MMCA.ADC.Conference.Shared`** holds the *contracts* that cross boundaries: the DTOs returned by
the API, the cross-module validation interfaces the Engagement module consumes, the second also read by Notification's live-channel join gate ([`ISessionBookmarkValidationService`](#isessionbookmarkvalidationservice) and
[`IEventLiveValidationService`](#ieventlivevalidationservice)), the data-subject export interface the
Identity module consumes ([`IUserConferenceExportService`](#iuserconferenceexportservice)), the
[`SpeakerLinkedToUser`](#speakerlinkedtouser)/[`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser)
and [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted)/[`EventFeedbackSubmitted`](#eventfeedbacksubmitted)
integration events other modules subscribe to, and the feature-flag, permission, and status constants.

Read the reference direction carefully, because it is the opposite of what the names suggest: **Shared
is the module's bottom layer and Domain references it**, not the other way round
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/MMCA.ADC.Conference.Domain.csproj`).
The project file records why: the [`Event`](#event) aggregate exposes the
[`QuestionModerationDefault`](#questionmoderationdefault) enum, and that enum lives in `Shared` so the
DTOs, the Blazor UI, and the Engagement module can use it without referencing `Domain` at all. It is
the same direction `MMCA.Common.Domain` takes toward `MMCA.Common.Shared` (see
[primer §1](00-primer.md#1-the-big-picture)). `Shared` depends on the two innermost framework
packages, `MMCA.Common.Shared` and `MMCA.Common.Domain`, plus one build-time reference to
`MMCA.ADC.Identity.Shared` for the `RoleNames` vocabulary the read audiences and the grant map name
(`.../MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.Shared.csproj`). The project file records why
that reference is not a coupling: every member of `RoleNames` is a `const`, so the compiled contract
assembly carries no reference to Identity and the shared-layer fitness test stays green. That small footprint is what lets other projects reference
it: the module's own UI (`.../MMCA.ADC.Conference.UI/MMCA.ADC.Conference.UI.csproj`), Engagement's
application and UI layers
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/MMCA.ADC.Engagement.Application.csproj`, `.../MMCA.ADC.Engagement.UI/MMCA.ADC.Engagement.UI.csproj`), Identity's application layer and
service host
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/MMCA.ADC.Identity.Application.csproj`, `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/MMCA.ADC.Identity.Service.csproj`), and the
`MMCA.ADC.Conference.Contracts` gRPC project that carries the cross-module interfaces between services
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/MMCA.ADC.Conference.Contracts.csproj`).

The [`AssemblyReference`](#assemblyreference-classreference)/[`ClassReference`](#assemblyreference-classreference) pair in `Domain`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/AssemblyReference.cs`) is the per-project anchor that the Domain, Application, Infrastructure, and API projects of the Conference, Engagement, and Identity modules each ship: a static holder for the compiled
`Assembly` and its simple name that reflection-based registration can
name without hard-coding a string. Note for accuracy that the architecture-fitness map does not use
it: it pins the Conference domain assembly through a real type instead,
`typeof(Conference.Domain.Events.Event).Assembly`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/AdcArchitectureMap.cs`).

## Ten aggregates and their ownership boundaries

An **aggregate** is a root entity plus the children it exclusively owns; invariants are enforced
*inside* the boundary, and one aggregate refers to another through its ID; a few read-only navigations across
the boundary, such as `Session.Event` and `Session.Room`, exist for queries. Every root
here derives from
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype),
so it inherits soft-delete, audit stamping, and the buffered `DomainEvents` collection:

- [`Event`](#event)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`) owns
  [`Room`](#room) (the physical rooms), [`EventSpeaker`](#eventspeaker) (the speaker roster, a join to
  `Speaker` *by ID*), and [`EventQuestionAnswer`](#eventquestionanswer) (event-level structured
  answers). Its `Id` is database-generated (marked `[IdValueGenerated]`), and it also
  carries the per-event live-layer moderation default, the published flag, the organizer contact email, sponsorship packet URL, and ticketing URL that drive the public pages (without a URL the pages hide that call to action; without an email the public event page falls back to the host-configured support address), and the
  Sessionize refresh stamp written by `RecordSessionizeRefresh`.
- [`Session`](#session)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`) owns
  [`SessionSpeaker`](#sessionspeaker), [`SessionCategoryItem`](#sessioncategoryitem), and
  [`SessionQuestionAnswer`](#sessionquestionanswer). Critically, a Session references its `Event` and
  `Room` by scalar FK (`EventId`, `RoomId`): they are *separate*
  aggregates, even though the model exposes `Event`/`Room` navigations (both `[Navigation]`-decorated, both private-setter) for the read side only, never to reach across the boundary and mutate. Session
  `Id`s are Sessionize-assigned, not database-generated, and `Duration` is a
  *persisted* whole-minute column rather than a property derived on every read: the
  public sessions grid sorts on it by property name, and the SQL Server provider cannot translate a
  subtraction of two `DateTime` values in an `ORDER BY`, so SQL Server keeps it true as a stored
  computed column while the domain assigns the same value wherever the two bounds are set
  (computed by the private `CalculateDuration` and assigned in the private `Apply` that creation, `Update`, and the Sessionize re-import all run). For times on
  the minute an unsaved session therefore answers the duration question exactly as a loaded one does. (The
  domain truncates the elapsed minutes while SQL Server's `DATEDIFF` counts minute boundaries, so times with
  seconds can differ by one.)
- [`Speaker`](#speaker)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`) owns
  [`SpeakerCategoryItem`](#speakercategoryitem) and [`SpeakerQuestionAnswer`](#speakerquestionanswer),
  holds an optional `Email` [value object](group-02-domain-building-blocks.md#email),
  and carries the cross-module `LinkedUserId` FK to an Identity `User`. Speaker `Id`s
  are Sessionize-assigned GUIDs, with a freshly generated GUID for organizer-created and seeded
  speakers (see the in-code note in `Speaker.Create`). It is also the one root here that implements
  [`IAnonymizable`](group-02-domain-building-blocks.md#ianonymizable), and the scope
  is deliberately narrow: only the Organizer-visible `Email`, marked
  [`[Pii]`](group-02-domain-building-blocks.md#piiattribute) so the audit trail stores it redacted, is personal data, while the name and biography are the published event programme
  and stay. `Anonymize` overwrites the email with a `deleted-{Id}@anonymized.invalid` placeholder, which
  is still a valid `Email`, unique per speaker, and on a reserved domain where no mailbox can exist, so
  the BR-207 email auto-link, which links only a verified address, cannot link the profile to anyone while the placeholder stands; a speaker with no email or
  already carrying the placeholder is a no-op success.
- [`Sponsor`](#sponsor)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/Sponsor.cs`) is a flat
  root belonging to exactly one event by scalar `EventId` (with a private-setter
  `[Navigation]` `Event` for public visibility filtering). It carries a
  [`SponsorTier`](#sponsortier) that drives public placement, branding links, and the optional expo
  booth (`IsExhibitor`/`BoothNumber`); its `Id` is database-generated because sponsors are sold, not imported from Sessionize. Moving a sponsor between
  events is deliberately not an update: `Update` omits the event entirely.
- [`Partner`](#partner)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/Partner.cs`) is the
  non-commercial counterpart to `Sponsor`: the community user group, meetup, or nonprofit, and the
  special partner such as the venue host, that supports an event without buying a sponsorship package. It is flat like `Sponsor`, belongs to exactly one event by scalar `EventId`
  with a private-setter `[Navigation]` `Event` for public visibility filtering, and takes a database-generated id. Its
  [`PartnerType`](#partnertype) (`Community = 0`/`Special = 1`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Partners/PartnerType.cs`) is
  both the grouping and the display order of the public partners band, and `Community` holds the zero
  value on purpose: it is the common case and, unlike a sponsorship tier, carries no commercial
  weight, so an omitted type landing on it is harmless. `Sort` orders
  partners within their type. Moving a partner between events is a create plus a
  delete rather than an update, exactly as for `Sponsor` and `Activity`,
  and the three lifecycle points each raise a [`PartnerChanged`](#partnerchanged).
- [`Activity`](#activity)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/Activity.cs`) is the
  social and networking programme: the pre-conference party, the morning coffee connect, the
  after-party, the closing ceremony. It is deliberately *not* a session, and the type's own doc comment
  says why: an activity has no room and no speakers, and it frequently happens at
  an external venue, so the venue travels on the activity itself (`VenueName`, `VenueAddress`, `VenueUrl`) instead of being inherited from the event. Its `Id` is
  database-generated because activities are planned, not imported; it belongs to one
  event by scalar `EventId` with a private-setter `[Navigation]` for visibility filtering; `StartTime`/`EndTime` are plain wall-clock `DateTime`s in the owning event's
  IANA zone, exactly like `Session.StartsAt`, with the zone kept on the event and never repeated per row; and `SortOrder` breaks ties between activities starting at the same minute. Like `Sponsor`, moving it between events is a create plus a delete rather than an
  update.
- [`Category`](#category)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`) owns
  [`CategoryItem`](#categoryitem): the taxonomy roots ("Level", "Track", "Session format") and their
  selectable options. Its `Id` is database-generated too; Sessionize imports supply
  explicit IDs via `IDENTITY_INSERT`.
- [`Question`](#question)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/Question.cs`) is a flat
  aggregate (no children); its answers live on the *other* aggregates as `*QuestionAnswer` join
  entities, keyed by `QuestionId`. Its three free-text enum-like fields (`QuestionEntity`, `QuestionType`, `QuestionSource`) are validated against allow-lists rather
  than modeled as C# enums, and a value outside them fails validation. An unfamiliar Sessionize type never
  gets that far: the import maps every type it does not know to `Text`
  (`MapSessionizeQuestionType` in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/QuestionSyncStrategy.cs`).
- [`SessionAsset`](#sessionasset)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAsset.cs`) is
  one piece of material published against a session: an uploaded deck, handout, or archive, or a link
  to material hosted elsewhere, the two shapes distinguished by the
  [`SessionAssetKind`](#sessionassetkind) enum (`File = 0`/`Link = 1`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetKind.cs`)
  and sharing one aggregate because the public session page renders them as one ordered list. It is deliberately **not** a child collection of `Session`, and the
  type's own doc comment gives the reason: a session is imported from
  Sessionize and overwritten on every refresh, while assets are authored here and must survive that
  refresh untouched. It carries no navigation properties at all, because the read path needs none: the
  public list is a flat projection keyed by session id. Its `Id` is a **server-minted GUID** rather than a database-generated integer, and the comment says why: the id is a path segment of the blob name, so a sequential value would let
  anyone who downloaded one asset walk the container. `EventId` is denormalized alongside `SessionId` so the
  blob-name scope and the event-level cascade delete never have to join through the session, and `UploadedBySpeakerId` is provenance rather than
  authorization: who may edit an asset is decided by the session's current speaker list, so a
  co-speaker can fix a colleague's typo.
- [`SessionAiScore`](#sessionaiscore)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionAiScore.cs`) is an
  AI-generated scorecard for a session: an overall score plus six per-criteria scores, all `decimal`, together with the model's reasoning and model identifier, the reasoning truncated to a 4000-character cap, and the dated version of the scoring prompt that produced it, so a
  number on the dashboard stays attributable to the exact reviewer brief behind it. Each score is range-guarded to 1.0 through 10.0 by a private helper that the factory runs through `Result.Combine`. The type has no mutator: it is stored one per session, and re-scoring
  deletes the stale row and writes its replacement inside one transaction
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/SessionScoringRunner.cs`),
  and it is the persistence side of the decision-support feature described below. That a *scorecard* is modeled as its own aggregate, referencing the Session by scalar
  `SessionId` rather than nesting under it, is a clean aggregate-boundary call:
  scores have an independent lifecycle (computed asynchronously, re-run on demand) and should not be
  loaded every time a Session is read. It is also the one root here that raises no domain events: no
  other part of the system reacts to a score being written.

The nine child entities all derive from `AuditableBaseEntity<TIdentifierType>` rather than from the
aggregate-root rung, because they have identity and audit but no independent lifecycle: they are
created and deleted only through their root. Five of them also implement
[`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable): `Room`, `EventSpeaker`,
`SessionSpeaker`, `SessionCategoryItem`, and `SpeakerCategoryItem`, exactly the five a Sessionize
re-import can bring back from a soft delete, which is what the `Restore*` methods below act on.

Three of the roots opt into the framework's change-history trail by also implementing
[`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity): `Event`,
`Session`, and `Speaker`. The in-code rationale is worth reading (each class doc comment gives its own): several people edit these records, the Sessionize sync overwrites sessions and speakers as well, and "which edit moved this, and was it a person or the importer" is
a question that only a history answers. Sponsors, partners, activities, categories, and questions do
not carry that cost.

## The aggregate shape, taught once

Open any of the roots except [`SessionAiScore`](#sessionaiscore) (a factory-only record of scores: no
mutators, no `Delete()` override, no events) and you will see the *same* skeleton; this repetition is the point, and it is
what makes the per-type sections that follow read quickly. The shape, using [`Event`](#event) as the
exemplar:

1. **Private-setter properties** (`Name { get; private set; }`): state can only change
   through the aggregate's own methods, never by an outside caller assigning a property. This is
   encapsulation as a compile-time guarantee (`[Rubric §4, Domain-Driven Design]`, `[Rubric §1,
   SOLID]`).
2. **Backing-field collections exposed as `IReadOnlyCollection<T>`** (`_rooms` becomes
   `Rooms => _rooms.AsReadOnly()`). Children are added, updated, and removed
   through `AddRoom`/`UpdateRoom`/`RemoveRoom`-style methods that enforce invariants (for example the
   duplicate-name rejection); the one edit a handler makes on a child directly is `EraseAnswerText`, the account-erasure
   wipe of a feedback answer. Most collections are decorated `[Navigation(IsCollection = true)]`, which [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider) (G11) reads to decide what a query that asks for children loads, but two deliberately are **not**: `Event.EventQuestionAnswers` and
   `Session.SessionQuestionAnswers` opt out because those collections grow with attendance rather than with the schedule, the anonymous public reads that load children never render them, and they hold per-attendee feedback rather than public data. Handlers that need the whole collection (the deletes, for example) name it in an explicit include list, while the feedback writes read only the rows they act on through `EventQuestionAnswerLoader` and `SessionQuestionAnswerLoader`.
   That is a `[Rubric §12, Performance & Scalability]` decision expressed as a deliberately absent
   attribute.
3. **A private EF Core constructor** (for materialization) plus a **private state constructor** used only by the factory. On `Event` and `Session` that constructor hands a details record to the same private `Apply` that `Update` runs, so the two paths assign one field list.
4. **A static `Create(...)` factory returning [`Result<T>`](group-01-result-error-handling.md#result)**: it validates invariants via `Result.Combine(...)` *before* constructing anything, so an invalid aggregate is unrepresentable, then raises an `Added` domain event. `Event.Create` and `Session.Create` take their values as one record, [`EventDetails`](#eventdetails) or [`SessionDetails`](#sessiondetails), whose members are all `required`: `Create` and `Update` both store the whole record, so a value the caller left out would be a silent reset, and the compiler refuses to leave one out. The `typeof(Event).TryResolveId(id, out var resolvedId, out var idError)`
   call reconciles database-generated IDs with
   explicitly supplied ones through the framework's
   [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions): a generated type
   ignores a supplied id, a non-generated type requires one, and a missing required id comes back as an
   `Invariant` error rather than an exception
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`). The
   policy is chosen by method name rather than re-spelled per factory: [`Activity`](#activity) uses the
   same `TryResolveId` as `Event`, [`Category`](#category) uses
   `TryResolveImportedId`, where a supplied id wins even for a generated type so an imported row keeps
   its external key, [`Speaker`](#speaker) uses
   `ResolveIdOrNewGuid`, the client-assigned GUID case that never fails, and [`SessionAsset`](#sessionasset) mints `Guid.NewGuid()` when no
   id is supplied. `SessionAsset` also splits the factory three ways: a general `Create` that
   takes the kind as a value for a deserializer or an import, plus `CreateLink` and `CreateFile`, which name the kind and accept only the fields that kind carries (all three funnelling into one private helper whose `Result.Combine` runs the six invariant checks
   before anything is constructed).
5. **Mutator methods** (`Update` and `Publish`/`Unpublish` on Event, `LinkUser`/`UnlinkUser` on Speaker) that re-validate, mutate, and raise an `Updated` event. `Session` adds `ApplySessionizeImport`, the re-import path: it takes a [`SessionizeSessionFields`](#sessionizesessionfields) record that holds only the fields the feed owns (BR-48), so an import has no way to reach an organizer-owned field. Lifecycle guards return failures rather than throwing: publishing an already
   published event yields the `"Event.AlreadyPublished"` invariant error.
6. **An overridden `Delete()`** that soft-deletes **children first and the root last**,
   combining all four results in one `Result.Combine(...)`: `DeleteChildren<T, TId>(...)` for rooms,
   event speakers, and event answers, then `base.Delete()` (the soft-delete from G02), with the `Deleted` event raised only when the whole combination succeeded. A failing
   child therefore makes the whole delete a failure: no `Deleted` event is raised and the caller, which saves only
   on success, persists nothing. The in-memory flags are not rolled back, because all four results are computed
   before they are combined. [`Session`](#session) does the same for its three
   child collections, [`Category`](#category) for its items, [`Sponsor`](#sponsor), [`Partner`](#partner), [`Activity`](#activity), [`Question`](#question), and
   [`SessionAsset`](#sessionasset) have nothing to cascade to and simply raise their `Deleted` events,
   and [`Speaker`](#speaker) uses its override for a different job: clearing the cross-context link
   while deliberately leaving its junction children alive rather than cascading to them (BR-70): a
   soft-deleted speaker is never restored, because the Sessionize refresh skips it (BR-136).
   The surviving category links stay readable on their own endpoint: a privileged reader gets every row, and the
   public filter resolves visible speakers through their session links without checking whether the speaker is
   deleted (`PublicConferenceVisibility.GetVisibleSpeakerIdsAsync`). Soft-delete is the default (`[Rubric §8, Data Architecture]`: the `IsDeleted` flag plus EF Core global query filters; the one hard `DELETE` of an aggregate described here is the replacement of a stale [`SessionAiScore`](#sessionaiscore) row;
   [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)).
7. **Restore methods for the Sessionize round-trip** (`RestoreRoom` and `RestoreEventSpeaker` on Event, `RestoreSessionSpeaker` and `RestoreSessionCategoryItem` on Session, `RestoreSpeakerCategoryItem` on Speaker): a re-imported child of these five kinds that
   was previously soft-deleted is reactivated in place rather than re-inserted. A restore has to clear
   the same uniqueness bar as an add, which is why `RestoreRoom` re-runs the duplicate-name check before
   reactivating, and it first refuses any room owned by a different event: room ids come from a global Sessionize sequence, `Room.EventId` has no setter, and adding a foreign room to this collection would let EF relationship fixup silently
   move the row (the in-code comment spells that out).

Because the shape is identical, the child entities ([`Room`](#room), the `*Speaker`/`*CategoryItem`
joins, the three `*QuestionAnswer` types) and their `*Changed` domain events are documented as
**sibling families** in the sections that follow: the shared idea is taught once, and each type still has
its own section.

## Invariants, business rules as testable units

Nine of the ten aggregates have a co-located static **invariant class** (`SessionAiScore` guards its range in a private helper of its own), [`EventInvariants`](#eventinvariants)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventInvariants.cs`),
[`SessionInvariants`](#sessioninvariants), [`SpeakerInvariants`](#speakerinvariants),
[`SponsorInvariants`](#sponsorinvariants), [`PartnerInvariants`](#partnerinvariants),
[`ActivityInvariants`](#activityinvariants),
[`CategoryInvariants`](#categoryinvariants), [`QuestionInvariants`](#questioninvariants), and
[`SessionAssetInvariants`](#sessionassetinvariants), whose
`Ensure*` methods each return a [`Result`](group-01-result-error-handling.md#result). Most are combined with
`Result.Combine(...)` in the factory and mutators; a few, such as `EnsureStatusIsEligible` and
`EnsureEventIsPublished`, are called from the application layer instead. They build on
[`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (G02) for the generic
string-not-empty and max-length checks and add domain-specific rules. `EventInvariants` also owns two Sessionize-code helpers: `NormalizeSessionizeCode` stores a blank code as no code, and a pair of conflict errors tells the organizer whether a live event or a deleted one already holds the requested code.

They also carry the **length constants**, but note where those numbers actually originate: each length constant is an alias of a constant declared on the matching DTO in `Conference.Shared` (`public const int NameMaxLength = EventDTO.NameMaxLength;` on `EventInvariants`, and the same pattern on the other eight classes, where `CategoryInvariants` spells its aliases `static readonly` instead of `const`). Child caps alias the child's own DTO, so the room caps come from `RoomDTO` and the item-name cap from `CategoryItemDTO`. The DTO
is the lowest layer the domain, the EF configuration, and the Blazor pages can all reach, so a field
cap is declared once on [`EventDTO`](#eventdto) and consumed by the domain rule, the column
constraint, and the input's character counter alike (the `EventInvariants` doc comment records the reasoning).
The answer-value caps follow the same rule: the event, session, and speaker invariants each alias one
4000-character constant declared on [`QuestionDTO`](#questiondto)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs`). The tighter
2000-character limit on a Text answer is no exception: it is declared on `QuestionDTO` too, where the feedback forms' answer box reads it, and `QuestionInvariants` aliases
it.

The domain-specific rules are where the ubiquitous language shows up. `SessionInvariants` holds the
BR-91 service-session guard, the BR-49 status-eligibility check whose
failure code is `"Session.StatusIneligible"`, the BR-122
zero-duration guard whose failure code is `"Session.Duration.Invalid"`, and the reserved manual id range `999_999_000` through `999_999_999`
for sessions that did not come from Sessionize (mirrored for rooms on `EventInvariants` and for questions on `QuestionInvariants`).
`QuestionInvariants` validates the free-text enum-like fields against allow-lists, and the comparison is not uniform on
purpose: entity and type are matched ordinally, so only the canonical casing passes, because consumers
switch on the stored value case-sensitively, while the source is matched
case-insensitively. For answers it dispatches on the
question type: Rating must parse as an invariant-culture integer 1
through 5, Text is capped at the aliased 2000 characters, and Email must pass the same rule as every other address in ADC, the
[`Email`](group-02-domain-building-blocks.md#email) value object's `Create`, so a display-name form or a
dotless host is refused while the answer is still stored as submitted. `ActivityInvariants` is compact: a presence-and-length rule for the name, length checks on the venue name, venue address, description, and venue URL, the rule that the venue URL is an absolute http or https URL, and a time-range rule that the end is on or after the start (an equal start and end pass, unlike a session). `PartnerInvariants` is smaller still: a name
presence-and-length rule, an optional-length rule for the description, logo URL and website URL rules
that each check both the length and that the value is an absolute http or https URL, and a rule that the
partner type is a declared enum value
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/PartnerInvariants.cs`).
That is four rules for the four caps it aliases plus the type rule, so a write path that skips the
request validator is refused at the aggregate rather than at save.
`SessionAssetInvariants` is where the asset rules that are
not lengths live: the URL has to be an absolute `http` or `https` URL, refused at the domain boundary
rather than sanitized at each render site because it becomes a download link on an anonymous page
(`"SessionAsset.Url.NotAbsoluteHttp"`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAssetInvariants.cs`);
the blob name has to be present for a `File` and absent for a `Link`, which is the pairing that keeps a
file row pointing at something the blob-delete path can find (`"SessionAsset.BlobName.Required"` /
`"SessionAsset.BlobName.NotAllowed"`); a stored size must be
positive, because zero or negative means the upload pipeline handed the aggregate a value it never
measured; and the display order cannot be negative, since the
list renders ascending and a negative value would silently sort ahead of everything an organizer
arranged. `CategoryInvariants` enforces case-insensitive uniqueness of
an item name within its category (BR-138, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryInvariants.cs`),
and its in-code note explains why the exclusion parameter is nullable rather than defaulted: a
database-generated `CategoryItem` id is 0 until the save, so a `default` exclusion would silently
exempt every unsaved sibling. Centralizing each rule as a named,
side-effect-free method is what makes the domain exhaustively unit-testable (`[Rubric §14,
Testability]`), and the error codes (`"Event.AlreadyPublished"`, `"Session.StatusIneligible"`) *are* the business vocabulary. The
recurring `// BR-NN` comments are traceability links back to the business-requirements catalogue.

A nuance worth flagging: the `Status` field on Session is free text, imported verbatim from Sessionize, and [`SessionStatuses`](#sessionstatuses)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionStatuses.cs`) is the
constant catalogue of the recognized values (`Accepted`, `Waitlisted`, `Accept_Queue`, `Nominated`, `Decline_Queue`, `Declined`) plus the `IsEligible(...)` rule. Read that rule carefully, because it is an
**allow-list, not a deny-list**: only `Accepted`, or an unset status (the organizer create form sends none), is eligible for public display, bookmarking, and feedback; every other value, known or
unknown, is ineligible (BR-49). Adding a constant to this class therefore does not make that status
publicly visible, which is the safe default for a free-text field fed by an external system. Using
`const string` values instead of a C# `enum` means an unrecognized Sessionize status does not break
deserialization. The type lives in `Shared` rather than `Domain` so that the domain, the handlers, and
the UI apply one BR-49 rule and one status vocabulary: the domain's
status-eligibility invariant calls it, and so does the Engagement
module's feedback page through its direct `Conference.Shared` reference
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/Feedback/SessionFeedback.razor.cs`).
The public calendar export reuses that rule rather than restating it:
[`SessionCalendarExport`](#sessioncalendarexport)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionCalendarExport.cs`)
answers whether a session belongs in an ICS download, which requires both start and end set, not a
service session, and `SessionStatuses.IsEligible` (with a
[`SessionDTO`](#sessiondto) overload). It too sits in `Shared` so the export handlers,
through `CalendarExportMapper`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/ExportCalendar/CalendarExportMapper.cs`),
and the public session page that decides whether to offer an add-to-calendar control
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor`)
apply one predicate, so a public visitor is not offered a download the `ics` endpoint would answer with 404. The
endpoint also requires the event to be published, which the predicate does not check, so a privileged reader previewing an
unpublished event's session can still see a control that answers 404. The check is role-independent by design: the ICS document is a
public-schedule artifact, so privileged callers get the same filtered export.
`[Rubric §8, Data Architecture]` (deliberate handling of externally sourced data).

## Domain events and the outbox spine

Almost every state-changing method on a root raises a domain event through the inherited `AddDomainEvent(...)` (`Event.RecordSessionizeRefresh` and `Event.RotateRoomCheckInCode` are the exceptions), and the
eighteen events come in two shapes with two different base types. The nine **aggregate-level** ones,
[`EventChanged`](#eventchanged), [`SessionChanged`](#sessionchanged), [`SpeakerChanged`](#speakerchanged),
[`CategoryChanged`](#categorychanged), [`QuestionChanged`](#questionchanged),
[`SponsorChanged`](#sponsorchanged), [`PartnerChanged`](#partnerchanged)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/DomainEvents/PartnerChanged.cs`),
[`ActivityChanged`](#activitychanged), and
[`SessionAssetChanged`](#sessionassetchanged), derive from
[`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
and carry the [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate)
(Added/Updated/Deleted) plus a friendly label, and sometimes one extra correlating field:
`SessionChanged` also carries the parent `EventId`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/DomainEvents/SessionChanged.cs`),
and `SessionAssetChanged` carries the parent `SessionId` beside its own id and title
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/DomainEvents/SessionAssetChanged.cs`, raised from the factory, `Update`, `Delete`).
The nine **child-level** ones, [`RoomChanged`](#roomchanged), [`EventSpeakerChanged`](#eventspeakerchanged),
[`EventQuestionAnswerChanged`](#eventquestionanswerchanged),
[`SessionSpeakerChanged`](#sessionspeakerchanged),
[`SessionCategoryItemChanged`](#sessioncategoryitemchanged),
[`SessionQuestionAnswerChanged`](#sessionquestionanswerchanged),
[`SpeakerCategoryItemChanged`](#speakercategoryitemchanged),
[`SpeakerQuestionAnswerChanged`](#speakerquestionanswerchanged), and
[`CategoryItemChanged`](#categoryitemchanged), derive from
[`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) instead, because a child change is not a
change of *that root's* identity: they carry both the parent and child IDs (for example
`RoomChanged(state, Id, room.Id, room.Name)`, declared at
`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/RoomChanged.cs`)
so a consumer can target the precise change. These are **intra-module domain events**: they do not cross the wire to other services. That is the job of integration events, and only those carry an explicit
[`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) wire name.

The flow is the outbox spine from [G04](group-04-events-outbox.md)
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)): a mutator buffers the event
on the aggregate; on `SaveChangesAsync` the
[`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
serializes it into an [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) row in the *same*
transaction; dual dispatch then delivers it at least once. There is one condition to know. A local domain
event gets a row and a dispatch only when the host has a handler registered for its exact type, because
delivering it anywhere else would reach nothing. No `IDomainEventHandler` in ADC handles any of these
eighteen events, so they are buffered and then dropped at save. Registering a handler for one of them is all it takes to have it delivered. The integration events are what leaves the module. Nothing in this chapter's code does any dispatching; the aggregates
only *declare* what happened, which is the Clean Architecture division of labor (`[Rubric §6, CQRS &
Event-Driven]`). One domain detail matters for the cross-context link: `Speaker.Delete()` captures the
previous `LinkedUserId` *before* clearing it, raises the `Deleted`
[`SpeakerChanged`](#speakerchanged) event, and, when a user was linked, also raises the
[`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser) integration event carrying that captured id, so Identity can clear its side even though the field is already nulled within
Conference (BR-70) and the outbox captures the unlink atomically with the delete. `SpeakerChanged` itself therefore carries only the state, the speaker id, and
the full name
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/DomainEvents/SpeakerChanged.cs`).
`LinkUser` and `UnlinkUser` follow the same rule, raising the link or unlink event beside their
`Updated` event on the aggregate itself, so every link path rides the
same save as the link.

## The cross-aggregate cascade: a pure domain service

One business rule cannot live inside a single aggregate: deleting an `Event` must also delete every
`Session` belonging to it (BR-127), every `Sponsor` sold against it, every `Partner` supporting it,
every `Activity` planned for it, and every `SessionAsset` published under it, but sessions, sponsors,
partners, activities, and session assets
are *separate* aggregates (referenced by `EventId`, not owned). Putting a `List<Session>` inside `Event` would violate the aggregate boundary. The answer is a
**domain service**, [`EventCascadeDeletionDomainService`](#eventcascadedeletiondomainservice)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventCascadeDeletionDomainService.cs`),
a `static class` with no interface and nothing to inject: a pure, infrastructure-free coordinator whose
one method, `CascadeDelete`, takes the pre-fetched `Event` plus its already-loaded `Session`,
`Sponsor`, `Partner`, `Activity`, and `SessionAsset` collections and orchestrates the deletes: soft-delete each session
first (BR-55 cascades to *its* children), then each sponsor, then each partner, then each activity,
then each session asset, then the event itself (BR-72 cascades to rooms, event speakers, and event
answers). The five child steps each run through one private
`DeleteAll` helper that returns the first failure it meets; the event's own delete is the direct last call. The ordering is what makes the
failure path safe: the first child that refuses to delete short-circuits the cascade and returns its
own failure unchanged, so the event is never deleted and the caller (which saves only on success)
discards the aborted in-memory mutations rather than persisting a half-deleted graph. Sponsors, partners, and activities share one
reason for being in the cascade, recorded above the calls: each is its own aggregate rooted on the
event, and leaving one behind would orphan rows the public pages still read. Session assets are deleted here rather than
through the per-session cascade, and the comment says why: they hang off the event by
the denormalized `EventId` their blob names are scoped by, so the caller loads them once for the whole
event, and the blob behind each file row is removed afterwards by the caller's scheduled delete command. This is `[Rubric §4, Domain-Driven Design]`'s
textbook "domain service for behavior that spans aggregates and belongs to no single one," and `[Rubric
§3, Clean Architecture]`'s purity discipline: the service does no I/O; the *application* layer fetches
the aggregates and saves them. It sits at the chapter's top dependency level because it depends on six aggregates at once.

## Read models and the AI decision-support feature

The largest cluster in `Conference.Shared` is the **DTO** layer, the wire contracts that decouple the
API from the domain entities (`[Rubric §9, API & Contract Design]`;
[ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) chose manual/Mapperly
mapping over reflection-based AutoMapper). Most are straightforward projections:
[`EventDTO`](#eventdto), [`SessionDTO`](#sessiondto), [`SpeakerDTO`](#speakerdto),
[`SponsorDTO`](#sponsordto), [`PartnerDTO`](#partnerdto), [`ActivityDTO`](#activitydto),
[`ConferenceCategoryDTO`](#conferencecategorydto), [`CategoryItemDTO`](#categoryitemdto),
[`QuestionDTO`](#questiondto), [`RoomDTO`](#roomdto), [`SessionAssetDTO`](#sessionassetdto), and the
per-child join DTOs
([`EventSpeakerDTO`](#eventspeakerdto), [`SessionSpeakerDTO`](#sessionspeakerdto),
[`SessionCategoryItemDTO`](#sessioncategoryitemdto),
[`SpeakerCategoryItemDTO`](#speakercategoryitemdto), and the three `*QuestionAnswerDTO` records:
[`EventQuestionAnswerDTO`](#eventquestionanswerdto),
[`SessionQuestionAnswerDTO`](#sessionquestionanswerdto),
[`SpeakerQuestionAnswerDTO`](#speakerquestionanswerdto)), plus the speaker-facing feedback shapes
[`SessionFeedbackDTO`](#sessionfeedbackdto) with its [`RatingQuestionSummary`](#ratingquestionsummary)
and [`TextQuestionResponses`](#textquestionresponses) members (BR-210, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SessionFeedbackDTO.cs`).
The entity and join DTOs carry the entity's `Id` via the framework's
[`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) contract; the
three feedback shapes are summaries with no `Id` of their own. All of them expose `init`-only properties,
`required` where the value is mandatory: read contracts, immutable after construction. Eleven of them also
implement [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) and round-trip the
`RowVersion` token
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventDTO.cs`, and the same
pair on `Sessions/SessionDTO.cs`, `Speakers/SpeakerDTO.cs`, `Sponsors/SponsorDTO.cs`, `Partners/PartnerDTO.cs`, `Activities/ActivityDTO.cs`, `Questions/QuestionDTO.cs`, `Categories/ConferenceCategoryDTO.cs`, `Categories/CategoryItemDTO.cs`, `Rooms/RoomDTO.cs`, `SessionAssets/SessionAssetDTO.cs`). The client
sends that token straight back in the `If-Match`
header, and the server reads it only there, never from a body field: the publish and unpublish endpoints are marked
[`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute) and read the
required token from the header before building their command
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventLifecycleController.cs`),
so a transition decided against a stale view answers 412 Precondition Failed instead of applying silently, and a request with no `If-Match` at all answers 428 Precondition Required
([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). Alongside those sit
the small task-shaped contracts: [`LinkUserRequest`](#linkuserrequest) (the manual speaker-to-user link
body, BR-209, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/LinkUserRequest.cs`),
[`RefreshFromSessionizeResultDTO`](#refreshfromsessionizeresultdto) (per-entity synced counts, the
BR-136 skipped-soft-deleted count, and non-fatal warnings, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/RefreshFromSessionizeResultDTO.cs`), with the feed-outage failure named in [`EventErrorCodes`](#eventerrorcodes) (`"Event.Sessionize.Unavailable"`, raised as `Error.Unavailable` by the Sessionize service and the refresh handler, so the framework's failure mapping answers 503 and no controller reads the code, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventErrorCodes.cs`),
and the glanceable [`NowNextDTO`](#nownextdto)/[`NowNextSessionDTO`](#nownextsessiondto) snapshot behind
the public now-next endpoint (the Android home-screen widget payload, carrying both event-local wall
clock and UTC instants, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/NowNextDTO.cs`).
Beside [`SessionAssetDTO`](#sessionassetdto) sits [`SessionAssetLimits`](#sessionassetlimits)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetLimits.cs`),
the upload policy declared once so the API transport cap, the command validator, the per-session access check,
and the Blazor upload control all state the same numbers: 50 MB per file,
a multipart request cap of that plus 64 KB of headroom for the boundary and part headers, without which
a file at exactly the limit is refused with the framework's generic 413 "Payload Too Large" answer before the friendly
`SessionAsset.InvalidUpload` check ever runs, at most ten live assets
per session, and a seven-entry extension allow-list
(`.pdf`, `.pptx`, `.docx`, `.xlsx`, `.zip`, `.md`, `.txt`), paired
one-for-one with a list of MIME types because the MAUI Android
BlazorWebView hands the `accept` attribute to the system picker as MIME types, where an extension
matches nothing. The upload control's `accept` value is therefore both
lists joined (`FileInputAccept`), so every picker is told, in a form it understands, what the
server takes, while the extensions-only `AcceptAttribute` is what the
refusal messages quote. The extension is explicitly only half the gate: the framework's
`DocumentContentSniffer` also reads the real bytes, so a renamed executable is refused even though its
extension is on the list.

[`SpeakerPhotoSettings`](#speakerphotosettings)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerPhotoSettings.cs`) is
the same kind of declared-once policy for a different risk: the image hosts a speaker profile picture
may point at. The picture renders in every visitor's browser and in the mobile app, so an arbitrary
host would let whoever edits a speaker make every visitor's client call a server of their choosing
(`[Rubric §11, Security]`). It binds from the `Conference` section and holds the configured `SpeakerPhotoAllowedHosts`, matched exactly and
case-insensitively, with an empty list falling back to `DefaultAllowedHosts`, the two Sessionize image
hosts the speaker import brings pictures from (`sessionize.com` and `cdn.sessionize.com`, each named and
never matched as a sub-domain), plus a `StorageServiceUri`
whose host is always allowed. The Conference service host binds it and
fills that storage endpoint from `FileStorage:ServiceUri`, deliberately without `ValidateOnStart`
because a missing section is the safe default
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). The rule that reads it is
the application layer's
[`SpeakerPhotoHostPolicy`](group-18-conference-application.md#speakerphotohostpolicy), which narrows
the domain's https rule to those hosts on every write path that sets a new picture (create, update,
Sessionize import) and never re-judges a picture an update leaves unchanged
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/Validation/SpeakerPhotoHostPolicy.cs`).

A distinct and more interesting subgroup is the **`DecisionSupport`** namespace: read models built
purely to help an organizer *curate* a conference.
[`SessionSelectionDashboardDTO`](#sessionselectiondashboarddto)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionSelectionDashboardDTO.cs`)
is the composite; for one event it carries the total, accepted, accept-queue, pending, and declined
counts, a
[`CategoryDistributionDTO`](#categorydistributiondto) (how sessions spread across tracks and levels,
itself built from [`CategoryGroupDistribution`](#categorygroupdistribution) and
[`CategoryItemDistribution`](#categoryitemdistribution)), a
[`SpeakerSessionOverlapDTO`](#speakersessionoverlapdto) (every speaker with a submission, those with the most sessions first, via
[`MultiSessionSpeaker`](#multisessionspeaker) and [`SpeakerSessionSummary`](#speakersessionsummary)),
per-tier [`SpeakerLocalitySummary`](#speakerlocalitysummary) counts, and a list of [`SessionAiScoreDTO`](#sessionaiscoredto). The locality breakdown is the Atlanta-versus-elsewhere signal
behind the local-speaker preference, and it is derived from a **locality category** in the taxonomy
rather than from a field on `Speaker`: the dashboard handler resolves each speaker's tier through the
[`SpeakerLocalityHelper`](group-18-conference-application.md#speakerlocalityhelper) lookup
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/GetSessionSelectionDashboard/GetSessionSelectionDashboardHandler.cs`).
The AI scores are produced by a scoring service in `Conference.Infrastructure` that calls the model
through the framework's governed `IChatClient` rather than a hand-built `HttpClient`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Sessions/Scoring/SessionScoringService.cs`, outside this chapter) and persisted as the [`SessionAiScore`](#sessionaiscore) aggregate;
[`ScoreEventSessionsResultDTO`](#scoreeventsessionsresultdto) reports a batch run's scored and failed
counts
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionAiScoreDTO.cs`).

The whole organizer workflow is guarded by the `conference:session-selection:manage` capability
permission catalogued in [`ConferencePermissions`](#conferencepermissions), applied at the controller level and declared again on the dashboard query and the scoring command (`IRequiresPermission`), so the authorization decorator checks it too; access is a permission question, not a feature-flag one. The
module carries two flags, both on
[`ConferenceFeatures`](#conferencefeatures). The first,
`SessionizeIntegration`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/ConferenceFeatures.cs`), gates only
the Sessionize external sync that seeds the raw session data this dashboard then analyzes: the
`RefreshFromSessionizeCommand` implements [`IFeatureGated`](group-05-cqrs-pipeline.md#ifeaturegated)
and returns the flag name from its `FeatureName` property
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeCommand.cs`),
so the decorator pipeline short-circuits it when the flag is off (`[Rubric §12, Performance &
Scalability]`, [ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html)). The flag
is declared `Permanent` with an owning team, and its own doc comment says
why that matters: it is a shipped kill switch over a live external dependency, kept so an organizer can
shed the Sessionize call during a provider incident, not a rollout toggle with a removal date. The second, `SessionScoring`, is declared the same way and gates only the paid AI scoring pass, one model call per session: the `ScoreEventSessionsInternalCommand` is `IFeatureGated` on it
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommand.cs`),
and because the organizer trigger only schedules that command, the endpoint also carries
`[FeatureGate]` so a switched-off pass answers 404 up front instead of 202 for work about to be
refused. The dashboard handler is not flag-gated, so the
dashboard and any scores already stored stay readable with the scoring flag off.

The Sessionize *code* that sync runs against has its own single definition,
[`SessionizeCodeFormat`](#sessionizecodeformat)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/SessionizeCodeFormat.cs`),
and the charset it enforces is a security control rather than a cosmetic one (`[Rubric §11,
Security]`). The Sessionize client builds a *relative* URI from the stored code and resolves it against
the `https://sessionize.com/api/v2/` base address, and RFC 3986 resolution reads a value such as
`//attacker.example/x` as a network-path reference: the outbound request would leave for a foreign host
and its JSON would be imported as speakers, sessions, and rooms. Restricting the code to ASCII letters,
digits, underscore, and hyphen, one to 64 characters, removes every
character that can change the authority, the scheme, or the path of the resolved URI. Two details in that one line of regex are deliberate: the pattern is
anchored with `\A` and `\z` rather than `^` and `$`, because `$` also matches before a trailing newline
and would let `"adc2026\n"` through the charset, and the matcher is a
source-generated `[GeneratedRegex]` with a 1000 ms match timeout. It lives in `Shared` because several layers must agree on it: the organizer's event forms and the Application request validators reject a bad code at the boundary, and the Infrastructure Sessionize HTTP client re-checks the stored value before composing a request URI from it.

## Authorization vocabulary and current-event selection

Two more `Shared` helpers deserve a mention because they encode policy the whole module relies on.
[`ConferencePermissions`](#conferencepermissions)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs`)
is the catalogue of the module's twelve **capability permissions** (`conference:events:manage`, `conference:sessions:manage`, `conference:sponsors:manage`, `conference:partners:manage`, `conference:activities:manage`, `conference:session-assets:manage`, `conference:speakers:link`, and so on), the
stable string identifiers endpoints require via
[`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute) rather than by role name. The `All`
and `ContentManagement` subsets let a role grant an entire
capability set or the narrower catalog-curation slice (sessions, speakers, sponsors, partners, activities, session
assets, and the category taxonomy) at once, a distinction capability
checks express centrally and role
checks cannot. The speaker-link capability is the deliberate exception to that slice: linking an
application user to a speaker (BR-209) grants a speaker identity, the claim that unlocks raw session
feedback, poll management, and question moderation, so the code grants it to Organizer only and keeps it out of
`ContentManagement` even though a content editor curates speaker records.
The session-asset capability is the clearest example of the model's limit and is
documented as such on the constant itself: a speaker needs no
capability at all to manage the materials of a session they present, because the handlers accept them on
the strength of the session's own speaker list, and the capability exists for the organizer or content
editor doing the same for a session they do not present. This is the permission-based authorization
story (`[Rubric §11, Security]`,
[ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)), decided by the
role-to-permission grants rather than scattered across controllers, and those grants have a named home:
[`ConferencePermissionGrants`](#conferencepermissiongrants)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs`)
is one short `Apply(PermissionRegistryBuilder)` method that grants `All`, plus the framework capability `AdministrationPermissions.ManageFeatures`, to `RoleNames.Organizer` and
`ContentManagement` to `RoleNames.ContentEditor`. It is a named
map rather than a lambda inside the module registration because **two hosts apply the same map**: the
Conference service applies it through `AddModuleConferenceAPI` to gate its own endpoints, and the
token-minting Identity host applies it so the access token it signs carries a `permission` claim per
Conference capability the caller's role holds. A service that does not own the grant map reads the claim
instead of the registry, so a token minted without these grants would deny in one process what the other
allows. It sits in `Shared` rather than in a host project
because a grant map is a statement about the application's vocabulary, not about one host's composition,
and `Shared` is the only layer both hosts may reference; it can name Identity's `RoleNames` without
breaking the contract-purity fitness test because every member of that type is a `const` and so leaves
no reference in the compiled contract assembly. Beside it sits [`ConferenceReadAudience`](#conferencereadaudience)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferenceReadAudience.cs`),
the answer to the *other* question a caller raises, not "may I change this" but "how much of the catalog
may I see": exactly two audiences exist, the privileged readers
([`RoleNames`](group-24-identity-module.md#rolenames)`.Organizer` and `.ContentEditor`) and everyone else, and naming them once is what keeps the
output-cache bypass list and the API-layer visibility checks from ever disagreeing. A third,
partially-privileged audience would need its own cache key, which is why the type's own remarks tell you
to check the cache policies before extending the list.

[`CurrentEventSelector`](#currenteventselector)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs`) is
the pure, generic helper every landing surface uses to pick *which* published event to feature: the
event live now (soonest to end), else the next upcoming (soonest to start), else the most recently
ended. It owns the one live-window computation every surface reads:
`StartDate` at `DayOneStartLocalTime`, 08:00 local, the earliest on-site live activity (the registration
desk), through `EndDate + 1 day` at 00:00 local (exclusive), converted from the event's IANA time zone
to UTC. Because the home countdown, the event pickers, the now-next
snapshot, the MCP reader, and the server live gate for opening a poll and submitting a question all read
`GetLiveWindowUtc`, they open at the same instant. There is no
unknown-zone fallback and the code says why: `EventInvariants.EnsureTimeZoneIsValid` guards every write
path, so the id always resolves. One subtlety earns its own method:
the window end lands on local midnight, which does not exist in zones that spring forward at 00:00, so
`ToUtc` shifts an invalid wall-clock time forward by an hour rather than letting
`TimeZoneInfo.ConvertTimeToUtc` throw, and it is the one copy of that rule, shared with the calendar
export, the now-next read, the live validation, and the reminder planner. Because the selector is generic over
the event model, each consumer passes its own DTO plus accessor delegates, so the selection rule lives
in one tested place rather than being re-derived per surface;
[`CurrentEventDefaults`](#currenteventdefaults)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventDefaults.cs`)
is the thin wrapper that binds those delegates for the common [`EventDTO`](#eventdto) shape.

## Crossing the module boundary: contracts, gRPC adapters, and integration events

Conference does not live alone. It offers other modules four connection points, and all live
in `Conference.Shared` so neither side reaches into the other's domain (`[Rubric §7, Microservices
Readiness]`, `[Rubric §3, Clean Architecture]`):

- **Synchronous bookmark validation (inbound).** The Engagement module needs to validate that a
  session is bookmarkable (exists, not a service session per BR-91, eligible status per BR-49, in a
  published event per BR-108) and to list the ids of a published event's sessions (BR-58). It depends on the
  [`ISessionBookmarkValidationService`](#isessionbookmarkvalidationservice) *interface*
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/ISessionBookmarkValidationService.cs`),
  which is marked
  [`ServiceContractAttribute`](group-13-grpc-contracts.md#servicecontractattribute) so the contract-purity fitness tests hold it to
  entity-free, extraction-safe signatures. It is implemented in `Conference.Application` in process, or
  by a gRPC adapter when the modules run as separate services
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). There is no null-object
  fallback for a host without Conference: the in-process implementation is registered with `TryAdd`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`),
  and an extracted host that never discovers the Conference module calls
  `AddConferenceSessionValidationClient`, which `Replace`s the registration with the gRPC adapter so
  that adapter is the only one present
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`). The
  module class itself is accordingly bare: an
  [`IModule`](group-14-module-system-composition.md#imodule) whose `Register` calls
  `AddConferenceModule` and nothing else, its summary noting that the cross-module contracts reach the
  other services over gRPC
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/ConferenceModule.cs`).

- **Synchronous live-layer validation (inbound).** Engagement (its live layer, check-ins, points award and ticket flows) and Notification's live-channel join gate ask Conference five questions between them, and the five members of
  [`IEventLiveValidationService`](#ieventlivevalidationservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/IEventLiveValidationService.cs`, also a `[ServiceContract]`) are exactly those questions: is this event published and inside
  its live window ([`EventLiveInfo`](#eventliveinfo)); for a
  session, who are the assigned speakers (BR-236), is it a plenum session, and what is the event's
  question moderation default ([`SessionLiveInfo`](#sessionliveinfo)); for a sponsor scanned from a printed booth QR code, does it
  exist and belong to a published event ([`SponsorLiveInfo`](#sponsorliveinfo)); which session is a given room hosting right now
  ([`RoomSessionInfo`](#roomsessioninfo)), so a room self check-in never
  has to trust a client-supplied session id; and which of a set of candidate sessions share a time
  slot with a reference session (`GetOverlappingSessionIdsAsync`),
  compared as half-open `[StartsAt, EndsAt)` windows so back-to-back sessions do not overlap, with
  unknown candidates ignored and an unscheduled session overlapping nothing. Each returns a snapshot record or a set of ids, never a
  Conference domain entity. The policy line falls the same way on the last two: what an overlap means
  (for example points for one room check-in per attendee per time slot) is the calling module's rule, and Conference
  only answers the schedule question. Likewise the check-in
  grace window travels *in the request*
  as a parameter rather than living in Conference config, because how early a session counts as current
  is check-in policy and Conference only answers the schedule question
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomSessionInfo.cs`).
  The room question also carries the code the scanned room QR held (`checkInCode`), so that, once enforcement is on, a room id read from the anonymous public room list is
  not enough to record a check-in. The secret lives on the [`Room`](#room) child as a private-setter
  `CheckInCode` that no public read exposes
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`). Every room is
  issued one when it is created, so enforcement never meets a room it would have to wave through or
  lock out; an organizer replaces it through the root,
  `Event.RotateRoomCheckInCode`, which delegates to the internal
  `Room.RotateCheckInCode` that mints 16 random bytes as 32 lower-case hex characters and deliberately raises no domain event because
  the code is in neither [`RoomDTO`](#roomdto) nor any cached response. `Room.AcceptsCheckInCode` is the rule: a wrong code is always
  refused; a request that presents no code, and any request against a room that holds no code, is
  accepted while enforcement is off and refused while it is on, so enforcement has no bypass; and the
  comparison is `CryptographicOperations.FixedTimeEquals`, so for a code of the right length the time taken does not reveal how much of it matched. Enforcement is the
  [`RoomCheckInSettings`](#roomcheckinsettings) switch `RequireCode`, bound from the
  `Conference:RoomCheckIn` section and off by default so the already-installed mobile build, which sends
  no code, keeps checking in until the release that carries the scanned code is adopted
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInSettings.cs`).
  The organizer read and rotate endpoints return the code as a
  [`RoomCheckInCodeDTO`](#roomcheckincodedto), never as part of the anonymous [`RoomDTO`](#roomdto); it
  carries the room id, the code (null only for a room written outside the domain, since the rooms that
  predate issue-on-create were backfilled once), `CodeRequired` mirroring `RequireCode` so the
  organizer page can say which mode is on, a 64-character `CodeMaxLength`, and the
  `"Room.CheckInCodeRejected"` error code a refused lookup answers with so the check-in page can tell
  the attendee to scan the code at the door
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInCodeDTO.cs`).
  [`EventLiveInfo`](#eventliveinfo) also carries the event's `Name` and `StartDate` as optional trailing
  members, read by Engagement's ticket-holder invites (BR-270) for the email subject and body and
  defaulted so a payload from a peer that predates them still reads
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/EventLiveInfo.cs`),
  and the interface's own summary names a second consumer beside Engagement: the Notification service's
  live-channel join gate. The
  moderation default is the [`QuestionModerationDefault`](#questionmoderationdefault) enum
  (`Pending = 0`/`Approved = 1`, BR-233, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/QuestionModerationDefault.cs`)
  carried on the `Event`; `EventDetails` makes it a required value, so neither `Create` nor `Update` picks a default. As with bookmark validation there is no disabled stub: the in-process
  implementation is a `TryAdd` registration
  (`.../MMCA.ADC.Conference.Application/DependencyInjection.cs`), and the extracted Engagement and
  Notification hosts, which never discover the Conference module, register the gRPC adapter through
  `AddConferenceEventLiveValidationClient` as the only implementation
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`), so the
  live-layer checks rest on Conference's own answer (Engagement's `LiveScopeGate` may reuse one for up to 15 seconds) rather than being skipped.

- **Synchronous data-subject export (inbound).** The Identity module assembles a user's cross-service
  personal-data export (PRIVACY.md section 12), and the
  Conference share of it is the feedback the user wrote plus the speaker profile linked to the account.
  [`IUserConferenceExportService`](#iuserconferenceexportservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/IUserConferenceExportService.cs`, a `[ServiceContract]`) has one member, `GetUserConferenceExportAsync`, and its doc comment fixes the scope: only answers to
  attendee-feedback questions (`QuestionSource == "User"`) count, because a Sessionize-imported answer is
  programme data rather than the user's, and the linked speaker profile is included. It returns a
  [`UserConferenceExportDTO`](#userconferenceexportdto)
  (`.../Exports/UserConferenceExportDTO.cs`) holding two lists, each defaulting to empty, of
  [`UserConferenceSessionAnswerExportDTO`](#userconferencesessionanswerexportdto) and
  [`UserConferenceEventAnswerExportDTO`](#userconferenceeventanswerexportdto) rows
  (`.../Exports/UserConferenceSessionAnswerExportDTO.cs`, `.../Exports/UserConferenceEventAnswerExportDTO.cs`):
  the question id, the session or event id, the answer value in full (it is the user's own text or
  rating), and the UTC submission time, plus a nullable `LinkedSpeaker`. That is a
  [`UserConferenceLinkedSpeakerExportDTO`](#userconferencelinkedspeakerexportdto)
  (`.../Exports/UserConferenceLinkedSpeakerExportDTO.cs`): the speaker id and first and last names
  as required members, and the email, tagline, biography, profile picture, and the Twitter, LinkedIn,
  GitHub, and website links as optional ones. The
  email is the reason the record exists: it is organizer-held and can differ from the account's own
  address, so it is exported rather than assumed to match the account, and it is the one field of the profile the
  [`Speaker`](#speaker) erasure path anonymizes; the rest of the profile is exported but not erased
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Exports/UserConferenceExportService.cs`).
  Soft-deleted (withdrawn or already erased) answers are excluded,
  and so is a soft-deleted speaker profile. The in-process
  implementation lives in `Conference.Application`
  (which selects the profile by `Speaker.LinkedUserId` and fills
  the linked-speaker record even when the user wrote no feedback, registered with `TryAddScoped` at `.../MMCA.ADC.Conference.Application/DependencyInjection.cs`),
  a gRPC adapter replaces it outside the Conference service
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`), and the
  consumer is Identity's `ConferenceUserDataExportSection`, an
  [`IUserDataExportSection`](group-14-module-system-composition.md#iuserdataexportsection)
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ConferenceUserDataExportSection.cs`).
  That section deliberately does not catch transport failures: the export handler wraps every section,
  so an unreachable Conference peer degrades only this section to unavailable instead of failing the
  whole export. That per-section degradation, not an
  empty-document stub, is the answer when the Conference peer is unreachable
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`).

- **Asynchronous notifications (outbound).** Two families of Conference's own integration events leave the module (the framework's `OutputCacheEvictionRequested`, which its auto-link and erasure handlers publish, only evicts cached speaker reads). When Conference links a Speaker to an Identity `User` (the manual link command, or the automatic email match triggered by Identity's `UserRegistered` event) or removes the link (the manual unlink, a speaker delete, or the erasure of the linked account), the `Speaker` aggregate raises
  [`SpeakerLinkedToUser`](#speakerlinkedtouser) / [`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/IntegrationEvents/SpeakerLinkedToUser.cs` and `.../IntegrationEvents/SpeakerUnlinkedFromUser.cs`), records extending
  [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) and carrying just the two
  identifiers. Identity subscribes and sets or clears `User.LinkedSpeakerId`, so the next JWT refresh
  carries the `speaker_id` claim (BR-209). When an attendee submits feedback, `SubmitFeedbackAnswer` on the `Session` or `Event` aggregate raises
  [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted) /
  [`EventFeedbackSubmitted`](#eventfeedbacksubmitted)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/IntegrationEvents/SessionFeedbackSubmitted.cs`, `.../Events/IntegrationEvents/EventFeedbackSubmitted.cs`), which Engagement consumes to award
  points. All four declare their wire name explicitly with
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute), versioned
  (`"Conference.SpeakerLinkedToUser.v1"`, `"Conference.SessionFeedbackSubmitted.v1"`), so a rename of the
  C# type cannot silently break a subscriber. Two details in the two feedback records are load-bearing:
  they are raised on the **create path only**, never on the BR-107 update path of the feedback upsert (a changed answer goes through `UpdateSessionQuestionAnswer` or `UpdateEventQuestionAnswer`), and the consumer is independently idempotent because one submitted form writes one row per question
  and therefore raises the event once per new answer. `SubmitFeedbackAnswer` adds the answer and raises the event in one call, so the outbox captures both atomically in the single `SaveChangesAsync` the batch handler makes for the whole form
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/BatchAddSessionQuestionAnswers/BatchAddSessionQuestionAnswersHandler.cs`).
  All four are the eventually consistent replacement for what would otherwise be direct cross-module
  service calls: the links and the points ledger survive the service split because they travel as events
  over the broker ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)/[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).

The dependency also runs the other way, through contracts the other modules own. The Conference service calls two
interfaces from `Engagement.Shared` (its UI pages also resolve `ISessionBookmarkUIService` and `ISessionLiveUIService` from there when they are registered): `IBookmarkCountService` for the speaker's bookmark counts and
`IVerifiedParticipantService` for the check that gates a feedback submission, each over gRPC in the extracted
host (`AddEngagementBookmarkCountClient`, `AddEngagementVerifiedParticipantClient`,
`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). It also consumes Identity's `UserRegistered` and
`UserDeleted` events, for the BR-207 auto-link and for account erasure
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers`).

## End-to-end: one organizer action

To see the chapter cooperate, follow an organizer renaming a room on an event. The application handler
loads the [`Event`](#event) aggregate (with its `Rooms`, which the handler names in its `Includes`), calls `event.UpdateRoom(...)`, which trims the name, routes through the private `GetRoomOrNotFound` helper (it delegates to the framework's `GetChildOrNotFound`, so a missing or soft-deleted room comes back as a `NotFound`
[`Result`](group-01-result-error-handling.md#result) rather than an exception), re-checks the
case-insensitive room-name uniqueness rule that mirrors the database index, delegates to the child's own `Room.Update(...)` (which validates *its* invariants), and on success raises a [`RoomChanged`](#roomchanged) `Updated` event. The handler's base class then calls `SaveChangesAsync`. The interceptor finds no handler registered for `RoomChanged`, so it writes no outbox row for it. The command itself is a record that implements only the shared
room-fields validation shape and the
[`IRequiresPermission`](group-05-cqrs-pipeline.md#irequirespermission) marker, so the authorization
decorator re-checks the capability its endpoint requires, and it declares no
[`ICacheInvalidating`](group-05-cqrs-pipeline.md#icacheinvalidating) marker
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/UpdateRoom/UpdateRoomCommand.cs`);
its trailing `RowVersion` is the *room's* concurrency token from `If-Match`, stamped on the tracked
room rather than on the event because the room is the child being edited.
With no marker, the decorator pipeline evicts no query-cache prefix for it; read freshness is handled at the HTTP
layer, where the controller's class-level `[EvictOutputCache(...)]` attribute names the rooms, sessions
and events tags
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/RoomsController.cs`). The HTTP output
cache in front of those reads has its own single vocabulary,
[`ConferenceCacheTags`](#conferencecachetags)
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs`):
the per-aggregate tags (`"conference:events"`, `"conference:rooms"`, and so on) and the named policies the service host registers and the read
controllers name, declared once because a policy and an eviction that
spell a tag differently fail silently, leaving the stale entry to live out its TTL. Every policy also attaches the broad `"conference"` tag, and no write
evicts it: each write evicts only the specific tags whose reads embed what it changed, because a root
flush would empty the whole public read surface onto the database.
No exception was
thrown on the expected not-found path, no child was mutated from outside its aggregate, no event was
hand-dispatched, and the same code path would behave identically whether Conference runs in the monolith
or as its own service, which is exactly the property the framework groups (G01 through G14) exist to
provide, here made concrete in a domain you can reason about. For the *why* behind each design choice,
[ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) (manual mapping),
[ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) (navigation populators),
[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (outbox),
[ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) (soft-delete versus
erasure),
[ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)/[ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)/[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)
(database-per-service, gRPC extraction, service topology),
[ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)
(permission-based authorization),
[ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html) (feature flags), and
[ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) (optimistic concurrency)
are the primary references; the business rules themselves are catalogued in ADC's specifications guide.

### AssemblyReference, ClassReference
<a id="assemblyreference"></a><a id="classreference"></a>
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/AssemblyReference.cs` · Level 0 · class (static) + class

- **What it is**: the two assembly-marker types that give `typeof()`-based assembly scanning a stable handle on the `MMCA.ADC.Conference.Domain` assembly. No behavior, no state beyond the reflection handle.

| Type | File | Notes (what differs) |
|------|-----------|----------------------|
| `AssemblyReference` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/AssemblyReference.cs` | `static class` exposing `Assembly` (`typeof(AssemblyReference).Assembly`) and `AssemblyName` (`Assembly.GetName().Name ?? string.Empty`) |
| `ClassReference` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/AssemblyReference.cs` | a one-line empty `public class ClassReference { }`, a handle for APIs that want a *type* rather than an `Assembly` |

- **Depends on**: nothing first-party; only `System.Reflection`.
- **Concept introduced, the assembly-marker pattern.** `[Rubric §2, Design Patterns]` (assesses whether the patterns in use are idiomatic and solve a real problem): instead of hard-coding an assembly-name string, a scanner takes a `typeof(...)` from a type it knows lives in the target assembly, so renaming the assembly cannot silently break discovery. The Domain, Application, Infrastructure, and API projects of the Conference, Engagement, and Identity modules each ship this same pair (see the sibling pairs in [group-18 Conference.Application](group-18-conference-application.md#assemblyreference), [group-19 Conference.Infrastructure](group-19-conference-infrastructure.md#assemblyreference), and [group-20 Conference.API](group-20-conference-api-grpc.md#assemblyreference)), so registration and discovery code reads the same way in each of them. The Shared, UI, and Contracts projects do not have one. MMCA.Common ships the same pair in its own layers (for example `MMCA.Common/Source/Presentation/MMCA.Common.API/AssemblyReference.cs`), and its doc comment there records the split explicitly: `ClassReference` is the marker for the case where a *type* reference is needed for assembly scanning rather than an assembly reference.
- **Walkthrough**: `AssemblyReference.Assembly` is a `public static readonly Assembly`; `AssemblyName` is its short name, falling back to `string.Empty` when reflection returns null. `ClassReference` has no members at all.
- **Why it's built this way**: a `typeof()` handle is refactor-safe where a magic string is not, and a non-static `ClassReference` can be passed where a static class cannot. A C# static type is not a legal generic type argument, so a generic scanning API such as `services.ScanModuleApplicationServices<ClassReference>()` (used by the Application-layer sibling at `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`) needs the non-static form.
- **Where it's used**: the *Domain* pair has no call site in `MMCA.ADC/Source` today. The pairs that are actually consumed are the Application one (its `ClassReference`, in `Conference.Application/DependencyInjection.cs`), the Infrastructure one (its `AssemblyReference`, in the migrations project's `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/DesignTimeSQLServerDbContextFactory.cs` and in tests), and the framework's own (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`). The Domain pair keeps the four layers of the module parallel.
- **Caveats / not-in-source**: whether the convention is *enforced* (an architecture fitness rule requiring one pair per project) is not visible from these files; no test in `MMCA.ADC/Tests` references either type of the Domain pair.

---

### ConferenceCacheTags
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Caching` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Caching/ConferenceCacheTags.cs` · Level 0 · class (static)

- **What it is**: the Conference module's **output-cache vocabulary** in one place: the named policies the service host registers and the read controllers name, and the tags those policies attach and the write controllers evict (class doc comment). Eleven tag constants and twelve policy-name constants, all `public const string`, no behavior.
- **Depends on**: nothing (no `using` at all).
- **Concept introduced, the shared cache-tag catalog as a correctness contract.** `[Rubric §12, Performance & Scalability]` (assesses whether caching is deliberate, invalidated correctly, and bounded): tag-based output caching has a quiet failure mode that the doc comment names directly. A policy and an eviction that spell a tag differently fail silently, because the stale entry simply lives out its TTL; no exception, no log line. Declaring every tag and policy name once, and making both sides read the constant, turns that silent drift into a compile error. The mechanism itself (the policies, `[EvictOutputCache]`, the public-endpoint policy that caches despite an `Authorization` header) is framework infrastructure taught in G12 ([`EvictOutputCacheAttribute`](group-12-api-hosting-mapping.md#evictoutputcacheattribute), [`PublicEndpointOutputCachePolicy`](group-12-api-hosting-mapping.md#publicendpointoutputcachepolicy)) and decided in [ADR-026](https://ivanball.github.io/docs/adr/026-caching-strategy.html) and [ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html); this type is ADC's consumer-side catalog.
- **Walkthrough**
  - Tags: the broad `Conference = "conference"`, then one per read family in the `conference:{resource}` shape: `Events`, `Sessions` (which also covers reads that embed session data), `Speakers`, `Rooms`, `Categories`, `Questions`, `Sponsors`, `Partners`, and `Activities`. The eleventh, `BookmarkCounts = "conference:bookmark-counts"`, is narrower than a read family: it marks the per-session bookmark counts alone, so Engagement, which owns the counts, can drop that one entry when a bookmark changes and leave the cached session, speaker, and event reads (none of which embed a count) warm (doc comment).
  - Policy names: one public policy per read family, `EventsPolicy = "EventsCache"` through `ActivitiesPolicy = "ActivitiesCache"`, one for a single session's materials, `SessionAssetsPolicy = "SessionAssetsCache"`, which attaches the `Sessions` tag like `SessionsPolicy` but always reads fresh for a caller with a speaker id, and two short-lived ones, `NowNextPolicy` for the now-next snapshot and `BookmarkCountsPolicy` for the per-session bookmark counts. There is no policy on the built-in default semantics: every name in the catalog backs an ADR-040 public-endpoint policy (the materials one through a wrapper), and the permission-gated `SessionSelectionController` carries no output-cache attribute at all.
- **Why it's built this way**: the remarks record the eviction discipline. Every policy attaches the broad `Conference` tag, so every Conference read can be dropped at once, but no write evicts it: each write evicts exactly the specific tags whose cached reads embed data it changed (visibility included, so a publish evicts every event-scoped tag), because a root flush would empty the whole public read surface onto the database at once.
- **Where it's used**
  - Registration: the Conference service host registers every policy inside `ConfigureOutputCache` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`), each tagged with the broad `Conference` tag plus at least one specific tag. The family policies use `AddPublicEndpointPolicy` with a 5-minute TTL and the privileged-reader bypass list from [`ConferenceReadAudience`](#conferencereadaudience). `SessionAssetsPolicy` keeps that TTL and bypass list but is registered as a [`SessionAssetsOutputCachePolicy`](group-20-conference-api-grpc.md#sessionassetsoutputcachepolicy) around an explicit `PublicEndpointOutputCachePolicy`, so it can additionally bypass callers holding [`ConferencePermissions`](#conferencepermissions)`.SessionAssetsManage` and every caller whose token carries a speaker id: `SessionAssetsController`'s GET answers the first with the materials of sessions the public cannot see, and a session's own speaker the same way. `NowNextPolicy` takes a 60-second TTL and no bypass list, since its payload is published data identical for every role, and is tagged `Sessions`. `BookmarkCountsPolicy` takes a 60-second TTL with the bypass list and carries two specific tags, `Sessions` and `BookmarkCounts`: it is the only policy with the `BookmarkCounts` tag, and it keeps `Sessions` because a session write can change which sessions are publicly visible, and so what the count read answers.
  - Eviction: write endpoints name the tags in `[EvictOutputCache(...)]`; for example [`EventLifecycleController`](group-20-conference-api-grpc.md#eventlifecyclecontroller) evicts `Events`, `Sessions`, `Speakers`, `Rooms`, `Sponsors`, `Partners`, and `Activities` on publish (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventLifecycleController.cs`), and `Events`, `Sessions`, `Speakers`, `Categories`, `Rooms`, and `Questions` on a Sessionize refresh. Writes that never pass through a controller reach the cache by publishing [`OutputCacheEvictionRequested`](group-04-events-outbox.md#outputcacheevictionrequested), which the host's `AddOutputCacheEvictionHandler` evicts on arrival, with the TTLs as the backstop for a message that never lands. Two Conference handlers do this with the `Speakers` tag: [`UserRegisteredHandler`](group-18-conference-application.md#userregisteredhandler), after it links a new account to a speaker, and [`UserDeletedSpeakerErasureHandler`](group-18-conference-application.md#userdeletedspeakererasurehandler), after it erases a deleted account's speaker data.
  - Cross-service eviction: `BookmarkCounts` is the one tag here that another service requests. Engagement's [`UserSessionBookmarkCacheEvictionHandler`](group-22-engagement-module.md#usersessionbookmarkcacheevictionhandler) aliases the constant as `BookmarkCountsCacheTag` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/DomainEventHandlers/UserSessionBookmarkCacheEvictionHandler.cs`) and only raises a signal; [`BookmarkCacheEvictionProcessor`](group-22-engagement-module.md#bookmarkcacheevictionprocessor) then publishes the eviction request with that tag (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs`), at most once per 10-second pacing window per replica. The 60-second TTL stays as the backstop for a dropped message.
  - Reads: the Conference read controllers name the policy constants in one of two ways. The entity controllers (`EventsController`, `SessionsController`, `SpeakersController`, `RoomsController`, and their siblings) carry [`[PublicCachedReads(...)]`](group-12-api-hosting-mapping.md#publiccachedreadsattribute) on the class. Single actions carry `[OutputCache(PolicyName = ...)]`: the calendar and now-next actions, the session asset list, and the bookmark counts on [`SpeakerSessionsController`](group-20-conference-api-grpc.md#speakersessionscontroller).
- **Caveats / not-in-source**: the constants guarantee only that both sides spell a tag the same way; whether every write evicts every tag its change touches is a per-endpoint judgment the type cannot enforce.

---

### ConferencePermissions
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Authorization` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissions.cs` · Level 0 · class (static)

- **What it is**: the Conference module's **capability permission catalog**: the stable string identifiers its endpoints require through [`[HasPermission(...)]`](group-08-auth.md#haspermissionattribute) instead of role names. Eleven `manage` capabilities, one `link` capability, plus two curated groupings of them.
- **Depends on**: nothing first-party.
- **Concept reinforced, capability permissions over role names (the consumer side).** `[Rubric §11, Security]` (assesses whether authorization is expressed as fine-grained capabilities rather than coarse role checks scattered through controllers). This is ADC's use of the framework mechanism taught in [G08](group-08-auth.md) ([`IPermissionRegistry`](group-08-auth.md#ipermissionregistry), [`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute)) and decided in [ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html). The class doc comment states the two properties that make the catalog work: who-can-do-what is decided by the role-to-permission grants declared in [`ConferencePermissionGrants`](#conferencepermissiongrants) rather than by controller attributes, and the values are deliberately stable strings because they may end up inside tokens or logs.
- **Walkthrough**
  - Ten `public const string` capabilities named `EventsManage` = `conference:events:manage`, `SessionsManage`, `SpeakersManage`, `RoomsManage`, `CategoriesManage`, `QuestionsManage`, `SessionSelectionManage` = `conference:session-selection:manage`, `SponsorsManage` = `conference:sponsors:manage`, `PartnersManage` = `conference:partners:manage`, and `ActivitiesManage` = `conference:activities:manage`, plus an eleventh added under [ADR-123](https://ivanball.github.io/docs/adr/123-speaker-session-assets.html), `SessionAssetsManage` = `conference:session-assets:manage`. A twelfth, `SpeakersLink` = `conference:speakers:link`, is the one non-`manage` verb: its doc comment explains that linking the application user behind a speaker (BR-209) grants a speaker identity (the linked user then carries the speaker claim that unlocks raw session feedback, poll management and question moderation), so the compiled grants give it to Organizer only and it is deliberately absent from `ContentManagement` (a stored grant can still add it to another role). The `{module}:{resource}:{verb}` shape keeps the namespace collision-free across modules. `SessionAssetsManage`'s doc comment states the asymmetry that makes it necessary: a speaker needs no capability to manage the materials of a session they present, because the handlers accept them on the strength of the session's own speaker list, and this capability is what lets an organizer or content editor do the same for a session they do not present.
  - `All`: an `IReadOnlyList<string>` collection expression naming all twelve, for granting the entire capability set to a role in one line.
  - `ContentManagement`: the catalog-curation subset, `SessionsManage` + `SpeakersManage` + `CategoriesManage` + `SponsorsManage` + `PartnersManage` + `ActivitiesManage` + `SessionAssetsManage`. Its doc comment is the load-bearing part: a content-editor role holds these but *not* event structure, rooms, questions, session selection, or speaker-account linking, a distinction that capability checks express centrally and role checks cannot.
- **Why it's built this way**: a per-module catalog keeps each module's capability vocabulary self-contained (the Conference module can add a capability without touching Identity), and pairing the constants with named subsets makes the grants read declaratively at the registration site instead of as a hand-maintained string list. Adding a capability is then a two-line change: the constant, and its entry in whichever subsets should carry it, exactly the shape `SessionAssetsManage` followed when session assets shipped.
- **Where it's used**: the `[HasPermission(...)]` attributes on the Conference endpoints that change or administer data (public reads, the attendee feedback endpoints, the speaker update, and the session-asset endpoints carry none; the speaker update checks `SpeakersManage` in its action body, because a speaker may edit their own profile, and for session assets the handlers decide, because a speaker may manage the materials of a session they present), the commands and queries that repeat the check in the handler pipeline through [`IRequiresPermission`](group-05-cqrs-pipeline.md#irequirespermission), the management pages and navigation entries of `MMCA.ADC.Conference.UI` (`[HasPagePermission(...)]` and `RequiredPermission`), the session-assets output-cache policy in the Conference service's `Program.cs`, and the role-to-permission grants applied by [`ConferencePermissionGrants`](#conferencepermissiongrants): `Organizer` receives `[.. ConferencePermissions.All, AdministrationPermissions.ManageFeatures]` and `ContentEditor` receives `[.. ConferencePermissions.ContentManagement]`, all through [`RoleNames`](group-24-identity-module.md#rolenames).

---

### SessionDetails
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionDetails.cs` · Level 0 · record (sealed)

- **What it is**: every value an organizer can set on a [`Session`](#session), as one input record for `Session.Create` and `Session.Update`.
- **Depends on**: nothing first-party except the `RoomIdentifierType` alias.
- **Concept introduced, the required details record.** `[Rubric §15, Best Practices & Code Quality]` (assesses whether the code makes a mistake hard to write). Both calls store the whole record, so a value the caller forgot would be a silent reset. Every member is therefore `required`: leaving one out is a compile error, and a caller that means "no value" has to write `null`. Named members also keep two neighbors of the same type, such as `IsInformed` and `IsConfirmed`, from being swapped by position. [`EventDetails`](#eventdetails) does the same job for [`Event`](#event).
- **Walkthrough**: fourteen `required` `init` members and no methods. `Title` is the only non-nullable text. `Description`, `Status`, `LiveUrl`, `RecordingUrl`, `AccessibilityInfo`, and `ResourceLinks` are `string?`; `StartsAt` and `EndsAt` are `DateTime?`; `IsInformed`, `IsConfirmed`, `IsServiceSession`, and `IsPlenumSession` are `bool`; `RoomId` is nullable because a session may have no room yet. The session id and the `EventId` are not here: they are separate arguments of `Create`, and `Update` cannot change them.
- **Why it's built this way**: the record holds values and checks nothing. The rules stay in [`SessionInvariants`](#sessioninvariants), and the aggregate runs them before it assigns anything, so an invalid record never becomes an invalid session.
- **Where it's used**: built by [`SessionCreateRequestMapper`](group-18-conference-application.md#sessioncreaterequestmapper) and [`UpdateSessionHandler`](group-18-conference-application.md#updatesessionhandler) from the organizer's request, by [`SessionSyncStrategy`](group-18-conference-application.md#sessionsyncstrategy) when a session appears in the Sessionize feed for the first time (it passes `null` for the two organizer-owned texts), and by [`ConferenceModuleDbSeeder`](group-19-conference-infrastructure.md#conferencemoduledbseeder) for the sample sessions. `Session` also builds one from its own state inside `ApplySessionizeImport`.

---

### SessionizeSessionFields
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionizeSessionFields.cs` · Level 0 · record (sealed)

- **What it is**: the session fields that the Sessionize feed owns, as the input record for `Session.ApplySessionizeImport`.
- **Depends on**: nothing first-party except the `RoomIdentifierType` alias.
- **Concept introduced, field ownership as a type.** `[Rubric §4, Domain-Driven Design]` (assesses whether business rules live in the model). BR-48 says a refresh overwrites what the feed owns and leaves the organizer's own fields alone. The rule is expressed by what the record does not have: there is no `AccessibilityInfo` and no `ResourceLinks` member, so an import has no way to reach them.
- **Walkthrough**: twelve `required` `init` members, the same as [`SessionDetails`](#sessiondetails) without those two. Two of them have a special null: when the feed sends no `LiveUrl` or no `RecordingUrl`, `ApplySessionizeImport` keeps the stored link. The sync strategy also passes null, with a warning, for a feed link that is not an absolute http(s) URL within its length cap. Null in any other optional field clears it.
- **Why it's built this way**: with one shared record, the import would have to read the organizer's fields and pass them back unchanged, and forgetting one would erase it. A separate record moves that merge into the aggregate, where it is written once.
- **Where it's used**: built in production only by [`SessionSyncStrategy`](group-18-conference-application.md#sessionsyncstrategy), for a session that already exists. The `SessionizeImportTests` in the Domain test project pin the behavior: organizer fields survive, feed fields are replaced, a missing link keeps the stored one, and an invalid feed changes nothing.

---

### ConferencePermissionGrants
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Authorization` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferencePermissionGrants.cs` · Level 3 · class (static)

- **What it is**: the Conference module's registration-side counterpart to [`ConferencePermissions`](#conferencepermissions): the one place that applies the catalog to roles by calling `permissions.Grant(...)` against a [`PermissionRegistryBuilder`](group-08-auth.md#permissionregistrybuilder) (G08).
- **Depends on**: [`ConferencePermissions`](#conferencepermissions); [`RoleNames`](group-24-identity-module.md#rolenames) from the Identity module's Shared project (`MMCA.ADC.Identity.Shared.Authorization`); and `PermissionRegistryBuilder` plus [`AdministrationPermissions`](group-08-auth.md#administrationpermissions) from `MMCA.Common.Shared.Auth.Permissions` (G08).
- **Concept reinforced, the grant list as the one place role and capability meet.** `[Rubric §11, Security]`. `Apply(PermissionRegistryBuilder permissions)` is a single method with two grant lines: `Organizer` gets `[.. ConferencePermissions.All, AdministrationPermissions.ManageFeatures]` and `ContentEditor` gets `[.. ConferencePermissions.ContentManagement]`. Attendees hold no Conference capability at all, so attendee-facing endpoints are authenticated-only, a plain `[Authorize]` carrying no capability, as the summary comment states.
- **Walkthrough**: the remarks call out why the `ContentEditor` row is the one that earns the pattern its keep: the distinction between "can edit the catalog" and "can manage everything" lives in this one grant rather than scattered across per-endpoint `[Authorize(Roles = ...)]` lists, and `ConferencePermissions.ContentManagement` includes `SessionAssetsManage` ([ADR-123](https://ivanball.github.io/docs/adr/123-speaker-session-assets.html)), so a content editor can manage any session's materials without a separate grant. A speaker needs no grant at all: the handlers accept them on the strength of the session's own speaker list, data no role-to-permission table can express. The second remarks paragraph explains the extra Organizer entry: `AdministrationPermissions.ManageFeatures` is the gate on this service's feature-flag administration ([ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html)). It is named in the grant rather than folded into `ConferencePermissions.All` because it is the framework's constant, not ADC's, and `ContentEditor` never holds it, because flipping a kill switch is an operator decision.
- **Why it's built this way**: the class doc comment records the reason the map is a named type rather than a lambda inline in registration: two hosts apply the identical grants, Conference.Service to gate its own `[HasPermission(...)]` endpoints, and the token-minting Identity host so the access token it signs carries a `permission` claim per capability the caller's role holds. It lives in `Shared` because a grant map is a statement about the application's vocabulary, not one host's composition, and Shared is the only layer both hosts may reference; `SharedLayerTests` stays green despite the Identity reference because every `RoleNames` member is a `const` and leaves no reference in the compiled contract assembly. `ArgumentNullException.ThrowIfNull(permissions)` is a plain argument guard: `AddPermissions` creates the builder when none is registered yet and passes it in, so registration order cannot make it null.
- **Where it's used**: called from the Conference API's `DependencyInjection` during module registration and by the Identity host's token-minting path; the Conference [`AdminFeatureFlagsController`](group-20-conference-api-grpc.md#adminfeatureflagscontroller) points at this grant as the reason `ManageFeatures` reaches Organizer and never ContentEditor (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/FeatureFlags/AdminFeatureFlagsController.cs`). The sibling modules follow the identical shape, `IdentityPermissionGrants`, `EngagementPermissionGrants` and `NotificationPermissionGrants`, and the Identity service's [`TokenPermissionGrants`](group-24-identity-module.md#tokenpermissiongrants) composes across all of them when minting a token.

---

### ConferenceReadAudience
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Authorization` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Authorization/ConferenceReadAudience.cs` · Level 1 · class (static)

- **What it is**: the Conference module's **read-audience catalog**. One member, `PrivilegedRoles`, names the two roles that read the whole catalog: [`RoleNames`](group-24-identity-module.md#rolenames)`.Organizer` and `RoleNames.ContentEditor`. Everyone else (attendees, speakers, anonymous visitors) sees the public projection: accepted-or-unset sessions (BR-49), published events (BR-108), and their speakers (BR-239), exactly as the class doc comment states.
- **Depends on**: [`RoleNames`](group-24-identity-module.md#rolenames) from `MMCA.ADC.Identity.Shared.Authorization`, and nothing else; every `RoleNames` member is a `const`, so the compiled assembly carries no reference to Identity. That is why it can live in `Shared` and be referenced from the Blazor UI as easily as from the service host.
- **Concept introduced, the read audience as a thing distinct from the capability permission.** `[Rubric §11, Security]` (assesses fine-grained, data-scoped authorization rather than scattered coarse role checks). Two different questions get asked in this module, and this type answers only the second:
  - *"May this caller change X?"* is a **capability** question, answered by [`ConferencePermissions`](#conferencepermissions) and enforced per endpoint with [`[HasPermission(...)]`](group-08-auth.md#haspermissionattribute).
  - *"How much of the catalog may this caller see?"* is a **read-audience** question. It cannot be a per-endpoint attribute, because the answer changes the *rows* rather than the verdict: the same anonymous-allowed GET must return a narrower list. So the audience is declared once, here, and the read paths that narrow by role compare against it.

  The API-layer helper that wraps it spells the boundary out in its doc comment: the check is about read visibility, not authorization, and mutations stay gated by capability permissions that a role check must never stand in for (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Authorization/CurrentUserServiceExtensions.cs`). `[Rubric §12, Performance & Scalability]` applies for a less obvious reason: the same list drives the output-cache bypass introduced by [ADR-040](https://ivanball.github.io/docs/adr/040-authenticated-output-caching-for-public-reads.html), so this audience definition doubles as a cache-correctness invariant (see **Where it's used**).
- **Walkthrough**: one member. `PrivilegedRoles` is a `static IReadOnlyList<string>` initialized with a collection expression of the two role-name constants. There are no methods and no state; callers do the matching themselves with `Any(...)` over a role check (`IsInRole`, or `HasRole` in the Notification service).
- **Why it's built this way**: the remarks name the exact failure a single declaration prevents. The output-cache bypass list and the API-layer visibility checks must name the *same* roles; if the two lists drifted apart, a privileged caller's everything-inclusive response would land in a shared public cache entry and then be served to anonymous visitors. Declaring the audience once makes that drift impossible instead of merely unlikely. The second paragraph records what keeps the list at exactly two entries: a third, partially privileged audience would need its own cache key, so extending this list means revisiting the cache policies in the Conference service first.
- **Where it's used**: four places, one definition.
  - The Conference service host spreads it into `adminBypassRoles` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`) and hands that array to eleven named output-cache policies (`EventsCache`, `SessionsCache`, `SessionAssetsCache`, `SpeakersCache`, `RoomsCache`, `CategoriesCache`, `QuestionsCache`, `SponsorsCache`, `PartnersCache`, `ActivitiesCache`, `BookmarkCountsCache`). The comment directly above states the single-source-of-truth rule and its consequence: if the two lists ever named different roles, a privileged payload would be cached and served to the public. One policy deliberately takes no bypass list, `NowNextCache`, because its payload is identical for every role.
  - The API layer wraps it as the [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) extension `IsPrivilegedConferenceReader()` (`CurrentUserServiceExtensions.cs`), which the controllers use to decide whether to apply a public filter specification at all: `EventsController` picks `null` or a [`PublishedEventSpecification`](group-18-conference-application.md#publishedeventspecification) from it in `GetReadSpecificationAsync` and guards its exports with the same check (`AllowUnscopedExport`, `AuthorizeExport`), while `SessionsController`, `SpeakersController`, `SponsorsController`, `PartnersController`, `ActivitiesController`, `RoomsController`, `SessionSpeakersController`, `SessionCategoryItemsController`, `SpeakerCategoryItemsController`, and `EventSpeakersController` each expose it as a private `IsPrivileged` property. `SpeakerSessionsController` passes the answer into its bookmark-count query.
  - The Blazor UI reads it through one shared helper, `PublicReadAudience` (`.../MMCA.ADC.Conference.UI/Pages/Public/PublicReadAudience.cs`), which the public pages call when sizing their filters and detail views: `PublicSessionEventCatalog.cs`, `PublicSpeakerList.razor.cs`, `PublicEventList.razor.cs`, and `PublicEventDetail.razor.cs`; `PublicSpeakerDetail.razor.cs` reads the list directly.
  - The Notification service's [`LiveChannelJoinAuthorizer`](group-10-notifications.md#livechanneljoinauthorizer) compares the caller's roles with it when a client asks to join a live channel (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelJoinAuthorizer.cs`).

  The rows themselves are narrowed one layer up by [`PublicConferenceVisibility`](group-18-conference-application.md#publicconferencevisibility) and the public filter specifications built on it (G18).
- **Caveats / not-in-source**: case-insensitive role comparison is a property of `ICurrentUserService.IsInRole`, not of this type. Whether a given JWT actually carries one of these roles is decided by the Identity module and is not visible from this file.

---

### SessionAiScore
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionAiScore.cs` · Level 5 · class (sealed)

- **What it is**: an aggregate root holding the AI-generated score for one session across seven criteria (overall, topic relevance, description quality, novelty, actionable takeaways, depth or insight quality, credibility and experience), plus the model's free-text `Reasoning`, the `ModelUsed` identifier, and the `PromptVersion` of the scoring contract that produced the numbers. One live score per session.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) bound to `SessionAiScoreIdentifierType`, [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), and [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error) (G01). The alias resolves to `int` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`), per [ADR-048](https://ivanball.github.io/docs/adr/048-primitive-identifier-type-aliases.html).
- **Concept**: the private-constructor plus `static Result<T> Create` factory pattern was introduced in [G02](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype). What this type adds to the discussion is *where you validate machine output*. `[Rubric §4, DDD]` and `[Rubric §11, Security]` overlap here: the 1.0 to 10.0 range check runs inside the domain, so no caller can store an out-of-range score. It is the second line of defense: [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice) already clamps the model's numbers to that range and rounds them to one decimal before they get here. The `[IdValueGenerated]` attribute marks the identity as database-generated. Storing `ModelUsed` and `PromptVersion` on the row is the governance half of the same idea: the entity cannot tell whether a number is trustworthy, so it records exactly which model and which prompt contract produced it, per [ADR-111](https://ivanball.github.io/docs/adr/111-ai-session-scoring-governance.html).
- **Walkthrough**
  - `ReasoningMaxLength` is a `public const int` of 4000, the column width for `Reasoning`. Its doc comment states the policy: longer model output is truncated rather than rejected, because the text is display-only and refusing it would throw away a paid scoring call. [`SessionAiScoreConfiguration`](group-19-conference-infrastructure.md#sessionaiscoreconfiguration) reads the same constant for the column (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Sessions/SessionAiScoreConfiguration.cs`), so schema and entity share one number.
  - Eleven `private set` properties: the FK `SessionId`, seven `decimal` scores, the `Reasoning` / `ModelUsed` text, and `PromptVersion`. `decimal` rather than `double` stores a one-decimal score exactly, and the columns are `decimal(3, 1)` to match.
  - `PromptVersion` is a dated string in the shape `yyyy-MM-dd.N`, stored beside `ModelUsed` so a row says which reviewer brief produced it: a prompt revision re-bases every number the dashboard shows, and without the column nothing on the row records which rules applied. Rows written before the column existed carry `legacy`.
  - The EF parameterless constructor seeds `Reasoning`, `ModelUsed` and `PromptVersion` to `string.Empty`, satisfying non-nullable reference types without an `= null!` escape hatch.
  - `Create`: takes the seven scores plus `reasoning`, `modelUsed` and `promptVersion`, combines seven `EnsureScoreInRange` checks through `Result.Combine` so a caller sees *every* out-of-range field at once rather than the first; on failure it returns `Result.Failure<SessionAiScore>(result.Errors)`, otherwise it constructs with `Id = default`, leaves identity to the database, and assigns `Reasoning` through `TruncateReasoning`.
  - There is no `Update` method: `Create` is the only public way to set a score, so every property keeps the value it was created with. A re-score replaces the row rather than mutating it (see Caveats).
  - `TruncateReasoning`: a private expression-bodied helper that cuts the text to `ReasoningMaxLength` with a range slice (`reasoning[..ReasoningMaxLength]`) and returns shorter text unchanged. `Create` is its one caller, and since `Create` is the only write path, an over-long reasoning string can never reach the column.
  - `EnsureScoreInRange`: a private helper using the C# relational pattern `score is >= 1.0m and <= 10.0m`, applied once per criterion inside `Create`, so the range is written in one place. The failure carries the stable code `SessionAiScore.OutOfRange` and a message built with `string.Create(CultureInfo.InvariantCulture, ...)` so a machine-readable diagnostic does not change shape with the request culture.
  - Note the asymmetry between numbers and text: an out-of-range score fails the whole call, while an over-long `Reasoning` is silently truncated, and `PromptVersion` and `ModelUsed` are stored as given. The entity judges the numeric range, clamps the display text to its column, and records the provenance strings without judging them.
  - No domain events are raised anywhere in this file: there is no `AddDomainEvent` call, because no other module reacts to a score change.
- **Why it's built this way**: range validation belongs to the domain because it is a statement about what a score *is*, not about who asked for one. Keeping the check in one private helper that the single factory applies to all seven criteria means a future range change is made once and covers every score. Having no in-place mutator at all means there is no second write path for that check to be forgotten on.
- **Where it's used**: created by the scoring pass ([`SessionScoringRunner`](group-18-conference-application.md#sessionscoringrunner), `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/SessionScoringRunner.cs`, passing `aiScoringService.ModelId` and `aiScoringService.PromptVersion` as the provenance pair, and persisting through the repository resolved on a fresh scope's unit of work inside `ReplaceScoreAsync`), invoked from the internal-command handler [`ScoreEventSessionsInternalCommandHandler`](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler) (ADR-114), read back by the organizer dashboard ([`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), `.../GetSessionSelectionDashboard/GetSessionSelectionDashboardHandler.cs`), configured by [`SessionAiScoreConfiguration`](group-19-conference-infrastructure.md#sessionaiscoreconfiguration) in Infrastructure, projected as [`SessionAiScoreDTO`](#sessionaiscoredto), and rendered by the organizer page [`SessionSelectionAiScores`](group-21-conference-ui.md#sessionselectionaiscores).
- **Caveats / not-in-source**: re-scoring never edits an existing score; the entity offers no operation that could. The runner replaces a session's score with a delete-then-add pair (`ExecuteDeleteAsync` then `AddAsync`) inside one transaction in `ReplaceScoreAsync`, called in the same step that writes the new score. Its comment justifies this by partial-failure behavior: N sequential paid model calls follow, so a run that dies partway through has replaced only what it actually re-scored, a session whose call or save failed keeps the score it already had, and the unique filtered index on `SessionId` keeps at most one live row either way. A score row is therefore write-once: created by `Create`, later removed by the next pass's delete, never updated.

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

---

### SessionInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs` · Level 6 · class (static)

- **What it is**: the invariant-rule library for the [`Session`](#session) aggregate and its children: title validity, optional-text max lengths, answer-value validity, a not-a-service-session guard (BR-91), status eligibility for engagement actions (BR-49), a scheduled-window guard (BR-16), and an end-after-start check (BR-122). It also owns the reserved manual id range for sessions that never came from Sessionize.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants), [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error), [`SessionStatuses`](#sessionstatuses) and [`SessionDTO`](#sessiondto) from `MMCA.ADC.Conference.Shared.Sessions`, and [`QuestionDTO`](#questiondto) from `MMCA.ADC.Conference.Shared.Questions`.
- **Concept**: the static-invariant-class pattern (methods returning [`Result`](group-01-result-error-handling.md#result), composed with `Result.Combine`) was introduced for the framework in [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants). `[Rubric §4, Domain-Driven Design]`: the rules live in the domain, not in handlers, validators, or the database.

  **The interesting detail here is which direction the constants flow.** `[Rubric §15, Best Practices & Code Quality]` (assesses whether a single change stays a single edit). Every length constant on this class is an alias for a constant on a Shared DTO, seven of them on [`SessionDTO`](#sessiondto) (`public const int TitleMaxLength = SessionDTO.TitleMaxLength;`) and the answer-value width on [`QuestionDTO`](#questiondto). The class doc comment explains the direction: the numbers live on the DTO, "the lowest layer the UI can also reach, so markup and domain validation cannot drift apart". A Blazor `MaxLength` attribute, an EF `HasMaxLength(...)` call, and a domain length check therefore all resolve to one literal. Domain does not depend on Application here; `Conference.Shared` sits beneath both, so `[Rubric §3, Clean Architecture]` is preserved rather than bent.
- **Walkthrough**
  - **Length constants**: `TitleMaxLength`, `DescriptionMaxLength`, `StatusMaxLength`, `AccessibilityInfoMaxLength`, `ResourceLinksMaxLength`, `LiveUrlMaxLength`, and `RecordingUrlMaxLength` all forward to their `SessionDTO` counterparts, whose literals are 500, 8000, 100, 500, 2000, 2000, and 2000 respectively (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionDTO.cs`). `AnswerValueMaxLength` forwards to `QuestionDTO.AnswerValueMaxLength`, the literal 4000 (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs`): the answer value is a child-entity field with no counterpart on `SessionDTO`, so its number lives on the question contract the answers respond to. No length literal is declared on this class.
  - **Reserved id range**: `ManualIdRangeStart` = `999_999_000` and `ManualIdRangeEnd` = `999_999_999`, both `static readonly SessionIdentifierType`. The doc comment encodes the design decision behind them: session ids are app-assigned because the int PK *is* the Sessionize id, so ids for sessions never imported from Sessionize (organizer-created and seeded samples) sit above any real Sessionize id and never collide. It mirrors [`QuestionInvariants`](#questioninvariants).
  - `EnsureTitleIsValid`: combines a not-empty and a max-length check from `CommonInvariants`, each tagged with a stable error code (`Session.Title.Empty`, `Session.Title.TooLong`) and the caller's `source` string for tracing.
  - `EnsureOptionalTextLengthsAreValid`: one call validating description, status, live URL, recording URL, accessibility info, and resource links against their constants. Its doc comment gives both reasons it exists: oversize input should fail as a domain validation error rather than as a database constraint violation, and the URL fields are length-checked only because the values are stored as opaque strings for Sessionize compatibility.
  - `EnsureAnswerValueIsValid`: the not-empty plus max-length pair for [`SessionQuestionAnswer.AnswerValue`](#sessionquestionanswer), coded `SessionQuestionAnswer.AnswerValue.Empty` / `.TooLong`.
  - `EnsureNotServiceSession`: delegates to `CommonInvariants.EnsureFlagIsFalse` and fails with `Session.IsServiceSession` when the session is a service slot such as lunch or a break (BR-91), which is how bookmarking, feedback, and the live layer are kept off non-content sessions.
  - `EnsureStatusIsEligible`: delegates to [`SessionStatuses.IsEligible`](#sessionstatuses) and turns a false into a `Session.StatusIneligible` error carrying the offending status in its message. The in-memory allow-list stays in the Level 0 catalog. The public-read filter, [`PublicSessionStatusSpecification`](group-18-conference-application.md#publicsessionstatusspecification), restates the same rule as an expression, because a compiled method does not translate to SQL.
  - `EnsureIsScheduled`: requires both `startsAt` and `endsAt` to have a value before a time-gated action such as feedback submission (BR-16). When either is missing it fails with `Session.NotScheduled`, and the error `target` names whichever bound is absent (`endsAt` when only the start is set, otherwise `startsAt`).
  - `EnsureEndsAtIsAfterStartsAt`: a single expression delegating to the nullable overload of `CommonInvariants.EnsureEndIsAfterStart` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`). An open range (either value null, meaning not yet scheduled) passes; when both are set, `endsAt <= startsAt` fails with `Session.Duration.Invalid` targeting `endsAt`, so a zero-duration session is rejected as firmly as an inverted one (BR-122). This is the strict sibling of the `EnsureEndIsNotBeforeStart` that [`ActivityInvariants`](#activityinvariants) uses, where a zero-length range is allowed.
- **Why it's built this way**: sharing the length constants between the DTO, the EF configuration, and the domain check keeps markup, schema, and rule in lockstep, and expressing each rule as a `Result`-returning function makes them composable: [`Session`](#session) combines three of them in one private `Validate` and reports all failures together.
- **Where it's used**: the private `Validate` behind [`Session.Create`, `Update`, and `ApplySessionizeImport`](#session), [`SessionQuestionAnswer.Create` / `UpdateAnswer`](#sessionquestionanswer), the application-layer session validators (G18), and the EF entity configurations for column lengths (G19, [`SessionConfiguration`](group-19-conference-infrastructure.md#sessionconfiguration)).
- **Caveats / not-in-source**: `EnsureNotServiceSession`, `EnsureStatusIsEligible`, `EnsureIsScheduled`, and the two `ManualIdRange*` values have no caller in the Domain project; their consumers are in the Application layer and, for the id range, also the seeder, so their call sites are covered in G18 and G19.

---

### Session
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs` · Level 8 · class (sealed partial)

- **What it is**: one of the two richest aggregate roots in the Conference module, with [`Event`](#event). `Session` owns three child collections ([`SessionSpeaker`](#sessionspeaker), [`SessionCategoryItem`](#sessioncategoryitem), [`SessionQuestionAnswer`](#sessionquestionanswer)) and coordinates their whole lifecycle: creation, update, restore, cascade soft-delete, and a domain event for every structural change. Session ids are Sessionize-assigned, not database-generated. The class is split over two files: `Session.cs`, and `Session.Feedback.cs` for the attendee-feedback operation.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) bound to `SessionIdentifierType`, [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions) (the `TryResolveId` extension), [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error); the sibling entities [`Event`](#event) and [`Room`](#room) as reference navigations; [`SessionInvariants`](#sessioninvariants); the two input records [`SessionDetails`](#sessiondetails) and [`SessionizeSessionFields`](#sessionizesessionfields); the integration event [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted); its three children and their domain events [`SessionChanged`](#sessionchanged), [`SessionSpeakerChanged`](#sessionspeakerchanged), [`SessionCategoryItemChanged`](#sessioncategoryitemchanged), [`SessionQuestionAnswerChanged`](#sessionquestionanswerchanged).
- **Concept introduced, the aggregate root as consistency boundary.** `[Rubric §4, Domain-Driven Design]` (assesses aggregates with a single transactional boundary and correct child lifecycle management). An **aggregate root** is the only entry point for mutations inside its boundary: nothing outside `Session` constructs or removes a `SessionSpeaker`, every such operation goes through `Session.AddSessionSpeaker` / `RemoveSessionSpeaker`. Three guarantees follow at once:
  - **Cross-child invariants have a home.** `AddSessionSpeaker` rejects a duplicate live speaker and `AddSessionCategoryItem` rejects a duplicate live category item. Neither check could live on the child, which cannot see its siblings.
  - **Event emission is not optional.** Every structural change raises a domain event without the aggregate knowing who listens. No handler in ADC listens to the `*Changed` events of this class today, so [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor) writes no outbox row for them. What reaches another module through the outbox ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)) is the integration event [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted). `[Rubric §6, CQRS & Event-Driven]`.
  - **Cascade soft-delete is domain behavior.** `Delete()` soft-deletes every active child before raising `SessionChanged(Deleted)`, implementing BR-55 in the model rather than through a database cascade or handler glue.

  The private constructors plus the `static Result<Session> Create` factory are what make that boundary real: there is no way to obtain a `Session` that skipped validation or the creation event.

  **A second concept lands here too: the change trail.** The class is marked [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity), and the class doc comment gives the reason in business terms: sessions are written by organizers *and* overwritten by the Sessionize sync, so "what changed this title, room, or time slot, and was it a person or the importer" is a question that actually gets asked, and only a change history answers it. `[Rubric §13, Observability & Operability]`: audit stamps say who touched the row last, the trail says what the sequence was.

  **A third: the framework owns the child-collection mechanics.** `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`. Delete, restore, and remove-by-id are not hand-rolled loops here; they call four `protected static` helpers on the base class, `DeleteChildren`, `RestoreChild`, `RemoveChildOrNotFound`, and `GetChildOrNotFound` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`). The split is deliberate and documented at the helper: the helper owns the mechanics, and the aggregate method owns the meaning, so the caller still decides which domain event to raise and what it carries.
- **Walkthrough**
  - **Scalar properties**: fifteen `private set` fields. `Title` is the only non-nullable text; `Status` is free text imported from Sessionize; the booleans `IsInformed` / `IsConfirmed` track the speaker-communication workflow, and `IsServiceSession` / `IsPlenumSession` classify the slot. `LiveUrl` and `RecordingUrl` are `string?`, not `Uri`, for Sessionize compatibility. `EventId` and `RoomId` are scalar FKs, the latter nullable because a session may not have a room yet.
  - **Reference navigations**: `Event?` and `Room?` are `[Navigation]`-tagged with a `private set`, and the class declares no setter method for either: the attribute is what [`NavigationMetadataProvider`](group-11-navigation-populators.md#navigationmetadataprovider) (G11) reads to build the include list for a query. The `Event` doc comment notes it exists for query filtering (BR-132). The private setter means no handler can assign either navigation by property syntax.
  - **`Duration`**: an `int?` in whole minutes, a persisted `private set` property rather than a computed one. The remarks explain why: the sessions grid sorts on it, and the SQL Server provider does not translate the subtraction of two `DateTime` values into an `ORDER BY`. On SQL Server the column is a stored computed column over `StartsAt` and `EndsAt`, so the database keeps it true; the domain assigns the identical value through the private `CalculateDuration(startsAt, endsAt)` helper in `Apply`, so an unsaved session answers the duration question as a loaded one does. The two agree for times on a whole minute: the column counts minute boundaries (`DATEDIFF`), while the helper truncates the elapsed minutes.
  - **Child collections**: three `private readonly List<T>` fields exposed as `IReadOnlyCollection<T>` through `.AsReadOnly()`. `SessionSpeakers` and `SessionCategoryItems` carry `[Navigation(IsCollection = true)]`. `SessionQuestionAnswers` deliberately does **not**, and its remarks are worth reading in full: the collection grows with attendance rather than with the schedule, the hottest public reads (the session grid, session detail, the speaker dashboard) never render it, and it is the one child collection here that is not public data, since its dedicated controller is authenticated and scopes rows per caller while `GET /sessions?includeChildren=true` is anonymous. Handlers that genuinely need the answers pass an explicit `includes:` list. `[Rubric §12, Performance & Scalability]` and `[Rubric §11, Security]` in one attribute that is absent.
  - **`Validate` and `Apply`**: the two private methods every full write shares. `Validate` combines `EnsureTitleIsValid`, `EnsureEndsAtIsAfterStartsAt`, and `EnsureOptionalTextLengthsAreValid`, so all validation failures surface together. `Apply` is the one place the values of a [`SessionDetails`](#sessiondetails) are assigned, including `Duration` and the normalized `Status`; the private state constructor calls it too, so a created and an updated session cannot treat a field differently.
  - **`Create(id, eventId, details)`**: runs `Validate`, then resolves the key through `typeof(Session).TryResolveId(id, out var resolvedId, out var idError)`. `Session` carries no `[IdValueGenerated]` attribute, so the supplied Sessionize id is required: a missing one comes back as an invariant failure in the returned `Result<Session>` rather than a null dereference (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`), and on success the factory assigns `Id = resolvedId`. The same call in a database-generated entity ignores the supplied id and resolves `default`. It ends by raising `SessionChanged(Added)`.
  - **Status normalization**: the private `NormalizeStatus` turns a null, empty, or whitespace status into `null`, and `Apply` routes `Status` through it. The doc comment gives the reason: a blank string would read as a set-but-unknown status, dropping the session out of the eligible set ([`SessionStatuses`](#sessionstatuses)) and off the public schedule, so a cleared status is stored as "no status". `Validate` checks the length of the raw status first; it is normalized only on assignment.
  - **`Update(details)`**: `Validate`, then `Apply`, then `SessionChanged(Updated)`. It stores the whole record, so a null in `details` clears the field. `EventId` is not part of the record: a session does not move between events.
  - **`ApplySessionizeImport(feed)`**: the re-import path. It copies the session's current details, replaces only the fields that [`SessionizeSessionFields`](#sessionizesessionfields) carries (BR-48), and runs the same `Validate` and `Apply` before raising `SessionChanged(Updated)`. `AccessibilityInfo` and `ResourceLinks` belong to the organizer and keep their stored values. A feed without a live or recording link also keeps the stored one.
  - **`UnassignRoom`**: clears `RoomId` and leaves every other field alone. Its doc comment names the caller's reason (O-60): when a room is removed from the event, a session still pointing at it would fail room re-validation on every later edit. It is a no-op returning success when `RoomId` is already null; otherwise it raises `SessionChanged(Updated)`. The consumer is `RemoveRoomHandler` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RemoveRoom/RemoveRoomHandler.cs`).
  - **`Delete`**: one `Result.Combine` over three `DeleteChildren<TChild, TChildId>` calls and `base.Delete()`, then `SessionChanged(Deleted)` only when the whole combine succeeded. Combine reports every failure instead of stopping at the first. All four calls run before the results are combined, so after a failure the other rows can already be flagged in memory; the method returns the failure and raises no event. The helper itself skips children that are already deleted, so a child removed earlier does not fail the delete of its parent.
  - **Child mutation methods**: for speakers `AddSessionSpeaker`, `RestoreSessionSpeaker`, and `RemoveSessionSpeaker`; for category items `AddSessionCategoryItem`, `RestoreSessionCategoryItem`, and `RemoveSessionCategoryItem`; for question answers `AddSessionQuestionAnswer`, `UpdateSessionQuestionAnswer`, and `RemoveSessionQuestionAnswer`. Each delegates to the child's own `Create` / `UpdateAnswer` or to a base helper, mutates the private list, and raises the child-specific `*Changed` event. The add, update, and remove methods unwrap the `Result<T>` these calls return with `TryGetValue(out var ...)`, the [`Result`](group-01-result-error-handling.md#result) accessor (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`) that tests success and binds the value in one step, so no method dereferences `.Value!` after a separate failure check. The two restore methods need no value and only test `IsFailure`.
  - **`SubmitFeedbackAnswer(questionId, answerValue, userId, submittedOn)`** (in `Session.Feedback.cs`): the attendee path. It adds the answer through `AddSessionQuestionAnswer` and, on success, raises [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted), so the answer and its announcement commit together. A changed answer goes through `UpdateSessionQuestionAnswer` and is not announced again. The caller is [`BatchAddSessionQuestionAnswersHandler`](group-18-conference-application.md#batchaddsessionquestionanswershandler).
  - **The restore path** is the interesting one. It takes the join *instance* rather than an id, because a soft-deleted row is excluded by the global query filter and so must be resolved by the caller (remarks). It hands the instance to `RestoreChild<...>` along with the aggregate's own error code, `"Session.Speaker.NotDeleted"` or `"Session.CategoryItem.NotDeleted"`; the helper refuses a not-deleted candidate, calls the child's `Reactivate()`, and re-adds it to the list only if absent. The aggregate then raises `SessionSpeakerChanged(Added)` because the association re-enters the visible set. BR-135: an association that reappears in the Sessionize feed is reactivated rather than duplicated by a second row.
  - **Removal**: each calls `RemoveChildOrNotFound<TChild, TChildId>` and, on success, raises the matching `*Changed(Deleted)` event with the removed child's id. A missing or already-deleted id yields a `NotFound` failure from the helper rather than a null reference.
  - **Lookup helper**: a single private `GetSessionQuestionAnswerOrNotFound` routing through the base `GetChildOrNotFound<TChild, TChildId>`, used only by `UpdateSessionQuestionAnswer`. The other two children have no update path, so they need no lookup wrapper.
  - **No populator-only setters.** The class declares no `SetEvent`, `SetRoom`, or `SetSession*` method: nothing on `Session` exists solely for query-side population, so every public mutator is a domain operation on the command path.
- **Why it's built this way**: the aggregate boundary makes atomicity natural, one `SaveChangesAsync` commits the session and all of its children together, and the integration event raised on the aggregate goes into the outbox in that same transaction. `[Rubric §29, Resilience & Business Continuity]`: cascade soft-delete keeps children from surviving in a live-but-unreachable state after their parent is gone, the policy recorded in [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).
- **Where it's used**: the central Conference entity. Persisted through [`SessionConfiguration`](group-19-conference-infrastructure.md#sessionconfiguration) and the repositories (G19), read as [`SessionDTO`](#sessiondto) through the query services, and mutated by the Session command handlers (G18); its ids and eligibility rules are consumed cross-service by Engagement through the bookmark and live-validation contracts.

---

### SessionCategoryItem
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionCategoryItem.cs` · Level 8 · class (sealed)

- **What it is**: the join entity linking a [`Session`](#session) to a [`CategoryItem`](#categoryitem), with database-generated identity (`[IdValueGenerated]`). A child of the `Session` aggregate.
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) bound to `SessionCategoryItemIdentifierType`, [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions), [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), [`Result`](group-01-result-error-handling.md#result), and [`Session`](#session) as the back-reference.
- **Concept introduced, the join entity.** `[Rubric §4, DDD]`: rather than letting EF create a raw join *table*, a many-to-many association is modeled as a domain entity, so it carries its own identity, audit fields, and soft-delete state, and participates in domain events through the owning aggregate. All three `Session` children share this shape and differ only in the FK they carry, whether they hold a payload, and whether they can be reactivated.
- **Walkthrough**: `CategoryItemId` (`private set`); the `Session?` back-navigation (`[Navigation]` with a `private set` and no setter method); `SessionId`, an ordinary mapped FK column, get-only because only EF Core fills it, when it loads the row or when it saves a child added to the parent's list. Two constructors: the EF parameterless one and a private assigning one. `Create(id?, categoryItemId)` resolves the key through `typeof(SessionCategoryItem).TryResolveId(...)`; the type is database-generated, so a supplied id is ignored and `Id` is assigned `default` for the database to fill. It performs no payload validation, because the association is structurally always valid, and for a generated type the id guard cannot fail, so it returns `Result.Success`. `Reactivate()` is the `IReactivatable` implementation and simply exposes the protected base `Undelete()` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`) to the framework's `RestoreChild` helper; its doc comment explains why the join is reactivated rather than re-created when an association reappears in the Sessionize feed (BR-135).
- **Where it's used**: managed exclusively through [`Session.AddSessionCategoryItem` / `RestoreSessionCategoryItem` / `RemoveSessionCategoryItem`](#session), and projected as [`SessionCategoryItemDTO`](#sessioncategoryitemdto).

---

### SessionQuestionAnswer
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionQuestionAnswer.cs` · Level 8 · class (sealed)

- **What it is**: a child entity of [`Session`](#session) storing the answer to a [`Question`](#question) for that session. Database-generated identity (`[IdValueGenerated]`).
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) bound to `SessionQuestionAnswerIdentifierType`, [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions), [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), [`Result`](group-01-result-error-handling.md#result), [`Session`](#session), [`SessionInvariants`](#sessioninvariants), and [`QuestionInvariants`](#questioninvariants).
- **Concept**: the same join-entity shape as [`SessionCategoryItem`](#sessioncategoryitem), with two differences that matter. It carries a validated payload, so unlike its two siblings its `Create` can fail; and it does **not** implement [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable) (both siblings do), so it can never be passed to the framework's `RestoreChild` helper. A deleted answer is therefore re-created as a new row rather than resurrected, on the attendee path and in the Sessionize import alike. `[Rubric §4, DDD]`.
- **Walkthrough**: `QuestionId` and `AnswerValue`, the computed `HasErasableText`, the `Session?` navigation (`[Navigation]` with a `private set` and no setter method), and the get-only `SessionId`. The EF constructor seeds `AnswerValue` to `string.Empty`; the private assigning constructor sets `QuestionId` and `AnswerValue`. `Create(id?, questionId, answerValue)` validates through `SessionInvariants.EnsureAnswerValueIsValid` before touching identity, then applies the same `TryResolveId` guard as its siblings and assigns `Id = resolvedId`. `UpdateAnswer(answerValue)` re-runs the identical invariant and mutates the field, so an update cannot bypass a rule that creation enforced.
- **Account erasure** (GDPR right to be forgotten): `HasErasableText` delegates to `QuestionInvariants.IsErasableAnswerText` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs`), which is false for a value already equal to the `ErasedAnswerValue` sentinel `"[deleted]"` and for a valid rating, and true for any other text. `EraseAnswerText()` overwrites `AnswerValue` with that sentinel only when `HasErasableText` holds, so it is idempotent and a redelivered erasure finds nothing left to write. The doc comment ties the method to section 11 of the repo's `PRIVACY.md` and keeps it deliberately separate from the soft delete the parent aggregate performs: only the erasure is irreversible, and the row survives (anonymize-in-place, [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)). The caller is [`UserDeletedFeedbackHandler`](group-18-conference-application.md#userdeletedfeedbackhandler), which reads `HasErasableText` to decide whether the row changed before calling `EraseAnswerText()`.
- **Where it's used**: managed through [`Session.AddSessionQuestionAnswer` / `UpdateSessionQuestionAnswer` / `RemoveSessionQuestionAnswer`](#session), added on the attendee path through `Session.SubmitFeedbackAnswer`, added or updated by the Sessionize import in [`SessionSyncStrategy`](group-18-conference-application.md#sessionsyncstrategy), and exposed as [`SessionQuestionAnswerDTO`](#sessionquestionanswerdto) through a dedicated authenticated controller (G20).

---

### SessionSpeaker
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionSpeaker.cs` · Level 8 · class (sealed)

- **What it is**: the join entity linking a [`Session`](#session) to a [`Speaker`](#speaker), with database-generated identity (`[IdValueGenerated]`).
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) bound to `SessionSpeakerIdentifierType`, [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions), [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), [`Result`](group-01-result-error-handling.md#result), and [`Session`](#session).
- **Concept**: the same join-entity pattern as [`SessionCategoryItem`](#sessioncategoryitem), and the thinnest of the three (a single `SpeakerId` payload). Its value as a teaching example is where the *uniqueness* rule is not: the duplicate-speaker invariant lives in [`Session.AddSessionSpeaker`](#session), not here. A rule that spans a collection belongs to the aggregate root that owns the collection, because the child can only see itself. `[Rubric §4, DDD]`.
- **Walkthrough**: `SpeakerId`, the `Session?` navigation (`[Navigation]` with a `private set` and no setter method), the get-only `SessionId`, the EF and assigning constructors. `Create(id?, speakerId)` only resolves identity through the `TryResolveId` guard and assigns `Id = resolvedId`; the type is database-generated, so the guard cannot fail and the factory always succeeds. `Reactivate()` forwards to the protected base `Undelete()` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`); its doc comment records the BR-135 rationale, that the row carries the Sessionize-assigned speaker id, so a returning association is reactivated rather than duplicated.
- **Where it's used**: managed through [`Session.AddSessionSpeaker` / `RestoreSessionSpeaker` / `RemoveSessionSpeaker`](#session); its projection [`SessionSpeakerDTO`](#sessionspeakerdto) carries only the ids of the row, the session, and the speaker, so a page that shows a speaker's name reads the speaker separately.

### EventLiveInfo
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.Live` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/EventLiveInfo.cs` · Level 0 · record (sealed)

- **What it is**: an immutable snapshot of one event's live-window facts: whether the event is published, and the UTC start and (exclusive) end of its live window, plus two optional display facts (the event's name and first day). It is what the Engagement live layer reads to decide "is this conference happening right now" without ever touching Conference's [`Event`](#event) aggregate.
- **Depends on**: nothing first-party (BCL `bool`/`DateTime`/`DateOnly`/`string` only).
- **Concept introduced, the cross-module live-window snapshot.** `[Rubric §7, Microservices Readiness]` (assesses whether a module exposes a small, stable contract instead of leaking its internal entities across a boundary): rather than shipping the whole `Event` entity to another module (or, after extraction, another process), Conference does the time-zone arithmetic once, server-side, and hands back plain values. The consumer then compares them against `DateTime.UtcNow` with **no** time-zone logic of its own (doc comment). The window is derived from the event's `StartDate`/`EndDate` and its IANA time zone: start is `StartDate` at 08:00 local (`CurrentEventSelector.DayOneStartLocalTime`), end (exclusive) is `EndDate + 1 day` at 00:00 local, both converted to UTC. `[Rubric §9, API & Contract Design]` (a narrow, purpose-built contract) also applies: this record carries what a consumer needs to gate a live feature, plus the two display facts the ticket-invite email needs, and nothing more.
- **Walkthrough**: a positional `sealed record` with three required parameters, `IsPublished` (`bool`), `LiveWindowStartUtc` and `LiveWindowEndUtc` (both `DateTime`, the end being exclusive), followed by two optional ones: `Name` (`string`, defaulting to `""`) and `StartDate` (`DateOnly`, the event's first day in its own time zone, defaulting to `default`). The doc comment explains why those two are optional and last: they are display facts read by Engagement's ticket-holder invites (BR-270) for the email subject and body, and a payload from a peer that predates them reads as the empty name and the default date, which a consumer that needs them treats as unavailable. There is no behavior: the type is a pure value carrier, and being a `record` it gets structural equality for free.
- **Why it's built this way**: keeping the "when is an event live" definition in the owning module and putting only UTC instants on the wire means the rule lives in exactly one place, and the contract itself is time-zone-free. Consumers cannot drift from the canonical window because they never recompute it.
- **Where it's used**: produced by the real [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) (Conference.Application) behind [`IEventLiveValidationService.GetEventLiveInfoAsync`](#ieventlivevalidationservice) with the event's `Name` and `StartDate` filled in, and across the process boundary by the [`EventLiveValidationServiceGrpcAdapter`](group-20-conference-api-grpc.md#eventlivevalidationservicegrpcadapter), which carries the name and start date over the wire. The display facts have three readers. [`SendTicketInvitesHandler`](group-22-engagement-module.md#sendticketinviteshandler) fails when the name is blank or the start date is the default, and otherwise names the event from them in the invite. [`PendingTicketInvitationService`](group-22-engagement-module.md#pendingticketinvitationservice) makes the same check and answers nothing when it fails. [`EventClock`](group-22-engagement-module.md#eventclock) derives the event's UTC offset from `StartDate` and `LiveWindowStartUtc` for the ticket insights, and falls back to UTC when the date is missing. The Engagement event-wide [`LivePoll`](group-23-engagement-live-layer.md#livepoll) paths read the rest: [`CreateLivePollHandler`](group-23-engagement-live-layer.md#createlivepollhandler) reads `IsPublished` (BR-222) through [`LiveScopeGate`](group-22-engagement-module.md#livescopegate), the short-lived memo that also serves the vote, open-poll and poll-result paths, and [`OpenLivePollHandler`](group-23-engagement-live-layer.md#openlivepollhandler) reads the two window bounds. [`CheckInProcessor`](group-22-engagement-module.md#checkinprocessor) fetches it for an event-scope check-in and rejects an unpublished event. The two roster imports ([`ImportTicketRosterHandler`](group-22-engagement-module.md#importticketrosterhandler) and [`StartTicketRosterImportHandler`](group-22-engagement-module.md#startticketrosterimporthandler)) use the lookup only to confirm that the event exists. Outside Engagement, the Notification service's [`LiveChannelJoinAuthorizer`](group-10-notifications.md#livechanneljoinauthorizer) reads the published flag.

---

### QuestionModerationDefault
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.Live` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/QuestionModerationDefault.cs` · Level 0 · enum

- **What it is**: a two-value enum naming the initial status a newly submitted attendee question receives for an event's live Q&A (BR-233): `Pending` (queued for a moderator) or `Approved` (visible immediately, moderated after the fact).
- **Depends on**: nothing first-party.
- **Concept introduced, the per-event moderation policy knob.** `[Rubric §6, CQRS & Event-Driven]` (assesses whether the data crossing a boundary carries enough context to be acted on without extra lookups): this small enum is the vocabulary the Engagement live layer reads to decide whether a freshly submitted [`SessionQuestion`](group-23-engagement-live-layer.md#sessionquestion) starts hidden or visible. Making it a two-value enum rather than a bare `bool` leaves room for future moderation modes and reads self-documentingly at the call site.
- **Walkthrough**: two explicitly numbered members, `Pending = 0` (the safe default: an unset or zero value means "hold for review") and `Approved = 1`. Explicit numbering keeps the wire meaning stable if the members are ever reordered.
- **Why it's built this way**: `Pending = 0` makes the conservative choice the default value. An event that never set a moderation preference holds new questions for review rather than publishing them unmoderated.
- **Where it's used**: carried on [`EventDTO.QuestionModerationDefault`](#eventdto) and inside [`SessionLiveInfo`](#sessionliveinfo), so the live layer learns the owning event's policy in the same call that fetches session facts. Consumed by the Engagement [`SubmitQuestionHandler`](group-23-engagement-live-layer.md#submitquestionhandler), which maps `Approved` to `QuestionStatus.Approved` and everything else to `QuestionStatus.Pending` when creating the question.

---

### SponsorLiveInfo
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.Live` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/SponsorLiveInfo.cs` · Level 0 · record (sealed)

- **What it is**: a sponsor's live-layer facts for the booth-visit flow: the owning event's id and published flag, plus the sponsor's display name.
- **Depends on**: the `EventIdentifierType` alias; BCL otherwise. No first-party types.
- **Concept**: the same server-resolved cross-module snapshot [`RoomSessionInfo`](#roomsessioninfo) introduces, applied to a [`Sponsor`](#sponsor). `[Rubric §7, Microservices Readiness]`: Engagement never references the `Sponsor` entity; it makes one call to Conference and gets three values back. `[Rubric §11, Security]`: because the QR is **printed**, the server must confirm the sponsor still exists and its event is published before recording anything, and the soft-delete query filter means a pulled sponsor answers exactly like one that never existed, so an old printed QR simply stops working.
- **Walkthrough**: a positional `sealed record` with three parameters, `EventId`, `IsPublished`, and `SponsorName` (carried so a consumer can render a confirmation without a second cross-module call, per the doc comment).
- **Why it's built this way**: the booth-visit write needs the owning event for scoping, the published flag for the gate, and the name for the confirmation screen. Returning all three in one record keeps the scan path to a single round-trip.
- **Where it's used**: produced by [`EventLiveValidationService.GetSponsorLiveInfoAsync`](group-18-conference-application.md#eventlivevalidationservice) (which looks the sponsor up, then its owning event, and returns `NotFound` for either miss), served over gRPC via the `GetSponsorLiveInfo` rpc (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/Protos/event_live_validation.proto`) and its adapter, [`EventLiveValidationServiceGrpcAdapter`](group-20-conference-api-grpc.md#eventlivevalidationservicegrpcadapter). Consumed by the Engagement [`RecordSponsorVisitHandler`](group-22-engagement-module.md#recordsponsorvisithandler), which propagates a lookup failure unchanged, rejects an unpublished event, scopes the check-in row to the returned `EventId`, and echoes `SponsorName` on the response whether the visit is new or a replay.

---

### EventErrorCodes
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventErrorCodes.cs` · Level 0 · class (static)

- **What it is**: the catalog of event error codes a caller branches on. It holds one constant, `SessionizeUnavailable = "Event.Sessionize.Unavailable"`, the code for "the Sessionize feed could not be obtained" (the API is unreachable, or the feed is unreadable or over the size ceiling). It is raised as an `Error.Unavailable`, so the refresh endpoint answers `503` through the framework's failure mapping.
- **Depends on**: nothing.
- **Concept introduced, the shared error-code constant across the layers that emit and check it.** `[Rubric §15, Best Practices & Code Quality]` (a fact written once, reused everywhere it is checked) and `[Rubric §9, API & Contract Design]` (status codes that tell the caller what actually happened): the status comes from the error *type* (`Unavailable`, answered as `503`), while the code is the stable, machine-readable identity of *which* failure happened, the thing a caller or a test branches on. The class doc comment states who shares the constant rather than repeating a literal: the code paths that raise it (the Sessionize service and the refresh handler) and the tests that assert it.
- **Walkthrough**: one `public const string` with a dotted `Event.Sessionize.Unavailable` value; the class is the home for any further event code a caller has to branch on.
- **Why it's built this way**: an upstream outage is not the caller's fault and not a server bug in ADC, so `503 Service Unavailable` is the honest answer, and it lets the organizer UI tell "Sessionize is down, try later" apart from a validation failure or a throttled refresh (BR-63), which the same base mapping answers as `429` with a `Retry-After` header (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Events/EventLifecycleController.cs`). Because the status follows the error type, the outage answer gets the same localized, structured ProblemDetails as every other failure, and a constant code rather than a message string keeps the failure identifiable while the message text varies (the handler emits two different messages under the same code).
- **Where it's used**: emitted as `Error.Unavailable` by [`RefreshFromSessionizeHandler`](group-18-conference-application.md#refreshfromsessionizehandler) when the Sessionize call fails or the feed is unparseable (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeHandler.cs`) and by [`SessionizeService`](group-19-conference-infrastructure.md#sessionizeservice) when the feed exceeds its size ceiling (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Events/Sessionize/SessionizeService.cs`). [`EventLifecycleController.RefreshAsync`](group-20-conference-api-grpc.md#eventlifecyclecontroller) does not read the code: it sends every failure through `HandleFailure`. Pinned by `RefreshFromSessionizeHandlerTests`, `SessionizeServiceSizeCeilingTests`, and `EventLifecycleControllerTests` in `MMCA.ADC/Tests/Modules/Conference`.
- **Caveats / not-in-source**: the class doc comment states that no controller reads the codes: the HTTP status comes from the error's `ErrorType` through the framework's failure mapping, and the code travels in the problem body for a client that wants to branch on it. In source no production code outside the two emitters reads the constant.

---

### RefreshFromSessionizeResultDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/RefreshFromSessionizeResultDTO.cs` · Level 0 · record (sealed)

- **What it is**: the response DTO for the Sessionize refresh endpoint (`POST /Events/{id}/refresh`, UC-6). It reports per-entity sync counts plus a list of non-fatal warnings, so an organizer can confirm what was actually imported.
- **Depends on**: nothing first-party (BCL only).
- **Concept introduced, the informative mutation response.** `[Rubric §9, API & Contract Design]` (assesses stable, useful response contracts): rather than returning `204 No Content` for a bulk sync, the endpoint returns counts so the caller can verify that the expected number of sessions, speakers, and categories landed. This is the read-back shape of a bulk write. `[Rubric §13, Observability & Operability]` also applies in the small: the `Warnings` list turns silent partial-import oddities into something an operator can read off the response.
- **Walkthrough**: eight `required init` properties. Six are `int` counts, `CategoriesSynced`, `CategoryItemsSynced`, `RoomsSynced`, `QuestionsSynced`, `SpeakersSynced`, and `SessionsSynced`. `SkippedSoftDeleted` counts entities that a sync re-encountered but did not restore because the app had soft-deleted them (BR-136). `Warnings` is an `IReadOnlyList<string>` of non-fatal issues such as a duration violation or a date-range mismatch. Every property is `required`, so a partial or forgotten field cannot be constructed.
- **Why it's built this way**: `SkippedSoftDeleted` is surfaced explicitly because an organizer who soft-deleted a session and then re-ran a sync would otherwise be puzzled why the count does not match Sessionize. The handler even folds that count into the warning list when it is non-zero.
- **Where it's used**: built by the [`RefreshFromSessionizeCommand`](group-18-conference-application.md#refreshfromsessionizecommand) handler, which reads the per-strategy [`SessionizeSyncResult`](group-18-conference-application.md#sessionizesyncresult) values and the shared sync context into it, with an all-zero instance returned when the Sessionize response body deserializes to null. Returned by [`EventLifecycleController.RefreshAsync`](group-20-conference-api-grpc.md#eventlifecyclecontroller) (whose `[Idempotent]` attribute replays the stored success for a retried `Idempotency-Key` rather than starting a second import). In the organizer UI, [`EventService.RefreshFromSessionizeAsync`](group-21-conference-ui.md#eventservice) reads it; that call deliberately sends no idempotency key, so one click is one import attempt. `EventService.RefreshFromSessionizeWithCodeAsync` first saves an edited Sessionize code, runs that refresh, reloads the event, and hands both back as a [`SessionizeRefreshOutcome`](group-21-conference-ui.md#sessionizerefreshoutcome). The [`EventDetail`](group-21-conference-ui.md#eventdetail) page keeps the outcome's `Summary` in `_refreshResult`, so the counts show even when the reload after the import failed.

---

### SessionizeCodeFormat
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/SessionizeCodeFormat.cs` · Level 0 · class (static partial)

- **What it is**: the single validator for a Sessionize event code, a short string an organizer types into [`EventDTO.SessionizeCode`](#eventdto) to link an ADC event to the matching event in Sessionize for import.
- **Depends on**: nothing first-party (BCL `Regex`/`GeneratedRegex` only).
- **Concept introduced, the shared shape validator behind a generated regex.** `[Rubric §15, Best Practices & Code Quality]` (a fact written once, reused everywhere a code is checked): `MaxLength` and `Pattern` are the two constants that define "well-formed", and `IsValid` is the one place that applies them, so Conference.Application's command validation and the Sessionize import service both call the same check instead of each re-deriving the regex. `[Rubric §12, Performance & Scalability]` also applies narrowly: `[GeneratedRegex]` compiles the pattern at build time rather than at first use.
- **Walkthrough**
  - `MaxLength = 64`, kept in step by hand with the literal repetition count inside `Pattern`, because a regex attribute argument has to be a compile-time literal and cannot reference the constant; `SessionizeCodeFormatTests` pins the two together (remarks).
  - `Pattern = @"\A[A-Za-z0-9_-]{1,64}\z"`: one to 64 ASCII letters, digits, underscores or hyphens. Anchored with `\A`/`\z` rather than `^`/`$` on purpose, `$` also matches immediately before a trailing newline, so the conventional anchors would let a string like `"adc2026\n"` through and admit a whitespace character (remarks).
  - `IsValid(string? sessionizeCode)`, a `[NotNullWhen(true)]`-annotated bool method: `null` is never well formed, and callers that treat an absent code as "no import configured" test for that separately (param doc).
  - `Matcher`: a private `GeneratedRegex` property with `RegexOptions.CultureInvariant` and a 1000ms match timeout.
- **Why it's built this way**: the charset is a security control. The import client composes a relative URI from the code, so a value such as `//attacker.example/x` would send the request to a foreign host; letters, digits, underscore and hyphen cannot change the host, scheme or path. The match timeout bounds the cost of a single check, and the `\A`/`\z` anchor choice closes the trailing-newline gap that `^`/`$` would leave open.
- **Where it's used**: called from [`EventSessionizeCodeRules<T>`](group-18-conference-application.md#eventsessionizecoderulest) (Conference.Application) to validate a submitted `SessionizeCode` and from [`SessionizeService`](group-19-conference-infrastructure.md#sessionizeservice) (Conference.Infrastructure) during import. The Conference UI calls it through [`SessionizeCodeAttribute`](group-21-conference-ui.md#sessionizecodeattribute) and on the Sessionize panel of [`EventDetail`](group-21-conference-ui.md#eventdetail), and uses `MaxLength` as the length limit of the code in [`EventFormModel`](group-21-conference-ui.md#eventformmodel) and its fields.

---

### SessionLiveInfo
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.Live` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/SessionLiveInfo.cs` · Level 1 · record (sealed)

- **What it is**: the session-level counterpart to [`EventLiveInfo`](#eventliveinfo), a snapshot of everything the live layer needs to gate a single session's polls and Q&A: the owning event's id, published flag and live window, the session's assigned speaker ids, whether the session is a plenum (whole-conference) session, and the event's question-moderation default.
- **Depends on**: [`QuestionModerationDefault`](#questionmoderationdefault) (a parameter); the `EventIdentifierType` and `SpeakerIdentifierType` aliases. BCL otherwise.
- **Concept introduced, the enriched cross-module session snapshot.** `[Rubric §7, Microservices Readiness]` (a single, sufficient contract crossing the boundary): the Engagement live layer must answer several questions before it lets someone open a poll or moderate a question. Is the event published and live? Who are the session's speakers, so it can grant them moderation rights (BR-236)? What is the default status for new questions (BR-233)? Rather than force several separate cross-service calls, Conference bundles all of it into one record returned by [`GetSessionLiveInfoAsync`](#ieventlivevalidationservice). `[Rubric §12, Performance & Scalability]` (one round-trip instead of many) is the payoff of that bundling.
- **Walkthrough**: a positional `sealed record` with seven parameters, `EventId` (the owning event), `IsPublished`, `LiveWindowStartUtc` and `LiveWindowEndUtc` (same live-window semantics as [`EventLiveInfo`](#eventliveinfo)), `SpeakerIds` (`IReadOnlyCollection<SpeakerIdentifierType>`, the session's non-deleted assigned speakers), `IsPlenumSession` (carried by the contract, but no consumer reads it), and `QuestionModerationDefault`. No behavior: a pure value carrier.
- **Why it's built this way**: the producer already loads the session and its owning event to compute the window, so it enriches the same result with the speaker set, plenum flag, and moderation default instead of making the consumer chase those separately. That keeps the speaker-rights and moderation decisions on data the owning module vouches for.
- **Where it's used**: produced by [`EventLiveValidationService.GetSessionLiveInfoAsync`](group-18-conference-application.md#eventlivevalidationservice) (which also enforces the eligibility rules BR-49/BR-91) and by its gRPC adapter, [`EventLiveValidationServiceGrpcAdapter`](group-20-conference-api-grpc.md#eventlivevalidationservicegrpcadapter). The Engagement live layer reads it in two ways. Through [`LiveScopeGate`](group-22-engagement-module.md#livescopegate), which remembers the answer for a short window: [`CreateLivePollHandler`](group-23-engagement-live-layer.md#createlivepollhandler) (including the "session belongs to this event" check), [`SubmitQuestionHandler`](group-23-engagement-live-layer.md#submitquestionhandler) (the live-window gate, the moderation default), and the vote, upvote, question-list, open-poll and poll-result paths. Straight from the service: [`OpenLivePollHandler`](group-23-engagement-live-layer.md#openlivepollhandler), [`CloseLivePollHandler`](group-23-engagement-live-layer.md#closelivepollhandler), [`DeleteLivePollHandler`](group-23-engagement-live-layer.md#deletelivepollhandler), [`GetSessionManagePollsHandler`](group-23-engagement-live-layer.md#getsessionmanagepollshandler), [`ModerateQuestionHandler`](group-23-engagement-live-layer.md#moderatequestionhandler), and [`GetModerationQueueHandler`](group-23-engagement-live-layer.md#getmoderationqueuehandler). Close, delete and moderate skip the lookup for a caller who can manage every live scope, so a poll or question on a deleted session can still be settled. The speaker set is what [`LivePollAuthorization`](group-23-engagement-live-layer.md#livepollauthorization) checks the caller against. [`CheckInProcessor`](group-22-engagement-module.md#checkinprocessor) uses it for a session-scope check-in, and the Notification service's [`LiveChannelJoinAuthorizer`](group-10-notifications.md#livechanneljoinauthorizer) for a session channel.

---

### EventQuestionAnswerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventQuestionAnswerDTO.cs` · Level 1 · record (class)

- **What it is**: the read DTO for one event-level question answer, linking an event to a question with the answer an attendee gave on the event feedback form. It is one of the three child-collection DTOs that [`EventDTO`](#eventdto) composes.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype), closed over `EventQuestionAnswerIdentifierType`; the foreign-key fields use the `EventIdentifierType` and `QuestionIdentifierType` aliases.
- **Concept introduced, the child-collection DTO.** The DTO shape and the [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) contract were taught in group-12; this is the family of child DTOs that an aggregate DTO composes. `[Rubric §9, API & Contract Design]` (DTOs decoupled from domain entities, stable contracts): this record is the wire shape clients see, and the [`EventQuestionAnswer`](#eventquestionanswer) join entity never crosses the boundary. Cross-aggregate references appear as **scalar foreign keys** (`QuestionId`), never nested objects, consistent with database-per-service ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), where the related aggregate may live in a different database.
- **Walkthrough**: four `required init` properties, `Id` (the strong id alias), `EventId` (foreign key to the parent event), `QuestionId` (foreign key to the question), and `AnswerValue` (the answer text). Being a `record class` with all-`required` members, it cannot be partially constructed and is immutable after creation.
- **Why it's built this way**: modelling the join as a flat DTO with scalar foreign keys keeps the contract stable and portable across a process boundary, and it is the same shape the sibling child DTOs use.
- **Where it's used**: nested in [`EventDTO.EventQuestionAnswers`](#eventdto); mapped from the [`EventQuestionAnswer`](#eventquestionanswer) entity by [`EventQuestionAnswerDTOMapper`](group-18-conference-application.md#eventquestionanswerdtomapper) (group-18). It is also what the feedback batch submit returns, through [`BatchAddEventQuestionAnswersHandler`](group-18-conference-application.md#batchaddeventquestionanswershandler).

---

### EventSpeakerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventSpeakerDTO.cs` · Level 1 · record (class)

- **What it is**: the thinnest of the event child DTOs, the many-to-many join row between an event and a speaker.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) closed over `EventSpeakerIdentifierType`; the foreign keys use `EventIdentifierType` and `SpeakerIdentifierType`.
- **Concept**: the same child-collection DTO shape introduced on [`EventQuestionAnswerDTO`](#eventquestionanswerdto), a flat `record class` with `required init` members and scalar foreign keys. `[Rubric §9, API & Contract Design]`.
- **Walkthrough**: three `required init` properties, `Id`, `EventId` (foreign key to the parent event), and `SpeakerId` (foreign key to the speaker). Nothing else: this row exists only to associate an [`Event`](#event) with a [`Speaker`](#speaker).
- **Where it's used**: nested in [`EventDTO.EventSpeakers`](#eventdto); mapped from the [`EventSpeaker`](#eventspeaker) entity by [`EventSpeakerDTOMapper`](group-18-conference-application.md#eventspeakerdtomapper) (group-18). [`AddEventSpeakerHandler`](group-18-conference-application.md#addeventspeakerhandler) returns it, and [`EventSpeakersController`](group-20-conference-api-grpc.md#eventspeakerscontroller) answers its reads and its create with it.

---

### EventDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/EventDTO.cs` · Level 2 · record (class)

- **What it is**: the aggregate DTO for a conference event, the full wire shape a client reads for the [`Event`](#event) aggregate. Writes bind to [`EventCreateRequest`](group-18-conference-application.md#eventcreaterequest) and [`EventUpdateRequest`](group-18-conference-application.md#eventupdaterequest) instead. The DTO composes the three child collections (rooms, speaker associations, question answers) alongside the event's own scalar fields, its concurrency token, and the ten field-length constants the rest of the stack reads.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both implemented); composes [`RoomDTO`](#roomdto), [`EventSpeakerDTO`](#eventspeakerdto), and [`EventQuestionAnswerDTO`](#eventquestionanswerdto); carries [`QuestionModerationDefault`](#questionmoderationdefault).
- **Concept introduced, the aggregate DTO and the optimistic-concurrency round-trip on the wire.** `[Rubric §9, API & Contract Design]` (aggregate DTOs compose child DTOs so a UI gets everything it needs in one call; mapping is manual or Mapperly-generated per [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)): `EventDTO` is the Level-2 composite that bundles the Level-1 children. `[Rubric §8, Data Architecture]` (optimistic concurrency): implementing [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) means the DTO round-trips the EF `RowVersion` token, so an update form can detect a concurrent edit instead of silently overwriting one. No write carries the token in its body: the update and the body-less publish and unpublish transitions all take it from the `If-Match` header, so there is no transition request record here: [`EventLifecycleController.PublishAsync`](group-20-conference-api-grpc.md#eventlifecyclecontroller) gets it through [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleConditionalCommandAsync`, and its `[SupportsIfMatch]` contract answers a missing header with `428` and a stale token with `412`.
- **Walkthrough**
  - Length constants: `NameMaxLength = 500`, `DescriptionMaxLength = 4000`, `TimeZoneMaxLength = 100`, `SessionizeCodeMaxLength = 100`, `VenueAddressMaxLength = 500`, `VenueMapUrlMaxLength = 2000`, `WiFiInfoMaxLength = 500`, `OrganizerContactEmailMaxLength = 255`, `SponsorshipPacketUrlMaxLength = 2000`, and `TicketingUrlMaxLength = 2000`.
  - Identity and concurrency: `Id` (`required`) and `RowVersion`, a non-nullable `byte[]` defaulting to `[]`, so a freshly constructed DTO carries an empty token rather than a null one.
  - Required core: `Name`, `StartDate` and `EndDate` (both `DateOnly`), and `TimeZone` (the IANA id used to compute the live window).
  - Optional scalars: `Description`, `SessionizeCode`, `VenueAddress`, `VenueMapUrl`, `WiFiInfo`, `OrganizerContactEmail` (the contact published to attendees), `SponsorshipPacketUrl` (the published sponsorship packet for this edition), and `TicketingUrl` (where attendees buy tickets), all `string?`; plus `IsPublished` and `QuestionModerationDefault` (BR-233).
  - Sessionize refresh audit: `LastSessionizeRefreshOn` (`DateTime?`) and `LastSessionizeRefreshBy` (`string?`), the time of the last import and the id of the user who ran it. The organizer's event page shows only the time.
  - Child collections: `Rooms`, `EventSpeakers`, and `EventQuestionAnswers`, each an `IReadOnlyCollection<>` of the matching child DTO, each defaulting to an empty collection (`= []`) so an event with no children is safe to render.
- **Why it's built this way**: composing the children inline lets a single `GET /Events/{id}?includeChildren=true` return the event with its rooms and speaker associations without follow-up calls (the flag is off by default, and the collections then stay empty). `EventQuestionAnswers` stays empty even with the flag, because that collection on [`Event`](#event) deliberately carries no `[Navigation]`, and defaulting the collections to `[]` avoids null checks in the UI. The `IConcurrencyAware` token is the write-path guard that answers a stale update with `412` instead of a silent overwrite. The constants live on the DTO because the domain, the EF configuration, and the Blazor pages can all reach it, so no field length is written twice (doc comment).
- **Where it's used**: produced by [`EventDTOMapper`](group-18-conference-application.md#eventdtomapper) (group-18); it is the DTO type parameter of [`EventsController`](group-20-conference-api-grpc.md#eventscontroller) itself, so every inherited GetAll/GetById/Create action answers with it, and the same type parameter drives the UI's `EntityServiceBase` in [`EventService`](group-21-conference-ui.md#eventservice). It is the concrete event model that [`CurrentEventDefaults`](#currenteventdefaults) binds [`CurrentEventSelector`](#currenteventselector) to. Its constants are re-exported by [`EventInvariants`](#eventinvariants) and bound by the UI's `EventFormModel` `[MaxLength]` attributes (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormModel.cs`) and the `EventFormFields` input counters (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Events/EventFormFields.razor`), all but `SessionizeCodeMaxLength`: the form limits that field to [`SessionizeCodeFormat`](#sessionizecodeformat)`.MaxLength`.

---

### IEventLiveValidationService
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.Live` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/Live/IEventLiveValidationService.cs` · Level 3 · interface

- **What it is**: the cross-module service contract the Engagement module (live polls, session Q&A, check-ins, sponsor visits, session points, ticket roster imports, invites and insights) and the Notification service's live-channel join gate call to validate an event's, a session's, a sponsor's, or a room's live-layer facts, returning small snapshot records without the caller ever referencing a Conference domain entity.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) and [`ServiceContractAttribute`](group-13-grpc-contracts.md#servicecontractattribute) (both via `MMCA.Common.Shared.Abstractions`); [`EventLiveInfo`](#eventliveinfo), [`SessionLiveInfo`](#sessionliveinfo), [`SponsorLiveInfo`](#sponsorliveinfo), and [`RoomSessionInfo`](#roomsessioninfo); [`RoomCheckInCodeDTO`](#roomcheckincodedto) (named by the room method's doc comment, via `MMCA.ADC.Conference.Shared.Rooms`); the `EventIdentifierType`, `SessionIdentifierType`, `SponsorIdentifierType`, and `RoomIdentifierType` aliases.
- **Concept introduced, the owned-interface cross-module boundary.** `[Rubric §7, Microservices Readiness]` (assesses boundaries that survive extraction into separate processes) and `[Rubric §3, Clean Architecture]` (a module depends on an interface it can consume, not on another module's internals): the interface lives in Conference's `*.Shared` project, so the module that **owns** the data publishes the contract, and it is defined in terms of ids and small DTOs only. When both modules run in one host, the real Conference.Application implementation is injected directly; after extraction, the same interface is satisfied by a gRPC adapter. Engagement's code does not change either way. This is the same pattern the module uses for [`ISessionBookmarkValidationService`](#isessionbookmarkvalidationservice). The `[ServiceContract]` marker opts the type into the architecture-fitness rules that guard the contract surface (ADR-015).
- **Walkthrough**: five methods, all returning `Task<Result<...>>` with a trailing `CancellationToken`.
  - `GetEventLiveInfoAsync`: returns the event's published flag and live window, or a `NotFound` failure when the event does not exist. Consumers layer their own rules on top (draft creation requires published; opening a poll requires now to be inside the window), as stated in the doc comment.
  - `GetSessionLiveInfoAsync`: returns a session's live facts (the owning event's window plus speakers, plenum flag, and moderation default), or a failure when the session does not exist, is a service session (BR-91), or has an ineligible status (BR-49), per the doc comment.
  - `GetSponsorLiveInfoAsync`: returns the sponsor's owning event id, that event's published flag, and the sponsor name, or a `NotFound` failure. The doc comment names the caller: the booth-visit flow where an attendee scans a printed deep-link QR and the server must confirm the sponsor exists and belongs to a published event before recording anything.
  - `GetCurrentRoomSessionInfoAsync`: resolves which session a room is hosting at the call instant "so a consumer never has to trust a client-supplied session id". A session qualifies when the instant falls inside `[StartsAt - graceMinutes, EndsAt)`; an in-progress session wins over an upcoming one, and the earliest upcoming one wins among several. `graceMinutes` is a **parameter, not a Conference setting**, because it is check-in policy: Conference only answers the schedule question. The `checkInCode` parameter (`string?`) carries the code the scanned room QR held, if any: a wrong code is answered with a `Validation` failure coded `RoomCheckInCodeDTO.RejectedErrorCode`, while a missing code, and any request against a room with no code, gets the same failure only while [`RoomCheckInSettings`](#roomcheckinsettings)`.RequireCode` is on (param doc).
  - `GetOverlappingSessionIdsAsync`: given a reference `sessionId` and a set of `candidateSessionIds`, returns the subset whose scheduled `[StartsAt, EndsAt)` window intersects the reference session's. The windows are half-open, so back-to-back sessions do not overlap; unknown candidate ids are ignored, a session of another event or one with no scheduled start or end overlaps nothing, and a missing reference session yields `NotFound`. As with the room method, what an overlap means (for example points for one room check-in per time slot) is the caller's policy.
- **Why it's built this way**: returning [`Result`](group-01-result-error-handling.md#result) rather than throwing lets the consumer branch on `NotFound` and eligibility failures as ordinary control flow. Keeping the contract in `*.Shared`, expressed in ids and DTOs only, is what makes Conference extractable without breaking Engagement. Passing the grace window in rather than reading it from Conference config keeps policy on the consuming side of the boundary.
- **Where it's used**: implemented in-process by [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) (Conference.Application, group-18), served over gRPC by [`EventLiveValidationGrpcService`](group-20-conference-api-grpc.md#eventlivevalidationgrpcservice) and consumed across the boundary via [`EventLiveValidationServiceGrpcAdapter`](group-20-conference-api-grpc.md#eventlivevalidationservicegrpcadapter). A host wires the remote path with `AddConferenceEventLiveValidationClient()`, which `Replace`s whatever registration is already in the container rather than `TryAdd`ing behind it (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`). Injected into the Engagement live-layer handlers (group-23) and into the check-in handlers [`RecordRoomCheckInHandler`](group-22-engagement-module.md#recordroomcheckinhandler) (which forwards the command's `CheckInCode` and its configured grace minutes to the room method), [`RecordSponsorVisitHandler`](group-22-engagement-module.md#recordsponsorvisithandler), [`ManualCheckInHandler`](group-22-engagement-module.md#manualcheckinhandler), and [`CheckInAttendeeHandler`](group-22-engagement-module.md#checkinattendeehandler); the last two pass it on to the static [`CheckInProcessor`](group-22-engagement-module.md#checkinprocessor). [`SendTicketInvitesHandler`](group-22-engagement-module.md#sendticketinviteshandler) takes it by constructor to read the event's name and start date for the invite email. Other ticket code calls it too (`PendingTicketInvitationService`, the synchronous and scheduled roster import handlers, and the roster and engagement insight reads), and `SessionTimeSlotPoints` asks it for overlapping sessions, both for the room check-in answer and for `AttendeeCheckedInPointsHandler`'s session award. Outside Engagement, the Notification service's [`LiveChannelJoinAuthorizer`](group-10-notifications.md#livechanneljoinauthorizer) takes it to gate a live-channel join on a published event, or on an eligible session of one.

---

### CurrentEventSelector
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventSelector.cs` · Level 8 · class (static)

- **What it is**: a static, generic helper that picks which event a landing surface should feature (live now, else the next upcoming, else the most recently ended) using the same live-window math the backend enforces. It also owns the window's opening time, `DayOneStartLocalTime` (08:00 local), and exposes the window computation and the DST-safe local-to-UTC conversion as public methods.
- **Depends on**: nothing first-party (BCL `TimeZoneInfo`, `DateOnly`/`DateTime`, LINQ). It is generic over the caller's event model via accessor delegates.
- **Concept introduced, the shared selection algorithm parameterized by accessors.** `[Rubric §34, Architecture Governance & Documentation]` and `[Rubric §1, SOLID]` (one algorithm serving many callers without a shared base type): several surfaces need "which event is current", the ADC home page, the Engagement live-event service, the Conference list pages, and the server-side now/next query, and they do not all hold the same event model (the home page and the live-event service hold [`EventDTO`](#eventdto), most Conference UI pages hold the `EventInfo` lookup row, and the now/next handler holds the [`Event`](#event) entity). Rather than duplicate the classify-and-rank logic, `SelectCurrentOrNext<TEvent>` takes `Func<TEvent, ...>` accessors for start date, end date, and time-zone id, so it works over any shape without coupling to a concrete type. `[Rubric §27, Internationalization]` also applies: the window math is computed per the event's IANA time zone, never per server local time.
- **Walkthrough**
  - `DayOneStartLocalTime`, a `static readonly TimeOnly` of `08:00`: the local wall-clock time the live window opens on the event's first day, chosen as the earliest on-site live activity (the registration desk). Its doc comment records the point of declaring it once: every surface reads the window from `GetLiveWindowUtc`, so the home countdown, the event pickers, the now-next snapshot, the MCP reader, and the server live gate for polls and questions all open at the same instant. The comment names check-ins too, but no check-in path reads the window.
  - `SelectCurrentOrNext<TEvent>(events, startDate, endDate, timeZoneId, utcNow)` (constrained `where TEvent : class`): projects each event to its `(StartUtc, EndUtc)` window via `GetLiveWindowUtc`, then applies the preference order. **Live** events (`StartUtc <= utcNow && utcNow < EndUtc`) ordered by soonest to end, else **upcoming** events (`StartUtc > utcNow`) ordered by soonest to start, else the most recently ended event (`OrderByDescending(EndUtc)`). Returns `null` when `events` is empty. Ties resolve by input order because LINQ's `OrderBy` is a stable sort (doc comment).
  - `GetLiveWindowUtc(startDate, endDate, timeZoneId)`: computes `startLocal` as `StartDate` at `DayOneStartLocalTime`, 08:00, and `endLocal` as `EndDate + 1 day` at 00:00, resolves the zone with `TimeZoneInfo.FindSystemTimeZoneById` and converts both through `ToUtc`. There is **no** catch around the zone lookup: the doc comment states the id always resolves because [`EventInvariants`](#eventinvariants)`.EnsureTimeZoneIsValid` guards every write path, so an unresolvable id is a data defect that must surface rather than be silently absorbed. The returned tuple names its second element `EndExclusiveUtc`, a reminder that the end bound is exclusive.
  - `ToUtc(localWallClock, timeZone)`: the DST guard. The window end lands on **local midnight**, which is inside the spring-forward gap in zones that transition at 00:00 (the doc comment names America/Santiago and Asia/Beirut); that wall time never existed, so a raw `TimeZoneInfo.ConvertTimeToUtc` would throw. The method null-guards the zone, re-kinds the input as `Unspecified`, and shifts an invalid time forward by one hour into the hour that did exist before converting. Ambiguous (fall-back) times resolve to the zone's standard offset, which is `ConvertTimeToUtc`'s own behavior.
- **Why it's built this way**: the accessor-delegate design lets one vetted implementation of the "current event" rule serve every surface, so the home page, the live layer, and the list-page default filter rank the candidates they are given in the same way. Which candidates to pass (published only, or every event) stays the caller's choice. Colocating `GetLiveWindowUtc` and its opening time here keeps the window definition identical to the one [`EventLiveInfo`](#eventliveinfo) advertises (the class doc comment points at that record, and that record's doc comment points back at `DayOneStartLocalTime`). The home page's countdown reads its window from `GetLiveWindowUtc` rather than converting the boundaries itself, so it opens at the same instant as the server live gate. `ToUtc` is public because it is the single copy of the DST shift rule: its doc comment states that the calendar export, the now/next read, the live validation and the reminder planner all convert through it. [`CalendarExportMapper`](group-18-conference-application.md#calendarexportmapper)`.ToUtc` wraps it as a `DateTimeOffset` at offset zero (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/ExportCalendar/CalendarExportMapper.cs`), and that wrapper is what [`GetNowNextHandler`](group-18-conference-application.md#getnownexthandler) and [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) call for session times; the Engagement [`SessionReminderPlanner`](group-22-engagement-module.md#sessionreminderplanner) calls `ToUtc` directly (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/HappeningNow/SessionReminderPlanner.cs`).
- **Where it's used**: the Conference [`ADCHome`](group-21-conference-ui.md#adchome) page, for both the selection and the window; the shared [`EventFilteredListPageBase<TDto>`](group-21-conference-ui.md#eventfilteredlistpagebasetdto), which resolves the default event filter once for every list page that derives from it (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Common/EventFilteredListPageBase.cs`); the pages that call it directly, [`PublicActivityList`](group-21-conference-ui.md#publicactivitylist), [`PublicEventList`](group-21-conference-ui.md#publiceventlist), [`PublicSponsorList`](group-21-conference-ui.md#publicsponsorlist), [`SpeakerDashboard`](group-21-conference-ui.md#speakerdashboard), and [`SessionSelectionDashboard`](group-21-conference-ui.md#sessionselectiondashboard); the UI wrapper [`EventInfoDefaults`](group-21-conference-ui.md#eventinfodefaults), which binds the accessors for the `EventInfo` lookup shape (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Services/Events/EventInfoDefaults.cs`) and serves the create pages [`ActivityCreate`](group-21-conference-ui.md#activitycreate), [`PartnerCreate`](group-21-conference-ui.md#partnercreate), [`RoomCreate`](group-21-conference-ui.md#roomcreate), [`SessionCreate`](group-21-conference-ui.md#sessioncreate), and [`SponsorCreate`](group-21-conference-ui.md#sponsorcreate); [`PublicSessionDetail`](group-21-conference-ui.md#publicsessiondetail), which reads the window directly; the Engagement [`LiveEventService`](group-22-engagement-module.md#liveeventservice), which uses both `SelectCurrentOrNext` and `GetLiveWindowUtc`; and server-side by [`GetNowNextHandler`](group-18-conference-application.md#getnownexthandler), which resolves the current event and its window for the Now/Next query, by [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader), which labels an event upcoming, live or past from the window, by [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) itself, which delegates rather than repeating the math, and by the Engagement [`EventClock`](group-22-engagement-module.md#eventclock), which reads only `DayOneStartLocalTime`. The [`CurrentEventDefaults`](#currenteventdefaults) wrapper binds the accessors for callers holding an [`EventDTO`](#eventdto).

---

### CurrentEventDefaults
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/CurrentEventDefaults.cs` · Level 9 · class (static)

- **What it is**: a thin convenience wrapper over [`CurrentEventSelector`](#currenteventselector) specialized to the [`EventDTO`](#eventdto) shape, so the pages and services that already work with `EventDTO` do not repeat the same accessor lambdas.
- **Depends on**: [`CurrentEventSelector`](#currenteventselector), [`EventDTO`](#eventdto).
- **Concept, the type-specialized wrapper (DRY over the generic helper).** `[Rubric §15, Best Practices & Code Quality]`: the generic [`CurrentEventSelector.SelectCurrentOrNext<TEvent>`](#currenteventselector) needs three accessor delegates on every call. For callers that pass `EventDTO`, this wrapper binds those lambdas once, so a call site shrinks to `SelectCurrentOrNext(events, utcNow)`.
- **Walkthrough**: one method, `SelectCurrentOrNext(IEnumerable<EventDTO> events, DateTime utcNow)`, which forwards to [`CurrentEventSelector.SelectCurrentOrNext`](#currenteventselector) with the three `EventDTO` accessors `e => e.StartDate`, `e => e.EndDate`, `e => e.TimeZone` and returns the selected `EventDTO?` (null when the input is empty). No other logic: all the ranking lives in the generic helper. The doc comment notes that callers pass the role-appropriate candidate set, so filtering to published events stays the caller's job.
- **Why it's built this way**: keeping the `EventDTO` accessors in one place means renaming an `EventDTO` date or time-zone property is a single edit here for every caller that uses the wrapper.
- **Where it's used**: [`PublicSessionEventCatalog`](group-21-conference-ui.md#publicsessioneventcatalog), which sets the public session list's default selected event id, [`PublicSpeakerDetail`](group-21-conference-ui.md#publicspeakerdetail), and server-side [`ConferenceMcpReader`](group-20-conference-api-grpc.md#conferencemcpreader), when a tool call names no event. Callers passing another model call the generic [`CurrentEventSelector`](#currenteventselector) directly, and so do two that hold `EventDTO` rows, [`ADCHome`](group-21-conference-ui.md#adchome) and the Engagement [`LiveEventService`](group-22-engagement-module.md#liveeventservice).

### SessionAssetKind
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetKind.cs` · Level 0 · enum

- **What it is**: the two-state discriminator for a session asset: an uploaded file stored in the
  conference blob container, or a link to material hosted elsewhere.
- **Depends on**: nothing first-party; BCL only.
- **Concept introduced, the explicit kind discriminator.** `[Rubric §9, API & Contract Design]`
  (assesses whether a contract states its shape rather than making a caller infer it). `File` (0) and
  `Link` (1) are named on the enum itself, so a caller branches on `Kind`
  directly instead of inferring "this is a file" from which nullable fields happen to be populated on
  [SessionAssetDTO](#sessionassetdto).
- **Walkthrough**: two members. `File = 0` marks a row that must carry a
  `BlobName` (the upload also stores `ContentType` and `SizeBytes`); `Link = 1` marks a row that leaves
  those three file columns null and points its `Url` at the external material.
- **Why it's built this way**: an explicit enum keeps the file-vs-link distinction a single named fact
  the domain guard and the UI read the same way, rather than each layer re-deriving it from
  nullability.
- **Where it's used**: the `Kind` property on [SessionAssetDTO](#sessionassetdto)
  and on the [SessionAsset](#sessionasset) domain entity, whose factories set it and
  whose `Update` refuses a URL change on anything but a `Link`. It is branched on by
  [SessionAssetInvariants](#sessionassetinvariants) (a file must carry a blob name, a link must not) and
  by the UI's [SessionAssetDisplay](group-21-conference-ui.md#sessionassetdisplay), which picks the row
  icon from it. See
  [ADR-123](https://ivanball.github.io/docs/adr/123-speaker-session-assets.html).

### SessionAssetLimits
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetLimits.cs` · Level 0 · class (static)

- **What it is**: the single static home for every numeric and shape limit governing session asset
  uploads: the max file size, the max request body size, the max assets per session, the allowed file
  extensions, their MIME types, and the `accept` attribute strings built from them.
- **Depends on**: nothing first-party; BCL only (`IReadOnlyList<string>`, LINQ `Concat`).
- **Concept introduced, one set of limits for every enforcement point.** `[Rubric §15, Best Practices &
  Code Quality]` (assesses whether one fact lives in one place). `MaxFileBytes` (50 MB), `MaxAssetsPerSession` (10) and
  `AllowedFileExtensions` are declared once here and read by the command
  validator, the access service, the API controller and the UI, rather than each hard-coding its own copy.
  The doc comment on `AllowedFileExtensions` notes the extension check is only half the gate: the
  framework's `DocumentContentSniffer` also reads the real bytes, so a renamed executable is refused even
  though its extension is on the allow-list.
- **Walkthrough**: seven members.
  - `MaxFileBytes = 50 * 1024 * 1024`: the accepted upload size.
  - `MaxRequestBytes = MaxFileBytes + 64 * 1024`: the transport-level cap on
    the whole multipart body. It adds 64 KB of headroom over `MaxFileBytes` for the multipart boundary
    lines and the part's `Content-Disposition`/`Content-Type` headers; without it, a file at exactly
    `MaxFileBytes` is rejected by Kestrel with a generic 413 ("Payload Too Large" problem details) before the friendlier
    `SessionAsset.InvalidUpload` answer ever runs. The file itself still
    tops out at `MaxFileBytes`, in the controller's upload check and in the command validator.
  - `MaxAssetsPerSession = 10`: the cap on live assets per session, sized so
    a speaker publishing a deck, a handout, a repository link and a recording link sits well inside it
    while the public page stays bounded.
  - `AllowedFileExtensions`: a lower-case, dot-prefixed list (`.pdf`,
    `.pptx`, `.docx`, `.xlsx`, `.zip`, `.md`, `.txt`).
  - `AllowedMimeTypes`: one MIME type per extension (`application/pdf`,
    the three OpenXML types, `application/zip`, `text/markdown`, `text/plain`). The MAUI Android
    BlazorWebView hands an `accept` attribute to the system picker as MIME types, where an extension
    matches nothing.
  - `AcceptAttribute = string.Join(',', AllowedFileExtensions)`: the
    allow-list as a comma-separated extension list, used in the refusal messages.
  - `FileInputAccept = string.Join(',', AllowedFileExtensions.Concat(AllowedMimeTypes))`: the upload control's `accept` value, extensions for desktop
    browsers plus MIME types for the Android picker, so every picker only offers formats the server
    will accept.
- **Why it's built this way**: expressing `MaxRequestBytes` as `MaxFileBytes + 64 * 1024` (rather than a
  second independent constant) keeps the transport cap tied to the domain cap by construction, so raising
  `MaxFileBytes` cannot silently leave the service's own transport limit too tight.
- **Where it's used**: `MaxRequestBytes` is the `[RequestSizeLimit]` on the upload action of
  [SessionAssetsController](group-20-conference-api-grpc.md#sessionassetscontroller).
  `MaxFileBytes` is read by the same controller, by
  [UploadSessionAssetCommandValidator](group-18-conference-application.md#uploadsessionassetcommandvalidator)
  and by the UI ([SessionAssetsPanel](group-21-conference-ui.md#sessionassetspanel),
  [SessionAssetDisplay](group-21-conference-ui.md#sessionassetdisplay) and
  [SessionAssetService](group-21-conference-ui.md#sessionassetservice)). `MaxAssetsPerSession` is
  enforced by [SessionAssetAccessService](group-18-conference-application.md#sessionassetaccessservice)
  and shown by the panel. The extension list drives the file-name rule in `SessionAssetValidationRules`,
  with `AcceptAttribute` in the refusal messages there, in the validator and in
  [UploadSessionAssetHandler](group-18-conference-application.md#uploadsessionassethandler).
  `FileInputAccept` is the `Accept` value of the
  [SessionAssetComposer](group-21-conference-ui.md#sessionassetcomposer) file input. See
  [ADR-123](https://ivanball.github.io/docs/adr/123-speaker-session-assets.html).
- **Caveats / not-in-source**: configuration cannot read a C# constant, so the gateway's upload route
  repeats `MaxRequestBytes` as the literal 52494336 in its `appsettings.json`, and the web host's
  `appsettings.json` carries the same number. Raising `MaxFileBytes` means editing those two by hand; tests in the Gateway
  and UI.Web test projects check each number.

### PartnerType
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Partners/PartnerType.cs` · Level 0 · enum

- **What it is**: a two-value enum classifying a [`Partner`](#partner) as a `Community` partner (a user group, meetup, or nonprofit supporting the event) or a `Special` partner (the venue host or a similarly distinguished partner shown in its own group).
- **Depends on**: nothing first-party.
- **Concept introduced, the numeric value doubling as display order.** `[Rubric §9, API & Contract Design]` (a small, purpose-built enum rather than a bare `bool` or free-text string): the doc comment states the numbers are not arbitrary, they *are* the display order of the public partners band, community first, then special. `Community` is deliberately the zero value: it is the common case and, unlike a sponsorship tier, carries no commercial weight, so an omitted type landing on it is harmless.
- **Walkthrough**: two explicitly numbered members, `Community = 0` and `Special = 1`. Explicit numbering keeps the wire meaning and the display order stable if the members are ever reordered in source.
- **Why it's built this way**: making the enum's numeric order the sort key means a consumer that groups by `PartnerType` and orders ascending gets the correct display order for free, with no separate lookup table to keep in sync.
- **Where it's used**: carried on [`Partner.PartnerType`](#partner) (set by the private constructor `Create` uses, and by `Update`) and on [`PartnerDTO.PartnerType`](#partnerdto). Seeded by `ConferenceModuleDbSeeder`'s sample partners, three `Community` and one `Special`. Read by the ADC home page's partner band: `ADCHome` groups the fetched partners by `PartnerType`, orders the groups ascending so `Community` renders first, and orders each group by `Sort` then `Name`. Exercised across the full CRUD test surface for `Partner` (domain, application, API, and UI test projects for creation, update, and validation).

---

### UserConferenceEventAnswerExportDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Exports` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/UserConferenceEventAnswerExportDTO.cs` · Level 0 · record (sealed class)

- **What it is**: one event-level feedback answer a user authored, shaped for the data-subject export: which question, which event, the answer text, and when it was submitted.
- **Depends on**: nothing first-party beyond the `QuestionIdentifierType` and `EventIdentifierType` aliases.
- **Walkthrough**: a `sealed record class` with four `required` init-only members: `QuestionId`, `EventId`, `AnswerValue` (`string`), and `CreatedOn` (`DateTime`, UTC). No behavior; it is a pure value carrier.
- **Why it's built this way**: the export carries ids and the user's own text only, never the `EventQuestionAnswer` entity, so the document can cross the gRPC boundary and be serialized into the user's download without leaking domain types. Its session twin is [`UserConferenceSessionAnswerExportDTO`](#userconferencesessionanswerexportdto).
- **Where it's used**: collected into [`UserConferenceExportDTO.EventFeedbackAnswers`](#userconferenceexportdto) and built by `UserConferenceExportService` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Exports/UserConferenceExportService.cs`, projected in SQL from the user's own event answers); mapped across the process boundary by `UserConferenceExportServiceGrpcAdapter`.

---

### UserConferenceLinkedSpeakerExportDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Exports` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/UserConferenceLinkedSpeakerExportDTO.cs` · Level 0 · record (sealed class)

- **What it is**: the [`Speaker`](#speaker) profile linked to a user's account (`Speaker.LinkedUserId`), shaped for the data-subject export: the profile id, the name, the organizer-held email, and the public profile fields (tagline, bio, picture, and the four social and web links).
- **Depends on**: nothing first-party beyond the `SpeakerIdentifierType` alias; BCL `string` otherwise.
- **Concept**: the same id-and-values export row its answer siblings use (see [`UserConferenceEventAnswerExportDTO`](#userconferenceeventanswerexportdto)), applied to a profile rather than to authored text. `[Rubric §11, Security]` (here, the privacy side: personal data is disclosed to its subject completely): the doc comment states why the email travels in the export rather than being assumed: it is organizer-held and can differ from the account's own address. The service doc adds that PRIVACY.md section 12 promises a section for each kind of data held about the user, that the erasure path anonymizes the same email, and that a soft-deleted profile is not exported.
- **Walkthrough**: a `sealed record class` of init-only members. Three are `required`: `SpeakerId`, `FirstName`, and `LastName`. The rest are `string?`, null when the profile holds nothing: `Email`, `TagLine`, `Bio`, `ProfilePicture`, `TwitterHandle`, `LinkedInUrl`, `GitHubUrl`, and `WebsiteUrl`. No behavior; a pure value carrier.
- **Why it's built this way**: plain strings and an id, never the `Speaker` entity or its email value object, let the row cross the gRPC boundary and serialize into the user's download without leaking domain types. Carrying the whole profile, email included, keeps export and erasure covering the same data.
- **Where it's used**: carried on [`UserConferenceExportDTO.LinkedSpeaker`](#userconferenceexportdto). Built by [`UserConferenceExportService`](group-18-conference-application.md#userconferenceexportservice)'s `GetLinkedSpeakerAsync`, which loads the speaker rows whose `LinkedUserId` is the user with the soft-delete filter left on, maps the lowest-id match in memory because the email is a value object behind a converter (`Email?.Value`), and returns `null` when there is none. On the wire, [`UserConferenceExportGrpcService`](group-20-conference-api-grpc.md#userconferenceexportgrpcservice) sends each null field as the empty string (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Grpc/UserConferenceExportGrpcService.cs`) and [`UserConferenceExportServiceGrpcAdapter`](group-20-conference-api-grpc.md#userconferenceexportservicegrpcadapter) maps the empty strings back to `null` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/UserConferenceExportServiceGrpcAdapter.cs`). Identity's [`ConferenceUserDataExportSection`](group-24-identity-module.md#conferenceuserdataexportsection) copies it field by field into its own [`UserDataExportLinkedSpeakerDTO`](group-24-identity-module.md#userdataexportlinkedspeakerdto) (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/ConferenceUserDataExportSection.cs`).

---

### UserConferenceSessionAnswerExportDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Exports` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/UserConferenceSessionAnswerExportDTO.cs` · Level 0 · record (sealed class)

- **What it is**: one session-level feedback answer a user authored, shaped for the data-subject export: question, session, answer text, and submission time.
- **Depends on**: nothing first-party beyond the `QuestionIdentifierType` and `SessionIdentifierType` aliases.
- **Walkthrough**: a `sealed record class` with four `required` init-only members: `QuestionId`, `SessionId`, `AnswerValue` (`string`), and `CreatedOn` (`DateTime`, UTC). It differs from [`UserConferenceEventAnswerExportDTO`](#userconferenceeventanswerexportdto) only in the parent id.
- **Why it's built this way**: keeping the session and event answers as two separate record types keeps each id strongly typed (`SessionIdentifierType` versus `EventIdentifierType`) instead of one generic "target id" that could be confused.
- **Where it's used**: collected into [`UserConferenceExportDTO.SessionFeedbackAnswers`](#userconferenceexportdto) and populated by `UserConferenceExportService` from the user's own non-deleted session answers.

---

### RoomCheckInCodeDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInCodeDTO.cs` · Level 0 · record (sealed)

- **What it is**: the organizer-only view of a room's self check-in code: which room, its current code,
  and whether the server currently accepts only that code. It also declares the code's length cap and the
  error code a rejected lookup answers with. Every room is issued a code when it is created, and the rooms
  that predate that were backfilled once (doc comment).
- **Depends on**: [RoomCheckInSettings](#roomcheckinsettings), whose `RequireCode` flag `CodeRequired`
  reports; the `RoomIdentifierType` alias; BCL otherwise.
- **Concept introduced, the secret kept off the public read.** `[Rubric §11, Security]` (assesses
  whether sensitive data is exposed only to callers entitled to it): the code printed on the room's QR is
  the attendee's proof of presence, so it is not a field on [RoomDTO](#roomdto). The room reads are
  anonymous, and [RoomDTOMapper](group-18-conference-application.md#roomdtomapper) leaves the code out on
  purpose (`[MapperIgnoreSource(nameof(Room.CheckInCode))]`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/DTOs/RoomDTOMapper.cs`);
  this separate record is served only by the permission-guarded organizer endpoint. `[Rubric §15, Best
  Practices & Code Quality]` also applies: like [RoomDTO](#roomdto), the `*.Shared` record is the single
  home for the constants that Conference's Application and Infrastructure projects and the Engagement
  module all read.
- **Walkthrough**
  - `CodeMaxLength = 64`: the column and request cap; the issued codes are 32
    hex characters, so the cap leaves headroom (doc comment).
  - `RejectedErrorCode = "Room.CheckInCodeRejected"`: the validation error
    code a room lookup answers with when the presented code is refused, so the check-in page can tell the
    attendee to scan the code at the door. A wrong code is always
    refused (issuing another invalidates the previous print); a check-in that presents no code, or one
    against a room that has no code, is refused only while `CodeRequired` is on (doc comment, enforced by `Room.AcceptsCheckInCode`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`).
  - `RoomId`, `required`.
  - `Code`: nullable; `null` only for a room written outside the domain,
    since the domain issues one at creation.
  - `CodeRequired`: mirrors `RoomCheckInSettings.RequireCode`, whether the
    server accepts only a room's current code, so the organizer page can say which mode is on. While it
    is `false`, only a wrong code is refused.
- **Why it's built this way**: a dedicated record (instead of a nullable `Code` on [RoomDTO](#roomdto))
  makes it structurally impossible for the anonymous, output-cached room reads to leak the code. Carrying
  `RejectedErrorCode` as a shared constant lets Engagement recognize the refusal by code across the module
  boundary rather than by message text.
- **Where it's used**: built by [GetRoomCheckInCodeHandler](group-18-conference-application.md#getroomcheckincodehandler)
  and [RotateRoomCheckInCodeHandler](group-18-conference-application.md#rotateroomcheckincodehandler);
  returned by [RoomCheckInCodesController](group-20-conference-api-grpc.md#roomcheckincodescontroller)'s
  `GET` and `POST Rooms/{id}/check-in-code`, both behind `ConferencePermissions.RoomsManage`;
  fetched by the UI through [IRoomUIService](group-21-conference-ui.md#iroomuiservice) and
  [RoomService](group-21-conference-ui.md#roomservice) for the
  [RoomDetail](group-21-conference-ui.md#roomdetail) page. `CodeMaxLength` sizes the column in
  [RoomConfiguration](group-19-conference-infrastructure.md#roomconfiguration)
  and caps the request in the Engagement
  [RoomCheckInRequestValidator](group-22-engagement-module.md#roomcheckinrequestvalidator).
  `RejectedErrorCode` is raised by
  [EventLiveValidationService](group-18-conference-application.md#eventlivevalidationservice),
  documented on [IEventLiveValidationService](#ieventlivevalidationservice), and
  matched by [RecordRoomCheckInHandler](group-22-engagement-module.md#recordroomcheckinhandler)
  to answer with its own "scan the code" error.

### RoomCheckInSettings
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInSettings.cs` · Level 0 · class (sealed)

- **What it is**: the options class for the room self check-in policy, bound from the
  `Conference:RoomCheckIn` configuration section. It holds one switch: whether a room check-in must
  present the room's current code.
- **Depends on**: nothing first-party; bound through the .NET options pattern (`IOptions<T>`).
- **Concept introduced, a staged security switch with a safe default.** `[Rubric §11, Security]`
  (assesses whether controls are enforced server-side) and `[Rubric §17, DevOps &
  Deployment]` (assesses whether a change can roll out without breaking live users): the mobile build
  already installed sends no code, so requiring one immediately would lock those attendees out. With
  `RequireCode` off, a check-in with the right code or no code is accepted and only a wrong one is
  refused; turning it on once the mobile release that carries the scanned code is adopted and the room
  QR codes are reprinted makes only a room's current code acceptable, and a room without a code then
  accepts nothing (doc comment), so enforcement has no bypass
  (`Room.AcceptsCheckInCode`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`). `[Rubric §17, DevOps]` applies in
  how it is bound: deliberately without `ValidateOnStart`, so a missing section keeps the default rather
  than refusing to boot, a documented exception to the fail-fast contract
  ([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
- **Walkthrough**
  - `SectionName = "Conference:RoomCheckIn"`.
  - `RequireCode`: `bool`, `init`-only, `false` by default.
- **Why it's built this way**: the flag lives in configuration rather than code so the enforcement can
  be tightened at the moment mobile adoption and the reprinted room QR codes allow, without a code
  change, and its default is the non-breaking mode. The Conference service's `appsettings.json` also
  states `RequireCode: false` explicitly.
- **Where it's used**: bound in the Conference service host
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`).
  Injected as `IOptions<RoomCheckInSettings>` into
  [EventLiveValidationService](group-18-conference-application.md#eventlivevalidationservice),
  which passes `RequireCode` to `Room.AcceptsCheckInCode`, and into
  [GetRoomCheckInCodeHandler](group-18-conference-application.md#getroomcheckincodehandler) and
  [RotateRoomCheckInCodeHandler](group-18-conference-application.md#rotateroomcheckincodehandler),
  which echo it as [RoomCheckInCodeDTO](#roomcheckincodedto)`.CodeRequired`.
- **Caveats / not-in-source**: the Conference service is the only host that binds the section. That is
  enough because every consumer is a Conference handler or service running in that process; a host that
  did not bind it would get the `false` default from an unbound `IOptions<T>`.

### RoomSessionInfo
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomSessionInfo.cs` · Level 0 · record (sealed)

- **What it is**: the answer to "which session is this room hosting right now": the resolved session id and title, the owning event, and that event's published flag. It is what the Engagement room check-in flow gets back when an attendee scans a printed room QR.
- **Depends on**: the `SessionIdentifierType` and `EventIdentifierType` aliases; BCL otherwise. No first-party types.
- **Concept introduced, the server-resolved target (never trust a client-supplied id).** `[Rubric §11, Security]` (assesses whether authorization-relevant inputs are decided server-side): the attendee's device sends a **room** id, not a session id, and Conference resolves which session that room is hosting at the call instant. A tampered QR therefore cannot record a check-in against an arbitrary session. `[Rubric §9, API & Contract Design]` also applies in a subtle way: `SessionTitle` rides along so the caller can render a confirmation without a second cross-module call, and the **grace window travels in the request** rather than living on this record, because "how early does a scan count" is check-in policy owned by Engagement, not schedule data owned by Conference. The doc comment on [`IEventLiveValidationService`](#ieventlivevalidationservice) restates the same split.
- **Walkthrough**: a positional `sealed record` with four parameters, `SessionId` (the session the room is hosting at the query instant), `SessionTitle`, `EventId` (the owning event), and `IsPublished`. No behavior.
- **Why it's built this way**: bundling the title and the published flag with the id keeps the door-scan path to a single cross-module round-trip, and keeping the grace window out of the record preserves the boundary: Conference answers the schedule question, Engagement decides the policy.
- **Where it's used**: produced by [`EventLiveValidationService.GetCurrentRoomSessionInfoAsync`](group-18-conference-application.md#eventlivevalidationservice), which answers `NotFound` for an unknown or removed room, checks the presented room code, leaves out unscheduled, service and status-ineligible sessions, resolves the event's zone without a fallback, converts session wall-clock times through [`CalendarExportMapper.ToUtc`](group-18-conference-application.md#calendarexportmapper), and prefers an in-progress session over an upcoming one inside the grace window. Carried over the wire by [`EventLiveValidationServiceGrpcAdapter`](group-20-conference-api-grpc.md#eventlivevalidationservicegrpcadapter) against the `GetCurrentRoomSessionInfo` rpc (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/Protos/event_live_validation.proto`). Consumed by the Engagement [`RecordRoomCheckInHandler`](group-22-engagement-module.md#recordroomcheckinhandler), which passes the configured grace window (`CheckInSettings.RoomCheckInGraceMinutes`, default 15), collapses a `NotFound` into a generic "no session is running in this room right now" answer so room ids do not leak while still propagating transport failures unchanged, rejects an unpublished event, and uses the resolved `SessionId`/`SessionTitle` for the check-in row and its response.

---

### SessionAssetDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/SessionAssets/SessionAssetDTO.cs` · Level 1 · record

- **What it is**: the read-side DTO for one session asset row: identity and concurrency token, the FKs to
  the owning event and session, the [SessionAssetKind](#sessionassetkind) discriminator, title and URL,
  the file-only metadata (blob name, content type, size), a display sort order, and the uploading
  speaker.
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)
  and [IConcurrencyAware](group-12-api-hosting-mapping.md#iconcurrencyaware), the two contracts it
  implements; [SessionAssetKind](#sessionassetkind) for the `Kind` property; the
  `SessionAssetIdentifierType`, `EventIdentifierType`, `SessionIdentifierType` and `SpeakerIdentifierType`
  aliases.
- **Concept introduced, the DTO as the single source of the asset field caps.** `[Rubric §15, Best
  Practices & Code Quality]` (assesses whether one fact lives in one place), the same pattern
  [SessionDTO](#sessiondto) uses for its own fields. Four `const int` caps at the top of this type are the only declaration of the asset field lengths: `TitleMaxLength` 200,
  `UrlMaxLength` 2000 (matching the other URL columns in the module), `BlobNameMaxLength` 500 and
  `ContentTypeMaxLength` 100 (both files-only).
- **Concept, the concurrency-aware read contract.** `[Rubric §9, API & Contract Design]` and `[Rubric §8,
  Data Architecture]`, mirroring [SessionDTO](#sessiondto): beyond `IBaseDTO`'s `Id`, this DTO implements
  [IConcurrencyAware](group-12-api-hosting-mapping.md#iconcurrencyaware) and carries the EF
  `RowVersion` token. The list read returns the token in the body of each row; the conditional `PUT`
  takes it in `If-Match` and answers with the new one as the `ETag`.
- **Walkthrough**
  - Field caps: the four `const int` values described above.
  - Identity and concurrency: `Id` (`required`) and `RowVersion`.
  - Foreign keys: `EventId` and `SessionId`, both
    `required`, so an asset cannot be constructed on the wire without its owning event and session.
  - `Kind`: the [SessionAssetKind](#sessionassetkind) discriminator.
  - `Title` and `Url`, both `required`.
  - File-only metadata, all nullable and unset for a `Link` row: `BlobName`, `ContentType` and `SizeBytes`.
  - `SortOrder`: the display order within the session's asset list. A new file or link always lands
    after the existing materials, because the server picks its value
    (`SessionAssetAccessService.GetNextSortOrderAsync`).
  - `UploadedBySpeakerId`: nullable; `null` when an organizer added the asset
    on the session's behalf rather than the speaker.
- **Why it's built this way**: keeping the file-only fields nullable rather than splitting the DTO into a
  `FileAsset`/`LinkAsset` pair lets both kinds share one wire contract and one list endpoint, with
  [SessionAssetKind](#sessionassetkind) as the single flag callers branch on. The hand-declared record
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)) keeps the contract
  explicit and decoupled from the EF entity; Mapperly generates only the field copy.
- **Where it's used**: produced by the Mapperly-generated
  [SessionAssetDTOMapper](group-18-conference-application.md#sessionassetdtomapper) and returned by
  [UploadSessionAssetHandler](group-18-conference-application.md#uploadsessionassethandler),
  [AddSessionAssetLinkHandler](group-18-conference-application.md#addsessionassetlinkhandler),
  [UpdateSessionAssetHandler](group-18-conference-application.md#updatesessionassethandler) and
  [GetSessionAssetsHandler](group-18-conference-application.md#getsessionassetshandler), which lists by
  `SortOrder` and then creation time. Its four caps are re-exported by
  [SessionAssetInvariants](#sessionassetinvariants). Exposed by
  [SessionAssetsController](group-20-conference-api-grpc.md#sessionassetscontroller) and consumed in the UI
  through [ISessionAssetUIService](group-21-conference-ui.md#isessionassetuiservice) by
  [SessionAssetsPanel](group-21-conference-ui.md#sessionassetspanel) and
  [SessionAssetsDownloadList](group-21-conference-ui.md#sessionassetsdownloadlist).

### PartnerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Partners/PartnerDTO.cs` · Level 1 · record (class)

- **What it is**: the wire DTO for a [`Partner`](#partner), the community organization or special partner shown in the ADC home page's public partners band.
- **Depends on**: `IBaseDTO<TIdentifierType>` and `IConcurrencyAware` (both implemented), closed over `PartnerIdentifierType`; [`PartnerType`](#partnertype); the `EventIdentifierType` alias for its foreign key.
- **Concept**: the same aggregate-DTO shape [`EventDTO`](#eventdto) uses at a smaller scale, length constants and a concurrency token living on the DTO because, per its own doc comment, it is the lowest layer the domain invariants, EF configuration, and UI can all reach. `[Rubric §9, API & Contract Design]` (a stable, purpose-built contract) and `[Rubric §8, Data Architecture]` (`IConcurrencyAware` round-trips the EF `RowVersion` token so a concurrent edit is detected instead of silently overwritten).
- **Walkthrough**: four length constants, `NameMaxLength = 200`, `LogoUrlMaxLength = 2000`, `DescriptionMaxLength = 2000`, and `WebsiteUrlMaxLength = 2000`; identity and concurrency, `Id` (`required`) and `RowVersion` (`byte[]` defaulting to `[]`); `Name` (`required string`) and `PartnerType`; optional scalars `LogoUrl`, `Description`, and `WebsiteUrl` (all `string?`); `Sort` (`int`, the display order within the partner's type group); and `EventId` (`required`, the owning event's foreign key), so neither the mapper nor a test fixture can build a partner DTO without naming its event.
- **Why it's built this way**: keeping the four length constants on the DTO rather than duplicating them in the domain lets `PartnerInvariants` re-export them by reference (`NameMaxLength = PartnerDTO.NameMaxLength` and the same pattern for the other three) instead of restating the numbers, so the UI, the domain guard, and the EF configuration all read one source of truth.
- **Where it's used**: mapped from [`Partner`](#partner) by the Mapperly-generated `PartnerDTOMapper.MapToDTO` ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)); it is the DTO type parameter of `CreatePartnerHandler` (built over `CreateEntityHandlerBase<PartnerCreateRequest, Partner, PartnerIdentifierType, PartnerDTO>`) and of `PartnersController`, so its inherited GetAll/GetById/Create/paged/export actions all speak it (the lookup action answers with `BaseLookup` rows instead). Read by the ADC home page's partner band, grouped and sorted client-side, and bound by the UI's `PartnerFormModel`/`PartnerEditModel`.

---

### UserConferenceExportDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Exports` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/UserConferenceExportDTO.cs` · Level 1 · record (sealed class)

- **What it is**: the Conference module's half of the cross-service data-subject export: the feedback answers a user authored, split into session answers and event answers, and the speaker profile linked to the account (doc comment).
- **Depends on**: [`UserConferenceSessionAnswerExportDTO`](#userconferencesessionanswerexportdto), [`UserConferenceEventAnswerExportDTO`](#userconferenceeventanswerexportdto), and [`UserConferenceLinkedSpeakerExportDTO`](#userconferencelinkedspeakerexportdto).
- **Walkthrough**: a `sealed record class` with three init-only members: two collections, `SessionFeedbackAnswers` and `EventFeedbackAnswers`, both `IReadOnlyList<>` defaulting to `[]`, and `LinkedSpeaker` (`UserConferenceLinkedSpeakerExportDTO?`), `null` when no profile is linked. The defaults mean `new UserConferenceExportDTO()` is a valid "nothing to export" document.
- **Why it's built this way**: the empty collections are what the real service returns when no attendee-feedback question exists; it resolves the linked speaker first, so even that early return still carries the profile. A caller never null-checks the collections, and the nullable `LinkedSpeaker` states "no profile" directly.
- **Where it's used**: returned by [`IUserConferenceExportService`](#iuserconferenceexportservice), built by [`UserConferenceExportService`](group-18-conference-application.md#userconferenceexportservice), carried over gRPC by [`UserConferenceExportGrpcService`](group-20-conference-api-grpc.md#userconferenceexportgrpcservice) and [`UserConferenceExportServiceGrpcAdapter`](group-20-conference-api-grpc.md#userconferenceexportservicegrpcadapter), and consumed by Identity's [`ConferenceUserDataExportSection`](group-24-identity-module.md#conferenceuserdataexportsection).

---

### RoomDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Rooms` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomDTO.cs` · Level 1 · record (class)

- **What it is**: the richest of the event child DTOs, a conference room within an event's venue, with display and accessibility metadata. It also declares the four room field-length caps that the rest of the stack reads.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) closed over `RoomIdentifierType` and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both from `MMCA.Common.Shared.DTOs`); the foreign key uses `EventIdentifierType`.
- **Concept introduced, the DTO as the lowest common home for a shared constant.** The child-DTO shape itself is the one [`EventQuestionAnswerDTO`](#eventquestionanswerdto) introduces; what is new here is that the DTO owns the length constants. `[Rubric §15, Best Practices & Code Quality]` (assesses whether a fact is written once): the domain invariants sit in Conference.Domain, the EF configuration in Conference.Infrastructure, and the form model in Conference.UI, and Domain and UI cannot reference each other. The `*.Shared` project is the lowest layer all of them can reach, so the caps live on the DTO and everyone reads or re-exports them rather than re-typing them. `[Rubric §21, Accessibility]` is worth naming too, because accessibility data is modelled as first-class room data (`AccessibilityInfo`) rather than being buried in a free-text description. `[Rubric §8, Data Architecture]` applies as well: `IConcurrencyAware` round-trips the room's own EF `RowVersion` token, so a concurrent edit to the same room is detected instead of silently overwritten ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
- **Walkthrough**
  - Length constants: `NameMaxLength = 255`, `FloorMaxLength = 100`, `LocationMaxLength = 255`, `AccessibilityInfoMaxLength = 500`.
  - Three `required` members, `Id`, `Name`, and `EventId` (the parent foreign key).
  - `RowVersion` (`byte[]`, defaulting to `[]`): the concurrency token `IConcurrencyAware` requires.
  - `Sort` is a plain `int` display order that defaults to zero. Four optional members follow, `Capacity` (`int?`), `Floor` (`string?`), `Location` (`string?`), and `AccessibilityInfo` (`string?`), each null when absent.
  - `EventName` (`string?`, declared last in the file): the parent event's name, flattened from the `Event` navigation. It exists purely for sorting, the room grid orders by event name, and the query service maps this field to the `Event.Name` entity path so the database does the ordering rather than the client. A room read fills it only when it asks for FK navigations (`includeFKs=true`), which list reads do not (a room nested in an `EventDTO` carries it too, because EF Core sets `Room.Event` when it loads the event's rooms), so a UI that needs to display the event name resolves it from its own lookup instead of relying on this field.
- **Why it's built this way**: a room imported from Sessionize often has nothing beyond a name and a sort order, so everything past those is nullable. Making `EventId` required keeps a room from existing on the wire without an owning event. The constants live here so the same number reaches the database column, the domain guard, and the input counter from one declaration. `EventName` is opt-in rather than always-populated because most reads (list pages) do not need it, and always joining the event just to flatten a name would be a needless query cost on the common path. The token is the room's own rather than the parent event's because a room is a child of the event: the update stamps the stated version on the tracked room, not on the event.
- **Where it's used**: nested in [`EventDTO.Rooms`](#eventdto); mapped from the [`Room`](#room) entity by [`RoomDTOMapper`](group-18-conference-application.md#roomdtomapper). The constants are re-exported by [`EventInvariants`](#eventinvariants) as `RoomNameMaxLength`, `RoomFloorMaxLength`, `RoomLocationMaxLength`, and `RoomAccessibilityInfoMaxLength`, which the guard itself uses and which [`RoomConfiguration`](group-19-conference-infrastructure.md#roomconfiguration) turns into EF `HasMaxLength` calls; the UI reads them straight off the DTO in `RoomFormModel` and `RoomFormFields`. `EventName` is the field the room grid ([`RoomList`](group-21-conference-ui.md#roomlist)) sorts by; the cell itself shows the name from the page's own event lookup. [`RoomEntityQueryService`](group-18-conference-application.md#roomentityqueryservice) maps the field to `Event.Name`. `RowVersion` is copied from the loaded room by the UI's `RoomEditModel.ToUpdated`, stated by the caller in the `If-Match` header of the room update on `RoomsController`, and stamped on the tracked room by [`UpdateRoomHandler`](group-18-conference-application.md#updateroomhandler), for the reason the doc comment on `UpdateRoomCommand` gives.

---

### IUserConferenceExportService
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Exports` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Exports/IUserConferenceExportService.cs` · Level 2 · interface

- **What it is**: the owned cross-module contract through which Identity's data-subject export asks Conference for the feedback answers a user authored and the speaker profile linked to the account, without referencing any Conference entity.
- **Depends on**: [`UserConferenceExportDTO`](#userconferenceexportdto), [`ServiceContractAttribute`](group-13-grpc-contracts.md#servicecontractattribute) (the `[ServiceContract]` marker on the interface), and the `UserIdentifierType` alias.
- **Concept introduced, the same owned-interface boundary applied to an export.** `[Rubric §7, Microservices Readiness]`: it follows the pattern described under [`IEventLiveValidationService`](#ieventlivevalidationservice): the interface lives in Conference's `*.Shared`, the real implementation is injected when Conference is in-process, and a gRPC adapter satisfies it after extraction.
- **Walkthrough**: one method, `GetUserConferenceExportAsync(UserIdentifierType userId, CancellationToken)`, returning a `Task<UserConferenceExportDTO>` (not a `Result`). Per the doc comment it returns only answers to attendee-feedback questions (`QuestionSource == "User"`), plus the speaker profile linked to the account; Sessionize-imported answers are programme data and are never included.
- **Why it's built this way**: the implementation applies that rule by loading the `User`-sourced question ids first and then querying each answer table on `CreatedBy == userId` and those question ids. The question lookup runs with the query filters off, so an answer to a question deleted later is still exported. The answers' own soft-delete query filter stays on, so withdrawn or already-erased answers, and the answers of a deleted session or event, are not exported as active personal data. The linked profile is looked up by `Speaker.LinkedUserId`, also with the soft-delete filter on, and exported with its organizer-held email, but without the top-speaker flag, the category items and the speaker's question answers; see [`UserConferenceLinkedSpeakerExportDTO`](#userconferencelinkedspeakerexportdto).
- **Where it's used**: implemented by [`UserConferenceExportService`](group-18-conference-application.md#userconferenceexportservice), registered with `TryAddScoped` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`); served over gRPC by [`UserConferenceExportGrpcService`](group-20-conference-api-grpc.md#userconferenceexportgrpcservice) and consumed via [`UserConferenceExportServiceGrpcAdapter`](group-20-conference-api-grpc.md#userconferenceexportservicegrpcadapter), wired by a `Replace` in the Conference.Contracts client registration (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/DependencyInjection.cs`). Identity's [`ConferenceUserDataExportSection`](group-24-identity-module.md#conferenceuserdataexportsection) takes it by constructor. ADR-076 covers the data-subject export.

---

### NowNextSessionDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/NowNextDTO.cs` · Level 0 · record

- **What it is**: one session row inside the "happening now / up next" snapshot. It carries just enough
  to render and deep-link a glanceable session tile: identity, title, room, and the start/end pair in
  both event-local wall clock and UTC.
- **Depends on**: nothing first-party (the `SessionIdentifierType` alias resolves through the
  solution-wide `global using` set up in `Directory.Build.props`); BCL only (`DateTime`,
  `DateTimeOffset`). This is an identity-less read projection, not a persisted-entity DTO, so unlike its
  neighbours in this folder it does not implement
  [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype).
- **Concept introduced, the dual-clock read model.** `[Rubric §9, API & Contract Design]` (assesses
  whether a contract hands each consumer the shape it needs without post-processing). This DTO ships
  each boundary time **twice**: `StartsAtLocal`/`EndsAtLocal` as `DateTime` wall clock in the event's
  time zone for a badge or widget that just prints the string, and
  `StartsAtUtc`/`EndsAtUtc` as `DateTimeOffset` for a caller doing its own time
  math. The doc comment on the parent states the split rationale. `[Rubric §12,
  Performance & Scalability]`: precomputing both forms server-side keeps a mobile or widget client free
  of time-zone conversion.
- **Walkthrough**: a positional `sealed record` with seven parameters:
  `SessionId` (the deep-link target), `Title`, a nullable `RoomName` that is `null` when the session has
  no room assigned, then the two local `DateTime`s and the two UTC
  `DateTimeOffset`s. There is no `Create` factory: this is a read-side projection assembled from
  already-stored rows by [GetNowNextHandler](group-18-conference-application.md#getnownexthandler),
  not a domain value object that must guard its own invariants.
- **Why it's built this way**: a positional record gives structural equality and immutability with no
  boilerplate, which is all a read model needs. It is the row element of [NowNextDTO](#nownextdto)
  rather than a standalone contract, so it lives in that same file (the parent's doc comment ties the
  snapshot to adc-specifications section 11.10 and the Android home-screen widget).
- **Where it's used**: nested as the `Now` and `Next` lists on [NowNextDTO](#nownextdto); each row is
  built by the handler's private `ToRow` step from a
  [NowNextSessionRow](group-18-conference-application.md#nownextsessionrow), the narrow projection the
  handler reads instead of whole `Session` aggregates, then served on the anonymous now-next endpoints of
  [EventsController](group-20-conference-api-grpc.md#eventscontroller).

### SessionStatuses
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionStatuses.cs` · Level 0 · class (static)

- **What it is**: the catalog of the six recognized Sessionize session-status strings, plus the predicate `IsEligible()` that decides public display, attendee bookmarking, and post-session feedback (BR-49). [`Session.Status`](#session) is a free-text field imported from Sessionize; this class is the one place in the module that gives those strings behavioral meaning. It lives in `Shared` so the domain, the handlers and the UI apply one BR-49 rule and one status vocabulary.
- **Depends on**: nothing first-party (only `StringComparison` from the BCL).
- **Concept introduced, the allow-list over external free text.** `[Rubric §4, Domain-Driven Design]` (assesses whether the model mirrors the business and speaks its language) and `[Rubric §7, Microservices Readiness]` (assesses deliberate handling of externally-sourced data). Two design choices are worth reading carefully:
  - **`const string`, not a C# `enum`.** Sessionize can return a status this list has never seen. String constants mean an unknown value simply fails to match; a deserialization-bound enum would have to decide what to do with it.
  - **Visibility is an allow-list decided centrally, not a per-constant flag.** The remarks say so outright: a status is publicly visible only if it is `Accepted` or unset, so *adding a constant here does not make it publicly visible*. That is the safe default for a field fed by an external system: the failure mode of a new Sessionize status is "not shown yet", not "leaked".
- **Walkthrough**
  - Six `const string` values: `Accepted`, `Waitlisted`, `AcceptQueue` = `"Accept_Queue"`, `Nominated`, `DeclineQueue` = `"Decline_Queue"`, `Declined`. Note that two of the literal values carry an underscore the C# identifier does not.
  - `IsEligible(string? status)`: returns true when `status is null` **or** equals `Accepted` case-insensitively (`StringComparison.OrdinalIgnoreCase`). Everything else is ineligible, known and unknown alike. The null branch is not an oversight: the organizer create form sends no status, as the doc comment records.
- **Why it's built this way**: keeping the eligibility predicate in `Shared`, the lowest layer the domain, the handlers and the UI can all reach, means every consumer applies the identical definition, and tightening the rule is a one-line edit here rather than a search across layers.
- **Where it's used**: on the server, [`SessionInvariants.EnsureStatusIsEligible`](#sessioninvariants); the calendar-export filter [`SessionCalendarExport.IsExportable`](#sessioncalendarexport); the session-asset access check in [`SessionAssetAccessService`](group-18-conference-application.md#sessionassetaccessservice); the bookmark-count read in [`GetSessionBookmarkCountsHandler`](group-18-conference-application.md#getsessionbookmarkcountshandler); and the organizer session-selection dashboard's status bucketing in [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), whose headline counts and private category-distribution, speaker-overlap and locality passes all bucket by these constants. In the UI, [`PublicSessionDetail`](group-21-conference-ui.md#publicsessiondetail), the public session list view and the Engagement feedback, live and presenter pages call `IsEligible` directly; [`SessionStatusDisplay`](group-21-conference-ui.md#sessionstatusdisplay) picks a status chip's color and label from the constants, and [`SessionList`](group-21-conference-ui.md#sessionlist) and the selection dashboard's [`SessionSelectionDisplay`](group-21-conference-ui.md#sessionselectiondisplay) filter by them.
- **Caveats / not-in-source**: one consumer deliberately does *not* call `IsEligible`. [`PublicSessionStatusSpecification`](group-18-conference-application.md#publicsessionstatusspecification) restates the same rule as an expression tree, `s => s.Status == null || s.Status == SessionStatuses.Accepted`, because a method call cannot be translated to SQL; its own doc comment records the reason. The two definitions are kept in sync by hand.

---

### NowNextDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/NowNextDTO.cs` · Level 1 · record

- **What it is**: the "happening now / up next" snapshot for a single event: which sessions are running
  at the query instant and which start next, plus whether the event is currently live.
- **Depends on**: [NowNextSessionDTO](#nownextsessiondto) (Level 0, the row type); the
  `EventIdentifierType` alias; BCL (`IReadOnlyList<T>`).
- **Concept introduced, the composed glanceable read model.** `[Rubric §9, API & Contract Design]`
  (assesses purpose-built read contracts over exposing raw entities). Rather than make a widget page the
  full session list and filter client-side, this DTO is the entire payload of the now-next endpoint: one
  event's identity plus two pre-filtered session batches. `[Rubric §5, Vertical Slice]`: the snapshot is
  shaped by exactly one query's needs, "what is on, what is next", and every surface that asks that
  question reads this one payload.
- **Walkthrough**: a positional `sealed record` with five parameters.
  - `EventId` and `EventName` name the featured event; the handler fills them
    from the selected [Event](#event) aggregate.
  - `IsLive` is `true` when the event's live window contains the query instant. The
    window itself is computed by [CurrentEventSelector](#currenteventselector) and compared against
    `TimeProvider`'s UTC now, so the flag is deterministic under test.
  - `Now` holds the sessions whose UTC window brackets the query instant, ordered
    by start then room name; it is empty outside session hours.
  - `Next` holds the **batch** sharing the earliest future start, ordered by room name, so parallel
    tracks surface together instead of one arbitrary winner.
  Both batches are `IReadOnlyList<NowNextSessionDTO>`, so the shape is a fixed, ordered projection the
  caller cannot mutate.
- **Why it's built this way**: batching `Next` as a list rather than a single session is the modelling
  decision that makes the widget correct on a multi-track schedule. Local-plus-UTC times live on the row
  type, keeping this envelope thin. The endpoint is `[AllowAnonymous]` and output-cached for 60 seconds
  under the `NowNextCache` policy because the payload is public and changes with
  the clock, which is the `[Rubric §12, Performance & Scalability]` lever for a widget that polls.
- **Where it's used**: returned as `Result<NowNextDTO>` by
  [GetNowNextHandler](group-18-conference-application.md#getnownexthandler)
  for [GetNowNextQuery](group-18-conference-application.md#getnownextquery); exposed by
  [EventsController](group-20-conference-api-grpc.md#eventscontroller) both per event
  (`GET Events/{id}/now-next`) and in the id-less "current event" form the
  home-screen widget calls (`GET Events/now-next`). The Conference MCP server's `now_next` tool
  runs the same query and reports its answer.
  Two clients mirror the wire shape locally instead of using the type: the Android widget reads
  [NowNextWidgetContent](group-25-adc-host-composition.md#nownextwidgetcontent) (shown by
  [NowNextWidgetProvider](group-25-adc-host-composition.md#nownextwidgetprovider)), and Engagement's
  [INowNextService](group-22-engagement-module.md#inownextservice) returns a snapshot that keeps only a
  subset of the fields.

### SessionCategoryItemDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionCategoryItemDTO.cs` · Level 1 · record

- **What it is**: the DTO for one row of the many-to-many join between a session and a category item
  (the topic, format, level and similar tag taxonomies).
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype); the `SessionCategoryItemIdentifierType`, `SessionIdentifierType`
  and `CategoryItemIdentifierType` aliases.
- **Concept introduced, the join-row DTO.** `[Rubric §9, API & Contract Design]` (assesses contracts
  that mirror the relational model without leaking EF entities). This is the read-side twin of the
  [SessionCategoryItem](#sessioncategoryitem) link entity: it carries its own surface `Id` plus the two
  foreign keys that define the association, and nothing else. `[Rubric §8, Data Architecture]`: a join
  with its own identity, rather than a bare composite key, is what lets the association be addressed,
  created and deleted as a resource in its own right.
- **Walkthrough**: a `record class` implementing
  [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) with three
  `required init` members: `Id` (the join row's own key),
  `SessionId` (FK to the parent session) and `CategoryItemId` (FK to the category item). `required`
  forces every member to be set at construction, `init` freezes them afterwards. It shares its exact
  shape with [SessionSpeakerDTO](#sessionspeakerdto), where the family walkthrough lives.
- **Why it's built this way**: a hand-declared record keeps the wire contract explicit and decoupled
  from the EF link entity ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)
  manual DTO mapping).
- **Where it's used**: nested as `SessionCategoryItems` on [SessionDTO](#sessiondto), where
  [SessionDTOMapper](group-18-conference-application.md#sessiondtomapper) produces it from the join rows
  EF Core includes when a read asks for `includeChildren`;
  it is also what the add command returns, through
  [AddSessionCategoryItemHandler](group-18-conference-application.md#addsessioncategoryitemhandler) and
  [SessionCategoryItemsController](group-20-conference-api-grpc.md#sessioncategoryitemscontroller).

### SessionQuestionAnswerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionQuestionAnswerDTO.cs` · Level 1 · record

- **What it is**: the DTO linking a session to a question together with the answer value. One shape
  serves both kinds of answer a session holds: the speaker's own submission answers imported from
  Sessionize, and an attendee's answers to the feedback questions.
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype); the `SessionQuestionAnswerIdentifierType`,
  `SessionIdentifierType` and `QuestionIdentifierType` aliases.
- **Concept**: the join-row DTO with a payload column, a variant of the shape introduced by
  [SessionCategoryItemDTO](#sessioncategoryitemdto). Unlike the two pure two-FK joins, this one also
  carries an attribute *of the relationship*. `[Rubric §9, API & Contract Design]`: the answer belongs
  to the pairing of session and question, not to either side alone, so the join row is the only honest
  place to put it.
- **Walkthrough**: a `record class` implementing
  [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) with four
  `required init` members: `Id`, `SessionId` (FK to the parent
  session), `QuestionId` (FK to the [Question](#question)) and the distinguishing `AnswerValue` string. That extra column is the only structural difference from the two
  pure join DTOs, and note it is `required`: an answer row with no answer cannot be constructed.
- **Why it's built this way**: modelling the answer as a first-class join row (identity plus the answer
  value) lets the session own a replaceable collection of answers, and lets the wire contract stay
  independent of the EF link entity ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Where it's used**: mapped by
  [SessionQuestionAnswerDTOMapper](group-18-conference-application.md#sessionquestionanswerdtomapper).
  It is the row type of `SessionQuestionAnswers` on [SessionDTO](#sessiondto), but that list stays empty
  on session reads: the collection on [Session](#session) carries no `[Navigation]`, so
  `includeChildren=true` does not load it. Returned by
  [BatchAddSessionQuestionAnswersHandler](group-18-conference-application.md#batchaddsessionquestionanswershandler),
  the only create path in the API, which upserts a caller's whole feedback form for one session in one
  command, and served by
  [SessionQuestionAnswersController](group-20-conference-api-grpc.md#sessionquestionanswerscontroller).
  The Sessionize refresh adds its answers to the aggregate directly, in
  [SessionSyncStrategy](group-18-conference-application.md#sessionsyncstrategy). In the UI it is read by
  the attendee feedback form's service and by the organizer
  [OrganizerSessionFeedback](group-21-conference-ui.md#organizersessionfeedback) page.

### SessionSpeakerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionSpeakerDTO.cs` · Level 1 · record

- **What it is**: the DTO for one row of the many-to-many join between a session and a speaker.
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype); the `SessionSpeakerIdentifierType`, `SessionIdentifierType` and
  `SpeakerIdentifierType` aliases.
- **Concept**: identical in shape to [SessionCategoryItemDTO](#sessioncategoryitemdto), the canonical
  two-FK join-row DTO. Both carry their own `Id` plus the two association foreign keys and nothing
  else.
- **Walkthrough**: a `record class` implementing
  [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) with three
  `required init` members: `Id` (join row key), `SessionId` (FK to the
  parent session) and `SpeakerId` (FK to the [Speaker](#speaker)). The three join DTOs in this Sessions
  folder form a near-identical family, an `{Id, parent FK, target FK}` triple per join table, with one
  of them adding a payload field:

  | Type | File | Notes (what differs) |
  |------|-----------|----------------------|
  | `SessionSpeakerDTO` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionSpeakerDTO.cs` | Target FK is `SpeakerId`. |
  | `SessionCategoryItemDTO` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionCategoryItemDTO.cs` | Target FK is `CategoryItemId`. |
  | `SessionQuestionAnswerDTO` | `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionQuestionAnswerDTO.cs` | Target FK is `QuestionId`, plus a required `AnswerValue` string. |

- **Why it's built this way**: giving each join its own surface DTO, rather than exposing a raw
  composite key, keeps the child collections on [SessionDTO](#sessiondto) addressable row by row and
  lets the contract stay independent of the EF link entities
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Where it's used**: nested as `SessionSpeakers` on [SessionDTO](#sessiondto);
  produced by [SessionDTOMapper](group-18-conference-application.md#sessiondtomapper) from the join rows
  EF Core includes; written by
  [AddSessionSpeakerHandler](group-18-conference-application.md#addsessionspeakerhandler) and exposed by
  [SessionSpeakersController](group-20-conference-api-grpc.md#sessionspeakerscontroller). Because the
  collection defaults to empty (see [SessionDTO](#sessiondto)), a session read that leaves
  `includeChildren` at its default of `false` returns sessions with no speakers rather than an error, so
  this is the collection to check first when a session list renders without speaker names.

### SessionDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionDTO.cs` · Level 2 · record

- **What it is**: the full read-side contract for a conference session: the field-length constants, the
  scalar fields (title, schedule, status flags, media URLs), the foreign keys to event and room, and
  the three child collections (speakers, question answers, category items).
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)
  and [IConcurrencyAware](group-12-api-hosting-mapping.md#iconcurrencyaware), the two contracts it
  implements; its three child DTOs [SessionSpeakerDTO](#sessionspeakerdto),
  [SessionQuestionAnswerDTO](#sessionquestionanswerdto) and
  [SessionCategoryItemDTO](#sessioncategoryitemdto); the `SessionIdentifierType`,
  `EventIdentifierType` and `RoomIdentifierType` aliases.
- **Concept introduced, the DTO as the single source of the field caps.** `[Rubric §15,
  Best Practices & Code Quality]` (assesses whether one fact lives in one place). The seven `const int` caps at the
  top of this type are the only declaration of the session field lengths in the
  system: `TitleMaxLength` 500, `DescriptionMaxLength` 8000, `StatusMaxLength` 100,
  `AccessibilityInfoMaxLength` 500, `ResourceLinksMaxLength` 2000, `LiveUrlMaxLength` 2000,
  `RecordingUrlMaxLength` 2000. `DescriptionMaxLength` is 8000 because Sessionize imposes no fixed cap
  of its own and a refresh drops any session the domain refuses, so the constant sits well above the
  longest proposal seen so far (4055 chars). The doc comment explains the placement: `Shared`
  is the lowest layer that Domain, Infrastructure and UI can all reach, so the caps sit here and every
  other layer consumes them. [SessionInvariants](#sessioninvariants) re-exports them as its own
  constants,
  which is what the domain guards, the EF configuration and the validators then read, while the UI form
  binds five of them (title, description, status, accessibility info, resource links) straight off this type
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Sessions/SessionFormModel.cs`).
  One edit here moves the domain guard and the client-side `MaxLength` together. The database column
  follows through a new EF migration, except that the 8000-character description is stored as
  `nvarchar(max)`, so the rules hold that cap and the column does not.
- **Concept, the concurrency-aware read contract.** `[Rubric §9, API & Contract Design]` and `[Rubric
  §8, Data Architecture]`. Beyond `IBaseDTO`'s `Id`, this DTO implements
  [IConcurrencyAware](group-12-api-hosting-mapping.md#iconcurrencyaware), so it round-trips the EF
  `RowVersion` token. The API renders that token as the response `ETag`, and a
  client echoes it in `If-Match` on its next write; a write that states no precondition is refused with
  `428 Precondition Required` rather than falling back to last-write-wins (the contract's own remarks). The `CA1819`
  ("properties should not return arrays") waiver lives once on the interface member in MMCA.Common
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IConcurrencyAware.cs`), not on each implementing DTO.
- **Walkthrough**
  - Field caps: the seven `const int` values described above.
  - Identity and concurrency: `Id` and `RowVersion`, a non-nullable `byte[]`
    defaulting to the empty collection literal `[]`, satisfy the two implemented
    contracts.
  - Scalars: a `required Title`, an optional `Description`, an optional
    `StartsAt`/`EndsAt` pair carried as the event-local wall clock, the time
    attendees read in the event time zone (`EventDTO.TimeZone`), with no UTC offset, a free-text `Status` (Accepted, Declined, Waitlisted, Nominated), four
    `bool` flags (`IsInformed`, `IsConfirmed`, `IsServiceSession`, `IsPlenumSession`),
    two URL strings kept as `string` (`LiveUrl`, `RecordingUrl`), plus
    `AccessibilityInfo`, `ResourceLinks` and a nullable `Duration` in minutes.
  - Foreign keys: a `required EventId` (every session belongs to an event) and an
    optional `RoomId` (a session may not yet be placed in a room).
  - `RoomName`: a nullable, flattened copy of the assigned room's name. It exists
    for sorting: the session grids order by room name rather than the integer `RoomId`, and the query
    service maps this field to the `Room.Name` entity path so the database does the ordering. It is only populated when the read asks for FK navigations
    (`includeFKs=true`), which list reads do not, so a UI that displays the room name resolves it from
    its own lookup instead.
  - Child collections: `SessionSpeakers`, `SessionQuestionAnswers` and
    `SessionCategoryItems`, each an `IReadOnlyCollection<...>` defaulted to `[]`.
- **Why it's built this way**: defaulting each child collection to `[]` means a read that does not ask
  for the children returns an empty collection instead of a null reference, so callers never
  null-check a navigation. The trade-off is that "not loaded" and "genuinely empty" are
  indistinguishable on the wire, so a read that did not ask shows absent data rather than
  an error; `RoomName` carries the same trade-off outside `includeFKs=true` reads. Manual DTO shaping
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html))
  keeps the contract explicit. The generic reads load `SessionSpeakers` and `SessionCategoryItems` through
  EF includes when the request sets `includeChildren=true`. `SessionQuestionAnswers` carries no
  `[Navigation]` marker on the entity ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)),
  so those reads leave it empty and a handler that needs the answers includes them itself.
- **Where it's used**: mapped from the [Session](#session) aggregate by
  [SessionDTOMapper](group-18-conference-application.md#sessiondtomapper), returned by the session read
  endpoints on [SessionsController](group-20-conference-api-grpc.md#sessionscontroller), and consumed by
  the Conference UI session pages through
  [SessionFormModel](group-21-conference-ui.md#sessionformmodel).
- **Caveats / not-in-source**: `Status` is a free-text `string`, not a closed enum, and this DTO does
  not itself constrain the allowed values; the eligibility rule lives in
  [SessionStatuses](#sessionstatuses) (`SessionStatuses.IsEligible`), which the domain applies through
  [SessionInvariants](#sessioninvariants) (`SessionInvariants.EnsureStatusIsEligible`).

### SessionCalendarExport
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/SessionCalendarExport.cs` · Level 3 · class (static)

- **What it is**: the single rule for whether a session can appear in a public calendar (ICS) export. It is a static class with two `IsExportable` overloads and no state.
- **Depends on**: [`SessionStatuses`](#sessionstatuses) (for `IsEligible`) and [`SessionDTO`](#sessiondto) (for the DTO overload).
- **Concept introduced, one predicate in the shared contract layer.** `[Rubric §4, Domain-Driven Design]` (assesses whether a business rule has one authoritative home). The class lives in `Shared`, not in `Application`, so the export handlers and the UI apply the identical test. The doc comment states the goal: a page does not offer an Add to calendar control for a download that `Sessions/{id}/ics` would answer with 404. The predicate covers only the session's own state: the endpoint also answers 404 when the owning event is missing or unpublished, which this class does not test.
- **Walkthrough**
  - `IsExportable(DateTime? startsAt, DateTime? endsAt, bool isServiceSession, string? status)`: true only when both `startsAt` and `endsAt` are set, the session is not a service session (break, lunch and similar), and `SessionStatuses.IsEligible(status)` holds (BR-49). The doc comment notes it is role-independent by design: the ICS document is a public-schedule artifact, so privileged callers get the same filtered export.
  - `IsExportable(SessionDTO session)`: guards with `ArgumentNullException.ThrowIfNull`, then forwards `StartsAt`, `EndsAt`, `IsServiceSession` and `Status` to the primitive overload, so callers that hold a DTO and callers that hold raw fields cannot diverge.
- **Why it's built this way**: the primitive overload exists so server-side code that has not materialized a `SessionDTO` can still call the same rule, while the DTO overload serves the UI, which holds DTOs.
- **Where it's used**: [`CalendarExportMapper`](group-18-conference-application.md#calendarexportmapper) delegates to the primitive overload, and [`ExportEventCalendarHandler`](group-18-conference-application.md#exporteventcalendarhandler) and [`ExportSessionCalendarHandler`](group-18-conference-application.md#exportsessioncalendarhandler) filter through the mapper. [`GetNowNextHandler`](group-18-conference-application.md#getnownexthandler) calls the primitive overload directly with its projected fields. The DTO overload is what [`PublicSessionDetail`](group-21-conference-ui.md#publicsessiondetail) checks before it shows the Add to calendar control.

### ISessionBookmarkValidationService
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/ISessionBookmarkValidationService.cs` · Level 3 · interface

- **What it is**: the cross-module service contract the Engagement module calls to check whether a
  session may be bookmarked, and to list a given event's session ids, without referencing Conference
  domain entities directly.
- **Depends on**: [Result](group-01-result-error-handling.md#result) and
  [ServiceContractAttribute](group-13-grpc-contracts.md#servicecontractattribute), both from
  `MMCA.Common.Shared.Abstractions`; the
  `SessionIdentifierType` and `EventIdentifierType` aliases.
- **Concept introduced, the cross-module boundary interface.** `[Rubric §7, Microservices Readiness]`
  (assesses whether module coupling flows through an abstraction that can be re-satisfied over a wire
  once the modules split into separate services). The arrangement is that the interface is **declared in the owning module's
  `Shared` project** and **implemented in Conference.Application**, so Engagement depends only on the
  abstraction. When both modules run in one process, DI binds the real implementation; when Engagement
  runs as its own service, the same interface is satisfied by a gRPC adapter
  (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Contracts/SessionBookmarkValidationServiceGrpcAdapter.cs`).
- **Concept, the `[ServiceContract]` marker.** `[Rubric §34, Architecture Governance & Documentation]`.
  The attribute is not runtime behavior: it marks this interface as part of a published wire
  surface. The `ServiceContractPurityTestsBase` fitness base checks it in two ways: it scans every mapped
  assembly for types carrying the marker and fails the build if one reaches back into the producing
  service's Domain, Application or Infrastructure layer or is declared inside one, and it fails when an interface that a
  `*.Contracts` adapter implements is missing the marker. The
  marker is what turns "please keep this interface pure" into an enforced rule
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)).
- **Walkthrough**: two async members, both taking `CancellationToken` as the final parameter per the
  codebase convention.
  - `ValidateSessionForBookmarkAsync(SessionIdentifierType, CancellationToken)` returns `Task<Result>` and checks that the session exists, is not a service
    session (BR-91) and has an eligible status (BR-49). The in-process implementation delegates those two
    checks to [SessionInvariants](#sessioninvariants),
    so the module boundary and the aggregate enforce the same rule text. It then requires the owning
    event to be published (BR-108) and answers `NotFound` when it is not. That check runs last, so a
    service or ineligible session of an unpublished event still answers with its own invariant error.
  - `GetSessionIdsByEventAsync(EventIdentifierType, CancellationToken)` returns
    `Task<Result<IReadOnlyCollection<SessionIdentifierType>>>`: the ids of every session in an event,
    used by Engagement for event-scoped bookmark filtering (BR-58) and for its insights query. An unpublished or missing event
    answers an empty list. Note that the collection is wrapped
    in a `Result`, which the doc comment justifies: once
    this call can cross a gRPC boundary, "Conference is unreachable" is a distinct outcome from "this
    event has no sessions", and an empty list must not silently stand in for an outage.
- **Why it's built this way**: returning [Result](group-01-result-error-handling.md#result) instead of
  throwing lets Engagement fold a validation failure into its own command result; keeping the interface
  in `Shared` (not `Application`) is what allows the gRPC adapter to be substituted
  without Engagement ever seeing Conference internals
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) gRPC extraction,
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) service
  topology).
- **Where it's used**: injected into Engagement's
  [CreateBookmarkHandler](group-22-engagement-module.md#createbookmarkhandler),
  [GetUserBookmarksHandler](group-22-engagement-module.md#getuserbookmarkshandler) and
  [GetEngagementInsightsHandler](group-22-engagement-module.md#getengagementinsightshandler). Two
  implementations satisfy it depending on topology: the in-process
  [SessionBookmarkValidationService](group-18-conference-application.md#sessionbookmarkvalidationservice)
  and the wire-crossing
  [SessionBookmarkValidationServiceGrpcAdapter](group-20-conference-api-grpc.md#sessionbookmarkvalidationservicegrpcadapter). The
  Conference service exposes the server side of it over gRPC in
  [SessionBookmarksGrpcService](group-20-conference-api-grpc.md#sessionbookmarksgrpcservice).

### CategoryItemDistribution
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/CategoryDistributionDTO.cs` · Level 0 · record (sealed)

- **What it is**: the submission breakdown for a single category *item* (for example "Cloud", or "300 - Intermediate"): how many sessions tagged with that item were submitted, and how many landed in each status bucket. It is the innermost leaf of the category-balance analysis an organizer reads while selecting sessions.
- **Depends on**: `CategoryItemIdentifierType` (the module id alias, a solution-wide `global using`, so no first-party link, see the primer on [strongly-typed identifier aliases](00-primer.md)). No first-party type references beyond the alias.
- **Concept introduced, the decision-support read model.** `[Rubric §6, CQRS & Event-Driven]` (assesses read models shaped for the query rather than the write schema) and `[Rubric §12, Performance & Scalability]` (assesses computing aggregates server-side instead of shipping raw rows). This unit is a family of pure *analytics* DTOs that back the organizer's session-selection dashboard. Unlike the entity-mirroring DTOs elsewhere in this chapter (for example [`SessionDTO`](#sessiondto)), none of them implement [`IBaseDTO`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype): they carry no `Id`, are never persisted, and are not addressable resources. They are the *output* of a read-side query handler that folds an event's session rows into counts and scores the UI can render directly. `CategoryItemDistribution` is the leaf of that fold: one row per category item, pre-counted.
- **Walkthrough**: six `required init` members. `CategoryItemId` and `CategoryItemName` identify the item; then four counts, `TotalSubmitted` (excludes declined), `AcceptedCount` (status "Accepted" or null), `AcceptQueueCount` (status "Accept_Queue"), and `PendingCount` (every non-declined status other than accepted and "Accept_Queue", so Nominated, Waitlisted, "Decline_Queue" or an unrecognized value). Pending is therefore the catch-all bucket for any non-declined status the other two do not claim. Every field is `required`, so a distribution row is never half-populated. The status vocabulary is the same loose Sessionize-sourced set that [`SessionDTO.Status`](#sessiondto) carries; the counts are bucketed by the query handler, not by the record.
- **Why it's built this way**: pushing the count-by-status math into the handler and shipping just the totals keeps the dashboard client dumb and cheap, an organizer viewing category balance across a whole event never fetches individual sessions.
- **Where it's used**: nested as the `Items` collection on [`CategoryGroupDistribution`](#categorygroupdistribution); built inside the private `BuildCategoryGroups` step of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), ultimately surfaced through [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller).

### ScoreEventSessionsResultDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionAiScoreDTO.cs` · Level 0 · record (sealed)

- **What it is**: the tiny outcome payload of a *batch AI scoring* operation: how many of an event's sessions were scored and how many failed. It is what the scoring pass hands to the internal command that runs it, not an HTTP response body: the endpoint that starts the pass only queues it and answers `202 Accepted` with no body.
- **Depends on**: nothing first-party. Two `int` counts only.
- **Concept reinforced, the command result DTO.** `[Rubric §9, API & Contract Design]` (a write operation returns a small, honest summary of what it did). Unlike the query read models around it, this is the *result of an action* (scoring), not a projection of data. It reports partial success explicitly: each session is a separate call to an external AI model that can fail on its own, so the contract carries both a success count and a failure count rather than an all-or-nothing boolean.
- **Walkthrough**: two `required init` members, `SessionsScored` and `SessionsFailed`. That is the whole record; there is no aggregate id because a batch score spans an entire event.
- **Why it's built this way**: separating scored from failed lets the command log both numbers and report a partial pass as a failure, so the retry scores only the sessions that failed.
- **Where it's used**: returned by [`SessionScoringRunner`](group-18-conference-application.md#sessionscoringrunner) to [`ScoreEventSessionsInternalCommandHandler`](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler). When every session the pass attempted fails, the runner answers a failed `Result` instead of this record. The UI's [`SessionSelectionService`](group-21-conference-ui.md#sessionselectionservice) reuses the type for the start request and turns the `202 Accepted` into `SessionsScored = -1`, the value that tells the dashboard page to poll. The individual scores the pass writes are read back as [`SessionAiScoreDTO`](#sessionaiscoredto) rows.

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SessionAiScoreDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionAiScoreDTO.cs` · Level 0 · record (sealed)

- **What it is**: the richest leaf in this family: the AI-generated score for one session, bundled with enough display context (title, status, speaker localities, categories, level) that a dashboard row is self-contained. It is what the organizer sees when the AI has ranked an event's submissions.
- **Depends on**: `SessionIdentifierType` alias (no first-party link). All other members are primitives, `string`, `DateTime`, or `IReadOnlyList<string>`.
- **Concept introduced, the self-contained scored row.** `[Rubric §12, Performance & Scalability]` (assesses shaping the payload so the client does no secondary lookups) and `[Rubric §9, API & Contract Design]`. The interesting move is that the score does not travel alone: alongside the numbers it carries `SpeakerLocalities`, `SessionCategories`, and `SessionLevel`, so the organizer dashboard can print a complete, sortable row for each session without an N+1 fetch back to the [`Session`](#session), [`Speaker`](#speaker), or [`Category`](#category) aggregates. `[Rubric §13, Observability & Operability]`: the record also records *how* the number was produced, `ModelUsed`, `PromptVersion`, and `ScoredOn`, so a score is auditable, comparable against another score, and its staleness visible.
- **Walkthrough**: `SessionId` + `SessionTitle` (required) identify the row. Then the scores, all `required decimal` on a 1.0 to 10.0 scale: an `OverallScore` plus six dimension sub-scores, `TopicRelevanceScore`, `DescriptionQualityScore`, `NoveltyScore`, `ActionableTakeawaysScore`, `DepthOrInsightQualityScore`, `CredibilityExperienceScore`. `Reasoning` (required) holds the model's free-text justification. `ModelUsed`, `PromptVersion`, and `ScoredOn` capture provenance, all three `required`. `PromptVersion` is the reviewer-brief contract version behind the numbers, shaped `yyyy-MM-dd.N` or the sentinel `legacy` for rows written before the column existed; the value comes from the prompt contract behind [`SessionScoringService`](group-19-conference-infrastructure.md#sessionscoringservice), which reports it as its `PromptVersion`. The tail members are optional display context: `Status` (nullable), `SpeakerLocalities` and `SessionCategories` (defaulted to `[]` so never null), and `SessionLevel` (nullable). `SpeakerLocalities` is the speaker-locality convention surfacing here: those tier names come from a [`CategoryItem`](#categoryitem) under a "Where are you traveling from" category, not from any geographic field on [`Speaker`](#speaker). [`SpeakerLocalityHelper`](group-18-conference-application.md#speakerlocalityhelper) finds those categories by title (each year's Sessionize import can add one), and Sessionize id 121854 is only its fallback when no title matches.
- **Why it's built this way**: embedding display context in the score DTO avoids per-row lookups on a dashboard that shows every session in an event at once, and recording the model id, the prompt contract version, and the timestamp keeps an AI-produced number honest and re-scorable. Two scores are only comparable when both the model and the prompt behind them match, so surfacing `PromptVersion` next to `ModelUsed` is what lets a reader tell a genuine ranking change from a change of reviewer brief.
- **Where it's used**: nested as the `AiScores` collection on [`SessionSelectionDashboardDTO`](#sessionselectiondashboarddto); projected from the [`SessionAiScore`](#sessionaiscore) entity by [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), which carries `PromptVersion` across and fills `ScoredOn` with the row's last write time. The rows behind it are written by [`SessionScoringRunner`](group-18-conference-application.md#sessionscoringrunner), the pass that [`ScoreEventSessionsInternalCommandHandler`](group-18-conference-application.md#scoreeventsessionsinternalcommandhandler) runs, which stamps each with the scoring service's `ModelId` and `PromptVersion`. The DTO is read through [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller).
- **Caveats / not-in-source**: the 1.0 to 10.0 range and the status vocabulary are documented in the property comments, not enforced by this record; the range is enforced by the [`SessionAiScore`](#sessionaiscore) factory, which refuses a score outside it. The `legacy` sentinel is likewise a convention, not a constant on this type: rows predating the column were backfilled with it by the `AddSessionAiScorePromptVersion` migration.

`[Rubric §16, AI-Native Application Architecture]` applies: this type is part of the AI session-scoring feature (a model call behind a port, versioned prompt and model, an evaluation gate, metered spend; ADR-111).

### SpeakerLocalitySummary
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionSelectionDashboardDTO.cs` · Level 0 · record (sealed)

- **What it is**: the roll-up for one locality tier (for example "Atlanta and Suburbs", "Georgia"): how many speakers fall in that tier and how their sessions break down by status. It backs the "are we programming enough local speakers?" view.
- **Depends on**: nothing first-party. A `string` tier name and four `int` counts.
- **Concept reinforced, locality as a category, not a field.** `[Rubric §4, DDD]` (assesses modeling a real domain concept faithfully rather than bolting on an ad-hoc attribute). The `LocalityTier` string is not read from any geographic property on [`Speaker`](#speaker): ADC tracks where a speaker travels from through a [`CategoryItem`](#categoryitem) under a "Where are you traveling from" category. [`SpeakerLocalityHelper`](group-18-conference-application.md#speakerlocalityhelper) finds those categories by title (falling back to one known Sessionize category id when no title matches) and resolves a speaker's tier from their category-item assignments; when a returning speaker has an answer from more than one year, the highest category id wins. This DTO is the pre-tallied output of that resolution.
- **Walkthrough**: five `required init` members. `LocalityTier` names the tier, or is `Unknown` for speakers with no locality answer; `SpeakerCount` counts speakers in it; `SessionCount` totals their sessions, so a co-presented session counts once per speaker; `AcceptedSessionCount` and `AcceptQueueSessionCount` (status "Accept_Queue") break those down. The status buckets mirror the ones on [`CategoryItemDistribution`](#categoryitemdistribution), keeping the vocabulary consistent across the dashboard.
- **Why it's built this way**: pre-counting by tier lets the organizer see local-versus-remote balance at a glance; deriving locality from the category system (rather than a speaker field) keeps the model aligned with how the data actually arrives from Sessionize.
- **Where it's used**: nested as the `SpeakerLocality` collection on [`SessionSelectionDashboardDTO`](#sessionselectiondashboarddto); assembled by `GetSessionSelectionDashboardHandler` in [Conference.Application](group-18-conference-application.md).

### SpeakerSessionSummary
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SpeakerSessionOverlapDTO.cs` · Level 0 · record (sealed)

- **What it is**: a compact summary of one submitted session as it appears inside a speaker's overlap entry: id, title, status, and the category tags on it. It is a leaf of the speaker-overlap view, not a general session projection.
- **Depends on**: `SessionIdentifierType` alias (no first-party link). Otherwise `string`, nullable `string`, and `IReadOnlyList<string>`.
- **Concept reinforced, the purpose-shaped leaf.** `[Rubric §6, CQRS & Event-Driven]`. This carries far less than the full [`SessionDTO`](#sessiondto): it exists only to list, under a speaker, the sessions that speaker submitted, so it drops everything the overlap review does not need (schedule, media links, concurrency token). `CategoryItemNames` is a flat list of names rather than join rows because the review just needs to read the tags, not edit them.
- **Walkthrough**: four `required init` members. `SessionId` and `Title` identify the session; `Status` (nullable) is the loose Sessionize status; `CategoryItemNames` lists its category tags by name.
- **Why it's built this way**: shaping a minimal per-session leaf keeps the speaker-overlap payload small even when a speaker has several submissions, and pre-resolving category *names* (rather than ids) means the UI needs no [`CategoryItem`](#categoryitem) lookup.
- **Where it's used**: nested as the `Sessions` collection on [`MultiSessionSpeaker`](#multisessionspeaker); assembled by the private `ComputeSpeakerOverlap` method of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler).

### CategoryGroupDistribution
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/CategoryDistributionDTO.cs` · Level 1 · record (sealed)

- **What it is**: the distribution for a single *category* (for example "Track" or "Level") together with the per-item breakdown inside it. It is the middle tier of the category-balance analysis, one level up from [`CategoryItemDistribution`](#categoryitemdistribution).
- **Depends on**: [`CategoryItemDistribution`](#categoryitemdistribution) (its `Items` collection); `ConferenceCategoryIdentifierType` alias (no first-party link).
- **Concept reinforced, the composition tier.** `[Rubric §6, CQRS & Event-Driven]`. The read model mirrors the category, category-item hierarchy of the [`Category`](#category) aggregate as a nested DTO graph shaped for display: a category names itself, then owns the list of its items' distributions.
- **Walkthrough**: three `required init` members. `CategoryId` and `CategoryTitle` identify the category; `Items` is a `required IReadOnlyList<CategoryItemDistribution>`, one leaf per item.
- **Why it's built this way**: grouping item distributions under their parent category lets the dashboard render one balance table per category (a Track table, a Level table) without the client having to regroup a flat list.
- **Where it's used**: nested as the `Categories` collection on [`CategoryDistributionDTO`](#categorydistributiondto); built inside the private `BuildCategoryGroups` step of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler).

### MultiSessionSpeaker
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SpeakerSessionOverlapDTO.cs` · Level 1 · record (sealed)

- **What it is**: a speaker together with the sessions they submitted (one or more), plus a flag for whether they already have an accepted talk. Despite the name it includes single-session speakers too; it is named for the review scenario it powers (organizers should accept at most one session per speaker).
- **Depends on**: [`SpeakerSessionSummary`](#speakersessionsummary) (its `Sessions` collection); `SpeakerIdentifierType` alias (no first-party link).
- **Concept reinforced, the review-shaped grouping.** `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §12, Performance & Scalability]`. The read model is grouped by speaker (not by session) precisely because the decision it supports is per-speaker, and it precomputes `HasAcceptedSession` so the UI can immediately flag a speaker who already has a talk in, without scanning their session list client-side.
- **Walkthrough**: six members. `SpeakerId` and `SpeakerName` (required) identify the speaker; `IsDeleted` (optional `bool`) flags a soft-deleted speaker: speaker deletion does not cascade to session links (BR-70), so a deleted speaker can still hold submitted sessions, and the report keeps the row (it promises every speaker) while the UI labels it; `LocalityCategory` (nullable) is their locality tier from a "Where are you traveling from" category, the same category-driven locality convention [`SpeakerLocalitySummary`](#speakerlocalitysummary) rolls up; `HasAcceptedSession` (required bool) is the precomputed accept flag; `Sessions` (required) is the `IReadOnlyList<SpeakerSessionSummary>` of their submissions.
- **Why it's built this way**: grouping submissions under the speaker and precomputing the accept flag makes the "one talk per speaker" guideline checkable at a glance (nothing enforces it), which is the entire purpose of the overlap view.
- **Where it's used**: nested as the `Speakers` collection on [`SpeakerSessionOverlapDTO`](#speakersessionoverlapdto); assembled by the private `ComputeSpeakerOverlap` method of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler).

### CategoryDistributionDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/CategoryDistributionDTO.cs` · Level 2 · record (sealed)

- **What it is**: the top of the category-balance analysis: the distribution of an event's non-declined sessions across the categories they use, grouped by category then by item. A category with no tagged non-declined session is left out; a category that is in lists all its items, the empty ones with zero counts. Organizers use it to judge whether the accepted program is balanced across tracks and levels.
- **Depends on**: [`CategoryGroupDistribution`](#categorygroupdistribution) (its `Categories` collection), which in turn owns [`CategoryItemDistribution`](#categoryitemdistribution) leaves.
- **Concept reinforced, the three-tier read model.** `[Rubric §6, CQRS & Event-Driven]`. This completes the category, category-group, category-item nesting: `CategoryDistributionDTO` → many [`CategoryGroupDistribution`](#categorygroupdistribution) → many [`CategoryItemDistribution`](#categoryitemdistribution). The whole tree is computed once, server-side, from the event's sessions and their [`CategoryItem`](#categoryitem) assignments.
- **Walkthrough**: one `required init` member, `Categories`, an `IReadOnlyList<CategoryGroupDistribution>`. The record is a pure envelope; all the counts live in the leaves.
- **Why it's built this way**: a single composite tree means the dashboard's category-balance view is one fetch, and each level maps cleanly onto a UI grouping (category heading, item rows, status columns).
- **Where it's used**: produced by the private `ComputeCategoryDistribution` method of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), which nests it as the `CategoryDistribution` member of [`SessionSelectionDashboardDTO`](#sessionselectiondashboarddto); it is surfaced through [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller).

### SpeakerSessionOverlapDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SpeakerSessionOverlapDTO.cs` · Level 2 · record (sealed)

- **What it is**: the top of the speaker-overlap analysis: every speaker who submitted at least one session for an event, ordered so multi-session speakers surface first. It backs the "watch for speakers with multiple submissions" review.
- **Depends on**: [`MultiSessionSpeaker`](#multisessionspeaker) (its `Speakers` collection), which in turn owns [`SpeakerSessionSummary`](#speakersessionsummary) leaves.
- **Concept reinforced, the ordered analysis envelope.** `[Rubric §9, API & Contract Design]`. Like [`CategoryDistributionDTO`](#categorydistributiondto), it is a single-field wrapper around a list, and the ordering (multi-session speakers first) is a documented contract the handler upholds so the UI can show the speakers who need attention at the top.
- **Walkthrough**: one `required init` member, `Speakers`, an `IReadOnlyList<MultiSessionSpeaker>` sorted multi-session-first.
- **Why it's built this way**: a named envelope keeps the contract consistent with the sibling analyses and leaves room to add summary fields, while the sort order encodes the review priority directly into the payload.
- **Where it's used**: produced by the private `ComputeSpeakerOverlap` method of [`GetSessionSelectionDashboardHandler`](group-18-conference-application.md#getsessionselectiondashboardhandler), which nests it as the `SpeakerOverlap` member of [`SessionSelectionDashboardDTO`](#sessionselectiondashboarddto).

### SessionSelectionDashboardDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.DecisionSupport` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/DecisionSupport/SessionSelectionDashboardDTO.cs` · Level 3 · record (sealed)

- **What it is**: the composite that ties the whole family together: one event's session-selection dashboard, aggregating the headline counts, the category distribution, the speaker overlap, the locality breakdown, and the AI scores into a single payload.
- **Depends on**: [`CategoryDistributionDTO`](#categorydistributiondto), [`SpeakerSessionOverlapDTO`](#speakersessionoverlapdto), [`SpeakerLocalitySummary`](#speakerlocalitysummary), and [`SessionAiScoreDTO`](#sessionaiscoredto) (its members and collections); `EventIdentifierType` alias (no first-party link).
- **Concept reinforced, the composite dashboard read model.** `[Rubric §6, CQRS & Event-Driven]` (a query-shaped DTO assembled from several independent analyses) and `[Rubric §12, Performance & Scalability]` (one round trip instead of four). This is the root of the decision-support graph: rather than make the organizer UI call one endpoint per analysis, a single query composes all of them, plus the top-line event counts, into one immutable snapshot.
- **Walkthrough**: `EventId` + `EventName` (required) identify the event. Five `required int` headline counts follow, `TotalSessions` (non-service sessions), `AcceptedSessions`, `AcceptQueueSessions`, `PendingSessions`, `DeclinedSessions`, the same status buckets the leaf DTOs use, tallied at event scope; `PendingSessions` is the catch-all for every non-declined status other than accepted and "Accept_Queue" (Nominated, Waitlisted, "Decline_Queue" or an unrecognized value). Then the four analysis members, all `required`: `CategoryDistribution`, `SpeakerOverlap`, `SpeakerLocality` (an `IReadOnlyList<SpeakerLocalitySummary>`), and `AiScores` (an `IReadOnlyList<SessionAiScoreDTO>`, documented as empty until an AI scoring run has happened).
- **Why it's built this way**: bundling the counts and all four analyses into one composite lets the organizer dashboard render its entire face from a single fetch. The `AiScores` list being allowed to arrive empty keeps the dashboard usable before any [`ScoreEventSessionsResultDTO`](#scoreeventsessionsresultdto) run has produced scores.
- **Where it's used**: returned by [`GetSessionSelectionDashboardQuery`](group-18-conference-application.md#getsessionselectiondashboardquery) (assembled by `GetSessionSelectionDashboardHandler` in [Conference.Application](group-18-conference-application.md)); served by [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller) and consumed by the organizer session-selection dashboard page in the Conference UI.

### LinkUserRequest
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/LinkUserRequest.cs` · Level 0 · record (sealed)

- **What it is**: the request body a client sends to manually bind an Identity user to a
  [`Speaker`](#speaker) (BR-209). It carries exactly one field, the `UserId` to
  link.
- **Depends on**: nothing first-party. Its one member is typed over the `UserIdentifierType` alias,
  which is `int` and is authored in the *Identity* module
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/MMCA.ADC.Identity.GlobalUsings.IdentifierType.cs`)
  yet compiled into every other project by a linked `<Compile Include>` in
  `MMCA.ADC/Directory.Build.props`. That is how a Conference contract can name an Identity id
  without referencing the Identity assembly (see the [primer](00-primer.md) on identifier-type aliases).
- **Concept introduced, the request record (API input contract).** `[Rubric §9, API & Contract Design]`
  (assesses whether inbound payloads are declared as explicit, typed contracts rather than loose
  parameters) and `[Rubric §7, Microservices Readiness]` (the contract lives in `Shared`, the project a
  caller can reference without pulling in Conference's Domain). Where the DTOs below are *outbound* read
  shapes, this is an *inbound* write shape: a `sealed record` with a single `required init` `UserId`. `required` means the model binder cannot leave it unset, and `init` makes it
  immutable once bound, so a controller receives a read-only value rather than a mutable bag. The type is
  deliberately tiny: it exists so the link endpoint has a named, versionable body instead of a bare
  route or query scalar.
- **Walkthrough**: one member, `UserId`, the Identity-side id to attach to the
  speaker. There is no `SpeakerId` on the body: that comes from the route (the speaker being edited).
- **Why it's built this way**: strongly typing the body over the `UserIdentifierType` alias keeps "who"
  named end to end, and placing it in `Shared` lets the UI build the same contract the API binds
  without a Domain reference.
- **Where it's used**: sent by the UI's [`SpeakerService`](group-21-conference-ui.md#speakerservice) and bound by
  [`SpeakerLinksController`](group-20-conference-api-grpc.md#speakerlinkscontroller)'s `LinkUserAsync`,
  a `PUT /Speakers/{id}/link` gated by `[HasPermission(ConferencePermissions.SpeakersLink)]`. Only the
  Organizer role holds that capability: a link grants a speaker identity, so the `SpeakersManage`
  capability a content editor holds does not reach it. The action forwards `request.UserId` into the
  [`LinkUserToSpeakerCommand`](group-18-conference-application.md#linkusertospeakercommand) and answers
  `204 No Content`, and a successful write evicts the `conference:speakers` output-cache tag. The link has its own
  sub-resource controller so `SpeakersController` stays within the repo's constructor-dependency
  ceiling. The command's handler,
  [`LinkUserToSpeakerHandler`](group-18-conference-application.md#linkusertospeakerhandler), enforces
  BR-208 first (no other speaker may already hold that `LinkedUserId`, otherwise a
  `Speaker.UserAlreadyLinked` invariant failure comes back) and only then calls `Speaker.LinkUser`. That
  method refuses a speaker that already has a link (`Speaker.AlreadyLinked`) and raises
  [`SpeakerChanged`](#speakerchanged) and
  [`SpeakerLinkedToUser`](#speakerlinkedtouser) on the aggregate *before* the save, so the outbox row
  lands in the same transaction as the link itself
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).

---

### RatingQuestionSummary
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SessionFeedbackDTO.cs` · Level 0 · record (sealed)

- **What it is**: one row of a session's aggregated *rating* feedback, the per-question roll-up of a
  numeric rating: the question, its average score, and how many responses fed that average. It is a
  child component of [`SessionFeedbackDTO`](#sessionfeedbackdto).
- **Depends on**: nothing first-party (uses the `QuestionIdentifierType` alias, `int`); BCL only.
- **Concept introduced, the hand-built query-projection record.** `[Rubric §6, CQRS & Event-Driven]`
  (assesses read models shaped for the query, not the table) and `[Rubric §9, API & Contract Design]`.
  Unlike the entity DTOs later in this part, this record does **not** implement
  [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) and is **not**
  produced by a Mapperly mapper: it is a bespoke aggregation shape assembled by a query handler from a
  group-by over answers. It exists purely as the wire shape of a computed report.
- **Walkthrough**: four `required init` members, `QuestionId`,
  `QuestionText` (so the client renders a label without a second lookup), `AverageRating` (a `double`,
  the computed mean), and `ResponseCount` (the sample size behind that mean). The mean is computed in
  memory over the answers that parse as integers under `CultureInfo.InvariantCulture`,
  so `ResponseCount` counts *parseable* ratings, not raw answer rows.
- **Why it's built this way**: carrying `QuestionText` and `ResponseCount` alongside the average makes
  the record self-describing, so a UI can show "4.6 (from 32 responses)" straight from the payload.
- **Where it's used**: nested in [`SessionFeedbackDTO.Ratings`](#sessionfeedbackdto); built by
  [`GetSessionFeedbackHandler`](group-18-conference-application.md#getsessionfeedbackhandler).
- **Caveats / not-in-source**: a rating question whose answers are all unparseable produces **no**
  summary row at all rather than a zero-count one, because the handler only adds the record when at
  least one value parsed. A consumer therefore cannot tell
  "nobody rated it" from "the question was never asked" out of this payload alone.

---

### SpeakerPhotoSettings
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerPhotoSettings.cs` · Level 0 · class (sealed)

- **What it is**: the options class behind the speaker profile picture host allow-list (N-ADC-data-02):
  which image hosts a speaker's `ProfilePicture` URL may point at. Its doc comment states the threat it
  answers: the picture renders as an image that every visitor's browser and the mobile app fetch, so an
  arbitrary host would let whoever edits a speaker make every visitor's client call a server of their
  choosing.
- **Depends on**: nothing first-party; BCL only (`IReadOnlyList<string>`, `Uri`).
- **Concept introduced, the bound options class with a safe empty default.** `[Rubric §11, Security]`
  (an outbound-fetch allow-list on user-editable content) and `[Rubric §15, Best Practices & Code
  Quality]` (configuration through typed options, not raw `IConfiguration` lookups). Two choices make
  the empty case safe rather than open:
  1. **An empty configured list means the default list, never "allow everything".** `DefaultAllowedHosts`
     is a static `["sessionize.com", "cdn.sessionize.com"]`, the image hosts the Sessionize speaker
     import brings pictures from. The feed serves every picture from `cdn.sessionize.com`, and each host
     is named outright rather than matched as a sub-domain of `sessionize.com`. The policy falls back to that list whenever no non-blank host is
     configured. The Conference service's `appsettings.json` names the same two hosts explicitly.
  2. **The app's own storage host is allowed on top of the list.** No configuration file sets
     `StorageServiceUri` in the `Conference` section: the service host fills it after binding, from
     `FileStorage:ServiceUri`, and leaves it `null` when that key is not set, even if
     the service reaches storage through a connection string
     (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). The policy then appends
     that URI's host to whichever list applies, so a picture in that storage
     never needs its own allow-list entry.
- **Walkthrough**: one constant, one static property, two instance properties. `SectionName = "Conference"` is the configuration section
  it binds from, so the key is `Conference:SpeakerPhotoAllowedHosts`. `DefaultAllowedHosts` is
  the fallback list. `SpeakerPhotoAllowedHosts` is an `init`-only `IReadOnlyList<string>`
  defaulted to `[]`; its hosts are matched exactly and case-insensitively, which the policy realizes as
  a trimmed, trailing-dot-stripped `FrozenSet` under `StringComparer.OrdinalIgnoreCase`.
  `StorageServiceUri` is the one mutable member, a
  `Uri?` with a `set` accessor precisely so the post-bind `Configure` callback can write it.
- **Why it's built this way**: the type lives in `Shared` so the setting's shape is visible without
  referencing Application; the registration deliberately skips `ValidateOnStart`, because a missing
  `Conference` section is the safe default (Sessionize plus own storage), not a misconfiguration.
  Deriving the storage host from the existing `FileStorage` setting instead of
  asking for it twice keeps the two from drifting apart.
- **Where it's used**: bound in the Conference service host next to
  [`RoomCheckInSettings`](#roomcheckinsettings), which binds the nested `Conference:RoomCheckIn`
  section the same way; consumed only by
  [`SpeakerPhotoHostPolicy`](group-18-conference-application.md#speakerphotohostpolicy) through
  `IOptions<SpeakerPhotoSettings>`. The policy checks every write path that
  sets a new picture (create, update, Sessionize import). Create and update refuse another host with
  `Speaker.ProfilePicture.HostNotAllowed`; the import skips the picture with a warning, keeps the stored
  one and still syncs the speaker. An update that keeps the stored picture is not judged.

---

### SponsorTier
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sponsors/SponsorTier.cs` · Level 0 · enum

- **What it is**: the sponsorship package a conference sponsor bought, from `Platinum` down to
  `Community`. It is the one enum in the Sponsors contract and it drives where a sponsor appears in the
  public sponsor strip.
- **Depends on**: nothing. Four named `int` members, no attributes, no BCL types beyond the enum itself.
- **Concept introduced, the ordinal-as-ordering enum.** `[Rubric §9, API & Contract Design]` (assesses
  whether a contract's vocabulary is closed and explicit rather than a loose string) and `[Rubric §15,
  Best Practices & Code Quality]`. Two conventions are visible in the declaration and both are load-bearing:
  1. **The numeric values are the display order**, stated in the type's own doc comment: `Platinum = 0`, `Gold = 1`, `Silver = 2`, `Community = 3`. A plain ascending sort therefore renders the largest package first with no
     lookup table, and [`PublicSponsorList`](group-21-conference-ui.md#publicsponsorlist) relies on
     exactly that: it groups by `Tier` and calls `.OrderBy(g => g.Key)`,
     breaking ties inside a tier by `Sort` then `Name`. Renumbering a member would silently reorder the
     public page.
  2. **It is zero-based** because CA1008 requires a zero member, so the top tier
     is also the default value and an omitted tier would land on `Platinum` rather than on an "unknown"
     bucket. The type's remarks call this out and name the guard: the create and update requests declare
     `Tier` `required`, so a body that omits it is refused.

  Contrast this with the loose status strings elsewhere in the Conference contract (for example
  [`SessionDTO`](#sessiondto)`.Status`, a nullable `string` carrying Sessionize's vocabulary as free
  text and bounded only by a length cap): tiers
  are sold by ADC itself, so the set is closed and can be an enum.
- **Walkthrough**: four members with explicit values. There is no `None`,
  `Unknown`, or `[Flags]` member: a sponsor always has exactly one package.
- **Why it's built this way**: encoding package rank in the ordinal keeps ordering logic out of the UI
  and out of SQL; the explicit values (rather than implicit ones) make the ordering contract visible in
  the source so a future insertion has to be a deliberate decision.
- **Where it's used**: the [`Sponsor`](#sponsor) aggregate stores it and takes it
  on create and update; it crosses the API boundary on
  [`SponsorDTO.Tier`](#sponsordto) and on
  [`SponsorCreateRequest`](group-18-conference-application.md#sponsorcreaterequest) /
  [`SponsorUpdateRequest`](group-18-conference-application.md#sponsorupdaterequest);
  `PublicSponsorList` keys its
  grouped view model on it and renders the label through a localized
  resource key, `L[$"Tier.{tier}"]`, which is `[Rubric §27, i18n]` in
  miniature: the enum member name is the resource key, so the label translates without a switch
  statement.

---

### TextQuestionResponses
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SessionFeedbackDTO.cs` · Level 0 · record (sealed)

- **What it is**: the free-text counterpart to [`RatingQuestionSummary`](#ratingquestionsummary): all the
  individual text answers given to one non-rating feedback question, grouped under that question. Also a
  child component of [`SessionFeedbackDTO`](#sessionfeedbackdto).
- **Depends on**: nothing first-party (uses the `QuestionIdentifierType` alias); BCL only.
- **Concept**: the hand-built query-projection record (see
  [`RatingQuestionSummary`](#ratingquestionsummary)). Where a rating collapses to a mean, text answers
  cannot be averaged, so they are grouped verbatim.
- **Walkthrough**: three `required init` members, `QuestionId`,
  `QuestionText`, and `Responses` (an `IReadOnlyList<string>`, the raw text answers). Exposing the list
  as `IReadOnlyList<string>` signals the payload is a read-only snapshot. Which questions land here is
  decided by elimination: the handler routes a question to `Ratings` only when its `QuestionType` is the
  literal `"Rating"`, and every other attendee-feedback question falls into this record.
- **Why it's built this way**: grouping by question (rather than returning a flat answer list) lets the
  speaker dashboard render one comment block per prompt without regrouping client-side.
- **Where it's used**: nested in [`SessionFeedbackDTO.TextResponses`](#sessionfeedbackdto); built by
  [`GetSessionFeedbackHandler`](group-18-conference-application.md#getsessionfeedbackhandler).

---

### SessionFeedbackDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SessionFeedbackDTO.cs` · Level 1 · record (sealed)

- **What it is**: the aggregated feedback report for a single session (BR-210):
  the session identity plus two grouped result sets, numeric ratings and free-text responses.
- **Depends on**: [`RatingQuestionSummary`](#ratingquestionsummary),
  [`TextQuestionResponses`](#textquestionresponses); the aliases `SessionIdentifierType` and
  `QuestionIdentifierType` (both `int`).
- **Concept, the composed query-projection report.** `[Rubric §6, CQRS & Event-Driven]` (a read model
  purpose-built for one query rather than a mapped entity) and `[Rubric §12, Performance & Scalability]`.
  This is the parent that composes the two Level-0 records above. It does **not** implement
  [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype): it is not a
  CRUD read model but a computed report, so it is assembled by a handler rather than a Mapperly mapper.
- **Walkthrough**: four `required init` members, `SessionId` and
  `SessionTitle` (the report header), `Ratings` (an `IReadOnlyList<RatingQuestionSummary>`, one entry per
  rating question with at least one numeric answer) and `TextResponses` (an `IReadOnlyList<TextQuestionResponses>`, one entry per
  answered non-rating question). Questions come in three types (`Rating`, `Text`, `Email`); every type other than `Rating` goes to the text list. The
  producing handler shows how the shape is filled and where it refuses: it loads the session with its
  `SessionSpeakers` and `SessionQuestionAnswers` untracked, returns `NotFound` when the session is gone,
  returns a `Forbidden` error coded `Speaker.NotAssigned` if the requested speaker is not assigned to
  that session, returns an empty-but-valid report when there are no answers, then loads the answered
  questions and routes each answer group to `Ratings` or `TextResponses`. Only attendee-feedback
  questions (`QuestionSource == "User"`) are loaded, so the speaker's own submission answers, which the
  Sessionize refresh imports into the same collection, never appear in the report.
- **Why it's built this way**: pre-aggregating on the server (averages and groupings) keeps the speaker
  UI a thin renderer and spares the client the raw answer rows; returning an empty report
  rather than a 404 when nobody answered keeps the dashboard's happy path free of special cases; and
  loading only the questions referenced by an answer keeps the
  second query proportional to the feedback actually received.
- **Where it's used**: returned by `GET /Speakers/{speakerId}/sessions/{sessionId}/feedback` on
  [`SpeakerSessionsController`](group-20-conference-api-grpc.md#speakersessionscontroller)
  via [`GetSessionFeedbackHandler`](group-18-conference-application.md#getsessionfeedbackhandler); fetched
  by [`SpeakerDashboardService`](group-21-conference-ui.md#speakerdashboardservice)
  and rendered on the speaker dashboard. Rubric section 11, Security, is worth reading off that endpoint
  directly: it is `[Authorize]` and applies a self-or-organizer gate in the action body, requiring either
  the `Organizer` role or a `speaker_id` claim matching the route speaker before it calls the handler.
  That is stricter than the speaker update, which any holder of `conference:speakers:manage` may call,
  because the report carries attendees' free-text comments. The endpoint is deliberately not
  output-cached, since every response is authorization-dependent. The per-speaker session reads have
  their own sub-resource controller so `SpeakersController` stays within the repo's
  constructor-dependency ceiling.
- **Caveats / not-in-source**: the answers this report aggregates are the Conference module's
  `SessionQuestionAnswers`, not the Engagement module's
  own data. Engagement's [`SessionFeedback`](group-22-engagement-module.md#sessionfeedback) is the page
  where an attendee fills the form in, not a second store; nothing in this DTO or its
  handler reads across that module boundary.

---

### SpeakerCategoryItemDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerCategoryItemDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of the [`SpeakerCategoryItem`](#speakercategoryitem) join row, the
  many-to-many link that attaches a [`CategoryItem`](#categoryitem) (a topic or a locality tier) to a
  [`Speaker`](#speaker).
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype);
  the aliases `SpeakerCategoryItemIdentifierType` (`int`), `SpeakerIdentifierType` (`System.Guid`), and
  `CategoryItemIdentifierType` (`int`).
- **Concept**: the entity read DTO (see [`CategoryItemDTO`](#categoryitemdto)), here for a *join* entity:
  a flat record of foreign keys with no editable content of its own, hence no length constants.
- **Walkthrough**: three `required init` members, `Id` (the
  `IBaseDTO` contract), `SpeakerId` (parent FK), and `CategoryItemId` (the linked item). No concurrency
  token: a bare join row is add or remove only, so there is nothing to update optimistically.
- **Why it's built this way**: modeling the speaker-to-category-item relationship as an explicit join DTO
  (rather than an inline id list) keeps the child collection uniform with every other Conference join and
  lets the mapper project it like any other entity.
- **Where it's used**: nested in [`SpeakerDTO.SpeakerCategoryItems`](#speakerdto); mapped by
  [`SpeakerCategoryItemDTOMapper`](group-18-conference-application.md#speakercategoryitemdtomapper),
  which [`SpeakerDTOMapper`](group-18-conference-application.md#speakerdtomapper) takes as a constructor
  dependency and marks `[UseMapper]` so the generator uses it for the children.

---

### SpeakerQuestionAnswerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerQuestionAnswerDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of a speaker-level question answer, binding a [`Speaker`](#speaker)
  to a [`Question`](#question) together with the speaker's answer value.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype);
  the aliases `SpeakerQuestionAnswerIdentifierType`, `SpeakerIdentifierType`, `QuestionIdentifierType`.
- **Concept**: the entity read DTO (see [`CategoryItemDTO`](#categoryitemdto)). Unlike the bare
  [`SpeakerCategoryItemDTO`](#speakercategoryitemdto) join, this one carries a payload, the answer text,
  so it is a link *plus* a value.
- **Walkthrough**: four `required init` members, `Id`, `SpeakerId`
  (parent FK), `QuestionId` (the answered question), and `AnswerValue` (the response, stored as a string
  regardless of the question's declared [`QuestionDTO.QuestionType`](#questiondto)).
- **Why it's built this way**: keeping the answer as a flat `string AnswerValue` lets one DTO carry any
  question type's answer (free text, a selected option, a numeric rating) without a type-specific shape;
  the cost is that a consumer that needs a number has to parse it.
- **Where it's used**: nested in [`SpeakerDTO.SpeakerQuestionAnswers`](#speakerdto); mapped by
  [`SpeakerQuestionAnswerDTOMapper`](group-18-conference-application.md#speakerquestionanswerdtomapper),
  itself a `[UseMapper]` dependency of
  [`SpeakerDTOMapper`](group-18-conference-application.md#speakerdtomapper).

---

### SponsorDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sponsors/SponsorDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of the [`Sponsor`](#sponsor) aggregate root: display name,
  [`SponsorTier`](#sponsortier), branding links, the owning event's id, and the optional expo-floor booth
  details.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype),
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware),
  [`SponsorTier`](#sponsortier); the aliases `SponsorIdentifierType` (`int`) and `EventIdentifierType`.
- **Concept, the DTO that drops the navigation.** `[Rubric §9, API & Contract Design]` and `[Rubric §3,
  Clean Architecture]`. Structurally this is the concurrency-aware entity DTO already introduced by
  [`QuestionDTO`](#questiondto), but it is the cleanest illustration of what a DTO deliberately leaves
  behind. The [`Sponsor`](#sponsor) entity carries both an `EventId` scalar and a `[Navigation] Event?`
  reference used for public-visibility filtering; the DTO
  keeps only the scalar `EventId`. The parent event never rides along, so a sponsor
  response cannot accidentally serialize an entire event graph. `[Rubric §11, Security]` shows up by
  contrast with [`SpeakerDTO`](#speakerdto): the sponsor mapper redacts nothing, and says why in its own
  doc comment, sponsor data is bought placement and therefore public.
  It is also another full example of the shared-constant chain from [`ActivityDTO`](#activitydto): seven
  caps declared here are consumed by
  [`SponsorInvariants`](#sponsorinvariants),
  by EF and the request validators through those invariants,
  and by the sponsor form for both its input cap (`SponsorFormFields`) and its `[MaxLength]` annotation
  ([`SponsorFormModel`](group-21-conference-ui.md#sponsorformmodel)).
- **Walkthrough**: seven constants then thirteen properties. `Id` + `RowVersion`
  are the two contracts. The `required` `Name` is the only mandatory content
  field. `Tier` is the enum that drives public ordering. `LogoUrl`, `Description`,
  `WebsiteUrl`, `LinkedInUrl`, and `TwitterHandle` are all optional branding, typed as
  plain nullable strings. The domain checks that the three URLs are absolute http or https. `Sort` is the
  tie-breaker *within* a tier. `EventId` scopes the sponsor to exactly one event and is
  `required`, so an initializer cannot silently leave the FK at `0`.
  `IsExhibitor` + `BoothNumber` model the expo floor; the domain keeps a stored booth
  number even when the flag is false, because the flag drives display and does not reject stored data.
- **Why it's built this way**: sponsors are sold rather than imported, so unlike the Sessionize-sourced
  entities this contract is fully ADC's own: a closed enum for tier, a required name, everything else
  optional so an organizer can create a sponsor the moment a deal closes and fill in the logo later.
- **Where it's used**: mapped by
  [`SponsorDTOMapper`](group-18-conference-application.md#sponsordtomapper);
  projected by the
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype)
  injected into [`SponsorsController`](group-20-conference-api-grpc.md#sponsorscontroller),
  where the one overridden `GetReadSpecificationAsync` hook narrows every read by a caller other than an
  Organizer or ContentEditor to sponsors of published events; rendered by
  [`PublicSponsorList`](group-21-conference-ui.md#publicsponsorlist), the sponsor band on
  [`ADCHome`](group-21-conference-ui.md#adchome) and the organizer-facing
  [`SponsorList`](group-21-conference-ui.md#sponsorlist).

---

### SpeakerDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/SpeakerDTO.cs` · Level 2 · record (class)

- **What it is**: the read-model shape of the [`Speaker`](#speaker) aggregate root: profile fields, social
  links, an optional link to an Identity user, and two child collections (category items and question
  answers). It is the richest DTO in this unit.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype),
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware),
  [`SpeakerCategoryItemDTO`](#speakercategoryitemdto),
  [`SpeakerQuestionAnswerDTO`](#speakerquestionanswerdto); the aliases `SpeakerIdentifierType` (a
  `System.Guid`, because speaker ids are client-assigned per BR-61: the Sessionize id for an imported
  speaker, a new one otherwise, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`)
  and `UserIdentifierType` (an `int`, owned by Identity).
- **Concept, the cross-context read DTO and the redacting mapper.** `[Rubric §7, Microservices
  Readiness]`, `[Rubric §8, Data Architecture]`, `[Rubric §11, Security]`. Three things make this DTO
  worth studying beyond its size:
  1. **`LinkedUserId` is a bare nullable scalar**, not a nested user object and not
     an EF navigation, because the user and the speaker live in separate databases
     ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)). The link is
     reconciled by events ([`SpeakerLinkedToUser`](#speakerlinkedtouser) and
     [`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser)), never by a cross-database join.
  2. **`Email` and `LinkedUserId` are both redacted for most callers.** A null `Email` on the DTO
     means either that the speaker has none (the entity's `Email` value object is optional too) or that
     [`SpeakerDTOMapper`](group-18-conference-application.md#speakerdtomapper) redacted it: the public
     `MapToDTO` calls the generated `MapToDTOGenerated` and then returns
     `dto with { Email = null, LinkedUserId = null }` unless `CanSeeEmail` admits the caller, which is
     true only for the `Organizer` role (BR-66).
     The linked Identity user id identifies the account the same way the email does, so it is gated by
     the same rule. A small private converter,
     `NullableEmailToString`, is what lets the generator flatten the
     [`Email`](group-02-domain-building-blocks.md#email) value object to a string in the first place.
     The redaction is in the mapper rather than the controller, so every read that returns this DTO inherits it, and
     `CanSeeEmail` is public so the update path and the speaker lookup's label check reuse the one rule
     instead of restating it. This is the
     DTO layer doing real work, not just shape translation.
  3. **The biography has two caps, and only one of them is a rule.** `BioMaxLength = 4000` is the input cap and character counter the speaker-profile pages bind to.
     `BioStorageMaxLength = 8000` is the ceiling every write path enforces:
     [`SpeakerInvariants`](#speakerinvariants) exposes it as its own `BioMaxLength`
     (checked with error code `Speaker.Bio.TooLong`), and the request validators reuse it
     through [`SpeakerBioRules<T>`](group-18-conference-application.md#speakerbiorulest).
     The storage ceiling sits above the counter so a longer bio imported from Sessionize still persists,
     and the Sessionize refresh
     ([`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy)) truncates a bio
     over the ceiling with a warning rather than refusing the speaker.
     The column itself has no EF length, so the ceiling is a rule, not a schema constraint. Every other cap follows the plain chain into `SpeakerInvariants`
     that [`ActivityDTO`](#activitydto) introduces.
- **Walkthrough**: eleven constants then seventeen properties. `Id` + `RowVersion` are the contracts. The `required` name
  fields are `FirstName`, `LastName`, and `FullName`; `FullName` is a computed expression
  on the entity flattened into a stored string here, so a client renders a display name without concatenating. Then
  the optional profile fields, `Email` (the redacted one), `Bio`, `TagLine`, `ProfilePicture`,
  the `IsTopSpeaker` flag, and the social handles `TwitterHandle`, `LinkedInUrl`, `GitHubUrl`,
  `WebsiteUrl` (plain nullable strings; the domain checks that the three URLs are absolute http or https).
  `LinkedUserId` is the cross-context link. The two child collections `SpeakerCategoryItems`
  and `SpeakerQuestionAnswers` are both `IReadOnlyCollection<...>` defaulted to `[]`, and
  both are filled by `[UseMapper]` child mappers rather than by hand.
- **Why it's built this way**: denormalizing `FullName` and defaulting both collections keeps the speaker
  UI a thin renderer; exposing `LinkedUserId` as a bare nullable id is exactly the database-per-service
  posture, since the Conference read model knows the *id* of the linked user but never reaches across the
  boundary to fetch it; and redacting `Email` and `LinkedUserId` in the mapper means the PII rule cannot
  be forgotten by a new endpoint that returns this DTO.
- **Where it's used**: projected by the
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype)
  injected into [`SpeakersController`](group-20-conference-api-grpc.md#speakerscontroller),
  whose public reads are narrowed by
  [`PublicReadSpecifications`](group-20-conference-api-grpc.md#publicreadspecifications) to speakers with
  a publicly visible session, and returned by its create and update commands. The Conference MCP server
  reads speakers through the same specification. The update path is the concurrency story end to end,
  an `[Authorize]` self-or-manager action marked `[SupportsIfMatch]` that takes the required token from
  the `If-Match` header and hands it to the command together with `SpeakerDTOMapper.CanSeeEmail`'s verdict,
  so a caller that was shown a redacted email keeps the stored one
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). Rendered by the public speaker pages, the
  organizer speaker pages and the [`SpeakerDashboard`](group-21-conference-ui.md#speakerdashboard) page.

---

### ActivityDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Activities/ActivityDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of an [`Activity`](#activity), a conference social or networking
  slot (a party, a coffee connect, an after-party, the closing ceremony). It carries the name and blurb,
  the event-local start and end times, an optional off-site venue, a display tie-breaker, and the FK to
  its owning event, plus the field-length constants every other layer reads.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype),
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both from
  `MMCA.Common.Shared.DTOs`); the aliases `ActivityIdentifierType` and
  `EventIdentifierType` (both `int`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept introduced, the DTO as the single source of field lengths.** `[Rubric §15, Best Practices & Code Quality]`
  (assesses whether a rule is declared once and consumed everywhere, or copied) and `[Rubric §24,
  Forms/Validation/UX Safety]`. Five `const int` caps sit at the top of this record, and the type's own
  doc comment calls them the one place those numbers live. Every other layer can reference `Shared`, so
  one declaration reaches all of them. Follow the chain:
  `ActivityInvariants.NameMaxLength = ActivityDTO.NameMaxLength`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/ActivityInvariants.cs`)
  gives the domain check and, through it, the EF `HasMaxLength` configuration; the Blazor form binds the
  same constant to both the input cap and the character counter
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityFormFields.razor`)
  and to its `[MaxLength]` data annotation
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Activities/ActivityFormModel.cs`).
  A cap can therefore never disagree between the counter a user sees and the invariant that rejects. The
  column that stores the value follows the same constant through a new EF migration.
- **Concept, the event-local wall-clock DTO.** `[Rubric §8, Data Architecture]` (assesses how time and
  ownership are modelled at the storage boundary). `StartTime` and `EndTime` are plain `DateTime`, not
  `DateTimeOffset`, because the entity stores them as wall-clock values in the owning event's IANA time
  zone and the zone lives once on the event rather than repeated per row
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/Activity.cs`). The DTO
  faithfully carries that decision instead of quietly converting: a consumer that needs an absolute
  instant has to combine the value with the event's zone, and the public page simply formats it as-is
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Activities/PublicActivityList.razor.cs`).
- **Walkthrough**: five constants then eleven properties. `Id` and `RowVersion` are the two framework contracts (the
  token defaults to an empty array rather than being nullable, see [`QuestionDTO`](#questiondto)). `Name`
  is the only `required` content field; `Description` is optional. `StartTime` and
  `EndTime` are the event-local programme window. The three venue fields `VenueName`,
  `VenueAddress`, and `VenueUrl` are all optional and model the *off-site* case only: an
  empty `VenueName` means the activity happens at the main conference venue, so the public page renders
  a localized "main venue" label instead of a gap
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Activities/PublicActivityList.razor`),
  and `VenueAddress` is what the directions button hands to
  [`IMapNavigationService`](group-26-device-capability-layer.md#imapnavigationservice) (the maps app on a
  native head, a maps site in a browser), labelled with the venue name, or the activity name when there
  is none. `SortOrder` breaks ties between activities that start at the same time. `EventId` scopes the activity to
  exactly one event, and it is `required` alongside `Id` and `Name`, so the compiler rejects any
  initializer that forgets the owning event instead of letting it default to `0`. Note what is absent: the
  entity's `[Navigation] Event?` reference is *not* projected, so an activity response never drags an event graph along with
  it; and there is no room and no speaker collection, because an activity is deliberately neither a
  session nor a talk.
- **Why it's built this way**: activities are ADC's own content rather than a Sessionize import, so the
  contract is small and mostly optional: an organizer can publish "After party" the moment it is
  scheduled and fill in the venue later. Naming the tie-breaker `SortOrder` (where
  [`SponsorDTO`](#sponsordto) uses `Sort`) mirrors the underlying entity property in each case rather
  than imposing a synthetic house name on the wire.
- **Where it's used**: produced by
  [`ActivityDTOMapper`](group-18-conference-application.md#activitydtomapper), a `[Mapper] partial class`
  whose doc comment records that nothing is redacted because activity data is published to attendees by
  design
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Activities/DTOs/ActivityDTOMapper.cs`);
  projected by the
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype)
  injected into [`ActivitiesController`](group-20-conference-api-grpc.md#activitiescontroller)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Activities/ActivitiesController.cs`),
  whose anonymous reads are narrowed for non-privileged callers by one overridden read hook,
  `GetReadSpecificationAsync`, so an excluded activity is a 404 rather than a redacted record; rendered by
  [`PublicActivityList`](group-21-conference-ui.md#publicactivitylist), which orders by `StartTime`, then
  `SortOrder`, then `Name`, and by the organizer-facing
  [`ActivityList`](group-21-conference-ui.md#activitylist); written through
  [`ActivityCreateRequest`](group-18-conference-application.md#activitycreaterequest) and
  [`ActivityUpdateRequest`](group-18-conference-application.md#activityupdaterequest).

---

### CategoryItemDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/CategoryItemDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of a [`CategoryItem`](#categoryitem), one selectable option (for
  example "Beginner" or "Advanced" inside a "Level" category). Carries the item id, display name, sort
  order, its own concurrency token, and the FK to its parent [`ConferenceCategoryDTO`](#conferencecategorydto).
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)
  and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both from
  `MMCA.Common.Shared.DTOs`); the aliases `CategoryItemIdentifierType`
  and `ConferenceCategoryIdentifierType` (both `int`).
- **Concept introduced, the entity read DTO (mapped by Mapperly).** `[Rubric §4, DDD]` and `[Rubric §3,
  Clean Architecture]` (the read model is separate from the domain entity, so the API surface never leaks
  the aggregate), `[Rubric §9, API & Contract Design]` (a typed, versionable response shape), and
  `[Rubric §7, Microservices Readiness]` (it lives in `Shared`, referenceable without Domain). Every
  Conference entity has a companion DTO, and all but one
  ([`SessionAiScoreDTO`](#sessionaiscoredto), which carries no id of its own) follow the same two rules:
  1. **It implements [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)**,
     the framework's minimal read-model contract: a single `init`-only `Id` of the entity's id alias
     (contract at
     `MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IBaseDTO.cs`), which each DTO marks `required`. That
     is the hook the generic query services and controller base classes key on.
  2. **It is populated by a Mapperly-generated mapper, not by hand.** The companion
     [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype)
     implementation
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Categories/DTOs/CategoryItemDTOMapper.cs`)
     is a `[Mapper] partial class` declaring `public partial CategoryItemDTO MapToDTO(CategoryItem entity);`
     with no body, so the source generator writes the field-by-field copy
     at compile time ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)): no
     reflection cost, and a DTO member with no matching source is a build error rather than a runtime
     surprise. The collection overload is the one hand-written member, a null-guarded `Select` over the
     single map.
- **Walkthrough**: one constant and five properties. `NameMaxLength = 500` is the shared cap [`CategoryInvariants`](#categoryinvariants) reads back as
  `CategoryItemNameMaxLength`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryInvariants.cs`),
  the same single-declaration chain [`ActivityDTO`](#activitydto) introduces. Then `Id` (the `IBaseDTO`
  contract), `RowVersion` (the `IConcurrencyAware` contract, a `byte[]` defaulted to `[]`), the `required` `Name`, a plain `Sort` (`int`, display order), and the
  `required` `CategoryId` FK back to the parent category. `Sort` is not `required`, so it
  defaults to 0 and an item without an explicit order sorts first. The item carries its own token even
  though it is a child entity: `CategoryItem` is an
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryItem.cs`), and
  that base class already holds a `RowVersion`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`), so the DTO only
  surfaces it. It is exposed because an item is edited directly, not only through its parent: the
  item update on [`CategoryItemsController`](group-20-conference-api-grpc.md#categoryitemscontroller)
  is `[SupportsIfMatch]` and expects the *item's* `RowVersion` in the `If-Match` header, answering 428
  when the header is missing and 412 when the token is stale
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Categories/CategoryItemsController.cs`, [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
- **Why it's built this way**: keeping the DTO a flat record with `init`-only members makes it an
  immutable snapshot the query pipeline can project, serialize, and cache without defensive copying;
  Mapperly keeps the entity to DTO copy allocation-light and drift-proof.
- **Where it's used**: nested inside [`ConferenceCategoryDTO.CategoryItems`](#conferencecategorydto), and
  referenced by id from [`SpeakerCategoryItemDTO`](#speakercategoryitemdto) and the session tagging
  DTOs; projected by the
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype)
  injected into [`CategoryItemsController`](group-20-conference-api-grpc.md#categoryitemscontroller),
  which also returns it from the add-item command, and returned
  nested by [`ConferenceCategoriesController`](group-20-conference-api-grpc.md#conferencecategoriescontroller)
  when the read sets `includeChildren=true`.

---

### QuestionDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs` · Level 1 · record (class)

- **What it is**: the read-model shape of a [`Question`](#question), a configurable prompt (for example
  "Dietary requirements" or "T-shirt size") that events, sessions, or speakers can be asked to answer.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype),
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both from
  `MMCA.Common.Shared.DTOs`); the alias `QuestionIdentifierType`.
- **Concept introduced, the concurrency-aware DTO (the ETag carrier).** `[Rubric §8, Data Architecture]`
  (assesses whether optimistic concurrency is carried end to end rather than resolved last-write-wins)
  and `[Rubric §9, API & Contract Design]`. On top of the entity-DTO pattern from
  [`CategoryItemDTO`](#categoryitemdto), this DTO implements
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware), contributing one member:
  `byte[] RowVersion`, the optimistic-concurrency token of the version the client just read (a
  server-generated `rowversion` on SQL Server, a value stamped on every save on PostgreSQL and SQLite).
  Three details are worth reading straight off the interface
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/DTOs/IConcurrencyAware.cs`):
  1. **The token travels as an HTTP entity tag, not as a body field on the way back.** The API renders it
     as the response `ETag`, and the client echoes it in `If-Match` on its next write, where
     [`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute) turns it into
     the original `RowVersion` the persistence layer compares against
     ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
     [`ConcurrencyETag`](group-08-auth.md#concurrencyetag) is the translator both ends share,
     and it always emits a *weak* tag, `W/"<base64>"`, because the same row version renders differently
     under a `fields=` projection
     (`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/ConcurrencyETag.cs`).
  2. **It is not optional.** `RowVersion` is a non-nullable `byte[]` defaulted to `[]`, and the
     interface's remarks state the rule: a DTO read from a persisted aggregate always has a token, and a
     write that states no precondition is refused with `428 Precondition Required` rather than falling
     back to last-write-wins. Update *requests* carry no token at all: the
     precondition travels in the header alone.
  3. **The CA1819 suppression** that lets a property return `byte[]` is declared once on the interface
     member, not repeated on each DTO, so implementing types stay clean.
- **Walkthrough**: six constants then eight properties. The first four
  (`QuestionTextMaxLength = 1000` and three 20-character descriptors) are the caps
  [`QuestionInvariants`](#questioninvariants) reads back
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs`).
  The last two cap the *answer* to a question rather than the question itself, at two widths:
  1. **`AnswerValueMaxLength = 4000`** is the stored column cap for an answer of any kind, and
     it is the shared-constant chain from [`ActivityDTO`](#activitydto) fanned out to three owners:
     [`EventInvariants`](#eventinvariants), [`SessionInvariants`](#sessioninvariants), and
     [`SpeakerInvariants`](#speakerinvariants) each alias it
     (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventInvariants.cs`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionInvariants.cs`, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs`),
     and the three answer-table EF configurations size their column through those aliases (for example
     `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Events/EventQuestionAnswerConfiguration.cs`).
  2. **`TextAnswerMaxLength = 2000`** is the tighter cap on a Text-type answer (BR-124).
     `QuestionInvariants` aliases it and refuses a longer text answer,
     and the Engagement feedback form model caps its answer box
     with the same value rather than the wider column cap, so a reader cannot type an answer the domain
     would then refuse
     (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/Feedback/FeedbackAnswerModel.cs`).

  Both live on the question DTO because the question is the one contract all three answer kinds share.
  Then `Id` + `RowVersion` (the two contracts), the `required` `QuestionText`,
  and the optional descriptors `QuestionEntity` ("Session", "Event" or "Speaker"), `QuestionType`
  ("Rating", "Text" or "Email"), `Sort`, `IsRequired`, and `QuestionSource` ("Sessionize" or "User",
  recording whether the question was imported or added in-app). The DTO types the descriptors as plain
  nullable strings, not enums. The vocabulary is still closed, in the domain:
  [`QuestionInvariants`](#questioninvariants) accepts only the values listed here.
- **Why it's built this way**: carrying `RowVersion` on the DTO lets the API stamp an `ETag` on the read
  and the edit form send back the exact version it saw, so the concurrency check happens at the
  persistence boundary without the client tracking version state itself; the optional descriptors keep
  one DTO usable for every question flavor.
- **Where it's used**: mapped by
  [`QuestionDTOMapper`](group-18-conference-application.md#questiondtomapper)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Questions/DTOs/QuestionDTOMapper.cs`);
  returned by [`QuestionsController`](group-20-conference-api-grpc.md#questionscontroller)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Questions/QuestionsController.cs`)
  and consumed by the question pages and the answer-collection UI. The entity's own `QuestionType` is the switch
  [`GetSessionFeedbackHandler`](group-18-conference-application.md#getsessionfeedbackhandler) reads when
  it splits feedback into ratings and text (every type other than `Rating` goes to the text list).

---

### ConferenceFeatures
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/ConferenceFeatures.cs` · Level 1 · class (static)

- **What it is**: the feature-flag name catalog for the Conference module. It holds two constants:
  `SessionizeIntegration = "Conference.SessionizeIntegration"`, which gates
  the Sessionize external-data sync capability, and `SessionScoring = "Conference.SessionScoring"`, which gates the AI session-scoring pass.
- **Depends on**: nothing first-party, beyond
  [`FeatureFlagAttribute`](group-12-api-hosting-mapping.md#featureflagattribute) and
  [`FeatureFlagLifetime`](group-12-api-hosting-mapping.md#featureflaglifetime), which decorate both constants.
- **Concept introduced, feature flags as named constants.** `[Rubric §17, DevOps & Deployment]` (assesses whether cross-cutting behavior such as flags and configuration is centralized rather than scattered). Each constant's value matches a key under the `"FeatureManagement"` configuration section, and per the class doc comment it is consumed with `[FeatureGate]` attributes and the [`IFeatureGated`](group-05-cqrs-pipeline.md#ifeaturegated) marker interface. Centralizing the *string* here means the flag name is written once: a typo cannot silently split one flag into two, one of which is never configured and therefore always off. The `"{Module}.{Feature}"` naming convention keeps flags from different modules unambiguous inside one configuration file. The mechanism itself is [ADR-031](https://ivanball.github.io/docs/adr/031-feature-flag-management.html).
- **Walkthrough**: two `public const string` members, each decorated
  `[FeatureFlag(FeatureFlagLifetime.Permanent, Owner = "ADC Conference")]`. `SessionizeIntegration`'s doc comment
  records the runtime contract: when the flag is disabled, `RefreshFromSessionizeCommand`
  short-circuits with a failure result and organizers manage event data manually instead of syncing. Its
  second `<para>` records why the lifetime is `Permanent` rather than
  `Temporary`: it is a shipped kill switch over a live external dependency, kept so an organizer can shed
  the Sessionize call during a provider incident, so it is not a rollout toggle and carries no removal
  date (ADR-031). `SessionScoring`'s doc comment records the parallel
  contract: when disabled, the organizer trigger endpoint answers 404 and
  `ScoreEventSessionsInternalCommand` short-circuits with a failure result, so organizers select sessions
  from the counts and overlap views alone, and scores already stored stay readable, only the pass that
  produces new ones is switched off. Its `<para>` gives the reason it is
  `Permanent`: a scoring pass is one paid AI model call per session, and the organizer needs a way to
  stop it during a provider incident, a pricing surprise, or a runaway loop.
  The fitness rule in
  [`FeatureFlagLifecycleTestsBase`](group-29-testing-infrastructure.md#featureflaglifecycletestsbase),
  which ADC runs through its own
  [`FeatureFlagLifecycleTests`](group-29-testing-infrastructure.md#featureflaglifecycletests), is what
  enforces that a `Permanent` flag never carries a `RemoveBy` date and a `Temporary` one always does.
  [`FeatureFlagRegistry`](group-12-api-hosting-mapping.md#featureflagregistry) is the runtime half: it
  only describes the declared flags.
- **Why it's built this way**: putting the Sessionize sync and the AI scoring pass each behind a flag lets organizers turn the capability off (for example during a Sessionize API maintenance window, or a scoring provider incident or cost spike) through configuration or a stored override written by [`AdminFeatureFlagsController`](group-20-conference-api-grpc.md#adminfeatureflagscontroller), with no code change; declaring both `Permanent` with an owner records, in the attribute itself, that these are durable operational switches rather than debt to clean up later.
- **Where it's used**: two commands implement `IFeatureGated` and return a constant from `FeatureName`, so the pipeline decorator (G05), not the handler body, does the gating: [`RefreshFromSessionizeCommand`](group-18-conference-application.md#refreshfromsessionizecommand) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/RefreshFromSessionize/RefreshFromSessionizeCommand.cs`) returns `SessionizeIntegration`, and [`ScoreEventSessionsInternalCommand`](group-18-conference-application.md#scoreeventsessionsinternalcommand) (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommand.cs`) returns `SessionScoring`. The scoring trigger also needs a gate at the edge: [`SessionSelectionController`](group-20-conference-api-grpc.md#sessionselectioncontroller) puts `[FeatureGate(ConferenceFeatures.SessionScoring)]` on its `ScoreSessionsAsync` action, because that action only *schedules* the command. Without the attribute an organizer would get 202 Accepted for a pass the decorator refuses later, on the processor. The Sessionize refresh runs its command inline, so the decorator's failure is itself the 404.

---

### EventDetails
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventDetails.cs` · Level 1 · record (sealed)

- **What it is**: the parameter object that carries every value an organizer can set on an
  [`Event`](#event). Both `Event.Create` and `Event.Update` take it.
- **Depends on**: [`QuestionModerationDefault`](#questionmoderationdefault) (from
  `MMCA.ADC.Conference.Shared.Events.Live`); BCL `DateOnly`. The doc comment also refers to
  [`Email`](group-02-domain-building-blocks.md#email), but no member has that type.
- **Concept introduced, the all-required details record.** `[Rubric §4, Domain-Driven Design]` (assesses
  whether the aggregate's own operations state what they need) and `[Rubric §15, Best Practices & Code
  Quality]` (assesses whether an easy mistake is made impossible instead of documented). `Create` and
  `Update` both store the whole record, so a value the caller left out would be a silent reset of a stored
  field. Every member is therefore `required`, the nullable ones included: the compiler rejects an
  initializer that omits one, and an absent optional value has to be written as an explicit `null`. Named
  members also remove the risk of swapping two of the many `string?` values in a positional call.
  [`SessionDetails`](#sessiondetails) plays the same role for [`Session`](#session).
- **Walkthrough**: thirteen `init`-only members. `Name`, `StartDate`, `EndDate` and `TimeZone` are the
  mandatory values; `Description`, `SessionizeCode`, `VenueAddress`, `VenueMapUrl`, `WiFiInfo`,
  `OrganizerContactEmail`, `SponsorshipPacketUrl` and `TicketingUrl` are `string?`; and
  `QuestionModerationDefault` is the BR-233 moderation default for live-layer session questions. The record
  holds raw input and validates nothing. [`Event`](#event) checks it, turns `OrganizerContactEmail` into an
  `Email` value object (blank counts as absent), and stores a blank `SessionizeCode` as no code. What an
  organizer cannot set through it is just as telling: `IsPublished` and the Sessionize refresh stamps have
  their own methods on the aggregate.
- **Why it's built this way**: one type for both operations means a new event field is added in one place,
  and every caller stops compiling until it supplies the value.
- **Where it's used**: built by
  [`EventCreateRequestMapper`](group-18-conference-application.md#eventcreaterequestmapper), which sets
  `QuestionModerationDefault.Pending` itself because the create request does not carry the setting, by
  [`UpdateEventHandler`](group-18-conference-application.md#updateeventhandler) from the update request, and
  by [`ConferenceModuleDbSeeder`](group-19-conference-infrastructure.md#conferencemoduledbseeder) for the two
  sample events. ADC's
  [`PiiConventionTests`](group-29-testing-infrastructure.md#piiconventiontests) lists its
  `OrganizerContactEmail` and `VenueAddress` as public conference data, so neither carries `[Pii]`.

---

### ConferenceCategoryDTO
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Categories/ConferenceCategoryDTO.cs` · Level 2 · record (class)

- **What it is**: the read-model shape of a [`Category`](#category) aggregate root (for example "Level",
  "Track", or "Session format"), including its child [`CategoryItemDTO`](#categoryitemdto) options.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype),
  [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware),
  [`CategoryItemDTO`](#categoryitemdto) (Level 1); the alias `ConferenceCategoryIdentifierType`.
- **Concept, the aggregate-root read DTO with a child collection.** `[Rubric §9, API & Contract Design]`
  and `[Rubric §8, Data Architecture]`. This combines both patterns seen above: it is a concurrency-aware
  DTO (`RowVersion`, as in [`QuestionDTO`](#questiondto)) *and* it nests a child collection of
  [`CategoryItemDTO`](#categoryitemdto), so the whole aggregate (category plus its options) serializes in
  one response when the read sets `includeChildren=true`. Without it `CategoryItems` is empty and
  `CategoryItemCount` is 0. Two kinds of token travel in that response: the root's own `RowVersion` here, which a category
  update states in `If-Match`, and one per nested item, which an item update states instead. The aggregate
  boundary still shows in the entities: `Category` is an
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`) while
  `CategoryItem` is a plain
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  that raises no events of its own.
- **Walkthrough**: two constants then seven properties.
  `TitleMaxLength = 255` and `TypeMaxLength = 100` are the caps
  [`CategoryInvariants`](#categoryinvariants) reads back and that EF then
  applies as `HasMaxLength`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/EntityConfiguration/Categories/CategoryConfiguration.cs`).
  Then `Id` + `RowVersion` (the contracts), the `required` `Title`, a plain
  `Sort` and an optional `Type` (for example "session" or "speaker"; the domain checks only its length), and the `CategoryItems`
  collection, an `IReadOnlyCollection<CategoryItemDTO>` initialized to `[]` so it is never null even when the category has no items or the read did not ask for them. The last
  property, `CategoryItemCount`, is a plain `int` that the mapper fills from the loaded
  `CategoryItems` collection. Its doc comment states its one
  reason to exist: sorting. The query service maps it to the `CategoryItems.Count()` entity expression
  so the category grid orders by item count at the database rather than the page counting a collection it
  may not have read.
- **Why it's built this way**: defaulting the child collection to an empty collection literal removes
  null checks downstream; nesting the items lets
  [`ConferenceCategoryItemsPanel`](group-21-conference-ui.md#conferencecategoryitemspanel) render the
  category's options from the category the detail page already loaded; carrying `CategoryItemCount` as its
  own field gives the grid a column name the database can sort on.
- **Where it's used**: mapped by
  [`ConferenceCategoryDTOMapper`](group-18-conference-application.md#conferencecategorydtomapper), which
  takes [`CategoryItemDTOMapper`](group-18-conference-application.md#categoryitemdtomapper) as a
  constructor dependency and marks it `[UseMapper]` so the generator uses it for the children
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Categories/DTOs/ConferenceCategoryDTOMapper.cs`);
  the `CategoryItemCount` sort mapping is read by
  [`ConferenceCategoryEntityQueryService`](group-18-conference-application.md#conferencecategoryentityqueryservice)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Categories/ConferenceCategoryEntityQueryService.cs`);
  returned by [`ConferenceCategoriesController`](group-20-conference-api-grpc.md#conferencecategoriescontroller)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Categories/ConferenceCategoriesController.cs`)
  and consumed by the category-management UI, including
  [`ConferenceCategoryList`](group-21-conference-ui.md#conferencecategorylist), which sorts its grid by
  the count.

---

### CategoryItemChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Categories.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/DomainEvents/CategoryItemChanged.cs` · Level 2 · record (sealed)

- **What it is**: the domain event a [`Category`](#category) aggregate raises when one of its
  [`CategoryItem`](#categoryitem) children is added, updated, or removed. It carries the parent category
  id, the child item id, and the item's display name.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) (Level 1),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0), both from
  `MMCA.Common.Domain`; the aliases `ConferenceCategoryIdentifierType` and
  `CategoryItemIdentifierType`.
- **Concept introduced, the child-change domain event.** `[Rubric §6, CQRS & Event-Driven]` (assesses
  whether state changes are expressed as typed, first-class events that typed handlers can subscribe to)
  and `[Rubric §4, DDD]` (domain events are part of the ubiquitous language: an aggregate announces what
  happened inside its boundary). Every Conference child or join entity has a companion `Changed` record,
  and two design choices visible here are reused across that whole family:
  1. **It derives from [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) directly, not from
     [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype).**
     `EntityChangedEvent<T>` models a single entity id
     (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`); a child
     change needs *two* identifiers (the parent aggregate and the child) plus a descriptor, so it does
     not fit that one-id shape. The aggregate-root lifecycle events, [`CategoryChanged`](#categorychanged)
     and its siblings, do use `EntityChangedEvent<T>`.
  2. **It is a `sealed record class` with no behavior.** The inherited `DateOccurred` and `MessageId`
     come from `BaseDomainEvent`, each defaulted at construction
     (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs`); the type
     exists purely so `IDomainEventHandler<CategoryItemChanged>` can be registered and dispatched
     independently of every other event type. Being a `record` gives it structural equality, but the
     base's own remarks warn that this is *not* a deduplication mechanism: two logically identical
     events raised separately are never equal because both defaults are fresh per instance, and
     consumer-side dedup is the inbox's job keyed on `MessageId` (`BaseDomainEvent.cs`, ADR-021).
- **Walkthrough**: four positional members, `State` (the
  `Added`/`Updated`/`Deleted` transition), `CategoryId` (the parent), `CategoryItemId` (the child), and
  `Name` (the item's display name, so a handler or log line has a human-readable label without
  re-loading the entity).
- **Why it's built this way**: keeping the payload flat and self-describing (ids plus a name) means a
  downstream handler never has to re-query the aggregate to act, and the event survives serialization
  through the dispatch pipeline unchanged.
- **Where it's used**: raised by [`Category`](#category) at all three child mutation points,
  `AddCategoryItem`, `UpdateCategoryItem`, and `RemoveCategoryItem`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs`), and collected
  on the aggregate until the save.
- **Caveats / not-in-source**: no handler subscribes to it in the ADC source today, so the save writes no
  outbox row for it and dispatches nothing (see
  [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)). Note also the one asymmetry: deleting the parent category cascade
  soft-deletes its items (BR-71) through a single `DeleteChildren` call but raises one
  [`CategoryChanged`](#categorychanged)`(Deleted)` rather than one `CategoryItemChanged` per item,
  so a subscriber must treat parent deletion as implying its children.

---

### CategoryChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Categories.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/DomainEvents/CategoryChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-lifecycle event a [`Category`](#category) raises when it is created,
  updated, or deleted. Carries the category id and its title.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype)
  (Level 2), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0); the
  alias `ConferenceCategoryIdentifierType`.
- **Concept introduced, the aggregate-root lifecycle event.** `[Rubric §6, CQRS & Event-Driven]` and
  `[Rubric §15, Best Practices & Code Quality]` (one event type per aggregate instead of a separate
  `Created`/`Updated`/`Deleted` trio). Where the Level-2 events above derive from
  [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) directly, the root-level events derive
  from `EntityChangedEvent<TIdentifierType>`, which consolidates the CRUD-lifecycle pattern: it holds
  `State` plus a single generic `EntityId` (constrained `notnull`, `MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`), and each
  concrete record passes its own id up to that base
  (`CategoryChanged.cs`: `: EntityChangedEvent<ConferenceCategoryIdentifierType>(State, CategoryId)`).
  A subtle but real consequence: the derived record re-exposes the id under a domain-meaningful name
  (`CategoryId`) while the same value is also reachable as the inherited generic `EntityId`, one identity
  under two property names, so code that takes the base record can still read the id. A handler has to be
  registered for the concrete type, though: the dispatcher resolves handlers by the event's exact runtime
  type, so one written against `EntityChangedEvent<T>` is never invoked. The base's own doc comment draws the dividing line, generic CRUD
  lifecycle belongs here while a business transition such as `OrderPaid` keeps inheriting
  `BaseDomainEvent` directly (`EntityChangedEvent.cs`), and it also fixes the raise convention:
  `Added` from factory methods, `Updated` from mutators, `Deleted` from `Delete()`
  (`EntityChangedEvent.cs`).
- **Walkthrough**: three positional members, `State`, `CategoryId`, and
  `Title`; `State` and `CategoryId` are forwarded to the base constructor, and `Title` is the
  record's own added property, the human-readable descriptor a handler or log line can use without
  re-loading the aggregate.
- **Why it's built this way**: one lifecycle event per aggregate keeps the event surface small, and
  `State` lets a handler branch on the transition rather than subscribing to three separate types.
- **Where it's used**: raised from [`Category`](#category)'s `Create` (`Added`), `Update` (`Updated`),
  and `Delete` (`Deleted`), where the delete only raises once the combined
  cascade result succeeds.
- **Caveats / not-in-source**: like [`CategoryItemChanged`](#categoryitemchanged), no handler subscribes
  to it in the ADC source today, so it gets neither an outbox row nor an in-process dispatch. It is a
  local domain event, not an integration event, so it never reaches the broker.

---

### EventInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventInvariants.cs` · Level 6 · class (static)

- **What it is**: the static invariants toolbox for the [`Event`](#event) aggregate and its children
  ([`Room`](#room), [`EventQuestionAnswer`](#eventquestionanswer)). It holds the field-length constants
  and the `Ensure...` rule methods that the domain factories, the EF configuration, and the
  application-layer rules all reuse, so a business rule is stated once.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error), and [`EventDTO`](#eventdto),
  [`QuestionDTO`](#questiondto) and [`RoomDTO`](#roomdto), which declare the numbers; the
  shared [`Email`](group-02-domain-building-blocks.md#email) value object
  (`MMCA.Common.Shared.ValueObjects.Contact`); BCL `DateOnly`. Alias `RoomIdentifierType`.
- **Concept**: the module invariants class, the same idiom taught for the framework at
  [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) and for a Conference aggregate
  at [`SessionInvariants`](#sessioninvariants), here in its widest form: fifteen length constants, a
  reserved id range, nine rule methods covering a root plus two children, and a Sessionize-code
  normalizer with its two matching conflict errors. `[Rubric §4, Domain-Driven
  Design]` (invariants live in the domain, expressed as reusable named rules rather than inline `if`
  blocks) and `[Rubric §8, Data Architecture]` (the `MaxLength` constants are the single source of truth
  shared by the EF column configuration and by validation, keeping schema and rule in sync). Each
  `Ensure...` returns a [`Result`](group-01-result-error-handling.md#result) rather than throwing, and
  callers combine several through `Result.Combine`. Read this class next to
  [`ActivityInvariants`](#activityinvariants) to see the same forwarding discipline, here without
  exception: all fifteen constants are forwards, fourteen to `EventDTO.X` or `RoomDTO.X` and one to
  `QuestionDTO.X`, so every number is declared once on a Shared DTO.
- **Walkthrough**, in teaching order:
  - **Length constants**, all `public const int`: `NameMaxLength` (500),
    `DescriptionMaxLength` (4000), `TimeZoneMaxLength` (100), `SessionizeCodeMaxLength` (100),
    `VenueAddressMaxLength` (500), `VenueMapUrlMaxLength` (2000), `WiFiInfoMaxLength` (500),
    `OrganizerContactEmailMaxLength` (255), `SponsorshipPacketUrlMaxLength` (2000),
    `TicketingUrlMaxLength` (2000), and the four room limits (`RoomNameMaxLength` 255,
    `RoomFloorMaxLength` 100, `RoomLocationMaxLength` 255, `RoomAccessibilityInfoMaxLength` 500). The
    values are declared in `EventDTO.cs` and `RoomDTO.cs`. `AnswerValueMaxLength` (4000) forwards to `QuestionDTO.AnswerValueMaxLength`
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Questions/QuestionDTO.cs`), the
    same constant [`SessionInvariants`](#sessioninvariants) and [`SpeakerInvariants`](#speakerinvariants)
    read, so the event, session and speaker answer types share one cap.
  - **Reserved id range**: `RoomManualIdRangeStart` (999_999_000)
    and `RoomManualIdRangeEnd` (999_999_999), both `static readonly RoomIdentifierType`. Room ids
    are app-assigned, the int PK **is** the Sessionize id, so organizer-created rooms draw from this
    reserved high range and never collide with a real Sessionize id. The comment notes it
    mirrors [`SessionInvariants`](#sessioninvariants)`.ManualIdRangeStart`.
  - **`EnsureNameIsValid`**: a `Result.Combine` of a not-empty and a max-length check delegated
    to [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants).
  - **`EnsureOptionalFieldsAreValid`**: checks the optional free-text fields (`description`,
    `venueAddress`, `venueMapUrl`, `wifiInfo`) against the same column caps EF applies, through
    `CommonInvariants.EnsureOptionalStringMaxLength` combined with `Result.Combine`, so an over-length
    value is refused at the factory (codes such as `Event.Description.TooLong`) rather than failing at
    save. The venue map URL gets a second check, `CommonInvariants.EnsureUrlIsWellFormed`
    (`Event.VenueMapUrl.Invalid`: an absolute http or https URL), because the public pages render it as a
    link and an embedded map. A `null` value passes. `Event.Create` and `Event.Update` both reach it through `Event`'s private `Validate`.
  - **`EnsureContactAndLinksAreValid`**: one `Result.Combine` over the contact and link
    fields. The organizer email is length-checked through its `.Value` against
    `OrganizerContactEmailMaxLength` (`Event.OrganizerContactEmail.TooLong`), because, per the doc, the column holds 255 characters while the shared
    [`Email`](group-02-domain-building-blocks.md#email) value object admits 256. The sponsorship packet
    and ticketing URLs each get a length check plus `CommonInvariants.EnsureUrlIsWellFormed`
    (`Event.SponsorshipPacketUrl.Invalid`, `Event.TicketingUrl.Invalid`: an absolute http or https URL),
    since the public pages render both as links. The doc is explicit that the request validators apply
    the same rules and that this method is the backstop for every other write path (a seeder, an
    import). `Event.Create` and `Event.Update` both reach it through the same `Validate`.
  - **`EnsureTimeZoneIsValid`**: `CommonInvariants.EnsureStringIsNotEmpty` first, returning
    its failure immediately (`Event.TimeZone.Empty`), then max length, then a
    delegation to `CommonInvariants.EnsureTimeZoneIsValid` that maps an unrecognized
    identifier to `Event.TimeZone.Invalid` (BR-87). The early returns keep one mistake to one error, and
    the framework helper owns the actual BCL lookup; the domain carries no zone table of its own and
    names only the error code and message.
  - **`EnsureDateRangeIsValid`**: delegates to `CommonInvariants.EnsureEndIsNotBeforeStart`
    with the code `Event.DateRange.Invalid`, so a single-day event (equal dates) is legal.
  - **`EnsureRoomCapacityIsValid`**: delegates to
    `CommonInvariants.EnsureNullableIntIsPositive` with `Room.Capacity.Invalid`, so a `null` capacity
    passes and a supplied non-positive one fails (BR-93).
  - **`EnsureRoomNameIsValid`** and **`EnsureAnswerValueIsValid`**: not-empty
    plus max-length pairs for the two children.
  - **`EnsureEventIsPublished`**: guards actions that require a published event (BR-108),
    delegating to `CommonInvariants.EnsureFlagIsTrue` and failing with `Event.NotPublished`.
  - **`NormalizeSessionizeCode`**: maps a blank or white-space code to `null` and returns any
    other code unchanged. The doc comment gives the reason (O-09): the unique index on the
    code is filtered on IS NOT NULL, so storing "no code" as `null` rather than an empty string lets any
    number of events have none. It is the one place that defines what "no code" means, read by both the
    aggregate and the application-layer uniqueness check.
  - **`SessionizeCodeInUseError`** and **`SessionizeCodeHeldByDeletedEventError`**: build the two
    `Error.Conflict` answers to a taken code, with codes `Event.SessionizeCode.Duplicate` (another live
    event holds it) and `Event.SessionizeCode.HeldByDeletedEvent` (only a deleted event does), both with
    target `SessionizeCode`. The second message says the holder is deleted, because the organizer cannot
    find that event in any list. They are factories rather than
    `Ensure...` methods because the rule needs a database read the domain cannot make; the domain owns
    only the vocabulary, and the create and update handlers check the code
    before the save instead of surfacing the unique index's generic 409.
- **Why it's built this way**: keeping the length limits as constants read by the EF configuration and by
  the domain prevents the classic drift where a validator accepts a value the column then refuses.
  Returning [`Result`](group-01-result-error-handling.md#result) instead of throwing keeps validation
  composable at the factory, where several checks are combined into one error list. Every rule that has a
  reusable mechanism behind it (empty check, time-zone lookup, range comparison, nullable positive, flag,
  well-formed URL)
  is a thin delegation, so the Conference-specific part of each rule is exactly the error code, the
  message, and the target field name, which is the vocabulary the framework must not invent.
- **Where it's used**: the [`Event`](#event), [`Room`](#room), and
  [`EventQuestionAnswer`](#eventquestionanswer) factories and updaters call these; the length constants are
  read by [`EventConfiguration`](group-19-conference-infrastructure.md#eventconfiguration),
  [`RoomConfiguration`](group-19-conference-infrastructure.md#roomconfiguration) and
  [`EventQuestionAnswerConfiguration`](group-19-conference-infrastructure.md#eventquestionanswerconfiguration)
  and by the application-layer event and room validation rules. `EnsureEventIsPublished` is called from
  [`EventQuestionAnswerRules`](group-18-conference-application.md#eventquestionanswerrules)`.EnsureEventAcceptsFeedback`,
  itself invoked by
  [`BatchAddEventQuestionAnswersHandler`](group-18-conference-application.md#batchaddeventquestionanswershandler)
  and
  [`UpdateEventQuestionAnswerHandler`](group-18-conference-application.md#updateeventquestionanswerhandler),
  and from
  [`SessionQuestionAnswerRules`](group-18-conference-application.md#sessionquestionanswerrules).
  The reserved room-id range is consumed in two places:
  [`AddRoomHandler`](group-18-conference-application.md#addroomhandler) allocates the next free id from it
  through [`ManualIdAllocator`](group-18-conference-application.md#manualidallocator)
  and refuses once it is exhausted, and
  [`RoomSyncStrategy`](group-18-conference-application.md#roomsyncstrategy) skips any Sessionize room whose
  id falls inside it, recording a warning rather than importing a colliding row. The three
  Sessionize-code members are consumed by
  [`EventSessionizeCodeUniqueness`](group-18-conference-application.md#eventsessionizecodeuniqueness),
  the check shared by the event create and update handlers. It normalizes the requested code first and
  passes a blank one. It then looks for another event with that code with the query filters off, so
  soft-deleted events count, and when it finds one it reads again with the filters on to choose between
  `SessionizeCodeInUseError` and `SessionizeCodeHeldByDeletedEventError`. [`Event`](#event) calls the
  normalizer itself when it stores the code.

### Event
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs` · Level 7 · class (sealed, aggregate root)

- **What it is**: the aggregate root for a conference event. It owns three child collections
  ([`Room`](#room)s, [`EventSpeaker`](#eventspeaker) associations, and
  [`EventQuestionAnswer`](#eventquestionanswer)s) and enforces the rules about them through its own
  methods. Event ids are database-generated, not sourced from Sessionize. The class is `partial`: the
  feedback submission lives in `Event.Feedback.cs` beside the main file.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  and [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity),
  [`EventDetails`](#eventdetails),
  [`EventInvariants`](#eventinvariants), [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute),
  [`Email`](group-02-domain-building-blocks.md#email) (from
  `MMCA.Common.Shared.ValueObjects.Contact`),
  [`QuestionModerationDefault`](#questionmoderationdefault) (from
  `MMCA.ADC.Conference.Shared.Events.Live`), and the
  [`EventChanged`](#eventchanged) / [`RoomChanged`](#roomchanged) /
  [`EventSpeakerChanged`](#eventspeakerchanged) /
  [`EventQuestionAnswerChanged`](#eventquestionanswerchanged) domain events, plus the
  [`EventFeedbackSubmitted`](#eventfeedbacksubmitted) integration event. Aliases
  `EventIdentifierType`, `RoomIdentifierType`, `EventSpeakerIdentifierType`,
  `EventQuestionAnswerIdentifierType`, `SpeakerIdentifierType`, `QuestionIdentifierType`,
  `UserIdentifierType`.
- **Concept**: the aggregate root taught at [`Category`](#category), here in its fullest expression in
  this chapter, plus two things `Category` does not show. `[Rubric §4, Domain-Driven Design]` and
  `[Rubric §1, SOLID]`: child collections are exposed only as read-only views over private backing lists,
  all mutation flows through root methods, each mutation validates, and the
  root owns cascade delete. `[Rubric §6, CQRS & Event-Driven]`: almost every state change announces itself
  with a domain event (the two that do not, `RecordSessionizeRefresh` and `RotateRoomCheckInCode`, are
  called out below). Two additions worth naming:
  1. **Selective auditing.** `Event` implements
     [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity). The class doc states the reason as a cost-benefit judgment rather than a blanket policy: the
     event record is the schedule everything else hangs off, several organizers edit it, and a wrong date,
     venue or live window is felt by every attendee, so one trail row per change is worth it.
  2. **Selective navigation.** `Rooms` and `EventSpeakers` are marked `[Navigation(IsCollection = true)]` but `EventQuestionAnswers` deliberately is **not**.
     `[Rubric §12, Performance & Scalability]`: the remarks record that the collection grows with
     attendance rather than with the schedule, that the public reads which load events with children never
     render it ([`PublicSessionList`](group-21-conference-ui.md#publicsessionlist) loads them only for the
     room names and the Room picker), and that it is per-attendee feedback behind an anonymous endpoint.
     A handler that genuinely needs the whole collection passes an explicit `includes:` list, and the
     feedback handlers read only the rows they need through
     [`EventQuestionAnswerLoader`](group-18-conference-application.md#eventquestionanswerloader).
- **Walkthrough**, in teaching order:
  - **`[IdValueGenerated]`** on the class: the factory reads this at run time through
    `typeof(Event).TryResolveId(id, out var resolvedId, out var idError)`, the
    create policy of the framework's id reconciliation
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`): for a generated
    type a supplied id is ignored and the database assigns the key, so a create request cannot choose it.
  - **Scalar state**: `Name`, `Description?`, `StartDate`/`EndDate` (`DateOnly`),
    `TimeZone`, `SessionizeCode?` (whose doc comment records that a blank or
    white-space code is stored as `null`, because the unique index is filtered on IS NOT NULL and an
    empty string would let only one event have no code, O-09), `VenueAddress?`, `VenueMapUrl?`, `WiFiInfo?`,
    `OrganizerContactEmail?` (typed as the shared
    [`Email`](group-02-domain-building-blocks.md#email) value object rather than a `string`
    ([ADR-068](https://ivanball.github.io/docs/adr/068-value-objects-as-validated-primitives.html)), so
    the format invariant travels with the value instead of being restated by every caller; when absent
    the public event page falls back to the host-configured support address),
    `SponsorshipPacketUrl?` (whose absence hides the sponsorship call to action entirely),
    `TicketingUrl?` (whose absence likewise hides the ticketing call to action on the landing and
    public event pages), `IsPublished`, `QuestionModerationDefault` (the BR-233 initial status a
    newly submitted live-layer question receives), and the nullable
    `LastSessionizeRefreshOn`/`LastSessionizeRefreshBy` refresh-audit pair. All have private setters.
  - **Child collections**: three private `List<T>` backing fields exposed as
    `IReadOnlyCollection<T>` projections.
  - **Constructors**: a private parameterless EF constructor that seeds the
    non-nullable strings, plus a private constructor used by the factory, which takes the
    [`EventDetails`](#eventdetails) and the already converted email and hands both to `Apply`.
  - **`Validate`** and **`Apply`**: the two private halves that `Create` and `Update` share.
    `Validate` converts the raw organizer email first, but only when it is not blank (a comment says blank
    is absent, as the request validator treats it, so clearing the optional field saves). A non-blank value
    goes through `Email.Create`, whose failure is returned before any other check runs, so the email format
    rule is stated once on the value object and merely surfaced here. It then combines `EnsureNameIsValid`,
    `EnsureTimeZoneIsValid`, `EnsureDateRangeIsValid`, `EnsureOptionalFieldsAreValid` (description, venue
    address, venue map URL, WiFi info) and `EnsureContactAndLinksAreValid` (the converted email, the
    sponsorship packet and ticketing URLs), and passes the converted email back as an `out` parameter.
    `Apply` writes every scalar, storing the Sessionize code through
    [`EventInvariants`](#eventinvariants)`.NormalizeSessionizeCode`; its `[MemberNotNull]` attribute tells
    the compiler that it sets `Name` and `TimeZone`, so the constructor can rely on it.
  - **`Create(EventIdentifierType? id, EventDetails details)`**: validates, then resolves the id, builds the
    instance with `Id = resolvedId`, and raises `EventChanged(Added)`. The Sessionize code's uniqueness is
    not checked here: it needs a database read, so the create and update handlers check it
    before the save, and the aggregate only normalizes the code.
  - **`Update(EventDetails details)`**: validates, applies the whole record, and raises
    `EventChanged(Updated)`. It is a full replacement: a value passed as `null` clears the stored one.
  - **`Publish`** and **`Unpublish`**: flip `IsPublished`, refusing a no-op
    transition with `Event.AlreadyPublished` / `Event.AlreadyUnpublished`, and raise
    `EventChanged(Updated)`.
  - **`RecordSessionizeRefresh`**: stamps `LastSessionizeRefreshOn`/`By` from a
    caller-supplied UTC instant. The parameter doc is explicit that the value comes from an
    injected `TimeProvider` so the domain never reads an ambient clock. `[Rubric §14, Testability]`. Note
    this method returns `void` and raises no event.
  - **`Delete`**: overrides the base soft-delete as one `Result.Combine` of three
    `DeleteChildren<T, TId>` calls (rooms, event-speakers, answers) plus `base.Delete()` (BR-72), then raises `EventChanged(Deleted)` only when the whole cascade succeeded. All
    four calls run before `Combine` looks at the results, so it reports every child failure together
    with the root's own, and a failing child does not stop the root from being flagged in memory (the
    code comment suggests otherwise). The failed result is what prevents a half-applied delete: the
    event is not raised and the delete handler does not save. The cascade to the event's other aggregates is deliberately **not** here: the doc comment names the sessions, sponsors, partners, activities and session assets, coordinated by
    the static [`EventCascadeDeletionDomainService`](#eventcascadedeletiondomainservice) (BR-127),
    because they are separate aggregates this root cannot reach.
  - **Room management**: `AddRoom` trims the name first (because SQL Server ignores trailing spaces in the
    `IX_Room_EventId_Name` comparison, so an untrimmed "Room A " would pass the in-memory check and then fail
    on the index as a generic data conflict), checks name uniqueness,
    delegates to `Room.Create`, unwraps the child with `TryGetValue(out var room)`, adds it, and
    raises `RoomChanged(Added)`. `UpdateRoom` trims the same way,
    resolves the child through the same `TryGetValue` unwrap, re-checks uniqueness excluding
    itself, delegates to `Room.Update`, and raises `RoomChanged(Updated)`. Every add, update and remove on this type reads a child
    result that way rather than through `.Value`, so the failure branch and the bound child come from one
    expression.
    `RotateRoomCheckInCode` resolves the room through `GetRoomOrNotFound` and returns the
    new code from the room's `internal` `RotateCheckInCode` as a `Result<string>`. The doc comment states its consequences: every QR printed with the previous code
    stops recording room check-ins, so the door code must be re-printed, and it raises **no** domain
    event because the code is not part of [`RoomDTO`](#roomdto) or of any output-cached response.
    `RestoreRoom` is the BR-135
    reactivation path and the most defensive method on the type. It takes the room **instance** rather
    than an id because a soft-deleted row is excluded by the global query filter and so is not reachable
    through the loaded collection. After trimming the name it runs its guards in order: the room must belong
    to **this** event (`Event.Room.WrongEvent`), whose comment explains the stakes
    precisely (`Room.EventId` has no setter and is populated purely by EF relationship fixup off this
    `Rooms` navigation, so adding a foreign room here would silently rewrite its `EventId` on save and
    move the row out of its real event); the incoming name must clear the same uniqueness bar as an add
    (a comment notes that otherwise a Sessionize refresh restoring a room
    whose name an organizer has since reused would fail on the database index and abort the whole
    refresh); and only then `room.Update` runs **before** the base
    `RestoreChild<Room, RoomIdentifierType>` helper, so a rejected name leaves the room
    untouched and still deleted rather than half-restored. `RestoreChild` is where the "must actually be
    soft-deleted" guard lives, which is why the aggregate hands it the error code
    `"Event.Room.NotDeleted"` as a parameter: the framework enforces the rule, the module owns
    the vocabulary. It raises `RoomChanged(Added)` because the room re-enters the visible set.
    `RemoveRoom` delegates to `RemoveChildOrNotFound` and raises
    `RoomChanged(Deleted)`.
  - **Event-speaker management**: the public static `DuplicateSpeakerError`
    (code `Event.Speaker.Duplicate`) is the single definition of the duplicate failure, public
    so a handler that loses the insert race to a concurrent identical add (the unique index fires after
    the in-memory check passed) can answer with the same error. `AddEventSpeaker` guards
    duplicates in memory and returns `DuplicateSpeakerError`; `RestoreEventSpeaker` is the join-entity
    counterpart to `RestoreRoom` and is far shorter, a single `RestoreChild` call with
    `"Event.Speaker.NotDeleted"`, because the join carries no organizer-entered data, so
    there is nothing to re-apply and no uniqueness to re-check; `RemoveEventSpeaker`
    soft-deletes through `RemoveChildOrNotFound`.
  - **Answer management**: `AddEventQuestionAnswer`,
    `UpdateEventQuestionAnswer`, `RemoveEventQuestionAnswer`. Unlike the two collections
    above, the add has **no** duplicate guard: a second answer to the same question is not blocked
    in the domain. The one-answer-per-attendee rule (BR-107) is an upsert in
    [`BatchAddEventQuestionAnswersHandler`](group-18-conference-application.md#batchaddeventquestionanswershandler).
  - **`SubmitFeedbackAnswer`** (in `Event.Feedback.cs`): the entry point for a new attendee answer. It calls
    `AddEventQuestionAnswer` and, on success, also raises the
    [`EventFeedbackSubmitted`](#eventfeedbacksubmitted) integration event with the user, the event id and
    the submission instant the caller supplies. It reaches Engagement through the outbox, which awards the
    feedback points. A changed answer goes through `UpdateEventQuestionAnswer` and is not announced, so
    submitting the form again never awards the same answer twice.
  - **No populator hooks**: the type declares no hydration setter for any of its three collections, so
    every write the application makes to a backing list goes through a method above that raises an event. The
    two `[Navigation(IsCollection = true)]` markers are what the navigation
    metadata reads
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`, [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)).
  - **Private helpers**: `EnsureRoomNameIsUnique`, whose doc comment notes
    the ordinal-ignore-case comparison is chosen to match the database uniqueness index under the server's
    default case-insensitive collation, and which uses the same nullable-exclusion shape as
    [`CategoryInvariants`](#categoryinvariants); plus two `Get...OrNotFound` wrappers over the
    base `GetChildOrNotFound` so a missing child returns an
    [`Error`](group-01-result-error-handling.md#error) rather than a null, `GetRoomOrNotFound` (shared by `UpdateRoom` and `RotateRoomCheckInCode`) and `GetEventQuestionAnswerOrNotFound`.
    There is no event-speaker equivalent, because no method on this type needs to resolve a join by id
    and then act on it: add guards in memory, restore takes the instance, and remove goes straight
    through `RemoveChildOrNotFound`.
- **Why it's built this way**: routing every child change through the root is what makes the invariants
  (no duplicate room name, cascade on delete) enforceable at all. Taking one
  [`EventDetails`](#eventdetails) in both `Create` and `Update` keeps the two operations on the same checks
  and the same assignments. Passing the clock in rather than reading `DateTime.UtcNow` keeps the domain
  deterministic. Holding the organizer contact as an [`Email`](group-02-domain-building-blocks.md#email)
  rather than a `string` means an invalid address cannot exist on a stored event at all, and the
  shared `Validate` only forwards the value object's failure instead of writing its own format
  check. The restore methods exist because Sessionize is an upstream feed that can withdraw and
  reinstate a room or a speaker, and reactivating a soft-deleted row preserves its id and history where
  re-creating it would not (BR-135). The mechanical halves of all of that (cascade, remove, restore,
  resolve) live on the framework base, so this file reads as a list of Conference rules rather than a list
  of collection manipulations.
- **Where it's used**: loaded and mutated by the Conference application-layer command handlers (Group 18),
  including [`RotateRoomCheckInCodeHandler`](group-18-conference-application.md#rotateroomcheckincodehandler)
  for the room check-in code, and queried by
  [`EventSessionizeCodeUniqueness`](group-18-conference-application.md#eventsessionizecodeuniqueness)
  for the Sessionize-code uniqueness read; persisted through
  [`EventConfiguration`](group-19-conference-infrastructure.md#eventconfiguration);
  projected to [`EventDTO`](#eventdto) for the read endpoints; and referenced by FK from its own children
  and from [`Session`](#session), [`Activity`](#activity), [`Sponsor`](#sponsor), [`Partner`](#partner) and
  [`SessionAsset`](#sessionasset).

### EventQuestionAnswer
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventQuestionAnswer.cs` · Level 7 · class (sealed, child entity)

- **What it is**: a child entity of [`Event`](#event) storing one person's answer to one custom-form
  [`Question`](#question) about the event. The author is the audit field `CreatedBy`, not a member of its
  own. Database-generated id.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype), [`EventInvariants`](#eventinvariants),
  [`QuestionInvariants`](#questioninvariants), [`Result`](group-01-result-error-handling.md#result),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute). Aliases
  `EventQuestionAnswerIdentifierType`, `QuestionIdentifierType`, `EventIdentifierType`.
- **Concept**: the child entity taught at [`CategoryItem`](#categoryitem), here under a different root.
  `[Rubric §4, Domain-Driven Design]`. It has identity, soft-delete, and audit fields but no domain-event
  list of its own: neither `Create` nor `UpdateAnswer` calls `AddDomainEvent`, because [`Event`](#event)
  wraps both and raises [`EventQuestionAnswerChanged`](#eventquestionanswerchanged) itself. Unlike
  [`Room`](#room) and [`EventSpeaker`](#eventspeaker) it does **not** implement
  [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable), which is the decisive difference:
  a withdrawn answer is not something an upstream feed reinstates, so the type never publishes a
  reactivation capability and the base `RestoreChild` helper cannot be pointed at it.
- **Walkthrough**: `[IdValueGenerated]`; `QuestionId` (the FK to the answered question) and
  `AnswerValue`, both with private setters; `HasErasableText`, a computed property
  that asks [`QuestionInvariants`](#questioninvariants)`.IsErasableAnswerText(AnswerValue)` whether the
  value still holds free text an account erasure must overwrite (a rating, or a value already erased,
  returns `false`, which lets a redelivered erasure recognise there is nothing left to write); the
  `[Navigation] Event?` back-navigation with a
  private setter and the get-only `EventId` FK; a private EF constructor that seeds
  `AnswerValue = string.Empty` and a private field constructor; `Create`, which
  validates through `EventInvariants.EnsureAnswerValueIsValid`, resolves the id through
  `typeof(EventQuestionAnswer).TryResolveId(id, out var resolvedId, out var idError)` and assigns
  `Id = resolvedId`; `UpdateAnswer`, which re-validates and then writes `AnswerValue`;
  and `EraseAnswerText()`, which overwrites an erasable value with
  `QuestionInvariants.ErasedAnswerValue` and is a no-op otherwise, so it is idempotent (its doc comment
  ties the erasure to the GDPR right to be forgotten, PRIVACY.md section 11). The type declares
  no `SetEvent` method: the back-navigation keeps only its private setter.
  The erasure is deliberately separate from the soft delete the parent aggregate performs: only the
  erasure is irreversible, and the row itself survives (anonymize-in-place, ADR-005). Like `Create` and
  `UpdateAnswer`, `EraseAnswerText` raises no domain event.
- **Why it's built this way**: keeping the answer a child of the event rather than a standalone aggregate
  means it shares the event's transaction and cascade delete, and its lifecycle notifications are raised by
  the root.
- **Where it's used**: created, updated and removed only through [`Event`](#event)'s `SubmitFeedbackAnswer`
  (which wraps `AddEventQuestionAnswer`),
  `UpdateEventQuestionAnswer`, and `RemoveEventQuestionAnswer`; mapped by
  [`EventQuestionAnswerConfiguration`](group-19-conference-infrastructure.md#eventquestionanswerconfiguration).
  Because the collection is not marked `[Navigation]`, `includeChildren=true` does not load it and handlers
  that need it request it explicitly. The erasure members are the exception to the root-only rule:
  [`UserDeletedFeedbackHandler`](group-18-conference-application.md#userdeletedfeedbackhandler)
  calls them on the answer directly, reading `HasErasableText` to count changes before
  it calls `EraseAnswerText`, and then removes the answer through the root.
- **Caveats / not-in-source**: nothing in this file checks that `AnswerValue` matches the referenced
  question's type. `EventInvariants.EnsureAnswerValueIsValid` only enforces
  not-empty plus the 4000-character cap it reads from `QuestionDTO.AnswerValueMaxLength`. The BR-124 shape rule
  (`QuestionInvariants.EnsureAnswerValueMatchesQuestionType`) is applied one
  layer up by
  [`EventQuestionAnswerRules`](group-18-conference-application.md#eventquestionanswerrules)`.EnsureAnswerIsValid`,
  which
  [`BatchAddEventQuestionAnswersHandler`](group-18-conference-application.md#batchaddeventquestionanswershandler)
  calls once per answer and
  [`UpdateEventQuestionAnswerHandler`](group-18-conference-application.md#updateeventquestionanswerhandler)
  calls for the changed one, each with the question in hand. The remarks on
  [`UpdateEventQuestionAnswerCommandValidator`](group-18-conference-application.md#updateeventquestionanswercommandvalidator)
  record why the check cannot live in a validator: the question's type is a database read.

### EventSpeaker
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventSpeaker.cs` · Level 7 · class (sealed, join entity)

- **What it is**: the join entity linking an [`Event`](#event) to a [`Speaker`](#speaker), that is, which
  speakers appear at which event. Database-generated id.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  and [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable),
  [`Result`](group-01-result-error-handling.md#result),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute). Aliases
  `EventSpeakerIdentifierType`, `SpeakerIdentifierType`, `EventIdentifierType`.
- **Concept introduced, the explicit join entity.** `[Rubric §4, Domain-Driven Design]` and `[Rubric §8,
  Data Architecture]`. Rather than let EF create an implicit link table, the many-to-many is modeled as a
  real entity, which is what gives the association its own id, its own soft-delete flag, and its own audit
  fields. It is as thin as a child gets: it holds only the `SpeakerId` FK plus the standard
  back-navigation and `EventId`, so `Create` does no validation at all beyond resolving the id.
  There is no `Update`, because a join either exists or it does not.
- **Walkthrough**: `[IdValueGenerated]`; `SpeakerId`; the `[Navigation] Event?` with a
  private setter and the get-only `EventId`; an empty private EF constructor and a one-line
  private field constructor; `Create`; and `Reactivate()`, a one-line
  delegation to the base `Undelete()`. There is no `SetEvent` method: the back-navigation keeps only its
  private setter. The `Reactivate` doc explains its reason for existing: the join row carries the Sessionize-assigned speaker
  id, so an association that reappears in the feed is reactivated rather than duplicated by a second row
  (BR-135). Implementing [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable) is what
  makes the type eligible for the aggregate's `RestoreChild` helper at all: the base `Undelete()` is
  non-public on purpose, so reversing a soft delete is a decision each entity publishes for itself.
- **Why it's built this way**: an explicit join entity is what lets [`Event`](#event) raise
  [`EventSpeakerChanged`](#eventspeakerchanged) when the association is added, restored, or removed, and
  it is what makes the soft-delete-then-reactivate cycle possible under a repeatedly re-run import.
- **Where it's used**: written only through [`Event`](#event); reads also reach it directly, for example
  through the `IEntityQueryService` behind
  [`EventSpeakersController`](group-20-conference-api-grpc.md#eventspeakerscontroller). `AddEventSpeaker` creates it, called by
  [`AddEventSpeakerHandler`](group-18-conference-application.md#addeventspeakerhandler),
  [`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy) and
  [`ConferenceModuleDbSeeder`](group-19-conference-infrastructure.md#conferencemoduledbseeder);
  `RestoreEventSpeaker` restores it, called by the sync strategy; `RemoveEventSpeaker` soft-deletes it,
  called by [`RemoveEventSpeakerHandler`](group-18-conference-application.md#removeeventspeakerhandler).
  `Event.Delete()` also soft-deletes the event's links, through the base `DeleteChildren` helper, and that
  cascade raises no `EventSpeakerChanged`. The duplicate-speaker guard lives in the root, not here. Mapped by
  [`EventSpeakerConfiguration`](group-19-conference-infrastructure.md#eventspeakerconfiguration).

### Room
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs` · Level 7 · class (sealed, child entity)

- **What it is**: a child entity of [`Event`](#event) representing a physical or virtual room where
  sessions take place. Unlike its siblings, a room's id is **Sessionize-assigned**, not database-generated
  (note the absence of `[IdValueGenerated]` on the class). It also holds the
  secret its printed check-in QR carries.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  and [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable),
  [`EventInvariants`](#eventinvariants), [`Result`](group-01-result-error-handling.md#result),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute); BCL
  `CryptographicOperations` and `RandomNumberGenerator` (`System.Security.Cryptography`) and
  `Encoding` (`System.Text`). Aliases `RoomIdentifierType`, `EventIdentifierType`.
- **Concept**: the child entity ([`CategoryItem`](#categoryitem), [`EventQuestionAnswer`](#eventquestionanswer))
  with an **externally assigned id**. `[Rubric §8, Data Architecture]`. Because `Room` is not marked
  `[IdValueGenerated]`, `typeof(Room).TryResolveId(id, out var resolvedId, out var idError)` resolves to the supplied id and fails when none is supplied
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`), and `Create`
  assigns it, which is how a Sessionize room id becomes the PK directly.
  Organizer-created rooms therefore draw from the reserved high range
  ([`EventInvariants`](#eventinvariants)`.RoomManualIdRangeStart`) so app-assigned ids never collide with
  imported ones. `[Rubric §11, Security]`: the check-in code is a secret compared in constant time and
  minted from a cryptographic random source
  ([ADR-072](https://ivanball.github.io/docs/adr/072-qr-badge-check-in-and-points.html)).
- **Walkthrough**: scalars `Name`, `Sort`, `Capacity?`, `Floor?`, `Location?`, `AccessibilityInfo?`; `CheckInCode?`, private setter, which per its doc every room is
  issued when it is created (rooms that predate that were backfilled by the `BackfillRoomCheckInCodes`
  migration), so `null` is only a row written outside the domain, and which is never exposed through the
  public room reads; the `[Navigation] Event?` with a private setter and the get-only `EventId`; the EF constructor and the private field constructor; `Create`
  trimming the name first, then validating `EnsureRoomNameIsValid` plus
  `EnsureRoomCapacityIsValid`, and issuing the first check-in code through
  `RotateCheckInCode()`; `Update` trimming and re-validating the same pair
  and writing all six profile scalars; `Reactivate()`, the
  [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable) implementation delegating to the
  base `Undelete()`, whose doc explains that a room reappearing in the Sessionize feed has to
  be reactivated rather than re-created precisely because its id is externally owned (BR-135);
  `AcceptsCheckInCode(string? presentedCode, bool codeRequired)`, which answers
  `!codeRequired` when the room has no code or the request presents none, and otherwise
  compares with `CryptographicOperations.FixedTimeEquals` over the UTF-8 bytes, so for a presented
  code of the right length the comparison takes the same time wherever the two differ (another length is
  refused at once); the doc explains the rule: a wrong code
  is always refused, and while enforcement is on the room's current code is the only thing accepted (no
  code presented, or a room with no code, is refused), while with enforcement off both of those are
  accepted; and `RotateCheckInCode()`, `internal`, which replaces the code with 16 random
  bytes from `RandomNumberGenerator` rendered as lowercase hex and returns it. There is no
  `SetEvent` method: the back-navigation keeps only its private setter. As a child it raises no
  events itself.
- **Why it's built this way**: preserving the Sessionize id as the PK keeps imported rooms stable across
  refreshes, so a re-import updates in place instead of creating duplicates, and the reserved manual range
  lets organizers add rooms without an id clash. Note the room-name uniqueness rule is **not** here: it
  lives in [`Event`](#event) (`EnsureRoomNameIsUnique`), because uniqueness is a statement about the collection,
  which only the root can see. The same reasoning puts the "does this room belong to this event" check in
  the root as well (`Event.RestoreRoom`): `EventId` is get-only here, so only EF relationship
  fixup ever sets it. `RotateCheckInCode` is `internal` for the same reason: outside `Room.Create`, the only
  door to it is `Event.RotateRoomCheckInCode`, so a rotation always goes through the aggregate
  root.
- **Where it's used**: created, updated, restored, and removed through [`Event`](#event)'s `AddRoom`,
  `UpdateRoom`, `RestoreRoom`, and `RemoveRoom`, each of which raises [`RoomChanged`](#roomchanged), and
  its code rotated through `Event.RotateRoomCheckInCode` (driven by
  [`RotateRoomCheckInCodeHandler`](group-18-conference-application.md#rotateroomcheckincodehandler) behind
  [`RoomCheckInCodesController`](group-20-conference-api-grpc.md#roomcheckincodescontroller));
  `AcceptsCheckInCode` is called by
  [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) with the
  [`RoomCheckInSettings`](#roomcheckinsettings) `RequireCode` flag
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/EventLiveValidationService.cs`);
  mapped by [`RoomConfiguration`](group-19-conference-infrastructure.md#roomconfiguration); projected to
  [`RoomDTO`](#roomdto); referenced by [`Session`](#session) scheduling.

### EventCascadeDeletionDomainService
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/EventCascadeDeletionDomainService.cs` · Level 9 · static class

- **What it is**: a static class
  with a single static `CascadeDelete` method, so there is no instance to construct and no interface to
  resolve through. It soft-deletes an event's [`Session`](#session)s, then its [`Sponsor`](#sponsor)s,
  then its [`Partner`](#partner)s, then its [`Activity`](#activity)s, then its
  [`SessionAsset`](#sessionasset)s, then the [`Event`](#event) itself.
- **Depends on**: [`Event`](#event), [`Session`](#session), [`Sponsor`](#sponsor),
  [`Partner`](#partner), [`Activity`](#activity), [`SessionAsset`](#sessionasset),
  [`Result`](group-01-result-error-handling.md#result). Its six `using` directives are the
  whole dependency list, and none of them is an infrastructure namespace.
- **Concept**: the smallest possible shape for a pure domain service: no fields, no constructor, a
  public static `CascadeDelete` method plus one private static helper. Being static and stateless, it
  needs no DI registration at all, and is thread-safe by construction.
- **Walkthrough**: `CascadeDelete(Event @event, IReadOnlyCollection<Session> sessions,
  IReadOnlyCollection<Sponsor> sponsors, IReadOnlyCollection<Partner> partners,
  IReadOnlyCollection<Activity> activities, IReadOnlyCollection<SessionAsset> sessionAssets)` runs five child phases through a shared helper, then the event, in a fixed order:
  1. **Sessions first**: `childResult = DeleteAll(sessions, s => s.Delete())` (BR-127; each session cascades to its own children per BR-55).
  2. **Then sponsors**, **then partners**, and **then activities**:
     the same `DeleteAll` call over each collection, each guarded
     by `if (childResult.IsSuccess)` so the chain short-circuits on the first failure. The comment gives the
     reason: sponsors, partners, and activities are separate aggregates rooted
     on the event, one that refuses to delete leaves the event untouched, and leaving them behind would
     orphan rows the public pages still read.
  3. **Then session assets**: `DeleteAll(sessionAssets, a =>
     a.Delete())`, under the same `IsSuccess` guard. An asset belongs to a session, but the session's own
     `Delete()` does not reach it; the comment explains that assets are their own aggregate, rooted on the
     event through the denormalized `EventId` their blob names are also scoped by, and are deleted here
     so the caller loads them once for the whole event rather than once per session. The blob
     behind each file row is removed afterwards by the caller's scheduled delete command, not by this
     method.
  4. **Failure check**: `if (childResult.IsFailure) return childResult;` exits with the
     first failing child's error; the phases after that failure were skipped by their guards.
  5. **Then the event**: `return @event.Delete()`, which itself cascades to the event's owned
     children (rooms, event speakers, event question answers) per BR-72, and that
     `Result` becomes the method's return value.

  The private static helper, `DeleteAll<T>(IEnumerable<T> items, Func<T, Result> delete)`, iterates,
  calls the supplied `delete` delegate, and returns the first failing `Result` or `Result.Success()`.
  Each `Delete()` also queues its aggregate's domain event
  ([`SponsorChanged(Deleted)`](#sponsorchanged) for a sponsor, and the equivalent for sessions,
  partners, activities, session assets, and the event). None of those events has a handler today, so the
  save writes no outbox row for them and dispatches nothing (see [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).
- **Why it's built this way**: `[Rubric §8, Data Architecture]` (assesses whether a multi-entity write
  can leave the store half-changed): the short-circuit plus the caller's save discipline is the whole
  consistency story. The service aborts in memory, and
  [`DeleteEventHandler`](group-18-conference-application.md#deleteeventhandler)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Events/UseCases/Delete/DeleteEventHandler.cs`)
  runs the whole cascade in one transaction and calls `SaveChangesAsync` **only** when the returned
  `Result` is a success and every blob removal could be scheduled,
  so the already-applied `IsDeleted` flags on the earlier aggregates are discarded with the scoped
  `DbContext` instead of being persisted. `[Rubric §1, SOLID]`: the generic `DeleteAll<T>` helper serves all
  five child aggregates, so cascading to one more needs one new call rather than another
  copy of the loop. `[Rubric §14, Testability]`:
  with no infrastructure to stub, the behavior can be exercised by passing domain objects and
  asserting the returned `Result` and the `IsDeleted` flags. The domain tests do that for every phase
  except session assets, which they always pass as an empty collection, and no test asserts that the cascade flags an asset.
- **Where it's used**: called directly by its static type name from
  [`DeleteEventHandler`](group-18-conference-application.md#deleteeventhandler), which first loads the event
  with its owned children, its active sessions with their children, and its active sponsors, partners,
  activities and session assets, all `asTracking: true`. Unit-tested by
  [`EventCascadeDeletionDomainServiceTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the ordering (sessions, then sponsors, then partners, then activities,
  then session assets, then event) is fixed by the method body and is not configurable; nothing in the
  source explains why sessions precede sponsors, partners, activities, and session assets, and since
  all five are short-circuiting the choice only affects which error a caller sees when more than one
  would fail.

### EventQuestionAnswerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/EventQuestionAnswerChanged.cs` · Level 2 · record (sealed)

- **What it is**: the domain event an [`Event`](#event) aggregate raises when one of its
  [`EventQuestionAnswer`](#eventquestionanswer) children is added, updated, or removed. It announces a
  change *inside* the aggregate boundary, not a change of the aggregate root itself.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) (the base record) and the
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) enum, both from
  `MMCA.Common.Domain`; the module identifier aliases
  `EventIdentifierType`, `EventQuestionAnswerIdentifierType`, and `QuestionIdentifierType`, all `int`
  behind a `global using`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`, see the [primer](00-primer.md)). No NuGet dependency.
- **Concept introduced, the child-change domain event.** `[Rubric §6, CQRS & Event-Driven]` (assesses
  whether state transitions are published as typed, first-class events that typed handlers can subscribe
  to, instead of leaking out as ad-hoc side effects) and `[Rubric §4, DDD]` (assesses whether the
  aggregate root is the sole author of change inside its consistency boundary and names that change in
  the ubiquitous language). Every child and join entity in the Conference model has a companion
  `...Changed` record, and this family shares three design choices worth learning once:
  1. **It derives from [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) directly, not from
     [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype).**
     That base models exactly one identifier (`State` plus a generic `EntityId`, `MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`), which a child
     change cannot fit: it needs the parent id *and* the child id, plus a descriptor. The aggregate-root
     lifecycle events later in this part ([`EventChanged`](#eventchanged) and siblings) do use it.
  2. **It is a `sealed record class` with no behavior.** The inherited
     `MessageId` / `DateOccurred` come from the base
     (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs`) and are fresh on every
     instance, so two events raised separately are never equal and record equality does not detect a
     duplicate. The type exists
     so an [`IDomainEventHandler<in TDomainEvent>`](group-04-events-outbox.md#idomaineventhandlerin-tdomainevent)
     closed over `EventQuestionAnswerChanged` can be registered and dispatched independently of every
     other event type.
  3. **The payload is flat ids plus a descriptor.** When a handler exists, the event is serialized into an
     [`OutboxMessage`](group-04-events-outbox.md#outboxmessage) row in the same transaction as the data
     ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)), so it carries no entity
     references. How a raised event reaches the outbox and the in-process handlers is taught once in
     [Group 04](group-04-events-outbox.md); this part only produces them.
- **Walkthrough**: four positional members:
  `State` (the `Added` / `Updated` / `Deleted` transition), `EventId` (the parent aggregate),
  `EventQuestionAnswerId` (the child row), and `QuestionId`, the FK to the
  [`Question`](#question) that was answered, so a handler knows which question the answer belongs to
  without re-loading the aggregate.
- **Why it's built this way**: publishing ids rather than the entity keeps the event a self-describing,
  serializable fact and keeps a subscriber out of the aggregate's internals. Raising one event per child
  type (rather than a single generic "event updated") lets cache invalidation and projections target
  exactly what moved.
- **Where it's used**: raised by [`Event`](#event)'s `AddEventQuestionAnswer` (`Added`), which
  `SubmitFeedbackAnswer` wraps, `UpdateEventQuestionAnswer` (`Updated`), and `RemoveEventQuestionAnswer`
  (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`. `SubmitFeedbackAnswer`
  also raises the [`EventFeedbackSubmitted`](#eventfeedbacksubmitted) integration event, which is the one
  Engagement listens to. In a host that runs the outbox, the save-changes interceptor writes a row for every
  integration event and for each
  local domain event that has a handler registered in this host for its exact type, and routes only the
  non-integration ones to in-process dispatch through
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher); a local event with
  no handler gets neither a row nor a dispatch
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
- **Caveats / not-in-source**: no `IDomainEventHandler` subscribes to it today. In fact the Conference
  module contains no `IDomainEventHandler<>` implementation at all, so
  every event in this part is raised but neither persisted to the outbox nor dispatched. The record is a
  contract: a consumer can be added without touching the aggregate.

---

### EventSpeakerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/EventSpeakerChanged.cs` · Level 2 · record (sealed)

- **What it is**: the change event an [`Event`](#event) raises when an [`EventSpeaker`](#eventspeaker) join
  entity is added or removed, that is, when a [`Speaker`](#speaker) is attached to or detached from the event.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `EventIdentifierType`,
  `EventSpeakerIdentifierType`, `SpeakerIdentifierType` (the last is `System.Guid`, not `int`, because
  speaker ids are client-assigned GUIDs per BR-61: the Sessionize id for an imported speaker, a new one otherwise, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept**: the child-change domain event introduced by
  [`EventQuestionAnswerChanged`](#eventquestionanswerchanged), here for a *join* entity.
  `[Rubric §6, CQRS & Event-Driven]`. The XML doc says "added or removed" with no update case: a pure FK-pair join carries no editable content, so only two transitions are
  meaningful. The parameter type stays `DomainEntityState` (nothing narrows it structurally), and the raise
  sites use only `Added` and `Deleted`.
- **Walkthrough**: `State`, `EventId` (parent), `EventSpeakerId` (the join row), `SpeakerId` (the linked
  speaker).
- **Where it's used**: raised by [`Event`](#event)'s `AddEventSpeaker` (`Added`),
  `RestoreEventSpeaker` (`Added`), and `RemoveEventSpeaker` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`.
  Note the restore path: un-deleting a soft-deleted join row raises `Added` again, so a subscriber
  sees the same transition it saw the first time and needs no separate "restored" case.
- **Caveats / not-in-source**: no handler subscribes today (see
  [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).

---

### RoomChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/RoomChanged.cs` · Level 2 · record (sealed)

- **What it is**: the child-change event an [`Event`](#event) raises when one of its [`Room`](#room) children
  is added, updated, or removed. Carries the parent event id, the room id, and the room name.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `EventIdentifierType`,
  `RoomIdentifierType`.
- **Concept**: the child-change domain event (see [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).
  `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §13, Observability & Operability]` (assesses whether the
  system emits structured, correlatable signal about what it did). The instructive detail here is the
  *descriptor* choice: the fourth member is `RoomName`, a display label, not another foreign key.
  [`CategoryItemChanged`](#categoryitemchanged) makes the same choice with the item's `Name`; every other child event in this family carries an FK as its fourth member. A label
  makes the event readable on its own, so a log line or a projection can render the room by name with no
  reload; an FK would force the subscriber back into the database. Which of the two a `...Changed` record
  carries is therefore a real contract decision, not boilerplate.
- **Walkthrough**: `State`, `EventId` (parent), `RoomId` (child), `RoomName` (display label).
- **Where it's used**: raised by [`Event`](#event)'s `AddRoom` (`Added`),
  `UpdateRoom` (`Updated`), `RestoreRoom` (`Added`), and `RemoveRoom`
  (`Deleted`), in `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`.
  `RotateRoomCheckInCode` raises nothing, because the code is not part of [`RoomDTO`](#roomdto) or of any
  cached read (only the two organizer-only check-in-code endpoints, get and rotate, return it, and neither
  is output-cached; the rotate is `[Idempotent]`, so its response is stored only to replay a retry that
  carries the same `Idempotency-Key`).
- **Caveats / not-in-source**: no handler subscribes today. The self-describing payload is there for a
  subscriber that does not yet exist.

---

### SessionCategoryItemChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/DomainEvents/SessionCategoryItemChanged.cs` · Level 2 · record (sealed)

- **What it is**: the domain event a [`Session`](#session) raises when one of its
  [`SessionCategoryItem`](#sessioncategoryitem) join rows is added or removed (the tags, track, and level
  assignments on a session).
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SessionIdentifierType`,
  `SessionCategoryItemIdentifierType`, `CategoryItemIdentifierType`.
- **Concept**: the child-change domain event ([`EventQuestionAnswerChanged`](#eventquestionanswerchanged)),
  applied to the [`Session`](#session) aggregate. `[Rubric §6, CQRS & Event-Driven]` and
  `[Rubric §4, DDD]`. It carries three ids so a handler can react without reloading: the parent session, the
  join row, and the [`CategoryItem`](#categoryitem) that was linked.
- **Walkthrough**: `sealed record class` with `State`, `SessionId`, `SessionCategoryItemId`, `CategoryItemId`. Being a record, immutability and structural equality come for free;
  the primary-constructor parameters are the only state.
- **Where it's used**: raised by [`Session`](#session)'s `AddSessionCategoryItem` (`Added`),
  `RestoreSessionCategoryItem` (`Added`), and `RemoveSessionCategoryItem` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched (see [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).

---

### SessionQuestionAnswerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/DomainEvents/SessionQuestionAnswerChanged.cs` · Level 2 · record (sealed)

- **What it is**: the domain event a [`Session`](#session) raises when a
  [`SessionQuestionAnswer`](#sessionquestionanswer) child row is added, updated, or removed. Same shape as
  [`SessionCategoryItemChanged`](#sessioncategoryitemchanged), for the answer child rather than the category join.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SessionIdentifierType`,
  `SessionQuestionAnswerIdentifierType`, `QuestionIdentifierType`.
- **Concept**: the child-change domain event ([`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).
  `[Rubric §6, CQRS & Event-Driven]`. The behavioral difference against a join event is the `Updated` state:
  an answer's value can change in place (a join row cannot), so `UpdateSessionQuestionAnswer` exists
  and the raise sites use all three transitions.
- **Walkthrough**: `sealed record class` with `State`, `SessionId`, `SessionQuestionAnswerId`, `QuestionId`.
- **Where it's used**: raised by [`Session`](#session)'s `AddSessionQuestionAnswer` (`Added`),
  `UpdateSessionQuestionAnswer` (`Updated`), and `RemoveSessionQuestionAnswer` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`. Do not confuse it with
  [`SessionFeedbackSubmitted`](#sessionfeedbacksubmitted), the cross-module event that
  `Session.SubmitFeedbackAnswer` (`Session.Feedback.cs`) raises beside it when an attendee submits a new
  answer: the domain event says "a row changed", the integration event says
  "an attendee gave feedback".
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched. `SessionFeedbackSubmitted` is an integration event, so it gets its outbox row with no
  local handler needed.

---

### SessionSpeakerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/DomainEvents/SessionSpeakerChanged.cs` · Level 2 · record (sealed)

- **What it is**: the domain event a [`Session`](#session) raises when a [`SessionSpeaker`](#sessionspeaker)
  join row (the session-to-speaker association) is added or removed.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SessionIdentifierType`,
  `SessionSpeakerIdentifierType`, `SpeakerIdentifierType`.
- **Concept**: the child-change domain event ([`EventQuestionAnswerChanged`](#eventquestionanswerchanged)),
  join-entity flavor as in [`EventSpeakerChanged`](#eventspeakerchanged). `[Rubric §6, CQRS & Event-Driven]`.
  The XML doc records "added or removed", and the raise sites use only `Added`
  and `Deleted`.
- **Walkthrough**: `sealed record class` with `State`, `SessionId`, `SessionSpeakerId`, `SpeakerId`.
- **Where it's used**: raised by [`Session`](#session)'s `AddSessionSpeaker` (`Added`),
  `RestoreSessionSpeaker` (`Added`), and `RemoveSessionSpeaker` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### SpeakerCategoryItemChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/DomainEvents/SpeakerCategoryItemChanged.cs` · Level 2 · record (sealed)

- **What it is**: the [`Speaker`](#speaker)-side twin of
  [`SessionCategoryItemChanged`](#sessioncategoryitemchanged): raised when a
  [`SpeakerCategoryItem`](#speakercategoryitem) join row is added or removed from a speaker (for example the
  speaker's topic or locality tags).
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SpeakerIdentifierType`,
  `SpeakerCategoryItemIdentifierType`, `CategoryItemIdentifierType`.
- **Concept**: the child-change domain event ([`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).
  `[Rubric §6, CQRS & Event-Driven]`. Structurally identical to the session variant with the parent id swapped
  from session to speaker, which is exactly the point of the family: one shape, one id triple, one type per
  relationship so handlers stay narrow.
- **Walkthrough**: `sealed record class` with `State`, `SpeakerId`, `SpeakerCategoryItemId`, `CategoryItemId`.
- **Where it's used**: raised by [`Speaker`](#speaker)'s `AddSpeakerCategoryItem` (`Added`),
  `RestoreSpeakerCategoryItem` (`Added`), and `RemoveSpeakerCategoryItem` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### SpeakerQuestionAnswerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/DomainEvents/SpeakerQuestionAnswerChanged.cs` · Level 2 · record (sealed)

- **What it is**: the [`Speaker`](#speaker)-side twin of
  [`SessionQuestionAnswerChanged`](#sessionquestionanswerchanged): raised when a
  [`SpeakerQuestionAnswer`](#speakerquestionanswer) child row is added, updated, or removed.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SpeakerIdentifierType`,
  `SpeakerQuestionAnswerIdentifierType`, `QuestionIdentifierType`.
- **Concept**: the child-change domain event ([`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).
  `[Rubric §6, CQRS & Event-Driven]`. As with the session answer, the answer value is mutable, so the raise
  sites span `Added`, `Updated`, and `Deleted`.
- **Walkthrough**: `sealed record class` with `State`, `SpeakerId`, `SpeakerQuestionAnswerId`, `QuestionId`.
- **Where it's used**: raised by [`Speaker`](#speaker)'s `AddSpeakerQuestionAnswer` (`Added`),
  `UpdateSpeakerQuestionAnswer` (`Updated`), and `RemoveSpeakerQuestionAnswer` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### ActivityChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Activities.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/DomainEvents/ActivityChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for an [`Activity`](#activity), a social or networking
  slot that is not a session (a party, a coffee connect, the closing ceremony): raised when one is created, updated, or
  soft-deleted. It carries the activity id and its display name.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype) (the
  base record), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias
  `ActivityIdentifierType`.
- **Concept**: the aggregate-root lifecycle event, taught in detail under [`EventChanged`](#eventchanged)
  below. `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §15, Best Practices & Code Quality]` (assesses whether a recurring
  shape is factored once instead of copied). The instructive detail is a *contrast*: [`Activity`](#activity)
  owns an `EventId` property
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/Activity.cs`), yet
  `ActivityChanged` does not carry it, where the structurally similar [`SessionChanged`](#sessionchanged)
  does. A subscriber that needs the parent event for an activity therefore has to reload it, which is a real
  (if small) asymmetry in the event contracts of this bounded context rather than a rule you can infer.
- **Walkthrough**: three positional members: `State`, `ActivityId`, and `Name`,
  with `(State, ActivityId)` forwarded to `EntityChangedEvent<ActivityIdentifierType>`.
- **Where it's used**: raised from [`Activity`](#activity)'s `Create` factory (`Added`), its `Update` method
  (`Updated`), and its `Delete` override (`Deleted`), which calls the base
  soft-delete first and raises the event only when that base call returned success.
- **Caveats / not-in-source**: no `IDomainEventHandler<ActivityChanged>` is implemented today, so the event
  is neither persisted to the outbox nor dispatched.

---

### EventChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Events.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/DomainEvents/EventChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event an [`Event`](#event) raises when it is created, updated,
  or deleted. Publish and unpublish also flip state and emit it with `Updated`. It carries the event id and name.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype) (the
  base record), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias
  `EventIdentifierType`.
- **Concept introduced, the aggregate-root lifecycle event.** `[Rubric §6, CQRS & Event-Driven]` (assesses
  whether the write model announces its transitions as consumable events) and `[Rubric §15, Best Practices & Code Quality]`
  (assesses whether a recurring shape is factored once instead of copied: one event type per aggregate rather
  than a separate `Created` / `Updated` / `Deleted` trio). Where the Level-2 events above derive from
  [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) directly, the root-level events derive from
  `EntityChangedEvent<TIdentifierType>`, which consolidates the CRUD lifecycle into `State` plus a single
  generic `EntityId`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`), and each concrete
  record forwards its own id to that base
  (`: EntityChangedEvent<EventIdentifierType>(State, EventId)`). A subtle but real consequence: the derived
  record re-exposes the identity under a domain-meaningful name (`EventId`) while the same value is also
  reachable as the inherited `EntityId`, so code that takes the base record can still read the id. A handler
  has to be registered for the concrete type, though: the dispatcher resolves handlers by the event's exact
  runtime type, so one written against `EntityChangedEvent<T>` is never invoked. The base's own doc is explicit that this shape is for *generic CRUD
  lifecycle only*: a business transition with a unique payload should derive straight from `BaseDomainEvent`.
- **Walkthrough**: three positional members:
  `State`, `EventId`, and `Name`; the first two are forwarded to the base constructor, `Name` is
  the record's own added property and exists so a log line or cache-invalidation handler has a human-readable
  label without a reload.
- **Why it's built this way**: one lifecycle event per aggregate keeps the event surface small and lets a
  subscriber branch on `State` rather than subscribing to three separate types. Because a handled event is
  serialized through the outbox, keeping the base shared also keeps these records' contract shape stable
  ([ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html) governs the
  versioning rules for anything that crosses a boundary).
- **Where it's used**: raised from [`Event`](#event)'s `Create` (`Added`),
  `Update`, `Publish` and `Unpublish` (all `Updated`), and `Delete` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.cs`. Note
  that publish and unpublish reuse the `Updated` transition rather than introducing dedicated event types,
  which is the CRUD-lifecycle base doing its job: a subscriber that cares specifically about publication has
  to compare the [`Event`](#event)'s own state, not the event type. `RecordSessionizeRefresh` changes the
  event too, but raises nothing.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### PartnerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Partners.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/DomainEvents/PartnerChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`Partner`](#partner) (a community organization or
  special partner that supports one event without buying a sponsorship package): raised when it is created, updated, or soft-deleted. Carries the partner id
  and display name.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype) (the
  base record), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias
  `PartnerIdentifierType`.
- **Concept**: the aggregate-root lifecycle event ([`EventChanged`](#eventchanged)).
  `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §15, Best Practices & Code Quality]` (a recurring shape
  factored once, not copied). Structurally the same shape as [`SponsorChanged`](#sponsorchanged): three
  members, no descriptor beyond the display name. Like [`ActivityChanged`](#activitychanged),
  [`Partner`](#partner) owns an `EventId` property
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/Partner.cs`), yet
  `PartnerChanged` does not publish it, so a subscriber that needs the owning event has to reload the
  entity. The XML doc on `Partner.Update` is explicit that the owning event is deliberately not updatable: moving a
  partner between events is modeled as a create plus a delete, not a field edit.
- **Walkthrough**: three positional members: `State`, `PartnerId`, and `Name`,
  with `(State, PartnerId)` forwarded to `EntityChangedEvent<PartnerIdentifierType>`.
- **Where it's used**: raised from [`Partner`](#partner)'s `Create` factory (`Added`), its `Update` method (`Updated`), and its `Delete`
  override (`Deleted`), which calls the base soft-delete first and raises the event only when that base call returned
  success.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched (see [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).

---

### QuestionChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Questions.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/DomainEvents/QuestionChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`Question`](#question), the reusable custom-form
  question definition: raised when one is created, updated, or deleted.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias `QuestionIdentifierType`.
- **Concept**: the aggregate-root lifecycle event introduced by [`EventChanged`](#eventchanged).
  `[Rubric §6, CQRS & Event-Driven]`. Structurally identical, with `QuestionText` as its descriptor.
- **Walkthrough**: `sealed record class QuestionChanged(DomainEntityState State, QuestionIdentifierType QuestionId, string QuestionText)`
  forwarding `(State, QuestionId)` to `EntityChangedEvent<QuestionIdentifierType>`.
- **Where it's used**: raised from [`Question`](#question)'s `Create` (`Added`),
  `Update` (`Updated`), and `Delete` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/Question.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### SessionChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sessions.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/DomainEvents/SessionChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`Session`](#session): raised on create, update,
  Sessionize re-import, room unassignment, or delete.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases `SessionIdentifierType`,
  `EventIdentifierType`.
- **Concept**: the aggregate-root lifecycle event ([`EventChanged`](#eventchanged)).
  `[Rubric §6, CQRS & Event-Driven]`. It carries a
  *second* identifier, the parent `EventId`, in addition to `Title`, so a subscriber knows which
  event's schedule moved (useful for invalidating that event's session list rather than the whole cache).
  [`SessionAssetChanged`](#sessionassetchanged) is the only other root event in this bounded context with a
  parent id. Compare [`ActivityChanged`](#activitychanged), [`PartnerChanged`](#partnerchanged) and
  [`SponsorChanged`](#sponsorchanged), whose entities also have an `EventId` but whose events do not
  publish it: the set is inconsistent, and `SessionChanged` is the shape worth copying.
- **Walkthrough**: `sealed record class SessionChanged(DomainEntityState State, SessionIdentifierType SessionId, string Title, EventIdentifierType EventId)`
  chaining `(State, SessionId)` to the base.
- **Where it's used**: raised by [`Session`](#session)'s `Create` (`Added`),
  `Update` (`Updated`), `ApplySessionizeImport` (`Updated`), `UnassignRoom` (`Updated`, only when the session
  had a room), and `Delete` (`Deleted`), in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

---

### SpeakerChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/DomainEvents/SpeakerChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`Speaker`](#speaker): raised on create, update, or
  delete, and also on every change to the speaker-to-user link and on erasure anonymization.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias `SpeakerIdentifierType`.
- **Concept**: the aggregate-root lifecycle event introduced by [`EventChanged`](#eventchanged).
  `[Rubric §6, CQRS & Event-Driven]`. Structurally identical, with `FullName` as its descriptor. The
  cross-context link bookkeeping (BR-70, BR-209) does not ride on this event: the aggregate raises the
  dedicated [`SpeakerLinkedToUser`](#speakerlinkedtouser) and
  [`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser) integration events beside it, in the same save
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs`).
  `[Rubric §7, Microservices Readiness]`.
- **Walkthrough**: `sealed record class SpeakerChanged(DomainEntityState State, SpeakerIdentifierType SpeakerId, string FullName)`
  chaining `(State, SpeakerId)` to `EntityChangedEvent<SpeakerIdentifierType>`.
  The `Delete` override captures `LinkedUserId` into a local *before* calling
  `base.Delete()`, then nulls the field, raises `SpeakerChanged` with `Deleted`, and, when a user was linked,
  raises `SpeakerUnlinkedFromUser` carrying the captured id; per the XML doc the outbox
  captures that event atomically with the delete. `LinkUser` and `UnlinkUser` raise
  `SpeakerChanged` with `Updated` followed by the matching link event, so a
  subscriber that cares about the link reads the link events, not this one.
- **Why it's built this way**: the link snapshot lives on the integration event that needs it, so the
  lifecycle event stays a plain three-field record, and the unlink reaches Identity through the outbox in the
  same transaction as the delete instead of through a post-save domain-event handler.
- **Where it's used**: raised by [`Speaker`](#speaker)'s `Create` (`Added`), `Delete` (`Deleted`), and
  `Update`, `LinkUser`, `UnlinkUser` and `Anonymize` (all `Updated`; `Anonymize` raises only when it really
  replaces the email). Its `FullName`
  is classified as public conference data by the PII convention test
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Privacy/PiiConventionTests.cs`).
- **Caveats / not-in-source**: no handler subscribes today, so this event is neither persisted to the outbox
  nor dispatched. The two link events are integration events, so they get their outbox rows with no local
  handler needed.

---

### SessionAssetChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.SessionAssets.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/DomainEvents/SessionAssetChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`SessionAsset`](#sessionasset): raised when the
  asset (a link or an uploaded file attached to a [`Session`](#session)) is created, updated, or deleted.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); aliases
  `SessionAssetIdentifierType`, `SessionIdentifierType`.
- **Concept**: the aggregate-root lifecycle event ([`EventChanged`](#eventchanged)).
  `[Rubric §6, CQRS & Event-Driven]`. Like [`SessionChanged`](#sessionchanged), it carries a second
  identifier beyond its own id: `SessionId`, the parent session the asset belongs to, so a subscriber can
  tell which session's asset list moved without a reload.
- **Walkthrough**: four positional members: `State`, `SessionAssetId`,
  `SessionId` (the parent), and `Title` (the display label), with `(State, SessionAssetId)` forwarded to
  `EntityChangedEvent<SessionAssetIdentifierType>`.
- **Where it's used**: raised by [`SessionAsset`](#sessionasset)'s private `CreateCore` helper (`Added`), the shared
  tail of its three public factories `Create`, `CreateLink`, and `CreateFile`, by `Update` (`Updated`), and by the
  `Delete` override (`Deleted`), which
  calls the base soft-delete first and raises the event only when that call returned success, all in
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAsset.cs`.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched (see [`EventQuestionAnswerChanged`](#eventquestionanswerchanged)).

---

### SponsorChanged
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sponsors.DomainEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/DomainEvents/SponsorChanged.cs` · Level 3 · record (sealed)

- **What it is**: the aggregate-root lifecycle event for a [`Sponsor`](#sponsor): raised when a sponsor is
  created, updated, or soft-deleted. Carries the sponsor id and display name.
- **Depends on**:
  [`EntityChangedEvent<TIdentifierType>`](group-04-events-outbox.md#entitychangedeventtidentifiertype),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate); alias `SponsorIdentifierType`.
- **Concept**: the aggregate-root lifecycle event ([`EventChanged`](#eventchanged)).
  `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §15, Best Practices & Code Quality]`. The record is a few
  lines derived from the shared base, which is the payoff of the shared shape: a new aggregate gets the full
  lifecycle-event story without inventing anything.
- **Walkthrough**: three positional members: `State`, `SponsorId`, and `Name`,
  with `(State, SponsorId)` forwarded to `EntityChangedEvent<SponsorIdentifierType>`.
- **Where it's used**: raised from [`Sponsor`](#sponsor)'s `Create` factory (`Added`),
  its `Update` method (`Updated`), and its `Delete` override (`Deleted`), which calls the base soft-delete
  first and raises the event only when that base call returned success.
- **Caveats / not-in-source**: no handler subscribes today, so the event is neither persisted to the outbox
  nor dispatched.

### Category
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/Category.cs` · Level 6 · class (sealed, aggregate root)

- **What it is**: the aggregate root for a conference category, for example "Level", "Track", or "Session
  format". Each category owns a collection of [`CategoryItem`](#categoryitem)
  children representing the selectable options inside it.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (the base), [`CategoryInvariants`](#categoryinvariants),
  [`CategoryItem`](#categoryitem), [`Result`](group-01-result-error-handling.md#result),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), and the domain events
  [`CategoryChanged`](#categorychanged) and [`CategoryItemChanged`](#categoryitemchanged). Identifier
  aliases `ConferenceCategoryIdentifierType` and `CategoryItemIdentifierType`.
- **Concept introduced, the aggregate root as the consistency boundary.** `[Rubric §4, Domain-Driven
  Design]` assesses whether invariants are enforced inside a boundary and whether children are mutated
  only through their root. An **aggregate root** is the only member of its cluster that a write goes
  through: a handler loads and saves the `Category`, never a bare `CategoryItem` (items do have a
  read-only query service). Two consequences are visible directly in this file:
  1. **All child mutation routes through the parent.** `AddCategoryItem`,
     `UpdateCategoryItem`, and `RemoveCategoryItem` live on `Category`, never on
     [`CategoryItem`](#categoryitem), and each raises a [`CategoryItemChanged`](#categoryitemchanged) from
     the root so observers learn the aggregate changed.
  2. **The private list enforces encapsulation.** `_categoryItems` is a `private readonly
     List<CategoryItem>`; the public surface is the read-only projection
     `CategoryItems => _categoryItems.AsReadOnly()`. EF still materializes the backing field, which
     [`CategoryConfiguration`](group-19-conference-infrastructure.md#categoryconfiguration) states
     explicitly with `UsePropertyAccessMode(PropertyAccessMode.Field)`.

  `[Rubric §8, Data Architecture]` also applies: cascade soft-delete is orchestrated by the aggregate, not
  by a handler. `Delete()` cascade-soft-deletes every still-active child per BR-71
  before raising `CategoryChanged(Deleted)`.
- **Walkthrough**
  - **Marker** `[IdValueGenerated]`: category PKs are database-generated, and Sessionize
    imports still supply explicit ids via `IDENTITY_INSERT`.
  - **Fields**: `Title`, `Sort`, the optional `Type` (for example "session" or
    "speaker"), the private list, and the `CategoryItems` projection tagged `[Navigation(IsCollection =
    true)]` so the navigation metadata provider classifies it as a child collection
    ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)).
  - **Constructors**: the private EF constructor sets `Title = string.Empty` to
    satisfy the non-nullable field before EF assigns columns; the private field constructor is what the
    factory calls.
  - **`Create`**: validate through one `Result.Combine` of
    `CategoryInvariants.EnsureTitleIsValid`, `CategoryInvariants.EnsureTypeIsValid` and
    `CategoryInvariants.EnsureSortIsNotNegative`, so a missing title, an over-long
    `Type` and a negative sort are reported together, then resolve the key through
    `typeof(Category).TryResolveImportedId(id, out var resolvedId, out var idError)`, then construct with `Id = resolvedId`. The id policy is
    worth reading closely. `TryResolveImportedId` is the import variant of the framework's id
    reconciliation (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`):
    a supplied id wins even though this type is id-value-generated, so a Sessionize import keeps its
    external key; an omitted id falls back to the database only because the type is generated; and a
    non-generated type with no id would come back as an `Entity.Id.Required` invariant
    [`Error`](group-01-result-error-handling.md#error), returned
    as a failed `Result` rather than thrown. Finally
    `AddDomainEvent(new CategoryChanged(DomainEntityState.Added, ...))`. This is the
    canonical validate, then construct, then emit shape of the aggregates in this chapter; the one
    exception is [`SessionAiScore`](#sessionaiscore), which raises no event.
  - **`Update`**: re-validates the title, the optional type and the sort with the
    same three-way `Result.Combine`, writes the three scalars, raises
    `CategoryChanged(Updated)`.
  - **`Delete`**: one `Result.Combine` of
    `DeleteChildren<CategoryItem, CategoryItemIdentifierType>(_categoryItems)` and `base.Delete()`. `DeleteChildren` is the framework helper on
    [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
    that `Category`, [`Event`](#event) and [`Session`](#session) cascade through
    ([`Speaker`](#speaker) has children too, but deliberately does not cascade); it skips
    already-deleted children, so an item removed earlier
    does not fail the parent's delete. Deleting the category a second time does fail, because
    `base.Delete()` answers `Error.AlreadyDeleted`. Children go first and the root last, and both
    calls run before `Combine` looks at the results, so a failing child does not stop the root from
    being flagged in memory. What prevents a half-applied delete is the failed result: the event is not
    raised and the delete handler does not save.
  - **`AddCategoryItem`**: trim the name first, then the
    uniqueness check (BR-138) via `CategoryInvariants.EnsureCategoryItemNameIsUnique`, then
    delegate construction to `CategoryItem.Create`, then add to the private list, then emit.
    Callers never `new CategoryItem(...)`. The trim exists because of the database, not the UI: the
    comment (L226) records that SQL Server ignores trailing spaces in the unique
    `(CategoryId, Name)` index comparison, so an untrimmed "Cloud " would pass the in-memory check and
    then fail on the index as a generic data conflict. The child result is unwrapped with
    `TryGetValue(out var categoryItem)`, the
    [`Result`](group-01-result-error-handling.md#result) accessor
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Result.cs`) that tests success and
    binds the value in one step, so there is no separate `.Value!` dereference.
  - **`UpdateCategoryItem`**: trims the name the same way, resolves the
    child through the private `GetCategoryItemOrNotFound` helper (which wraps the base
    `GetChildOrNotFound<T, TId>` so a missing child becomes an
    [`Error`](group-01-result-error-handling.md#error) rather than a null) and unwraps it with
    `TryGetValue`, re-checks uniqueness while excluding the item being renamed, then
    delegates to the child's own `Update`.
  - **`RemoveCategoryItem`**: a single call to the base
    `RemoveChildOrNotFound<CategoryItem, CategoryItemIdentifierType>`, which resolves and
    soft-deletes in one step, then emits `CategoryItemChanged(Deleted)`.
  - **No hydration hook.** The type declares no internal setter for its children: the private
    `GetCategoryItemOrNotFound` wrapper is the last member, so every write to
    `_categoryItems` goes through a method that validates and raises an event. The child collection is
    known to the navigation layer only through its `[Navigation(IsCollection = true)]` marker, which the metadata provider maps to a child collection
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`).
- **Why it's built this way**: a single class owning uniqueness, cascade delete, and event emission keeps
  the consistency rules in one place instead of scattered across handlers, and pushing the mechanical
  parts (`DeleteChildren`, `RemoveChildOrNotFound`, `GetChildOrNotFound`, `TryResolveImportedId`) down
  into the framework leaves the aggregate holding only its own vocabulary.
  [ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html) covers the two load
  paths: when category and items share a database EF `Include()` loads them together, and if they were
  split a registered populator would query them separately. In ADC they share the Conference database, so
  only the first path runs and the populator is the framework's no-op
  [`NullNavigationPopulator<TEntity>`](group-11-navigation-populators.md#nullnavigationpopulatortentity).
  Either way the aggregate carries no load-path code of its own.
- **Where it's used**: loaded for writes through
  [`IRepository<TEntity, TIdentifierType>`](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype),
  mutated by the Conference category command handlers such as
  [`AddCategoryItemHandler`](group-18-conference-application.md#addcategoryitemhandler), by
  [`ConferenceCategoryUpdateApplier`](group-18-conference-application.md#conferencecategoryupdateapplier)
  and by the Sessionize import's
  [`CategorySyncStrategy`](group-18-conference-application.md#categorysyncstrategy), persisted through
  [`CategoryConfiguration`](group-19-conference-infrastructure.md#categoryconfiguration),
  and projected to [`ConferenceCategoryDTO`](#conferencecategorydto) for the category UI.

### CategoryItem
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryItem.cs` · Level 6 · class (sealed, child entity)

- **What it is**: the child entity of [`Category`](#category): one selectable option inside a category,
  for example "Beginner" within "Level" or "C#" within "Language". It carries
  `Name`, `Sort`, the back-navigation `Category?`, and the FK `CategoryId`.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype), [`Category`](#category), [`CategoryInvariants`](#categoryinvariants),
  [`Result`](group-01-result-error-handling.md#result),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute).
- **Concept introduced, the child entity as distinct from the aggregate root.** `[Rubric §4,
  Domain-Driven Design]` covers the entity hierarchy *within* an aggregate. A **child entity** has its own
  identity (it extends
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype),
  so it gets soft-delete and audit fields) but it is owned by a root, is written only through that
  root, and, decisively, **raises no domain events**: its `Create` mirrors
  the root's validate-then-construct shape but ends without an `AddDomainEvent` call, because event
  emission is the root's job.
- **Walkthrough**
  - `[IdValueGenerated]`: item PKs are database-generated, with the same Sessionize
    `IDENTITY_INSERT` exception as the parent.
  - `[Navigation] public Category? Category { get; private set; }`: the
    back-navigation. The setter is private and the type declares no method that writes it (the class
    ends with `Update`), so nothing outside the class can repoint a child at a
    different category. The `[Navigation]` marker is what the metadata provider reads to treat it as a
    foreign-key navigation
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`).
    `[Rubric §1, SOLID]`: no public or internal writer is a narrower surface than any setter.
  - `CategoryId`: the FK, get-only, never externally assigned; EF populates it by
    relationship fixup off the parent's `CategoryItems` navigation.
  - `Create`: validates the name through
    [`CategoryInvariants`](#categoryinvariants), resolves the key through
    `typeof(CategoryItem).TryResolveImportedId(...)`, the same import policy as the root (a
    supplied Sessionize id wins, an omitted one falls to the database, and a failure comes back as a
    `Result` rather than an exception), and constructs with `Id = resolvedId`.
  - `Update`: re-validates the name, then writes `Name` and `Sort`. Again no
    event; the root's `UpdateCategoryItem` raises [`CategoryItemChanged`](#categoryitemchanged) around it.
- **Why it's built this way**: the child holds only its own field constraints, so the parent method is
  the only path that also runs the BR-138 uniqueness check and raises the event. `Create` and `Update`
  are public, so this is a convention the callers follow rather than something the compiler enforces.
- **Where it's used**: loaded through [`Category`](#category) with an EF `Include`, and read on its own
  through the closed `IEntityQueryService` the module registers for it;
  referenced by [`SpeakerCategoryItem`](#speakercategoryitem) and
  [`SessionCategoryItem`](#sessioncategoryitem) as the target of those many-to-many bridges; projected to
  [`CategoryItemDTO`](#categoryitemdto).

### SpeakerLinkedToUser
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers.IntegrationEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/IntegrationEvents/SpeakerLinkedToUser.cs` · Level 3 · record (sealed)

- **What it is**: the cross-module **integration event** Conference raises when it binds a
  [`Speaker`](#speaker) to an Identity `User`, either through the manual `LinkUserToSpeaker` command or
  through automatic email-match linking triggered by `UserRegistered`. Identity subscribes and sets
  `User.LinkedSpeakerId`, so the next token refresh carries the `speaker_id` claim (BR-209, per the XML
  doc).
- **Depends on**: [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) (the base it
  derives from); [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) from
  `MMCA.Common.Domain.Attributes`; the identifier aliases
  `UserIdentifierType` and `SpeakerIdentifierType`.
- **Concept introduced, the integration event (as distinct from the domain event).** `[Rubric §7,
  Microservices Readiness]` assesses whether cross-module coupling runs through a published contract a
  peer can consume without a code reference back into the producer, and `[Rubric §9, API & Contract
  Design]` treats the asynchronous message as a public contract in its own right. Three things separate
  this record from the domain events in this chapter. First, it derives from
  [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) rather than
  [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent): a domain event stays inside the
  producing module, an integration event is meant to cross a module boundary, which in ADC is also a
  service boundary, over the broker via the outbox. Second, it lives in the `.Shared` project, not `.Domain`, precisely so
  the subscribing Identity module can reference the contract without pulling in Conference's domain
  model. Third, it carries `[EventName("Conference.SpeakerLinkedToUser.v1")]`: the wire name is pinned as data, so the CLR type can be renamed or
  moved without changing what a subscriber matches on, and the `.v1` suffix leaves room for a second
  shape alongside the first.
- **Walkthrough**: the whole type is a positional record, `sealed record class SpeakerLinkedToUser(
  UserIdentifierType UserId, SpeakerIdentifierType SpeakerId) : BaseIntegrationEvent`, preceded by the `EventName` attribute. It declares two
  ids and nothing else. The receiver sets `LinkedSpeakerId` from them and uses the inherited
  `DateOccurred` to drop a late or repeated event, because linked and unlinked events have no delivery
  order between them. The XML doc records the
  consequence: the User-Speaker link is eventually consistent across the service boundary.
- **Why it's built this way**: modeling the link as a published fact rather than a synchronous call is the
  outbox and eventual-consistency story of
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html); it lets Identity and
  Conference run as separate services with no shared database and no cross-database FK
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)).
- **Where it's used**: raised in one place, by the aggregate, and reached on two paths. `Speaker.LinkUser`
  adds it with `AddDomainEvent(new SpeakerLinkedToUser(userId, Id))`, so the message
  is serialized into the outbox inside the same save as the link, whichever path called it. The manual path
  is [`LinkUserToSpeakerHandler`](group-18-conference-application.md#linkusertospeakerhandler), which calls
  `entity.LinkUser(...)` after its BR-208 cross-check. The auto-link path
  is [`UserRegisteredHandler`](group-18-conference-application.md#userregisteredhandler), which calls
  `speaker.LinkUser(...)` on a verified email match and saves; a redelivery that finds the speaker
  already linked to the same user returns without raising anything, and the only thing that handler
  publishes through `IEventBus` is the best-effort speaker cache eviction after the save. It is
  consumed on the Identity side by
  [`SpeakerLinkedToUserHandler`](group-24-identity-module.md#speakerlinkedtouserhandler).

### SpeakerUnlinkedFromUser
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Speakers.IntegrationEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Speakers/IntegrationEvents/SpeakerUnlinkedFromUser.cs` · Level 3 · record (sealed)

- **What it is**: the inverse of [`SpeakerLinkedToUser`](#speakerlinkedtouser). Conference raises it
  when a speaker is unlinked from a user: via the `UnlinkUserFromSpeaker` command, as cascade cleanup
  when a speaker is soft-deleted, or when `UserDeletedSpeakerErasureHandler` erases the speaker linked
  to a deleted account; Identity subscribes and clears `User.LinkedSpeakerId`.
- **Depends on**: [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent);
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute); the aliases
  `UserIdentifierType`, `SpeakerIdentifierType`.
- **Concept**: the integration event taught at [`SpeakerLinkedToUser`](#speakerlinkedtouser). `[Rubric §7,
  Microservices Readiness]`. Same contract shape, same `.Shared` placement, same pinned wire name
  (`[EventName("Conference.SpeakerUnlinkedFromUser.v1")]`). The one
  nuance is what each id is for: `UserId` picks the account whose `LinkedSpeakerId` is cleared, and
  `SpeakerId` guards that write. The parameter doc says it is there for audit and log correlation, but
  the Identity handler also compares it with the user's current `LinkedSpeakerId` and leaves the link in
  place when the two differ, so a late event cannot clear a newer link.
- **Walkthrough**: `sealed record class SpeakerUnlinkedFromUser(UserIdentifierType UserId,
  SpeakerIdentifierType SpeakerId) : BaseIntegrationEvent`. Its XML doc
  names the three raise paths.
- **Why it's built this way**: it closes the loop on the eventually-consistent link, and it is the
  cross-module half of deleting a linked speaker. That is exactly why
  [`Speaker.Delete`](#speaker) snapshots the previous link id into a local **before** the soft-delete
  runs, clears `LinkedUserId`, and then raises this event itself with the snapshotted id: read after
  the clear, the link would have nothing left to carry to Identity.
- **Where it's used**: raised on the aggregate in two methods. `Speaker.UnlinkUser` is called before the
  save by
  [`UnlinkUserFromSpeakerHandler`](group-18-conference-application.md#unlinkuserfromspeakerhandler) and by
  [`UserDeletedSpeakerErasureHandler`](group-18-conference-application.md#userdeletedspeakererasurehandler);
  `Speaker.Delete` raises it for the speaker-delete cleanup (BR-70), only when a user was linked. Either
  way the outbox row is written in the same transaction as the change. Consumed on the Identity side by
  [`SpeakerUnlinkedFromUserHandler`](group-24-identity-module.md#speakerunlinkedfromuserhandler).

### SessionFeedbackSubmitted
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Sessions.IntegrationEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Sessions/IntegrationEvents/SessionFeedbackSubmitted.cs` · Level 3 · record (sealed)

- **What it is**: the session-level counterpart of [`EventFeedbackSubmitted`](#eventfeedbacksubmitted): the
  integration event Conference raises when an attendee submits feedback on a session, which Engagement turns
  into a points award.
- **Depends on**: [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) and
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute)
  (`[EventName("Conference.SessionFeedbackSubmitted.v1")]`); aliases `UserIdentifierType`,
  `SessionIdentifierType`, `EventIdentifierType`; BCL `DateTime`.
- **Concept**: the integration event introduced by [`EventFeedbackSubmitted`](#eventfeedbacksubmitted).
  `[Rubric §7, Microservices Readiness]` and `[Rubric §9, API & Contract Design]`. Same delivery contract
  (BR-107 upsert, create path only, idempotent consumer); the only payload
  difference is that it carries **both** the `SessionId` and the owning `EventId`, so a
  consumer that needs the session's parent does not have to call back into Conference for it. The one
  consumer today does not read `EventId`: it scopes the award to the session alone. The extra
  id keeps the contract self-contained: a cross-service consumer should not need a synchronous
  lookup to interpret the message.
- **Walkthrough**: four positional members:
  `UserId`, `SessionId`, `EventId`, and `SubmittedOnUtc`.
- **Where it's used**: raised in one place, [`Session.SubmitFeedbackAnswer`](#session)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.Feedback.cs`), which adds
  the answer and, only when that succeeded, raises the event. Its one caller is
  [`BatchAddSessionQuestionAnswersHandler`](group-18-conference-application.md#batchaddsessionquestionanswershandler),
  which calls it once per new answer inside its per-answer loop, before the save, and passes a timestamp
  taken from an injected `TimeProvider`; an answer that already exists goes through
  `UpdateSessionQuestionAnswer`, which does not raise it.
  The batch path is the clearest illustration of why the consumer must be idempotent: one submitted form can
  emit the event many times inside a single transaction. It is consumed by
  [`SessionFeedbackSubmittedPointsHandler`](group-22-engagement-module.md#sessionfeedbacksubmittedpointshandler),
  which resolves it onto a session subject key and awards through
  [`IPointsAwarder`](group-22-engagement-module.md#ipointsawarder)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/IntegrationEventHandlers/SessionFeedbackSubmittedPointsHandler.cs`),
  and is registered as a broker consumer in the Engagement service host
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs`).

---

### EventFeedbackSubmitted
> MMCA.ADC.Conference.Shared · `MMCA.ADC.Conference.Shared.Events.IntegrationEvents` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Events/IntegrationEvents/EventFeedbackSubmitted.cs` · Level 3 · record (sealed)

- **What it is**: the cross-module **integration event** Conference raises when an attendee submits feedback on
  a conference event. The Engagement module subscribes and awards the attendee points for the feedback.
- **Depends on**: [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent) (the base record)
  and [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) (applied);
  aliases `UserIdentifierType`, `EventIdentifierType`; BCL `DateTime`.
- **Concept introduced, the integration event (as distinct from the domain event).**
  `[Rubric §7, Microservices Readiness]` (assesses whether cross-module coupling runs through a published
  contract a peer can consume without a code reference back into the producer's domain) and
  `[Rubric §9, API & Contract Design]` (the async message *is* a public contract, versioned like one). Three
  things separate it from the domain events in this chapter.
  1. **It derives from [`BaseIntegrationEvent`](group-04-events-outbox.md#baseintegrationevent)**, which adds
     a virtual `SchemaVersion` defaulting to `1`
     (`MMCA.Common/Source/Core/MMCA.Common.Domain/DomainEvents/BaseIntegrationEvent.cs`) and implements
     `IIntegrationEvent`, the marker the save-changes interceptor
     ([`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor))
     branches on. With the outbox on, which is the default for a broker transport, an integration event gets
     an outbox row but is deliberately *not* dispatched in process: the row stays unprocessed and the
     [`OutboxProcessor`](group-04-events-outbox.md#outboxprocessor) publishes it through
     [`IMessageBus`](group-04-events-outbox.md#imessagebus), wrapped in a circuit breaker. An extracted
     service's `AddBrokerMessaging(...)` makes that bus a
     [`BrokerMessageBus`](group-04-events-outbox.md#brokermessagebus), which publishes to the broker the
     `MessageBus:Provider` setting selects through the framework's own transports. With the in-process
     provider the outbox is off unless `MessageBus:EnableOutbox` turns it on: no row is written and the
     interceptor dispatches the event to in-process handlers after the save. If a host does turn it on, the
     processor publishes through the default
     [`InProcessMessageBus`](group-04-events-outbox.md#inprocessmessagebus), which hands the event to the same
     in-process dispatcher.
  2. **It carries an explicit wire name.** `[EventName("Conference.EventFeedbackSubmitted.v1")]` pins the serialized message-type name, so renaming the C# record does
     not silently break an already-deployed consumer.
  3. **It lives in the `.Shared` project, not `.Domain`**, precisely so a subscribing module can reference the
     contract without pulling in Conference's domain model.

  [ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html) is the rule for
  evolving it: additive changes keep the version, a breaking change means a new type plus a consumer-side
  upcaster registered per [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html).
- **Walkthrough**: three positional members:
  `UserId` (the attendee), `EventId` (the subject), and `SubmittedOnUtc` (when the answer was
  recorded, in UTC). The calling handler supplies that instant from an injected `TimeProvider`, never an
  ambient clock.
- **Why it's built this way**: the delivery semantics are the interesting part, and the XML doc states them. Event feedback is an upsert writing one row per form question (BR-107),
  so one submitted form raises this event once per *newly created* answer, and only on the create path: the
  update branch of the handler calls `Event.UpdateEventQuestionAnswer`, which does not raise it. Because
  at-least-once outbox delivery and a multi-question form
  both mean the consumer can see the message more than once, the consumer is idempotent on its own side: it
  collapses everything onto one subject key and lets the awarder's uniqueness rule reject the duplicates
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/IntegrationEventHandlers/EventFeedbackSubmittedPointsHandler.cs`).
  That is the standard posture for [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)
  and [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html): the producer
  guarantees the fact was recorded atomically with the data, the consumer guarantees the effect happens once.
- **Where it's used**: raised in one place, [`Event.SubmitFeedbackAnswer`](#event)
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Event.Feedback.cs`), whose one caller is
  [`BatchAddEventQuestionAnswersHandler`](group-18-conference-application.md#batchaddeventquestionanswershandler),
  before the save, so the outbox captures it in the same `SaveChangesAsync`; consumed by
  [`EventFeedbackSubmittedPointsHandler`](group-22-engagement-module.md#eventfeedbacksubmittedpointshandler),
  which maps it onto an event subject key via
  [`PointsSubjectKeys`](group-22-engagement-module.md#pointssubjectkeys) and calls
  [`IPointsAwarder`](group-22-engagement-module.md#ipointsawarder); registered as a broker consumer in the
  Engagement service host (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs`).

---

### ActivityInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/ActivityInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rules for the [`Activity`](#activity) aggregate: a required name, an
  optional description and two optional venue text fields that are length-checked only, an optional
  venue URL that must also be an absolute http(s) URL, and a start-before-end time range check. The
  length constants declared here are read by domain validation, by the EF configuration, and by the
  application-layer rule types, so a column width and a domain rule cannot silently diverge.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants), [`Result`](group-01-result-error-handling.md#result), and [`ActivityDTO`](#activitydto), which is where the numbers actually live; BCL
  `DateTime`.
- **Concept**: the static-invariants-class pattern introduced for the framework at
  [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) and shown for a Conference
  aggregate at [`SessionInvariants`](#sessioninvariants). `[Rubric §4, Domain-Driven Design]`: the rules
  live in the domain rather than in a handler or a validator. Two things are worth reading closely here.
  1. **The length constant is a forwarder, not a literal.** Every `MaxLength` here is
     `public const int X = ActivityDTO.X`. The number is declared once on
     the Shared DTO, which the Blazor pages bind their input caps to, so the same cap is enforced at the
     input, at the domain rule, and at the column. `[Rubric §8, Data Architecture]` and `[Rubric §24,
     Forms/Validation/UX Safety]`: the UI stops the user before the domain has to, and neither can drift
     from the schema, because there is only one number.
  2. **The optional field is a first-class domain concept.** Four of the six rule methods take a
     `string?` and delegate to `CommonInvariants.EnsureOptionalStringMaxLength`, which passes a null or
     empty value. The doc on `EnsureVenueNameIsValid` states the reason plainly: an empty venue
     name means the activity happens at the main conference venue, so absence is a meaningful value, not
     missing data.
- **Walkthrough**
  - **Length constants**, all `public const int` forwarding to
    [`ActivityDTO`](#activitydto): `NameMaxLength` (200), `DescriptionMaxLength` (2000),
    `VenueNameMaxLength` (200), `VenueAddressMaxLength` (500, chosen to match the event venue address per
    the doc), and `VenueUrlMaxLength` (2000).
  - **`EnsureNameIsValid`**: the standard `Result.Combine` of
    `CommonInvariants.EnsureStringIsNotEmpty` plus `CommonInvariants.EnsureStringMaxLength`, tagged with
    the stable codes `Activity.Name.Empty` and `Activity.Name.TooLong`.
  - **`EnsureVenueNameIsValid`**, **`EnsureVenueAddressIsValid`**, and
    **`EnsureDescriptionIsValid`**: each is a single expression delegating to
    `CommonInvariants.EnsureOptionalStringMaxLength` with its own error code
    (`Activity.VenueName.TooLong`, `Activity.VenueAddress.TooLong`, `Activity.Description.TooLong`). The
    address doc says the value is a free-text postal address handed to a maps search, so only
    the storage constraint applies. The description check's doc states why it exists at all: a
    write path that skips the request validator is refused here rather than failing at save.
  - **`EnsureVenueUrlIsValid`**: the one optional field that is more than a length. It is a
    `Result.Combine` of `CommonInvariants.EnsureOptionalStringMaxLength` (`Activity.VenueUrl.TooLong`) and
    `CommonInvariants.EnsureUrlIsWellFormed` (`Activity.VenueUrl.Invalid`), which passes a null or empty
    value and otherwise requires an absolute http or https URL
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`), so both
    violations surface together. `[Rubric §11, Security]`: this is the same
    domain rule the Partner, Sponsor, Speaker and session-asset link fields and Event's venue map,
    sponsorship packet and ticketing URLs apply, so a write path that skips the request validator cannot
    store a link an anonymous reader would follow (a `javascript:` URL, for example). The exceptions are
    Session's live and recording URLs, which carry the check outside the aggregate: in their request
    validators and in the Sessionize import, which drops a malformed link with a warning.
    The request-side twin is
    [`ActivityVenueUrlRules<T>`](group-18-conference-application.md#activityvenueurlrulest), which includes
    the framework's `AbsoluteUrlRules<T>`.
  - **`EnsureTimeRangeIsValid`**: delegates to the generic
    `CommonInvariants.EnsureEndIsNotBeforeStart`, failing with `Activity.TimeRange.Invalid`. The doc explains why the comparison is a plain one: both values are event-local wall times, and the
    IANA zone lives on the owning [`Event`](#event), never repeated per row. A zero-length activity is
    allowed; only an inverted range is rejected.
- **Why it's built this way**: pushing the "absent is legal" decision into the invariant, rather than
  into every caller, means a handler cannot accidentally require a venue name and the EF column cannot
  accidentally be narrower than the rule. Delegating the mechanics (optional max length, URL
  well-formedness, end-not-before-start) to [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) leaves this class
  holding only what is genuinely Conference vocabulary: which field, which error code, which message.
  Comparing naive wall times instead of instants keeps the domain free of time-zone conversion, which
  belongs where the zone is known.
- **Where it's used**: [`Activity.Create`](#activity) and [`Activity.Update`](#activity); the length
  constants feed
  [`ActivityConfiguration`](group-19-conference-infrastructure.md#activityconfiguration)
  and the application-layer rule types
  [`ActivityNameRules<T>`](group-18-conference-application.md#activitynamerulest) and its siblings
  (`ActivityValidationRules.cs`).

### CategoryInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Categories` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Categories/CategoryInvariants.cs` · Level 6 · class (static)

- **What it is**: the invariant rules for [`Category`](#category) and its
  [`CategoryItem`](#categoryitem) children: title validation, the optional type's length cap, the
  non-negative sort order, item-name validation, and case-insensitive uniqueness checking (BR-138).
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (the reusable
  lower layer it delegates to),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error), [`CategoryItem`](#categoryitem) (it takes the
  child collection as a parameter), and [`ConferenceCategoryDTO`](#conferencecategorydto) plus
  [`CategoryItemDTO`](#categoryitemdto), where the numbers live; BCL `CultureInfo`.
- **Concept**: the module invariants class (see [`SessionInvariants`](#sessioninvariants) and
  [`EventInvariants`](#eventinvariants)). The distinctive method here, which the simpler invariant classes
  lack, is the **collection-aware uniqueness guard**. `[Rubric §4, Domain-Driven Design]`: the
  ubiquitous-language rule "an item name is unique within its category" is expressed directly in the
  domain, not left to the unique `(CategoryId, Name)` index alone.
- **Walkthrough**
  - **Length constants**: `TitleMaxLength` (255),
    `TypeMaxLength` (100), and `CategoryItemNameMaxLength` (500), all forwarding to the Shared DTO
    constants on [`ConferenceCategoryDTO`](#conferencecategorydto) and
    [`CategoryItemDTO`](#categoryitemdto). Note these are
    `public static readonly int` here rather than the `public const int` used by the other invariant
    classes in this chapter.
  - `EnsureTitleIsValid` and `EnsureCategoryItemNameIsValid`: each a `Result.Combine`
    of `CommonInvariants.EnsureStringIsNotEmpty` plus `CommonInvariants.EnsureStringMaxLength`, with the
    message built through `string.Create(CultureInfo.InvariantCulture, ...)`. The sibling classes use a
    plain interpolated string for the same kind of message. The text is the same either way, because .NET
    writes a positive integer with the same ASCII digits in every culture.
  - `EnsureTypeIsValid` (documented as the M139 column cap): a single call to
    `CommonInvariants.EnsureOptionalStringMaxLength` with code `Category.Type.TooLong`. Because `Type` is
    optional, the helper treats a null or empty value as success and only fails when the value exceeds
    `TypeMaxLength` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`).
  - `EnsureSortIsNotNegative`: a single delegation to `CommonInvariants.EnsureIntIsNotNegative`
    with code `Category.Sort.Negative`. Its doc draws the distinction: category items, rooms,
    sponsors, partners and activities carry the non-negative display-order rule only in their request
    validators, while here it is a domain invariant, so the Sessionize import, which builds categories
    without passing through a request validator, is held to it too. The request side carries the same
    rule under the same error code (`ConferenceCategorySortRules<T>`).
  - `EnsureCategoryItemNameIsUnique`: takes the existing item collection plus an optional
    `excludeItemId` (so renaming an item to its own name during an update does not self-conflict). It
    skips `IsDeleted` items and compares with `StringComparison.OrdinalIgnoreCase`, returning
    `Error.Conflict("CategoryItem.Name.Duplicate")` on a duplicate. The inline comment records why the exclusion is modeled as a nullable rather than defaulted: defaulting to
    `default(id)` would silently exclude every unsaved sibling, since a database-generated `CategoryItem`
    id is 0 until the save.
- **Why it's built this way**: co-locating the rules per aggregate keeps the entity itself readable, and
  the `Result`-returning style composes with `Result.Combine`. The uniqueness method takes the collection
  as a parameter so it stays a **pure** function with no repository and no EF dependency, which is what
  lets the aggregate call it in memory.
- **Where it's used**: called from [`Category`](#category)'s `Create`, `Update`, `AddCategoryItem`, and
  `UpdateCategoryItem` (`Create` and `Update` combine `EnsureTitleIsValid`, `EnsureTypeIsValid` and `EnsureSortIsNotNegative`), and from
  [`CategoryItem`](#categoryitem)'s `Create` and `Update`; the length constants are read by the
  Categories EF configurations
  ([`CategoryConfiguration`](group-19-conference-infrastructure.md#categoryconfiguration)
  and [`CategoryItemConfiguration`](group-19-conference-infrastructure.md#categoryitemconfiguration)),
  and `TitleMaxLength` plus `CategoryItemNameMaxLength` by the FluentValidation rules in
  `ConferenceCategoryValidationRules.cs`.
- **Caveats / not-in-source**: the domain caps `Category.Type` through `EnsureTypeIsValid`, matching
  the EF column in `CategoryConfiguration`, but `ConferenceCategoryValidationRules.cs` has no
  `Type` rule, so an over-long `Type` passes request validation
  and is rejected by the aggregate as a domain `Result` failure.

### PartnerInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/PartnerInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rule set for the [`Partner`](#partner) aggregate. Four field-length
  constants for a partner record and five `EnsureXxx` guards the aggregate calls before it mutates
  anything.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (Level 5),
  [`Result`](group-01-result-error-handling.md#result) (Level 2), and [`PartnerDTO`](#partnerdto)
  (Level 1) for the numbers.
- **Concept**: the same three-layer constant chain [`SpeakerInvariants`](#speakerinvariants)
  introduces, with the identical doc comment stating it. All four
  constants forward to [`PartnerDTO`](#partnerdto) rather than holding a literal, so the storage
  schema and the domain rule cannot drift apart. Coverage is complete here: each of the four constants
  has a matching guard, so a write path that skips the request validator (a seeder, an import) is
  refused at the aggregate instead of at `SaveChangesAsync`.
- **Walkthrough**
  - **Constants**: `NameMaxLength` 200, `LogoUrlMaxLength` 2000, `DescriptionMaxLength` 2000, `WebsiteUrlMaxLength` 2000. The literals live
    on [`PartnerDTO`](#partnerdto)
    (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Partners/PartnerDTO.cs`).
  - `EnsureNameIsValid(string name, string source)`: the only *required* field check. A
    `Result.Combine` of `CommonInvariants.EnsureStringIsNotEmpty` (`Partner.Name.Empty`) and
    `CommonInvariants.EnsureStringMaxLength` (`Partner.Name.TooLong`).
  - `EnsureLogoUrlIsValid(string? logoUrl, string source)`: a `Result.Combine` of
    `CommonInvariants.EnsureOptionalStringMaxLength` (`Partner.LogoUrl.TooLong`) and
    `CommonInvariants.EnsureUrlIsWellFormed` (`Partner.LogoUrl.Invalid`, the value must be an absolute
    http or https URL). Both pass an absent value, so only a supplied one is checked. The doc gives the
    reason for the second check: the public pages render the value as an image source.
  - `EnsureWebsiteUrlIsValid(string? websiteUrl, string source)`: the same pair against
    `WebsiteUrlMaxLength` (`Partner.WebsiteUrl.TooLong`, `Partner.WebsiteUrl.Invalid`). The doc gives the
    reason: the landing page links the partner
    logo to this URL, so both rules are enforced at the aggregate as well as in the request validators.
  - `EnsureDescriptionIsValid(string? description, string source)`: the **optional-field shape**, a
    single `EnsureOptionalStringMaxLength` call
    against `DescriptionMaxLength` (`Partner.Description.TooLong`). Its doc states the intent:
    a write path that skips the request validator is refused here rather than failing at save.
  - `EnsurePartnerTypeIsDefined(PartnerType partnerType, string source)`: a single call to
    `CommonInvariants.EnsureEnumIsDefined` (`Partner.PartnerType.Invalid`, "Partner type must be Community
    or Special."). It is the twin of [`SponsorInvariants`](#sponsorinvariants)`.EnsureTierIsDefined`: an
    out-of-range number cannot be persisted and then render in no group at all.
- **Why it's built this way**: same rationale as [`SpeakerInvariants`](#speakerinvariants) and
  [`SponsorInvariants`](#sponsorinvariants): a `const int` reachable from the Domain layer lets the
  outer layers depend inward on it rather than each re-typing a number, and the optional-field helper
  keeps each single-rule guard to one expression instead of a hand-written null check.
  `[Rubric §15, Best Practices & Code Quality]`.
- **Where it's used**: [`Partner`](#partner)'s private `Validate` helper, called from both `Create`
  and `Update`; each of the four constants additionally feeds one `HasMaxLength` call in
  [`PartnerConfiguration`](group-19-conference-infrastructure.md#partnerconfiguration) and one rule in
  `PartnerValidationRules.cs`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Partners/Validation/PartnerValidationRules.cs`).
  Unit-tested directly by `PartnerInvariantsTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Domain.Tests/Partners/PartnerInvariantsTests.cs`).

### QuestionInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/QuestionInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rules for the [`Question`](#question) aggregate: text length, target entity
  ("Session", "Event", "Speaker"), input type ("Rating", "Text", "Email"), source ("Sessionize", "User"),
  and, the richest part, type-specific answer validation (BR-124). It also owns the account-erasure
  vocabulary the answer entities share: the `ErasedAnswerValue` placeholder and `IsErasableAnswerText`,
  plus named constants for the entity and source values.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error), [`QuestionDTO`](#questiondto), and
  the shared [`Email`](group-02-domain-building-blocks.md#email) value object (from
  `MMCA.Common.Shared.ValueObjects.Contact`); BCL `int.TryParse`, `NumberStyles`, `CultureInfo`,
  and `StringComparison`.
- **Concept**: the same invariants-class pattern as [`EventInvariants`](#eventinvariants), but notably
  richer. `[Rubric §4, Domain-Driven Design]`: the closed value sets and the answer rules are expressed as
  domain logic, not as API or UI validation. The permitted values are held as **data** rather than as long
  `switch` statements: `ValidQuestionEntities`, `ValidQuestionTypes`, and `ValidQuestionSources` are
  `private static readonly string[]`. Entity and type are
  checked with `StringComparer.Ordinal`, source with `StringComparer.OrdinalIgnoreCase`.
- **Walkthrough**
  - Length constants: `QuestionTextMaxLength` (1000) and the three 20-char
    discriminator limits (`QuestionEntityMaxLength`, `QuestionTypeMaxLength`, `QuestionSourceMaxLength`),
    plus `TextAnswerMaxLength` (2000), all forwarding to [`QuestionDTO`](#questiondto). The DTO doc names
    the last one the BR-124 Text-answer cap that this rule
    applies and the feedback forms' answer box reads, tighter than the 4000-char stored answer column
    (`QuestionDTO.AnswerValueMaxLength`).
  - `MaxAnswersPerSubmit` (100): the most answers one feedback form submit may carry. Its doc reasons that a form holds one answer per targeted question and an event's forms hold tens
    of questions, so the batch validators refuse a longer list before the handler reads any question.
  - `ErasedAnswerValue` (`"[deleted]"`): the placeholder written over a free-text feedback answer
    when the account that wrote it is erased (PRIVACY.md section 11, per the doc). It is
    shared by the session and the event answer types, and is non-empty and well under both answer length
    caps, so an erased row still satisfies the answer invariants and the required, length-capped column.
  - **Named discriminator values**: `SessionEntity`, `EventEntity` and `SpeakerEntity` for `QuestionEntity`, and `SessionizeSource` and `UserSource` for
    `QuestionSource`, all `public const string`. The `UserSource` doc records M241: an
    organizer-created question is the only source attendees may answer, and the only one erasure and
    export cover. `ValidQuestionEntities` and `ValidQuestionSources` are composed from these constants, so a caller names the value instead of retyping the literal; `ValidQuestionTypes`
    still holds its three literals.
  - The user-created id range `ManualIdRangeStart` / `ManualIdRangeEnd` (999_999_000 to
    999_999_999), distinguishing Sessionize ids from user-created ones, the same device
    [`SessionInvariants`](#sessioninvariants) and [`EventInvariants`](#eventinvariants) use.
  - `EnsureQuestionTextIsValid`: `CommonInvariants.EnsureStringIsNotEmpty` first, returning
    its failure immediately, then max length via `CommonInvariants.EnsureStringMaxLength`. The early
    return means an empty text reports one error, not an empty error plus a length error.
  - `EnsureQuestionEntityIsValid`, `EnsureQuestionTypeIsValid`, and
    `EnsureQuestionSourceIsValid`: membership tests against the closed arrays, each returning
    a specific `Error.Invariant` code. The entity and type checks are **ordinal**, so only the canonical
    casing ("Session", "Rating") passes; the doc comments give the reason (M143):
    consumers match and `switch` on the stored value case-sensitively, so a differently cased value
    accepted here would be silently unmatched downstream. The source check stays case-insensitive.
  - `EnsureAnswerValueMatchesQuestionType`: a `switch` expression on `questionType`
    dispatching to three private validators, because what counts as a valid answer depends on the
    question's type:
    - `ValidateRatingAnswer`: `int.TryParse` with `NumberStyles.Integer` and
      `CultureInfo.InvariantCulture`, requiring 1 to 5, otherwise `Error.Validation`. The invariant culture
      is deliberate: a rating must parse identically wherever the request originates.
    - `ValidateTextAnswer`: length must not exceed `TextAnswerMaxLength` (2000).
    - `ValidateEmailAnswer`: accepts the value only when
      [`Email`](group-02-domain-building-blocks.md#email)`.Create(answerValue)` succeeds, otherwise
      `Error.Validation("Answer.Email.Invalid")`. The doc comment states the intent: the
      same email rule as every other address in ADC, so a display-name form or a dotless host is refused,
      and only the accept or reject decision comes from the value object; the answer is stored as
      submitted, not in its normalized form.
    - An unrecognized type falls through to `Error.Invariant("Question.QuestionType.Unknown")`. The dispatch is an ordinal `switch` on the literal strings, which is exactly the
      case-sensitive consumer the ordinal `EnsureQuestionTypeIsValid` check protects: a stored type can
      only ever be one of the three canonical spellings.
  - `IsErasableAnswerText`: decides from the value alone whether an answer carries free text
    an account erasure must overwrite. A value already equal to `ErasedAnswerValue` (ordinal compare) is
    not erasable, and neither is one that passes `ValidateRatingAnswer` (an integer 1 to 5 names nobody);
    every other value (a Text or an Email answer) is erasable. Deciding from the value rather than the
    question type means the erasure needs no cross-aggregate read of the `Question`.
- **Why it's built this way**: encoding answer-shape rules in the domain means a malformed rating or
  email is refused before it can reach the database, whichever handler asks. Expressing the allowed sets
  as arrays keeps each membership check to one line; a new question type still needs an entry in
  `ValidQuestionTypes` and an arm in the `EnsureAnswerValueMatchesQuestionType` switch.
  Delegating the email decision to the `Email` value object keeps one definition of a valid address
  across the module instead of a second, looser BCL parse here.
- **Where it's used**: called from [`Question`](#question)'s `Create` and `Update`;
  `EnsureAnswerValueMatchesQuestionType` is applied by the answer-recording paths in the Application tier,
  [`EventQuestionAnswerRules`](group-18-conference-application.md#eventquestionanswerrules) and
  [`SessionQuestionAnswerRules`](group-18-conference-application.md#sessionquestionanswerrules); the text,
  entity, type and source length constants feed
  [`QuestionConfiguration`](group-19-conference-infrastructure.md#questionconfiguration), and
  `QuestionTextMaxLength` also feeds the request rule
  [`QuestionTextRules<T>`](group-18-conference-application.md#questiontextrulest).
  `MaxAnswersPerSubmit` caps the answer list and
  `TextAnswerMaxLength` bounds each answer value in the two batch validators
  (`BatchAddEventQuestionAnswersCommandValidator`, `BatchAddSessionQuestionAnswersCommandValidator`), and `TextAnswerMaxLength` alone in the
  two update validators (`UpdateEventQuestionAnswerCommandValidator`, `UpdateSessionQuestionAnswerCommandValidator`). `IsErasableAnswerText`
  and `ErasedAnswerValue` back `HasErasableText` and `EraseAnswerText` on the event and session answer
  entities ([`EventQuestionAnswer`](#eventquestionanswer),
  [`SessionQuestionAnswer`](#sessionquestionanswer)), which
  [`UserDeletedFeedbackHandler`](group-18-conference-application.md#userdeletedfeedbackhandler) calls; that
  handler also reads `ErasedAnswerValue` and `UserSource` in its queries. The manual id range is read by
  [`CreateQuestionHandler`](group-18-conference-application.md#createquestionhandler), which takes the next
  id in it, by [`QuestionSyncStrategy`](group-18-conference-application.md#questionsyncstrategy), which
  refuses a feed id inside it, and by the seeder.
- **Caveats / not-in-source**: `Question.Update` takes no source parameter and
  re-checks only text, entity and type, so `EnsureQuestionSourceIsValid` runs once, at `Create`.

### SessionAssetInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAssetInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rule set for the [`SessionAsset`](#sessionasset) aggregate. Four
  field-length constants plus six `EnsureXxx` guards, one each for the title, the URL, the blob name (the
  one that is conditional on the asset's kind), the content type, the size and the sort order. The kind,
  the event and session ids and the uploading speaker id have no guard here.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (Level 5), which carries the URL-shape and non-negative mechanics as well,
  [`Result`](group-01-result-error-handling.md#result) (Level 2) and
  [`Error`](group-01-result-error-handling.md#error) (Level 1),
  [`SessionAssetDTO`](#sessionassetdto) (Level 1) for the four length numbers, and
  [`SessionAssetKind`](#sessionassetkind) (Level 0), the discriminator `EnsureBlobNameIsValid` branches
  on. The only direct BCL call is `string.IsNullOrWhiteSpace`.
- **Concept**: the same three-layer constant chain taught on
  [`SpeakerInvariants`](#speakerinvariants): `TitleMaxLength`, `UrlMaxLength`, `BlobNameMaxLength`, and
  `ContentTypeMaxLength` all forward to [`SessionAssetDTO`](#sessionassetdto) rather
  than holding a literal (class doc). Every one of the four length constants has its own `EnsureXxx`
  guard, plus two more guards (`EnsureSizeIsValid`, `EnsureSortOrderIsValid`) for fields with no length
  constant at all. The display order is a domain rule here, while the sponsor, partner and activity
  aggregates leave the non-negative check to their request validators.
- **Walkthrough**
  - `EnsureTitleIsValid(string title, string source)`: the familiar `Result.Combine` of
    `EnsureStringIsNotEmpty` (`SessionAsset.Title.Empty`) and `EnsureStringMaxLength`
    (`SessionAsset.Title.TooLong`).
  - `EnsureUrlIsValid(string url, string source)`: a three-way `Result.Combine` adding
    `EnsureUrlIsAbsoluteHttp` to the empty/length pair. That private helper first returns
    success for a null, empty or whitespace value: the blank case is already reported by
    the non-empty rule, and the comment notes the shared helper lets only null or empty through, so a
    whitespace-only value has to be skipped here before it reaches it. Otherwise it delegates to
    `CommonInvariants.EnsureUrlIsWellFormed`, which demands an
    absolute http or https URL, with the module's own code `SessionAsset.Url.NotAbsoluteHttp`. The doc
    comment on the public method states why: the value is rendered as a download link on an
    anonymous page, so a `javascript:` or `data:` value is refused here rather than sanitized at every
    render site.
  - `EnsureBlobNameIsValid(SessionAssetKind kind, string? blobName, string source)`: the
    kind-conditional guard. `File` with no blob name fails `SessionAsset.BlobName.Required`;
    `Link` with a blob name fails `SessionAsset.BlobName.NotAllowed`; otherwise the optional
    length check runs. The doc comment frames it as the invariant that keeps a file
    row pointing at something the blob-delete path can actually find.
  - `EnsureContentTypeIsValid(string? contentType, string source)`: the optional-length shape
    (`SessionAsset.ContentType.TooLong`). The doc says the value is the canonical type the content sniffer
    resolved, never the client-declared one, so only the storage constraint applies.
  - `EnsureSizeIsValid(long? sizeBytes, string source)` requires a positive value or
    `null` (`SessionAsset.SizeBytes.Invalid` otherwise), and
    `EnsureSortOrderIsValid(int sortOrder, string source)` delegates to
    `CommonInvariants.EnsureIntIsNotNegative` with the code
    `SessionAsset.SortOrder.Negative`; neither has a matching length constant because neither is a
    string.
- **Why it's built this way**: routing each checked field through a static guard keeps the aggregate's
  `CreateCore` and `Update` free of inline conditionals, and combining the guards into `Result.Combine`
  calls (see [`SessionAsset`](#sessionasset)) surfaces every problem in one round trip rather than one
  error at a time. Delegating the reusable mechanics (URL shape, non-negative integer) to the framework
  leaves this class holding only the Conference vocabulary: the error codes, the messages, and the
  kind-specific blob rule.
- **Where it's used**: called from [`SessionAsset`](#sessionasset)'s `CreateCore` (all six guards)
  and `Update` (title, URL and sort order). Unit-tested directly by `SessionAssetInvariantsTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Domain.Tests/SessionAssets/SessionAssetInvariantsTests.cs`).
  The length constants additionally feed the rules in `SessionAssetValidationRules.cs`,
  [`SessionAssetUpdateRequestValidator`](group-18-conference-application.md#sessionassetupdaterequestvalidator)
  and [`SessionAssetConfiguration`](group-19-conference-infrastructure.md#sessionassetconfiguration).

### Question
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Questions` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Questions/Question.cs` · Level 7 · class (sealed, aggregate root)

- **What it is**: a standalone aggregate root for a survey or custom-form question, for example "Dietary
  requirements" or "T-shirt size". A question targets an entity type
  (`QuestionEntity`), has an input type (`QuestionType`), a sort order, an `IsRequired` flag, and a
  `QuestionSource`. Unlike [`Category`](#category) it owns **no** children: answers live on the
  answering entity ([`EventQuestionAnswer`](#eventquestionanswer),
  [`SpeakerQuestionAnswer`](#speakerquestionanswer),
  [`SessionQuestionAnswer`](#sessionquestionanswer)).
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype), [`QuestionInvariants`](#questioninvariants),
  [`Result`](group-01-result-error-handling.md#result),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), and the
  [`QuestionChanged`](#questionchanged) domain event. Alias `QuestionIdentifierType`.
- **Concept**: a "thin" aggregate root, where the consistency boundary is just the record itself. The
  detail worth noticing is the **absent** attribute: the class header carries no `[IdValueGenerated]`, so
  question ids are explicitly assigned: Sessionize supplies the id of an imported question, and
  [`CreateQuestionHandler`](group-18-conference-application.md#createquestionhandler) takes the next one in
  the reserved manual range for an organizer-created question. `Create` resolves
  the key through `typeof(Question).TryResolveId(id, out var resolvedId, out var idError)`:
  because the type is not generated, a supplied id is assigned as is (`Id = resolvedId`) and an
  omitted one returns the `Entity.Id.Required` invariant error as a failed `Result`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`) rather than
  throwing. `[Rubric §8, Data Architecture]`: the id-origin decision
  is expressed once, as an attribute on the type (or its absence), and the framework's id helpers read it
  the same way for every factory that calls them.
- **Walkthrough**
  - **Scalars**: `QuestionText`, `QuestionEntity` (documented as "Session", "Event" or "Speaker"), `QuestionType`,
    `Sort`, `IsRequired`, `QuestionSource`, all with private setters. The three discriminators are plain
    strings validated against the closed sets in [`QuestionInvariants`](#questioninvariants) rather than
    enums.
  - **Constructors**: the EF constructor seeds all four non-nullable strings.
  - **`Create`**: four invariant checks (text, entity, type, source) combined through
    `Result.Combine` so the caller gets every problem at once, then resolve the id, then construct, then emit `QuestionChanged(Added)`.
  - **`Update`**: re-validates text, entity, and type, but **drops the
    `questionSource` parameter entirely**. Source is immutable after creation, a business rule encoded by
    absence rather than by a guard clause.
  - **`Delete`**: calls the base soft-delete and, on success, emits
    `QuestionChanged(Deleted)`. No cascade loop and no `DeleteChildren` call, because it owns nothing.
- **Why it's built this way**: validating against closed value lists rather than accepting free-form
  strings means the domain rejects an invalid type, entity, or source before persistence. Making
  `QuestionSource` non-updatable preserves the provenance distinction between an imported question and a
  user-created one, which is what the reserved manual id range in
  [`QuestionInvariants`](#questioninvariants) also protects.
- **Where it's used**: referenced by scalar FK (`QuestionId`) from
  [`EventQuestionAnswer`](#eventquestionanswer), [`SpeakerQuestionAnswer`](#speakerquestionanswer), and
  [`SessionQuestionAnswer`](#sessionquestionanswer); mapped by
  [`QuestionConfiguration`](group-19-conference-infrastructure.md#questionconfiguration); projected to
  [`QuestionDTO`](#questiondto) and fed into the feedback and custom-form features in the Application and
  UI tiers.

### SessionAsset
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.SessionAssets` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/SessionAssets/SessionAsset.cs` · Level 7 · class (sealed)

- **What it is**: the aggregate root for one piece of material published against a conference
  session, either an uploaded file (a slide deck, a handout, an archive) or a link to material hosted
  elsewhere (a GitHub repository, a recording) (class doc). It carries no
  navigation properties at all: the public list is a flat projection keyed by session id, and the two
  parents are reached by their own repositories rather than through this entity.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (Level 4), [`SessionAssetInvariants`](#sessionassetinvariants) (Level 6),
  [`SessionAssetKind`](#sessionassetkind) (Level 0),
  [`SessionAssetChanged`](#sessionassetchanged) (Level 3),
  [`Result`](group-01-result-error-handling.md#result) (Level 2) and
  [`Error`](group-01-result-error-handling.md#error) (Level 1),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0). The identifier
  alias is `SessionAssetIdentifierType = System.Guid`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
  `EventId` and `SessionId` are scalar FKs to [`Event`](#event) and [`Session`](#session);
  `UploadedBySpeakerId` is a nullable [`Speaker`](#speaker) id with no foreign key in the database:
  `SessionAssetConfiguration` declares only the event and session relationships.
- **Concept, a third identity pattern.** `[Rubric §8, Data Architecture]` assesses how an aggregate's
  identity is generated. [`Sponsor`](#sponsor) is `[IdValueGenerated]` (database-assigned int) and
  [`Speaker`](#speaker) accepts an externally supplied Guid because the Sessionize import hands it one.
  `SessionAsset` follows neither: it carries no `[IdValueGenerated]`, and no external system supplies
  its id. The class doc states the reason directly:
  the identifier is a server-minted GUID because it is a path segment of the public blob name, so it
  has to be unguessable; a sequential id would let anyone who downloaded one asset walk the container.
  `CreateCore` reflects this with `Id = id ?? Guid.NewGuid()`, not the
  `TryResolveId` call [`Sponsor.Create`](#sponsor) and
  [`SpeakerCategoryItem.Create`](#speakercategoryitem) use.
- **Walkthrough**
  - **Scalar state**, every setter `private set`: `EventId` (denormalized from the
    session on purpose: the blob name is scoped by event, and the event-level cascade delete selects by it
    without joining through the session; the remarks also name the published-event read filter, but
    `SessionAssetAccessService` checks that rule through the session's own event), `SessionId`,
    `Kind`, `Title`, `Url` (the absolute http or https URL: the blob URL for a
    file or the supplied address for a link), `BlobName` (`null` for a link), `ContentType`
    (`null` for a link), `SizeBytes` (`null` for a link), `SortOrder`,
    `UploadedBySpeakerId` (`null` when an organizer added it; its doc calls it provenance, not
    authorization: who may edit the asset is decided by the session's current speaker list, so a
    co-speaker can fix a colleague's typo).
  - **Constructors**: the EF parameterless one assigns `Title` and `Url` to
    `string.Empty`; the private ten-parameter one is reachable only through the factories.
  - `Create(...)`: the general factory covering both kinds by taking every field and
    delegating to `CreateCore`. The doc comment says to prefer `CreateLink` or `CreateFile`,
    which state the kind in their name; `Create` is meant for a caller that already holds the kind as a
    value, a deserializer, an import, and would otherwise have to branch on it. No production code calls
    it today, only the unit tests: the two handlers use the kind-specific factories.
  - `CreateLink(...)` and `CreateFile(...)`: kind-specific factories that only
    take the fields their kind carries (no blob name, content type, or size on a link), both delegating
    to `CreateCore` with the kind fixed. The `CreateLink` doc describes a link as an opaque
    http or https URL with no blob behind it.
  - `Update(string title, int sortOrder, string? url = null)`: a supplied `url` is refused
    for anything but a `Link` (`SessionAsset.Url.NotEditable`); the remarks
    explain the asymmetry, a link's address is the whole value of the row so it must be editable in
    place, while a file's URL is the blob it was stored as, so replacing the content is a delete plus a
    fresh upload instead. Validates title, url, and sort order through `Result.Combine`,
    then raises `SessionAssetChanged(Updated, Id, SessionId, Title)`.
  - `Delete()`: overrides the base soft-delete, calling `base.Delete()` first and raising
    `SessionAssetChanged(Deleted, ...)` only on success.
  - `CreateCore(...)`, private: runs all six `SessionAssetInvariants` guards through one
    `Result.Combine`, constructs with `Id = id ?? Guid.NewGuid()`, and raises
    `SessionAssetChanged(Added, asset.Id, asset.SessionId, asset.Title)`.
- **Why it's built this way**: `[Rubric §4, Domain-Driven Design]`: assets are their own aggregate
  rather than a child collection of `Session` because a session is imported from Sessionize and
  re-imported on every refresh, while assets are authored here and must survive that refresh untouched
  (class doc). `[Rubric §11, Security]`: a `javascript:` or `data:` URL is refused
  once, inside `SessionAssetInvariants.EnsureUrlIsValid`, rather than sanitized at each of the places that
  render it, because it is displayed as a public download link on an anonymous page.
- **Where it's used**: managed in the UI by
  [`SessionAssetsPanel`](group-21-conference-ui.md#sessionassetspanel) and shown to readers by
  [`SessionAssetsDownloadList`](group-21-conference-ui.md#sessionassetsdownloadlist); its access rules
  resolved by [`SessionAssetAccessService`](group-18-conference-application.md#sessionassetaccessservice);
  created by [`AddSessionAssetLinkHandler`](group-18-conference-application.md#addsessionassetlinkhandler)
  and [`UploadSessionAssetHandler`](group-18-conference-application.md#uploadsessionassethandler), listed by
  [`GetSessionAssetsHandler`](group-18-conference-application.md#getsessionassetshandler), updated by
  [`UpdateSessionAssetHandler`](group-18-conference-application.md#updatesessionassethandler) and deleted by
  [`DeleteSessionAssetHandler`](group-18-conference-application.md#deletesessionassethandler); persisted by
  [`SessionAssetConfiguration`](group-19-conference-infrastructure.md#sessionassetconfiguration); projected to
  [`SessionAssetDTO`](#sessionassetdto) by
  [`SessionAssetDTOMapper`](group-18-conference-application.md#sessionassetdtomapper). Its cascade-delete
  behavior when the owning event or session is removed is exercised by `DeleteEventHandlerTests` and
  `DeleteSessionHandlerTests`. Unit-tested by `SessionAssetTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Domain.Tests/SessionAssets/SessionAssetTests.cs`).

### Activity
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Activities` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Activities/Activity.cs` · Level 8 · class (sealed, aggregate root)

- **What it is**: the aggregate root for a social or networking activity attached to a conference event: a
  pre-conference party, a morning coffee connect, an after-party, a closing ceremony.
  It carries a name, an optional description, a start and end time, three optional venue fields, a sort
  order, and the FK to its owning [`Event`](#event). Activity ids are database-generated.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (the base), [`ActivityInvariants`](#activityinvariants), [`Event`](#event) (the
  navigation target), [`Result`](group-01-result-error-handling.md#result),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute), and the
  [`ActivityChanged`](#activitychanged) domain event. Aliases `ActivityIdentifierType`,
  `EventIdentifierType`.
- **Concept**: the aggregate root taught at [`Category`](#category) and [`Event`](#event), in its
  **childless** form (compare [`Question`](#question)). What is worth studying in Activity is a
  modeling decision stated outright in the class doc: an activity is deliberately
  **not** a [`Session`](#session). It has no room and no speakers, and it frequently happens at an
  external venue, so the venue is carried on the activity itself instead of being inherited from the
  event. `[Rubric §4, Domain-Driven Design]`: rather than overload `Session` with nullable
  room/speaker/venue fields and a "kind" discriminator, the ubiquitous language gets a second, smaller
  aggregate whose invariants are genuinely different. `[Rubric §15, Best Practices & Code Quality]`: the cost of that
  choice is a parallel command, query, and UI slice, and the benefit is that neither type carries the
  other's optionality.
- **Walkthrough**
  - **`[IdValueGenerated]`** on the class: activities are planned, not imported from
    Sessionize, so the database owns the id. `Create` applies that policy through
    `typeof(Activity).TryResolveId(id, out var resolvedId, out var idError)`, the
    [`EntityTypeExtensions`](group-02-domain-building-blocks.md#entitytypeextensions) member that ignores a
    supplied id for a generated type and resolves `default` for the database to fill
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`).
  - **Scalars**: `Name`, `Description?`, `StartTime`/`EndTime`, `VenueName?`,
    `VenueAddress?`, `VenueUrl?`, `SortOrder`, and `EventId`, all with private setters. Read the two time
    docs carefully: both are plain wall-clock `DateTime` values in the owning event's
    IANA time zone, exactly as `Session.StartsAt` does, and the zone lives on the event, never repeated
    per row. `SortOrder` exists only to break ties between activities starting at the same time.
  - **`[Navigation] public Event? Event`**: a single-reference navigation (not a
    collection) with a private setter
    ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)). Its doc describes it as
    read-only and for public visibility filtering, but the public filter does not use it:
    [`GetPublicActivityFilterHandler`](group-18-conference-application.md#getpublicactivityfilterhandler)
    resolves the published event ids and filters on the `EventId` column. The class declares no
    setter method for it: the `[Navigation]` attribute is all the navigation metadata provider reads.
  - **Constructors**: the private parameterless EF constructor seeds
    `Name = string.Empty`; the private nine-parameter field constructor is what the factory calls.
  - **`Create`**: a six-way `Result.Combine` over
    [`ActivityInvariants`](#activityinvariants) (name, description, time range and the three
    venue fields) so a caller sees every problem at once, then the `TryResolveId` guard, which
    returns its invariant error as a failed `Result<Activity>` rather than throwing, then
    `Id = resolvedId`, then
    `AddDomainEvent(new ActivityChanged(DomainEntityState.Added, activity.Id, activity.Name))`.
  - **`Update`**: the same six checks, then eight scalar writes, then `ActivityChanged(Updated)`. Note the parameter list has no `eventId`: the doc
    records that the owning event is not updatable, and that moving an activity between events is a create
    plus a delete.
  - **`Delete`**: overrides the base soft-delete and, on success, raises
    `ActivityChanged(Deleted)`. There is no cascade, because the aggregate owns no children.
- **Why it's built this way**: storing event-local wall times rather than instants means an organizer
  edits the time they see printed on the schedule: the activity pages print the stored value with no
  conversion, and the single authoritative zone stays on [`Event`](#event). Keeping venue on the
  activity is what lets an off-site after-party carry its
  own address and map link while an on-site coffee connect simply leaves the fields null and the public
  page labels it as being at the main venue.
- **Where it's used**: created by
  [`CreateActivityHandler`](group-18-conference-application.md#createactivityhandler); updated and deleted by
  the framework handlers `AddEntityCrud` registers, with
  [`ActivityUpdateApplier`](group-18-conference-application.md#activityupdateapplier) calling
  `Activity.Update`; cascade-deleted with its event by
  [`EventCascadeDeletionDomainService`](#eventcascadedeletiondomainservice); mapped to
  [`ActivityDTO`](#activitydto) by
  [`ActivityDTOMapper`](group-18-conference-application.md#activitydtomapper);
  persisted through
  [`ActivityConfiguration`](group-19-conference-infrastructure.md#activityconfiguration); rendered by the
  [`ActivityList`](group-21-conference-ui.md#activitylist),
  [`ActivityDetail`](group-21-conference-ui.md#activitydetail), and
  [`ActivityCreate`](group-21-conference-ui.md#activitycreate) management pages and the public
  [`PublicActivityList`](group-21-conference-ui.md#publicactivitylist).

### Partner
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Partners` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Partners/Partner.cs` · Level 8 · class (sealed)

- **What it is**: the aggregate root for a conference partner, a community organization or a special
  partner (for example the venue host) that supports an event without buying a sponsorship package
  (class doc). A partner belongs to exactly one [`Event`](#event), carries a
  [`PartnerType`](#partnertype) (`Community` or `Special`) that drives which group of the public
  partners band it appears in, and carries no children of its own.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (Level 4), [`PartnerInvariants`](#partnerinvariants) (Level 6), [`PartnerType`](#partnertype)
  (Level 0), [`Event`](#event) (Level 7, navigation only), [`PartnerChanged`](#partnerchanged)
  (Level 3), [`Result`](group-01-result-error-handling.md#result) (Level 2),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute)
  (Level 0), [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute)
  (Level 0). The identifier alias is `PartnerIdentifierType = int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept**: the aggregate-root mechanics, the flat-childless shape, and the database-generated
  identity are the same pattern [`Sponsor`](#sponsor) teaches, applied to a second, simpler kind of
  event supporter. The class carries `[IdValueGenerated]`, so partner IDs come from the
  database rather than an externally supplied value. The point to notice is the generic
  write-side CRUD adoption: ADC's Conference module registers `Partner` through `AddEntityCrud`,
  as it does `Category`, `Activity`, and `Sponsor`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/DependencyInjection.cs`),
  the mechanism of ADR-099 (Generic Write-Side Entity Commands). The call registers a create, an update
  and a delete handler with `TryAdd`, after the module scan, so a handler the module wrote itself wins.
  For `Partner` that leaves the update and delete handlers to the framework, while create stays with
  [`CreatePartnerHandler`](group-18-conference-application.md#createpartnerhandler), which first checks
  that the parent event exists. [`PartnerUpdateApplier`](group-18-conference-application.md#partnerupdateapplier)
  supplies the piece of the update that is aggregate-specific, translating the
  update request into the guarded `Partner.Update(...)` call. Whichever caller reaches the
  aggregate's methods below, the same domain guards run.
- **Walkthrough**
  - **Scalar state**, every setter `private set`: `Name`, `PartnerType`,
    `LogoUrl`, `Description`, `WebsiteUrl`, `Sort` (display order within
    the partner type), `EventId` (the FK to the owning event).
  - **Navigation**: `[Navigation] public Event? Event { get; private set; }`, with no
    `SetEvent` method beside it, the same shape `Sponsor` uses.
  - **EF constructor**: private, parameterless, assigns `Name = string.Empty` for definite
    assignment. **Private seven-parameter constructor**: reachable only through the factory.
  - `Create(...)`: validates through the private `Validate` helper, returning
    `Result.Failure<Partner>(result.Errors)` on any failure; resolves the id through
    `typeof(Partner).TryResolveId(id, out var resolvedId, out var idError)`, which yields
    `default` for this database-generated type, and assigns `Id = resolvedId`; raises
    `PartnerChanged(DomainEntityState.Added, partner.Id, partner.Name)`.
  - `Update(...)`: re-runs the same `Validate` call, assigns the six mutable fields, and
    raises `PartnerChanged(Updated, ...)`. `EventId` is absent from the parameter list, so the owning
    event is not updatable: moving a partner between events is a create plus a delete, not an update,
    the same rule [`Sponsor`](#sponsor) enforces for the same reason.
  - `Delete()`: overrides the base soft-delete, calling `base.Delete()` first and only
    raising `PartnerChanged(Deleted, Id, Name)` when that succeeded. No child cascade, because the
    aggregate owns no children.
  - `Validate(string name, PartnerType partnerType, string? logoUrl, string? description, string? websiteUrl, string source)`, private: a five-way `Result.Combine` of `PartnerInvariants.EnsureNameIsValid`,
    `PartnerInvariants.EnsurePartnerTypeIsDefined`, `PartnerInvariants.EnsureLogoUrlIsValid`,
    `PartnerInvariants.EnsureDescriptionIsValid`, and `PartnerInvariants.EnsureWebsiteUrlIsValid`. Called
    identically from `Create` and `Update`, so an undefined partner type is refused by the aggregate as
    well as by the request validators (`IsInEnum` in `PartnerFieldRules<T>`).
- **Why it's built this way**: a flat, childless aggregate sized to its own transaction (the same
  rationale [`Sponsor`](#sponsor) states): partners are added and edited on their own cadence, so
  pulling one into an event's transaction would widen it for no benefit. All three lifecycle
  transitions raise the same `PartnerChanged` record differing only by `DomainEntityState`, so one
  handler could react to any change (no handler in ADC subscribes to it).
- **Where it's used**: created by `CreatePartnerHandler`, updated and deleted by the framework's generic
  handlers, with `PartnerUpdateApplier` supplying the translation to `Partner.Update`; exposed over REST
  by [`PartnersController`](group-20-conference-api-grpc.md#partnerscontroller);
  filtered for public display by
  [`GetPublicPartnerFilterHandler`](group-18-conference-application.md#getpublicpartnerfilterhandler);
  projected to [`PartnerDTO`](#partnerdto) by
  [`PartnerDTOMapper`](group-18-conference-application.md#partnerdtomapper);
  persisted by [`PartnerConfiguration`](group-19-conference-infrastructure.md#partnerconfiguration);
  seeded with sample rows by
  [`ConferenceModuleDbSeeder`](group-19-conference-infrastructure.md#conferencemoduledbseeder);
  managed on the [`PartnerList`](group-21-conference-ui.md#partnerlist),
  [`PartnerDetail`](group-21-conference-ui.md#partnerdetail) and
  [`PartnerCreate`](group-21-conference-ui.md#partnercreate) pages
  and shown in the partners band of the home page ([`ADCHome`](group-21-conference-ui.md#adchome)).
  Cascade-deleted alongside its owning event by
  [`EventCascadeDeletionDomainService`](#eventcascadedeletiondomainservice), per
  `DeleteEventHandlerTests`. Unit-tested by `PartnerTests`
  (`MMCA.ADC/Tests/Modules/Conference/MMCA.ADC.Conference.Domain.Tests/Partners/PartnerTests.cs`).
- **ADRs**: ADR-099 (Generic Write-Side Entity Commands), for the `AddEntityCrud` registration
  (`Website/docs-src/adr/099-generic-write-side-entity-commands.md`).

### SpeakerInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rule set for the [`Speaker`](#speaker) aggregate and its
  [`SpeakerQuestionAnswer`](#speakerquestionanswer) child. Eleven field-length constants, six
  `EnsureXxx` guards that the two entities call before they mutate anything, and one
  `IsAcceptableProfilePicture` predicate for the import and the request validator.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (Level 5), [`Result`](group-01-result-error-handling.md#result) (Level 2) and
  [`Error`](group-01-result-error-handling.md#error) (Level 1),
  [`Email`](group-02-domain-building-blocks.md#email) (Level 4, the parameter type of
  `EnsureEmailFitsColumn`),
  [`HttpsUrl`](group-08-auth.md#httpsurl) (Level 0, the shared absolute-https predicate behind
  the profile picture check, `MMCA.Common/Source/Core/MMCA.Common.Shared/Http/HttpsUrl.cs`), and
  [`SpeakerDTO`](#speakerdto) (Level 2) plus [`QuestionDTO`](#questiondto) (Level 1) for
  the numbers themselves.
- **Concept**: the invariant-class pattern itself is taught on
  [`CategoryInvariants`](#categoryinvariants). What this sibling shows is the **three-layer constant
  chain**. The class doc states
  the rule: "The numbers themselves live on `SpeakerDTO`, the lowest layer the UI can also reach, so
  markup and domain validation cannot drift apart." So all eleven constants here are aliases, not
  literals: `FirstNameMaxLength = SpeakerDTO.FirstNameMaxLength` forwards to
  [`SpeakerDTO`](#speakerdto), which is
  where `200` is actually written. `[Rubric §8, Data Architecture]` assesses whether the storage
  schema and the domain rules can drift apart: every `HasMaxLength` in
  [`SpeakerConfiguration`](group-19-conference-infrastructure.md#speakerconfiguration) reads a constant
  from this class rather than a literal, and so does every length rule in
  `SpeakerValidationRules.cs`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Speakers/Validation/SpeakerValidationRules.cs`).
  That file has no rule for the tag line or the Twitter handle, so an over-long value there is refused by
  the domain guard. `[Rubric §15, Best Practices & Code Quality]`: one edit in the Shared DTO moves the
  form field's `MaxLength`, the domain guard, the column width and, where a request rule exists, the
  validator message together, because there is exactly one definition point. (Changing a column width
  still needs a migration, and the biography is the exception described below.)
- **Walkthrough**
  - **Constants**: `FirstNameMaxLength` 200, `LastNameMaxLength`
    200, `EmailMaxLength` 255, `TagLineMaxLength` 500,
    `ProfilePictureMaxLength` 2000, `TwitterHandleMaxLength` 100,
    `LinkedInUrlMaxLength` 2000, `GitHubUrlMaxLength` 2000, `WebsiteUrlMaxLength` 2000. The values are read from
    [`SpeakerDTO`](#speakerdto). `BioMaxLength`
    is the one that does not mirror the same-named DTO constant: it forwards to
    `SpeakerDTO.BioStorageMaxLength` (8000), the server-side ceiling every write
    path enforces, while `SpeakerDTO.BioMaxLength` (4000) is the input cap and
    character counter the profile pages bind to (DTO class doc). The doc comment
    on the constant is explicit that the column stays unbounded and this constant is the rule.
    The eleventh, `AnswerValueMaxLength`, forwards to [`QuestionDTO`](#questiondto)`.AnswerValueMaxLength`
    (4000) rather than to `SpeakerDTO`, because it belongs to the child answer rather than to the speaker
    profile the DTO describes; [`EventInvariants`](#eventinvariants) and
    [`SessionInvariants`](#sessioninvariants) read the same constant, so all three
    answer types share one cap.
  - `EnsureFirstNameIsValid(string firstName, string source)`: a `Result.Combine` of
    `CommonInvariants.EnsureStringIsNotEmpty` (error code `Speaker.FirstName.Empty`) and
    `CommonInvariants.EnsureStringMaxLength` (`Speaker.FirstName.TooLong`). Combining rather than
    short-circuiting means a value that breaks both rules (more than 200 spaces, say) reports both errors
    in one round trip. The `source` parameter is the caller's method name (`nameof(Create)`), threaded into
    the error for tracing, and `nameof(firstName)` becomes the error target so a UI can bind the
    message to a field.
  - `EnsureLastNameIsValid`: identical shape against `LastNameMaxLength`, error codes
    `Speaker.LastName.Empty` and `Speaker.LastName.TooLong`.
  - `EnsureEmailFitsColumn(Email? email, string source)`: a single
    `CommonInvariants.EnsureOptionalStringMaxLength` over `email?.Value` against `EmailMaxLength`
    (`Speaker.Email.TooLong`). The doc comment gives the reason it exists: the shared
    [`Email`](group-02-domain-building-blocks.md#email) value object admits one character more (256)
    than the 255-character column, so without this guard the domain would accept a value the column
    cannot hold and the write would fail at save instead of as a result. It runs on an email that
    `Email.Create` has already parsed, so it checks length only.
  - `EnsureOptionalFieldsAreValid(bio, tagLine, profilePicture, twitterHandle, linkedInUrl, gitHubUrl,
    websiteUrl, source)`: one `Result.Combine` of ten checks. Seven are
    `CommonInvariants.EnsureOptionalStringMaxLength`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`), which passes a
    null or empty value and otherwise caps it at the matching constant (codes
    `Speaker.Bio.TooLong`, then `Speaker.TagLine.TooLong` through `Speaker.WebsiteUrl.TooLong`). The other three are
    `CommonInvariants.EnsureUrlIsWellFormed` on the LinkedIn, GitHub and
    website links, which also passes an empty value and otherwise demands an absolute
    http or https URL (`Speaker.LinkedInUrl.Invalid` and siblings). The doc comment names
    both reasons: the caps (M139) stop SQL truncation and the URL shape (M161) stops a link a browser
    would run as script, and putting both in the domain covers every write path (API, Sessionize sync,
    seeder) rather than only the HTTP one.
  - `EnsureProfilePictureIsHttpsUrl(string? profilePicture, string source)` and
    `IsAcceptableProfilePicture(string? profilePicture)`: the picture rule is stricter
    than the link rule, and neither method writes the check itself. The guard delegates to
    `CommonInvariants.EnsureUrlIsAbsoluteHttps` with the code
    `Speaker.ProfilePicture.Invalid`, the message, the `source` and `nameof(profilePicture)` as the
    target; that framework guard passes a null or empty value and otherwise asks
    [`HttpsUrl`](group-08-auth.md#httpsurl)`.IsAbsoluteHttps`. The predicate states the same rule at
    the call site, `string.IsNullOrEmpty(profilePicture) || HttpsUrl.IsAbsoluteHttps(profilePicture)`. `HttpsUrl.IsAbsoluteHttps` is the one shared definition of the rule: the value must parse
    with `Uri.TryCreate(..., UriKind.Absolute, ...)` and its scheme must equal `https` ordinally.
    The doc comment on the guard gives the
    reason: the picture renders as an image on the public speaker pages, in the mobile app and in MCP
    results, so every visitor's client fetches it, and an `http:`, `data:` or relative value is
    refused. It is deliberately **not** part of `EnsureOptionalFieldsAreValid`: a create always runs
    it, an update runs it only when the picture changes, so a value stored before the rule existed
    never blocks an edit of the other fields. The predicate is public because the Sessionize import and
    the request validator ask the same question.
  - `EnsureAnswerValueIsValid(string answerValue, string source)`: the same shape against
    `AnswerValueMaxLength`, but the error codes are namespaced to the child entity,
    `SpeakerQuestionAnswer.AnswerValue.Empty` and `SpeakerQuestionAnswer.AnswerValue.TooLong`, because
    that is the type a consumer sees the failure from.
- **Why it's built this way**: keeping lengths as `const int` reachable from the Domain layer lets the
  outer layers depend inward on them
  ([Clean Architecture](00-primer.md#the-layered-dependency-flow-clean-architecture)) instead of each
  layer re-typing a number, and routing them through the Shared DTO lets the Blazor client, which
  cannot reference Domain, use the identical figure. Static methods returning
  [`Result`](group-01-result-error-handling.md#result) keep the aggregate free of exceptions on the
  validation path.
- **Where it's used**: [`Speaker.Create`](#speaker) and `Speaker.Update` (where the picture
  guard runs only when the incoming value differs from the stored one); [`SpeakerQuestionAnswer.Create`](#speakerquestionanswer)
  and `UpdateAnswer`. The constants
  additionally feed [`SpeakerConfiguration`](group-19-conference-infrastructure.md#speakerconfiguration),
  [`SpeakerQuestionAnswerConfiguration`](group-19-conference-infrastructure.md#speakerquestionanswerconfiguration),
  the rules in `SpeakerValidationRules.cs`, and
  [`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy), which pre-screens
  Sessionize links and pictures against the same caps and rules (the picture through
  `IsAcceptableProfilePicture`, plus a host allow-list of its own)
  and cuts a feed bio longer than `BioMaxLength` down to it with a warning,
  so the domain guard does not reject the whole speaker. Covered directly by
  [`SpeakerInvariantsTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: `Bio` is the one capped field with no matching column width:
  `SpeakerConfiguration` maps it with no `HasMaxLength`, so the column is unbounded and the
  8000-character `BioMaxLength` is enforced only by this class, the request validator's
  `SpeakerBioRules<T>` (under the same `Speaker.Bio.TooLong` code)
  and the Sessionize truncation. The 4000-character `SpeakerDTO.BioMaxLength` the profile pages bind
  to is a UI input cap, not a server rule.

### SponsorInvariants
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/SponsorInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rule set for the [`Sponsor`](#sponsor) aggregate. Seven field-length
  constants for a sponsor record and five `EnsureXxx` guards the aggregate calls before it mutates
  anything.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (Level 5),
  [`Result`](group-01-result-error-handling.md#result) (Level 2), and [`SponsorDTO`](#sponsordto)
  (Level 1) for the numbers.
- **Concept**: the same three-layer constant chain [`SpeakerInvariants`](#speakerinvariants)
  introduces, with the same doc comment stating it. All seven constants
  forward to [`SponsorDTO`](#sponsordto) rather than holding a literal. `[Rubric §8, Data
  Architecture]`: the `HasMaxLength` calls in
  [`SponsorConfiguration`](group-19-conference-infrastructure.md#sponsorconfiguration) read them, as do
  the rule classes in `SponsorValidationRules.cs`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sponsors/Validation/SponsorValidationRules.cs`). What is different from the speaker side is that the
  optional fields are split across three guards rather than one (logo URL, the description-and-links
  group, and the booth number), and one guard is **enum-defined** rather than a length or shape rule.
- **Walkthrough**
  - **Constants**: `NameMaxLength` 200, `LogoUrlMaxLength` 2000, `DescriptionMaxLength` 2000, `WebsiteUrlMaxLength` 2000,
    `LinkedInUrlMaxLength` 2000, `TwitterHandleMaxLength` 100, `BoothNumberMaxLength`
    50. The literals live on
    [`SponsorDTO`](#sponsordto).
    The 2000-char URL fields match the URL columns used elsewhere in the module; the 100-char handle
    and the 50-char booth number are the two deliberately tight ones.
  - `EnsureNameIsValid(string name, string source)`: the only *required* field check. A
    `Result.Combine` of `CommonInvariants.EnsureStringIsNotEmpty` (`Sponsor.Name.Empty`) and
    `CommonInvariants.EnsureStringMaxLength` (`Sponsor.Name.TooLong`).
  - `EnsureLogoUrlIsValid(string? logoUrl, string source)`: a `Result.Combine` of
    `CommonInvariants.EnsureOptionalStringMaxLength` (`Sponsor.LogoUrl.TooLong`) and
    `CommonInvariants.EnsureUrlIsWellFormed` (`Sponsor.LogoUrl.Invalid`, the value must be an absolute
    http or https URL). Both pass an absent value, so only a supplied one is checked. The doc comment
    gives the reason for the second check: the public pages render the value as an image source.
  - `EnsureOptionalFieldsAreValid(string? description, string? websiteUrl, string? linkedInUrl,
    string? twitterHandle, string source)`: one `Result.Combine` of six checks, four
    `EnsureOptionalStringMaxLength` caps (`Sponsor.Description.TooLong`, `Sponsor.WebsiteUrl.TooLong`,
    `Sponsor.LinkedInUrl.TooLong`, `Sponsor.TwitterHandle.TooLong`) and two
    `CommonInvariants.EnsureUrlIsWellFormed` checks on the website and LinkedIn links
    (`Sponsor.WebsiteUrl.Invalid`, `Sponsor.LinkedInUrl.Invalid`). The doc comment gives both reasons: the sponsor pages render the two links as link targets, and while
    the request validators apply the same rules, this guard is the backstop for every other write
    path. The Twitter/X handle gets a length cap only, no format check.
  - `EnsureBoothNumberIsValid(string? boothNumber, string source)`: the **optional-field shape**, a
    single `EnsureOptionalStringMaxLength` call, so absence is legal by construction and only a supplied
    value is length-checked (`Sponsor.BoothNumber.TooLong`). The comment states the rule explicitly: a booth
    number is accepted even when the sponsor is not flagged `IsExhibitor`, because the flag drives
    display and does not reject stored data. There is deliberately **no cross-field invariant** between
    the two.
  - `EnsureTierIsDefined(SponsorTier tier, string source)`: a single call to
    `CommonInvariants.EnsureEnumIsDefined` (`Sponsor.Tier.Invalid`, "Tier must be one of Platinum,
    Gold, Silver or Community."). The doc comment gives the reason: an out-of-range number cannot be
    persisted and then render under no tier at all, since `Tier` is stored as a plain int column.
- **Why it's built this way**: same rationale as [`SpeakerInvariants`](#speakerinvariants). The
  optional-field helper is worth noting on its own: hand-writing `if (value is null) return
  Result.Success()` in each guard is the kind of repetition that eventually gets one branch wrong, so
  the framework ships `EnsureOptionalStringMaxLength` and the module rule reduces to one expression.
  `[Rubric §15, Best Practices & Code Quality]`.
- **Where it's used**: [`Sponsor.Create`](#sponsor) and `Sponsor.Update`; the constants additionally feed
  [`SponsorConfiguration`](group-19-conference-infrastructure.md#sponsorconfiguration) and
  `SponsorValidationRules.cs`. Covered directly by
  [`SponsorInvariantsTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: every one of the seven length constants is enforced by a domain guard
  (four of them through `EnsureOptionalFieldsAreValid`), so a caller that constructs a `Sponsor`
  through the domain factory alone (a test, or the sample-data seeder) gets a `Result` failure rather
  than a `SaveChangesAsync` truncation error. The tier check is the one guard with no length constant.
  One link-like field has no shape rule, in the domain or in the request validators: `TwitterHandle`. A
  negative `Sort` is refused only by the request validators.

### Speaker
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/Speaker.cs` · Level 7 · class (sealed)

- **What it is**: the aggregate root for a conference speaker. It carries the profile (names, optional
  [`Email`](group-02-domain-building-blocks.md#email) value object, bio, tag line, picture, four social
  links), owns two child collections, and holds the nullable link to an Identity user that grants a
  person speaker rights over their own sessions.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (Level 4), [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity) (Level 0),
  [`IAnonymizable`](group-02-domain-building-blocks.md#ianonymizable) and
  [`PiiAttribute`](group-02-domain-building-blocks.md#piiattribute) (the `[Pii]` marker on `Email`),
  [`SpeakerInvariants`](#speakerinvariants) (Level 6),
  [`Email`](group-02-domain-building-blocks.md#email) (Level 4),
  [`SpeakerCategoryItem`](#speakercategoryitem) and [`SpeakerQuestionAnswer`](#speakerquestionanswer)
  (both Level 7, a mutual cycle: each child holds a back-navigation to `Speaker`),
  [`SpeakerChanged`](#speakerchanged), [`SpeakerCategoryItemChanged`](#speakercategoryitemchanged),
  [`SpeakerQuestionAnswerChanged`](#speakerquestionanswerchanged) (Level 2-3),
  the integration events [`SpeakerLinkedToUser`](#speakerlinkedtouser) and
  [`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser) (Level 3),
  [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) and
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute) (Level 0). The
  identifier alias is `SpeakerIdentifierType = System.Guid`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`),
  one of the two Guid identities in the Conference module ([`SessionAsset`](#sessionasset) has the other).
- **Concept introduced, the cross-context link maintained by events rather than a foreign key.**
  `[Rubric §7, Microservices Readiness]` assesses whether a module can be lifted out without a
  relational tether to a peer, and `[Rubric §8, Data Architecture]` assesses how a relationship is
  physically expressed. `LinkedUserId` is a **nullable scalar**, not an EF navigation
  property, because `User` lives in the Identity database and
  [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) forbids a foreign key
  across that boundary. The two-way link (`Speaker.LinkedUserId` on one side, `User.LinkedSpeakerId` on
  the other) is kept consistent by publishing facts, not by a foreign key: the uniqueness half is a
  filtered unique index in SQL
  ([`SpeakerConfiguration`](group-19-conference-infrastructure.md#speakerconfiguration),
  `HasFilter("[LinkedUserId] IS NOT NULL")`, so many speakers may have no user but no user may have
  two speakers), and the propagation half is
  [`SpeakerLinkedToUser`](#speakerlinkedtouser) / [`SpeakerUnlinkedFromUser`](#speakerunlinkedfromuser)
  over the outbox ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)),
  raised by the aggregate itself in `LinkUser`, `UnlinkUser` and `Delete`, so the event always rides the same save as the link change.

  `[Rubric §11, Security]` and `[Rubric §30, Compliance, Privacy and Data Governance]`: the class is
  tagged [`IAuditedEntity`](group-02-domain-building-blocks.md#iauditedentity), and
  the doc comment gives the reason rather than leaving it to convention. This row holds
  personal data and the link that grants a person authority over sessions, and it is written by three
  different actors (organizers, the speaker themselves, and the Sessionize sync), so a change history
  is what lets "who linked this account to this speaker" or a data-subject question be answered.
- **Walkthrough**
  - **Scalar state**, every setter `private set`: `FirstName`, `LastName`, `Email` as an `Email?` value object, `Bio`, `TagLine`,
    `ProfilePicture`, `TwitterHandle`, `LinkedInUrl`, `GitHubUrl`,
    `WebsiteUrl`, `IsTopSpeaker`, `LinkedUserId`. `FullName` is a
    computed `$"{FirstName} {LastName}"` with no backing column; EF is told to skip it with
    `builder.Ignore(p => p.FullName)` in `SpeakerConfiguration`.
  - **Owned collections**: two private `List<T>` backing fields exposed as
    `IReadOnlyCollection<T>` through `.AsReadOnly()`, each tagged `[Navigation(IsCollection = true)]`
    for the navigation metadata provider ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)).
    A caller cannot `Add` to `SpeakerCategoryItems` or `SpeakerQuestionAnswers`; the aggregate methods
    below are the only doors.
  - **Constructors**: the EF parameterless one assigns the two non-nullable names to
    `string.Empty` so they are definitely assigned before EF writes the columns; the private
    seven-parameter one can only be reached through the factory, which guarantees validation
    ran first.
  - `Create(...)`: note the ordering. The optional email is parsed into a value object
    **first**, but only when it is not blank (`!string.IsNullOrWhiteSpace(email)`; the comment says that
    blank is absent, as the request validator treats it, so clearing the
    optional field saves). A malformed non-blank email returns `Result.Failure<Speaker>(emailResult.Errors)`
    immediately, and only then are the field guards combined: the two name guards,
    [`SpeakerInvariants`](#speakerinvariants)`.EnsureEmailFitsColumn` over the parsed email,
    `EnsureOptionalFieldsAreValid` over the bio, tag line, picture, Twitter handle and three links, and `EnsureProfilePictureIsHttpsUrl`, so an over-long bio or email, an over-long
    or non-http(s) link, or a picture that is not an absolute https URL, fails the factory before
    anything reaches the database. Identity resolution is the
    interesting part: `SpeakerIdentifierType` is a client-assigned `Guid`, so a
    Sessionize-imported speaker carries the id the feed gave it, while
    `Id = typeof(Speaker).ResolveIdOrNewGuid(id)` generates one when the caller passes null (a supplied
    id wins, otherwise a new `Guid` for a type without `[IdValueGenerated]`; `MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`). The
    comment above that line names the callers that rely on it: organizer-created speakers
    and the sample-data seeder both pass null.
    The four social links are set through an object initializer rather than the
    constructor. Finally `AddDomainEvent(new SpeakerChanged(DomainEntityState.Added, speaker.Id,
    speaker.FullName))`.
  - `Update(...)`: the same blank-tolerant email-then-fields validation order (the `IsNullOrWhiteSpace`
    email guard, then the two name guards, the email column guard and the optional field guard, bio
    included). The picture
    rule is conditional here: `EnsureProfilePictureIsHttpsUrl` runs only when the incoming
    picture differs (ordinal compare) from the stored `ProfilePicture`, so a value saved before the
    https rule existed never blocks an edit of the other fields. Then eleven scalar writes, then `SpeakerChanged(Updated, ...)`. **`LinkedUserId` is deliberately
    absent** from the parameter list, and the remarks explain the risk that drove that:
    the link changes only through `LinkUser` and `UnlinkUser` (and the BR-70 clear in `Delete`), which
    raise the `SpeakerLinkedToUser` / `SpeakerUnlinkedFromUser` events that keep Identity's
    `User.LinkedSpeakerId` in sync, whereas a
    generic update raises only `SpeakerChanged`, so writing the link here would silently
    desynchronize the two sides. The BR-208 uniqueness cross-check runs in the organizer link handler;
    the auto-link has no such query and relies on the filtered unique index.
  - `Delete()`: captures `LinkedUserId` into a local **before** anything else,
    calls `base.Delete()`, and on success clears the link inside the Conference context, raises `SpeakerChanged(Deleted, Id, FullName)` and, only when a user was linked,
    `SpeakerUnlinkedFromUser(previousLinkedUserId.Value, Id)`. The captured value is the
    whole point: by the time the event is built the field on the entity is already null, so the unlink
    event has to carry the old id, and the doc comment notes the outbox captures it
    atomically with the delete. The same comment also records a deliberate **non**
    cascade: the child associations survive the soft-delete, because a soft-deleted speaker is never
    restored (the Sessionize refresh skips it, BR-136), and junction reads follow the parent's
    visibility. That last part holds for the public only: the public junction filter (BR-239) admits
    rows of visible speakers, while
    [`SpeakerCategoryItemsController`](group-20-conference-api-grpc.md#speakercategoryitemscontroller)
    applies no speaker filter for organizers and content editors, so they still see a deleted speaker's
    category rows.
  - `LinkUser(UserIdentifierType userId)` and `UnlinkUser()`: mirror guards.
    Linking an already-linked speaker fails with `Speaker.AlreadyLinked`, unlinking an
    unlinked one fails with `Speaker.NotLinked`. Both raise `SpeakerChanged(Updated, ...)`
    on success plus the cross-context fact: `SpeakerLinkedToUser(userId, Id)`, and `SpeakerUnlinkedFromUser` with the id captured before the clear. The
    `LinkUser` doc comment states that every link path (the organizer link and the BR-207
    auto-link) goes through it, so the event always rides the same save as the link; the `UnlinkUser`
    doc comment states that the organizer unlink and the erasure go through it, while
    `Delete` clears the link and raises the same event itself.
  - `Anonymize()`, the [`IAnonymizable`](group-02-domain-building-blocks.md#ianonymizable)
    implementation that runs when the linked account is erased (ADR-005). Only the
    `Email` moves (`[Pii]`, so the audit trail stores it redacted): name, biography and the rest
    of the profile are the published program and are kept (class doc). A speaker with no email
    is a no-op success. Otherwise the email becomes `deleted-{Id}@anonymized.invalid`, a valid `Email` on the reserved `.invalid` domain, unique per speaker. Nobody can receive mail
    there, so nobody can confirm it, and the BR-207 email auto-link, which requires a verified email,
    cannot re-attach the profile to anyone. Idempotent: an email already equal to the placeholder returns success without
    raising anything; a real change raises `SpeakerChanged(Updated, ...)`.
  - **Category-item children**: `AddSpeakerCategoryItem` guards against a
    duplicate *live* association with `_speakerCategoryItems.Exists(sci => !sci.IsDeleted &&
    sci.CategoryItemId == categoryItemId)`, failing with `Speaker.CategoryItem.Duplicate`; the
    `!sci.IsDeleted` half is what leaves room for the reactivation path. It then unwraps the child
    factory's result with `TryGetValue(out var speakerCategoryItem)`, the same shape every add,
    update and remove on this type uses to bind the child in the failure check itself rather than read
    `.Value` afterward. `RestoreSpeakerCategoryItem` takes the join **instance** rather than an id, because a soft-deleted row is excluded by
    the global query filter and so must be resolved by the caller (remarks); it delegates
    to the base class's `RestoreChild<TChild, TChildId>` and
    then raises `SpeakerCategoryItemChanged(Added, ...)`, because the association re-enters the
    visible set. `RemoveSpeakerCategoryItem` goes through the base `RemoveChildOrNotFound`
    and raises the `Deleted` variant.
  - **Question-answer children**: `AddSpeakerQuestionAnswer` has **no** duplicate
    guard, unlike the category-item side; validation lives in the child factory.
    `UpdateSpeakerQuestionAnswer` resolves through the private
    `GetSpeakerQuestionAnswerOrNotFound` helper (over the base `GetChildOrNotFound`), calls
    `answer.UpdateAnswer` and raises
    `SpeakerQuestionAnswerChanged(Updated, ...)`. `RemoveSpeakerQuestionAnswer`
    mirrors the category-item remove.
  - **No populator hooks**: the type declares no `Set...` method for either collection. The two
    collections carry only the `[Navigation(IsCollection = true)]` marker, which the
    framework's navigation metadata classifies as a child collection
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Navigation/NavigationMetadataProvider.cs`),
    so bulk replacement is not part of the aggregate's surface at all.
- **Why it's built this way**: `[Rubric §4, Domain-Driven Design]` (assesses whether an aggregate owns
  a consistency boundary sized to a real transaction). Category items and question answers belong to one
  speaker and change only through it (the category links from the organizer endpoints and the Sessionize
  import, the answers from the import alone), so they are children inside this root; sessions and events
  are separate roots, tied to a speaker by their own join rows. `[Rubric §6, CQRS and Event-Driven]`: every method that
  changes state ends in an `AddDomainEvent` call, and that method is protected on the base class, so only
  the aggregate can raise its events. That is what lets the delete carry its cross-context
  consequence to Identity without Conference ever calling Identity synchronously.
- **Where it's used**: linked and unlinked by
  [`LinkUserToSpeakerHandler`](group-18-conference-application.md#linkusertospeakerhandler) and
  [`UnlinkUserFromSpeakerHandler`](group-18-conference-application.md#unlinkuserfromspeakerhandler),
  linked automatically by
  [`UserRegisteredHandler`](group-18-conference-application.md#userregisteredhandler) on a verified email
  match, and anonymized and unlinked on account erasure by
  [`UserDeletedSpeakerErasureHandler`](group-18-conference-application.md#userdeletedspeakererasurehandler);
  imported and reconciled by
  [`SpeakerSyncStrategy`](group-18-conference-application.md#speakersyncstrategy); read through
  [`SpeakerEntityQueryService`](group-18-conference-application.md#speakerentityqueryservice), where EF
  `Include` loads the two collections when the caller asks for children (the
  [`INavigationPopulator<Speaker>`](group-11-navigation-populators.md#inavigationpopulatorin-tentity)
  it hands to its base is the framework's no-op default, since no collection crosses a data source); projected by
  [`SpeakerDTOMapper`](group-18-conference-application.md#speakerdtomapper); persisted by
  [`SpeakerConfiguration`](group-19-conference-infrastructure.md#speakerconfiguration); exposed by
  [`SpeakersController`](group-20-conference-api-grpc.md#speakerscontroller); rendered by
  [`SpeakerList`](group-21-conference-ui.md#speakerlist),
  [`SpeakerDetail`](group-21-conference-ui.md#speakerdetail),
  [`SpeakerDashboard`](group-21-conference-ui.md#speakerdashboard),
  [`PublicSpeakerList`](group-21-conference-ui.md#publicspeakerlist) and
  [`PublicSpeakerDetail`](group-21-conference-ui.md#publicspeakerdetail). Referenced by id from
  [`EventSpeaker`](#eventspeaker), [`SessionSpeaker`](#sessionspeaker), and Identity's `User`, the last a
  plain scalar with no foreign key, only a filtered unique index in the Identity database.
  Unit-tested by [`SpeakerTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### SpeakerCategoryItem
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerCategoryItem.cs` · Level 7 · class (sealed)

- **What it is**: the join entity binding a [`Speaker`](#speaker) to a [`CategoryItem`](#categoryitem).
  It carries no data of its own beyond the two foreign keys, and it is how a speaker's tags (topic
  areas, and the locality classification the conference uses) are modeled: there is no
  `Speaker.Location` field, the value is a category item joined through this row.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (Level 3), [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable) (Level 3),
  [`Speaker`](#speaker) (Level 7, back-navigation),
  [`Result`](group-01-result-error-handling.md#result) (Level 2),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute) and
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute) (Level 0). Alias
  `SpeakerCategoryItemIdentifierType = int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept introduced, reactivation as an explicit contract.** `[Rubric §8, Data Architecture]`
  assesses the interplay of soft delete with re-entry of the same logical row. The join implements
  [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable), and `Reactivate()` is a one-liner over the framework's protected `Undelete()`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`). The reason is in
  the doc comment: the row carries the Sessionize-assigned category item id, so an
  association that disappears from the feed and later returns must be **reactivated rather than
  duplicated by a second row** (BR-135). Implementing the interface is what makes that intent
  discoverable and testable, instead of leaving the reactivation as an ad-hoc flag flip somewhere in
  the sync code.
- **Walkthrough**
  - `CategoryItemId`, private set: the FK to the tag. `Speaker?` is the back-navigation
    tagged `[Navigation]`. `SpeakerId` is getter-only: it is the mapped foreign key
    (`HasForeignKey(p => p.SpeakerId)`), which EF fills in and the domain never writes.
  - `Create(SpeakerCategoryItemIdentifierType? id, CategoryItemIdentifierType categoryItemId)`: no field validation at all, because a pure FK pair has nothing to validate. Identity goes
    through `typeof(SpeakerCategoryItem).TryResolveId(id, out var resolvedId, out var idError)`
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs`), which reads the
    `[IdValueGenerated]` marker and, for a generated type, ignores any supplied id and resolves
    to `default`, so the database assigns the key (`Id = resolvedId`); the failure branch is
    reachable only for a non-generated type called with no id. No
    domain event is raised here: the parent aggregate emits
    [`SpeakerCategoryItemChanged`](#speakercategoryitemchanged), which keeps event ownership with the
    root.
  - `Reactivate()` is the one capability hook. There is no `SetSpeaker` method: the `Speaker`
    back-navigation is `private set` and carries only the `[Navigation]` marker, matching
    the parent, which exposes no collection setter either.
- **Why it's built this way**: modeling a speaker's locality and topics as join rows to shared
  [`CategoryItem`](#categoryitem) values rather than as string columns means the same vocabulary
  serves sessions and speakers, and a rename happens in one place. `[Rubric §4, Domain-Driven Design]`:
  the join is a child of the speaker root, not a root of its own, because it has no lifecycle
  independent of the speaker.
- **Where it's used**: created, restored and removed only through [`Speaker`](#speaker); reconciled
  against the feed by
  [`SpeakerSyncStrategy.SyncCategoryItems`](group-18-conference-application.md#speakersyncstrategy),
  which is the only caller of
  `RestoreSpeakerCategoryItem`; projected by
  [`SpeakerCategoryItemDTOMapper`](group-18-conference-application.md#speakercategoryitemdtomapper) to
  [`SpeakerCategoryItemDTO`](#speakercategoryitemdto); persisted by
  [`SpeakerCategoryItemConfiguration`](group-19-conference-infrastructure.md#speakercategoryitemconfiguration);
  read by [`SpeakerLocalityHelper`](group-18-conference-application.md#speakerlocalityhelper).
  Unit-tested by
  [`SpeakerCategoryItemTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### SpeakerQuestionAnswer
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Speakers` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Speakers/SpeakerQuestionAnswer.cs` · Level 7 · class (sealed)

- **What it is**: the child entity holding one speaker's answer to one [`Question`](#question), for
  example a dietary preference or a shirt size collected in the call-for-papers form.
- **Depends on**:
  [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype)
  (Level 3), [`SpeakerInvariants`](#speakerinvariants) (Level 6), [`Speaker`](#speaker) (Level 7,
  back-navigation), [`Result`](group-01-result-error-handling.md#result) (Level 2),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute) and
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute) (Level 0). Alias
  `SpeakerQuestionAnswerIdentifierType = int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept**: the same child-entity shape as [`SpeakerCategoryItem`](#speakercategoryitem), with one
  difference that is worth naming. This child **does** carry a mutable payload (`AnswerValue`), so it
  owns a validating `UpdateAnswer` method and re-runs the guard on every write. It does **not**
  implement [`IReactivatable`](group-02-domain-building-blocks.md#ireactivatable), because the sync
  path updates an existing live answer in place rather than resurrecting a deleted one.
- **Walkthrough**
  - `QuestionId` and `AnswerValue`, both private set; `Speaker?` tagged
    `[Navigation]`; `SpeakerId` getter-only. The EF constructor assigns
    `AnswerValue = string.Empty` for definite assignment; the private two-parameter constructor is reachable only from the factory.
  - `Create(id, questionId, answerValue)`: validates through
    `SpeakerInvariants.EnsureAnswerValueIsValid` inside a `Result.Combine`, which is a
    single-argument combine, a shape that reads oddly but leaves room for a second rule without
    restructuring. Then identity resolves through `TryResolveId` against the `[IdValueGenerated]`
    marker, the same framework reconciliation the sibling join uses, and
    `Id = resolvedId`. No domain event: the parent emits
    [`SpeakerQuestionAnswerChanged`](#speakerquestionanswerchanged).
  - `UpdateAnswer(string answerValue)`: re-validates with the identical guard before
    assigning. Validating on update as well as on create is the point of routing both through
    the invariants class: an entity that can only be constructed valid but then freely mutated is not
    actually protected.
  - No populator hook: as on the sibling join, there is no `SetSpeaker` method; the back-navigation
    is `private set` with the `[Navigation]` marker.
- **Why it's built this way**: `[Rubric §4, Domain-Driven Design]`: keeping the answer text guarded
  inside the entity (rather than validating it once in a request validator) means every write path,
  including the Sessionize import, which never touches a FluentValidation validator, is held to the
  same 4000-character rule.
- **Where it's used**: added, updated and removed only through [`Speaker`](#speaker); populated from
  the feed by
  [`SpeakerSyncStrategy.SyncQuestionAnswers`](group-18-conference-application.md#speakersyncstrategy),
  which updates a live answer in place
  when one exists for the question and adds otherwise; projected by
  [`SpeakerQuestionAnswerDTOMapper`](group-18-conference-application.md#speakerquestionanswerdtomapper)
  to [`SpeakerQuestionAnswerDTO`](#speakerquestionanswerdto); persisted by
  [`SpeakerQuestionAnswerConfiguration`](group-19-conference-infrastructure.md#speakerquestionanswerconfiguration).
  Unit-tested by
  [`SpeakerQuestionAnswerTests`](group-29-testing-infrastructure.md#per-project-test-rollup).

### Sponsor
> MMCA.ADC.Conference.Domain · `MMCA.ADC.Conference.Domain.Sponsors` · `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sponsors/Sponsor.cs` · Level 8 · class (sealed)

- **What it is**: the aggregate root for a conference sponsor or exhibitor. A sponsor belongs to
  exactly one [`Event`](#event), carries a [`SponsorTier`](#sponsortier) that drives its public
  placement, and optionally staffs an expo booth (class doc).
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (Level 4), [`SponsorInvariants`](#sponsorinvariants) (Level 6), [`SponsorTier`](#sponsortier)
  (Level 0), [`Event`](#event) (Level 7, navigation only), [`SponsorChanged`](#sponsorchanged)
  (Level 3), [`Result`](group-01-result-error-handling.md#result) (Level 2),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute) (Level 0),
  [`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute) (Level 0). The
  identifier alias is `SponsorIdentifierType = int`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`).
- **Concept**: the aggregate-root mechanics are taught on [`Category`](#category); this section covers
  what is different here. `[Rubric §4, Domain-Driven Design]` (assesses whether each aggregate owns a
  consistency boundary sized to a real transaction): `Sponsor` is a **flat, childless aggregate**. It
  has no owned collection, so `Delete()` has nothing internal to cascade to, and its whole invariant
  surface is field validation. That flatness is exactly why it is a separate root instead of a child
  of [`Event`](#event): sponsors are sold and edited on their own cadence, and loading an event to add
  one would widen the event's transaction for no benefit.

  `[Rubric §8, Data Architecture]` (assesses identity generation and relational shape): the class
  carries `[IdValueGenerated]`, so sponsor IDs come from the database. The doc comment
  gives the reason in one clause: "sponsors are sold, not imported from Sessionize". Where
  [`Speaker`](#speaker) has to accept an externally supplied Guid because the Sessionize import
  supplies one, `Sponsor` never does. Relationally it is the many side of a plain FK to `Event`
  with a soft-delete-filtered index on `EventId`, and `Tier` is persisted through `HasConversion<int>()`
  so the tier ordering is a plain column sort (all three in
  [`SponsorConfiguration`](group-19-conference-infrastructure.md#sponsorconfiguration)).
- **Walkthrough**
  - **Scalar state**, every setter `private set` so mutation can only happen through
    `Update`: `Name`, `Tier`, `LogoUrl`, `Description`, `WebsiteUrl`, `LinkedInUrl`, `TwitterHandle`, `Sort` (the display order **within**
    the tier), `EventId`, `IsExhibitor`, `BoothNumber` (kept even when
    `IsExhibitor` is false, per the comment).
  - **Navigation**: `[Navigation] public Event? Event { get; private set; }`, with no public
    setter and no `SetEvent` method on the type; the `[Navigation]` marker is what the populator
    machinery reads ([ADR-002](https://ivanball.github.io/docs/adr/002-navigation-populators.html)). It
    is not part of the aggregate's own invariants.
  - **EF constructor**: private, parameterless, assigning `Name = string.Empty` so the
    non-nullable field is definitely assigned before EF writes the columns.
  - **Private constructor**: takes all eleven values and assigns them. Being private, it can
    only be reached through the factory, which guarantees validation ran first.
  - `Create(...)`: the canonical *validate, then resolve identity, then construct, then
    emit* shape.
    1. `Result.Combine` of the five guards (name, logo URL, the optional
       description-and-links group, booth number, `EnsureTierIsDefined`), returning
       `Result.Failure<Sponsor>(result.Errors)` on any failure so **all** validation errors
       surface at once rather than the first one.
    2. `typeof(Sponsor).TryResolveId(id, out var resolvedId, out var idError)` reads the
       `[IdValueGenerated]` marker (cached per type) and
       reconciles the supplied id with it: with the marker present a
       supplied ID is ignored and `default` is resolved, so the failure return is reachable only for a
       non-generated type called with no id.
    3. Construction with `Id = resolvedId`, so the database assigns the key.
    4. `AddDomainEvent(new SponsorChanged(DomainEntityState.Added, sponsor.Id, sponsor.Name))`. The ID captured here is `default` under DB-generated identity, since the row does not
       exist yet.
  - `Update(...)`: re-runs the same five guards, returns the combined failure
    unchanged, then assigns the ten mutable fields and emits
    `SponsorChanged(Updated, ...)`. **`EventId` is absent from the parameter list on purpose**:
    the doc comment states that moving a sponsor between events is a create plus a delete, not
    an update, so the owning-event relationship is immutable for the lifetime of the row.
  - `Delete()`: overrides the base soft-delete, calls `base.Delete()` first, and
    only raises `SponsorChanged(Deleted, ...)` when that succeeded. No child cascade,
    because there are no children.
- **Why it's built this way**: `[Rubric §6, CQRS and Event-Driven]` (assesses whether state changes
  announce themselves): all three lifecycle transitions raise the same
  [`SponsorChanged`](#sponsorchanged) record differing only by
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), so a single handler could
  react to any change. No handler in ADC subscribes to it: the sponsor output cache is evicted by the
  `[EvictOutputCache]` attribute on
  [`SponsorsController`](group-20-conference-api-grpc.md#sponsorscontroller). Soft delete rather than row removal follows
  [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html); the aggregate never
  hard-deletes itself.
- **Where it's used**: created by
  [`CreateSponsorHandler`](group-18-conference-application.md#createsponsorhandler); updated and deleted by
  the framework handlers `AddEntityCrud` registers, with
  [`SponsorUpdateApplier`](group-18-conference-application.md#sponsorupdateapplier) calling
  `Sponsor.Update`; cascade-deleted by
  [`EventCascadeDeletionDomainService`](#eventcascadedeletiondomainservice); projected to
  [`SponsorDTO`](#sponsordto) by
  [`SponsorDTOMapper`](group-18-conference-application.md#sponsordtomapper);
  exposed over REST by [`SponsorsController`](group-20-conference-api-grpc.md#sponsorscontroller);
  mapped by [`SponsorConfiguration`](group-19-conference-infrastructure.md#sponsorconfiguration);
  seeded by [`ConferenceModuleDbSeeder`](group-19-conference-infrastructure.md#conferencemoduledbseeder);
  rendered by the management pages
  [`SponsorList`](group-21-conference-ui.md#sponsorlist),
  [`SponsorDetail`](group-21-conference-ui.md#sponsordetail) and
  [`SponsorCreate`](group-21-conference-ui.md#sponsorcreate) and by the public
  [`PublicSponsorList`](group-21-conference-ui.md#publicsponsorlist) and the sponsor strip of the home page
  [`ADCHome`](group-21-conference-ui.md#adchome); read by
  [`EventLiveValidationService`](group-18-conference-application.md#eventlivevalidationservice) to answer
  Engagement's booth check. Unit-tested by
  [`SponsorTests`](group-29-testing-infrastructure.md#per-project-test-rollup).
- **Caveats / not-in-source**: the `Event` navigation's doc comment describes it as being there
  "for public visibility filtering", but the public sponsor filter does **not** join through it:
  [`GetPublicSponsorFilterHandler`](group-18-conference-application.md#getpublicsponsorfilterhandler)
  resolves published event ids first and returns a `publishedEventIds.Contains(s.EventId)` criteria
  instead, which its own doc comment justifies as keeping the criteria translatable on any engine.
  The same holds for [`Partner`](#partner). Treat the navigation as available for includes, not as the
  visibility path.


---
[⬅ Aspire Orchestration & Service Defaults](group-16-aspire-orchestration.md)  •  [Index](00-index.md)  •  [ADC Conference - Application & Use Cases ➡](group-18-conference-application.md)
