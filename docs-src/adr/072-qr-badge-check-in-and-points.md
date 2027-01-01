# ADR-072: QR Badge Check-In and Points Gamification in ADC

## Status
Accepted (2026-08-13). Amended (2026-08-14): ADC shipped two attendee-self-recorded scan surfaces
(sponsor booth visits and room self check-in), a third `CheckInScope`, a sixth earn rule, and a
leaderboard display-name erasure path. Every decision below still holds (the opaque credential, one
aggregate carrying a scope, index-as-anti-farming, the ADC-local ledger, the opt-in leaderboard); the
"organizers scan attendees, never the reverse" posture is the one that acquired a recorded exception,
amended in place in the Decision and Rationale below.
Revised (2026-08-31): four content-level facts changed and are corrected in place. The sponsor-visit
award is 20 rather than 5, duplicate-key classification moved out of the Engagement module into
MMCA.Common's `IUniqueConstraintViolationDetector` (which matches provider error numbers first and
message text only as a fallback), the leaderboard total is summed by the database rather than folded
in memory, and a batch feedback path joined the two single-answer raise sites. Every decision above
still holds; only the passages that describe those four facts, and the citations throughout, move.
Revised (2026-10-01): a fourth handler (the event-side batch path) raises the feedback events.
Revised 2026-10-06: the question award runs through `BestEffort.ExecuteAsync`, the scanner reports a non-badge QR as a skipped outcome, and a rejoin of an erased leaderboard row is refused.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: session check-in points are awarded once per time slot rather than once per session (a handler-side rule over a Conference schedule read, layered on the ledger index), the room self check-in response reports `EarnsPoints` and `PointsPaused` and refuses the check-in when the Conference lookup fails, an absent points entry keeps its default rather than disabling the rule, and a lost check-in insert race answers as a repeat.
Revised 2026-10-26: the two self-service check-ins now record that they refuse an erased account and an unpublished event, a lost concurrent opt-out answers as success, the `UserDeleted` consumer also erases the attendee badge (so the display name is not the only data it reaches), the five pre-redelivery retries are exponential (1 to 30 seconds) rather than immediate, and anchors are refreshed.
Revised 2026-10-28: the points awarder awards nothing to an erased account and the leaderboard join refuses an erased account up front, and anchors are refreshed.
Revised 2026-11-23: the Engagement service registers six broker consumers through `EngagementBrokerConsumers.Register` (`UserRegistered` and `UserEmailVerified` joined for ticket linking), the `UserDeleted` consumer also runs a ticket erasure handler that anonymizes ticket holder fields and clears the link, the GDPR export also carries `tickets`, the duplicate-key detector's text fallback is described as running for every link the error number did not classify, and anchors are refreshed.
Revised 2026-12-06: the `Engagement.Points` flag now stops the ledger as well as the surface (the awarder writes nothing with the game off and the room response reports points paused), both self-service check-ins require a verified participant while `Engagement:RequireVerifiedParticipant` is on (the default), the room check-in code is optional and a wrong or required-but-missing one answers `RoomCodeRejected`, `PointsEntry` raises no domain event, only the two batch handlers raise the feedback events, the duplicate-key detector classifies SQLite and PostgreSQL by code and runs its text fallback on every link the code did not classify (its type summary still says otherwise for a coded non-SQL-Server link), four of the controller's six POST actions carry `[Idempotent]`, and anchors are refreshed.
Revised 2026-12-18: `GET my-badge` reads an existing badge through a query and mints only when there is none and the caller is not in a read-only "View as" session, the `engagement:checkin:manage` requests are checked again by the authorization decorator, the check-in and points controllers refuse machine clients, the self-service flags can be flipped at runtime by a stored override, and anchors are refreshed.
Revised 2027-01-01: the Conference aggregates raise the two feedback events through their own `SubmitFeedbackAnswer` method (the two batch handlers only call it, on the create path), the leaderboard display name is read through MMCA.Common's shared `FindDisplayName`, which skips a blank claim, and the controller's documentation of the points pause names both of its causes.

## Context
ADC wanted two conference-day capabilities that turn out to be one mechanism. Organizers want to know
who actually attended which session, which the schedule cannot tell them: a bookmark is an intention and
feedback arrives from a self-selected minority. Attendees want a reason to show up to a session they did
not plan on and to leave feedback afterwards, which is a rewards problem rather than a data problem.

Registration and door admission are **not** part of this. ADC sells tickets through TicketLeap, and
TicketLeap already scans people through the door on the morning of the event. Rebuilding arrival
check-in would produce two systems with two different opinions about who is in the building, and the one
holding the money would be right. What TicketLeap cannot do is tell an organizer that 60 people sat in
the third-track talk at 2pm.

That framing left a set of open questions with no recorded answer:

- **What does the QR actually carry?** A signed token (JWT or an HMAC over the user id) verifies offline
  and needs no lookup. An opaque handle carries nothing and requires the server.
- **Who scans whom?** An attendee scanning a code posted on a room door needs no staff, but a photograph
  of that door code lets anyone check in from the hallway. An organizer scanning an attendee's badge
  needs a person with a device.
- **Is a session check-in the same kind of thing as an event check-in?** They differ only by whether a
  session is named.
- **Where do points live?** A points ledger is generic infrastructure by shape, and
  [ADR-042](042-device-capability-abstraction.md) and this workspace's practice both say reusable
  infrastructure belongs to MMCA.Common. But no second consumer exists: MMCA.Store has no loyalty
  feature today.
- **Is a leaderboard compatible with an attendee's privacy expectations?** Ranking people by name is a
  publication of attendance behavior.

The framework half of the mechanism (the QR component and the camera capability) is
[ADR-071](071-barcode-scanning-and-qr-display.md). This record decides what ADC does with it.

## Decision

### The badge credential is an opaque, server-verified handle
`AttendeeBadge` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Badges/AttendeeBadge.cs`)
is one row per user holding a single `Guid Credential`, minted on first use of `/my-badge` by a
get-or-create command
(`.../Engagement.Application/CheckIns/UseCases/GetOrCreateMyBadge/GetOrCreateMyBadgeHandler.cs`).
`GET /checkins/my-badge` first reads the existing badge through `GetMyBadgeQuery`, which never writes
(`.../Engagement.API/Controllers/CheckInsController.cs`), and dispatches the command only when
that query answers NotFound and the caller is not in a read-only "View as" session: such a
session sees the attendee's existing badge or a 404, and never mints one. Two
unique indexes cover it, on `UserId` and on `Credential`
(`.../Engagement.Infrastructure/Persistence/EntityConfiguration/CheckIns/AttendeeBadgeConfiguration.cs`).

- The credential is `Guid.NewGuid()` and explicitly **not** `Guid.CreateVersion7()`
  (`AttendeeBadge.cs`): a v7 value embeds a timestamp and orders monotonically, which is exactly
  wrong for a bearer value that must be unguessable.
- `Regenerate()` issues a new credential, which revokes every previously printed or
  screenshotted copy in one write.
- The wire format is `mmca-adc:badge:{credential}`
  (`.../Engagement.Shared/CheckIns/Badges/BadgePayload.cs`). `TryExtractCredential` accepts the
  prefixed form **or** a bare GUID, case-insensitively, and rejects `Guid.Empty`, so the manual path can
  take a typed value and the scanner can reject a foreign QR by prefix.

### Organizers scan attendees, with two recorded self-service exceptions
`/check-in` (`.../Engagement.UI/Pages/CheckIns/CheckInScan.razor`) is `[Authorize(Roles = RoleNames.Organizer)]`
and its writes carry `[HasPermission(EngagementPermissions.CheckInManage)]`
(`"engagement:checkin:manage"`, `.../Engagement.Shared/Authorization/EngagementPermissions.cs`, applied to the scan and manual writes at `.../Engagement.API/Controllers/CheckInsController.cs` and to the organizer's badge reissue, and on the attendance stats read). The
four requests behind those endpoints also implement `IRequiresPermission`, so the authorization
decorator checks the same permission again on every path to the handler
(`.../CheckIns/UseCases/CheckInAttendee/CheckInAttendeeCommand.cs`, `ManualCheckInCommand.cs`, `RegenerateAttendeeBadgeCommand.cs`, `GetAttendanceStatsQuery.cs`). The whole controller is
`[RefuseMachineClients]` (`CheckInsController.cs`), as is the points one
(`PointsController.cs`): a machine client's token (ADR-140) is answered 403. The
attendee's page `/my-badge` is authenticated-only and never writes a `CheckIn` row. What it can write
is the attendee's own badge: its first load can mint one (above), and its reissue button, after a
confirmation, rotates the credential
(`.../Engagement.UI/Pages/CheckIns/MyBadge.razor`, `MyBadge.razor.cs`, served by
`CheckInsController.cs`). Every `CheckIn` row records both
parties: `UserId` (`.../Engagement.Domain/CheckIns/CheckIn.cs`) and `CheckedInByUserId`.

Two later endpoints on the same controller are the exception, and are deliberately built as one: they
are attendee scans of a **printed** QR and carry no `[HasPermission]` at all.
`POST /checkins/sponsor-visits` (`CheckInsController.cs`) records a booth visit behind
`[FeatureGate(EngagementFeatures.SponsorVisits)]`, and `POST /checkins/room-visits` checks the caller into whatever session a room is hosting behind
`[FeatureGate(EngagementFeatures.RoomCheckIn)]`. Neither takes an attendee from the request:
the identity comes from the token, as on `/my-badge`, and the room endpoint resolves the session
server-side from the room plus a configured grace window rather than accepting a session id
(`CheckInSettings.RoomCheckInGraceMinutes`, 15 by default at
`.../Engagement.Shared/CheckIns/CheckInSettings.cs`, read at
`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs`). The room request also
carries the scanned room code when the QR has one (passed to Conference). When
Conference refuses the code (a wrong one, or none for a room that has one while its
`RoomCheckInSettings.RequireCode` is on, `.../Conference.Domain/Events/Room.cs`) the handler
answers `RoomCodeRejected` (`RecordRoomCheckInHandler.cs`), which the room page
shows as its `CodeRejected` state
(`.../Engagement.UI/Pages/CheckIns/Rooms/RoomCheckIn.razor`). Before any of that, both handlers
refuse an erased account's still-valid token (`ErasedUserGuard.EnsureNotErasedAsync`, `RecordRoomCheckInHandler.cs`, `.../CheckIns/UseCases/RecordSponsorVisit/RecordSponsorVisitHandler.cs`)
and then a caller who is not a verified participant (`IVerifiedParticipantGate.EnsureVerifiedAsync`:
only a linked ticket or a confirmed email may self-record, because these rows award points; `RecordRoomCheckInHandler.cs`, `RecordSponsorVisitHandler.cs`). That gate is a switch:
with `Engagement:RequireVerifiedParticipant` false it passes everyone
(`.../Engagement.Application/Participants/VerifiedParticipantGate.cs`); it defaults to true
(`.../Engagement.Shared/Participants/VerifiedParticipantSettings.cs`) and the Engagement service
sets it true (`.../MMCA.ADC.Engagement.Service/appsettings.json`).
Once the session or sponsor is resolved, both refuse a check-in against an unpublished event with
`CheckInProcessor.EventNotPublished` (`RecordRoomCheckInHandler.cs`, `RecordSponsorVisitHandler.cs`), which the room page shows
as its own `NotPublished` state (`RoomCheckIn.razor`).
Badge minting applies the same erased-account guard (`GetOrCreateMyBadgeHandler.cs`). For these
rows the two parties are the same person, which the aggregate says outright (`CheckIn.cs`). Four of
the controller's six POST actions carry `[Idempotent]` (scan, manual, sponsor visits, room visits), since a repeat already answers 200 and a replay says the same thing; the
two badge reissues are `[NonIdempotent]`, because each call rotates the credential.

The room response tells the attendee whether this check-in earns points
(`RecordRoomCheckInHandler.cs`, `EarnsPoints` and `PointsPaused`, documented at
`CheckInsController.cs`).
`PointsPaused` is true when `PointsSwitch.GetAwardAsync` answers 0
for a session check-in (`RecordRoomCheckInHandler.cs`): `Points:SessionCheckIn` configured to 0 or
below, or the whole points game switched off through the `Engagement.Points` flag
(`.../Points/Services/PointsSwitch.cs`). Then the time-slot question is not asked and the
check-in is still recorded (`RecordRoomCheckInHandler.cs`); an absent entry keeps
the default of 10 (`PointsSettings.cs`, bound without validation at
`.../MMCA.ADC.Engagement.Service/Program.cs`). Otherwise the handler asks the shared
time-slot rule before it writes (`RecordRoomCheckInHandler.cs`, described below) and fails
closed: when the Conference lookup fails it returns the failure before the write, so on this path the rule's
Conference read can refuse a check-in, not only an
award.

The scan surface adapts to the head rather than branching on platform, per ADR-071:
`ScannerAvailable => Scanner.IsSupported` (`CheckInScan.razor.cs`) gates the camera card
(`CheckInScan.razor`), while the manual attendee-search panel is **always** rendered once an
event is loaded (the loading, error and no-event states come first, `CheckInScan.razor`), because
on a web or Windows head that search *is* the check-in surface (`CheckInScan.razor`; the panel
also offers badge reissue, `CanReissueBadge`). The scan
loop does not fail on a non-badge QR: it reports it to the operator as a skipped `NotABadge` outcome
and keeps scanning (`CheckInScan.razor.cs`, the outcome).

### One `CheckIn` aggregate carrying a scope
`CheckInScope` is `Event = 0` / `Session = 1` / `Sponsor = 2`
(`.../Engagement.Shared/CheckIns/CheckInScope.cs`), and one aggregate covers all
three: `EventId` is always set (`CheckIn.cs`), `SessionId` only for session scope, and
`SponsorId` only for sponsor scope, with
`CheckInInvariants.EnsureTargetMatchesScope(scope, sessionId, sponsorId)` enforcing the pairing in the
factory. Session check-in is the case ADC actually runs; event scope exists because the
model costs nothing extra to support and the door remains TicketLeap's job. Sponsor scope was added
later and cost exactly one nullable column plus one index, which is the property this section claimed
in advance.

### Idempotency and anti-farming are the same index
A repeat scan is answered, not written: `CheckInProcessor.FindExistingAsync` returns the prior row and the
processor reports `AlreadyCheckedIn = true` without a write
(`.../Engagement.Application/CheckIns/Services/CheckInProcessor.cs`, surfaced on the DTO), so no second
integration event is published. A concurrent double scan that loses the insert race answers the same way: the
processor catches the unique violation, re-reads the stored winner and reports it as already recorded,
rethrowing only when no winner is found. Three **filtered unique indexes** are the backstop under a
concurrent double scan (`.../EntityConfiguration/CheckIns/CheckInConfiguration.cs`): `(UserId, EventId)`
filtered to `[Scope] = 0`, `(UserId, SessionId)` filtered to `[Scope] = 1`, and `(UserId, SponsorId)` filtered
to `[Scope] = 2` (the filter literals are constants), all three also excluding soft-deleted rows. The third
one is what makes a shared sponsor deep link worth nothing past the first scan.

The points ledger uses the same construction for a different purpose. `PointsEntry`
(`.../Engagement.Domain/Points/PointsEntry.cs`, properties) is append-only with no mutators
at all, is marked `IAuditedEntity` so that absence of an update is provable in the data rather than
merely asserted, raises no domain event on create (nothing reacts to an award, so an event
would only add an outbox row to each one), and carries a
unique index on `(UserId, ActivityType, SubjectKey)`
(`.../EntityConfiguration/Points/PointsEntryConfiguration.cs`). That one index is simultaneously the
idempotency guard for redelivered integration events and the anti-farming rule: because the subject key is
`session:{id}`, `event:{id}` or `sponsor:{id}`
(`.../Engagement.Shared/Points/PointsSubjectKeys.cs`, max 64 chars),
asking five questions in one session earns the question award exactly once. Session check-in points
carry one further rule on top of that index, enforced in handler code: once per time slot (below).

### Points are ADC-local, with the extraction path pre-paid
`IPointsAwarder` is deliberately conference-agnostic:
`AwardAsync(userId, activity, subjectKey, occurredOnUtc, ct)`
(`.../Engagement.Application/Points/Services/IPointsAwarder.cs`) names no event, session, or
conference concept, and the record for that choice is in the interface itself: the ledger is
built so it can MOVE to MMCA.Common the day a second consumer (Store loyalty) exists, not before.

- `PointsSettings` (section `"Points"`, `.../Engagement.Shared/Points/PointsSettings.cs`) carries the
  rule values: `EventCheckIn` 25, `SessionCheckIn` 10, `SessionFeedback` 15, `EventFeedback` 15,
  `QuestionAsked` 5, `SponsorVisit` 20, `LeaderboardSize` 10. The deployed
  configuration restates the same seven values rather than relying on the defaults
  (`.../MMCA.ADC.Engagement.Service/appsettings.json`).
- **Zero disables a rule, and the points flag disables them all.** `PointsAwarder` reads each award
  through `PointsSwitch.GetAwardAsync`, which answers 0 for a rule configured to 0 or below and for
  every rule while the `Engagement.Points` flag is off (`.../Points/Services/PointsSwitch.cs`),
  and on 0 the awarder writes nothing (`.../Points/Services/PointsAwarder.cs`). An absent config
  entry does not take that path: the section binds without validation
  (`.../MMCA.ADC.Engagement.Service/Program.cs`), so a missing key keeps the property default
  above.
- **An erased account earns nothing.** After the rule check, `PointsAwarder` runs
  `ErasedUserGuard.EnsureNotErasedAsync` and returns a success no-op for an erased account
  (`PointsAwarder.cs`). Every points adapter, the Conference feedback events included, comes
  through the awarder, so that one check covers every award trigger below. Because it is a success,
  the integration-event adapters do not log their award-failed warning for it (they log on a failed
  award and never throw, `.../Points/IntegrationEventHandlers/SessionFeedbackSubmittedPointsHandler.cs`, `AttendeeCheckedInPointsHandler.cs`).
- The awarded `Points` value is snapshotted onto the entry at award time (`PointsEntry.cs`), so the
  ledger records what a rule was worth then.
- A duplicate is success, not failure: the pre-check returns `Result.Success()` (`PointsAwarder.cs`)
  and a lost race is caught and also returns success.

Award triggers come from three different mechanisms, chosen per event source:

| Activity | Trigger | Subject key | Delivery |
|---|---|---|---|
| `EventCheckIn` (25) | `AttendeeCheckedIn`, event scope | `event:{id}` | Outbox integration event |
| `SessionCheckIn` (10) | `AttendeeCheckedIn`, session scope, first check-in of its time slot | `session:{id}` | Outbox integration event |
| `SessionFeedback` (15) | `SessionFeedbackSubmitted` | `session:{id}` | Outbox integration event |
| `EventFeedback` (15) | `EventFeedbackSubmitted` | `event:{id}` | Outbox integration event |
| `QuestionAsked` (5) | `SessionQuestionChanged`, `Added` only | `session:{id}` | In-module domain event |
| `SponsorVisit` (20) | `AttendeeCheckedIn`, sponsor scope | `sponsor:{id}` | Outbox integration event |

The three `AttendeeCheckedIn` rows are one method mapping wire scope onto an earn rule
(`.../Points/IntegrationEventHandlers/AttendeeCheckedInPointsHandler.cs`, sponsor branch; `PointsActivityType.SponsorVisit = 6`). The `SessionCheckIn` row carries one extra check
before the award (`HandleScopedAsync`): session points are awarded **once per time slot**,
so a session check-in preceded by an earlier check-in to a different, overlapping session of the same
event earns nothing. The rule is stated once, in
`.../CheckIns/Services/SessionTimeSlotPoints.cs`: "earlier" is decided from the committed rows
(`CheckedInOn`, then id), never from handling order, so concurrent or out-of-order events still give
the slot's points to its earliest check-in, and Conference answers only which sessions overlap. It
applies to every session check-in, door scans included, and never to event or sponsor awards
(`AttendeeCheckedInPointsHandler.cs`). When Conference does not know the session the award
stands; any other lookup failure throws so the delivery is retried.
On this award path attendance is never affected, because the row was written before the event was
raised; the room self check-in below is the one path that asks the rule before writing.

Room self check-in has no rule of its own: it writes an ordinary session-scoped `CheckIn` through the
shared core (`.../CheckIns/UseCases/RecordRoomCheckIn/RecordRoomCheckInHandler.cs`, the scope
argument), so it earns the `SessionCheckIn` row above under the same time-slot rule, which it
asks in advance to tell the attendee.

`AttendeeCheckedIn` (`.../Engagement.Shared/CheckIns/IntegrationEvents/AttendeeCheckedIn.cs`) is
raised inside `CheckIn.Create` (`CheckIn.cs`), so the outbox captures it in the same transaction
as the row (ADR-003), and it carries `Scope` as a **string** so a new scope stays additive.
`SponsorId` proved that: it was added as an optional last parameter, so consumers keep
deserializing payloads that predate it. It is ADC's first broker self-consumption: the Engagement
service both publishes and consumes it
(`.../Services/MMCA.ADC.Engagement.Service/Program.cs` for the reasoning). `AddBrokerMessaging`
(`Program.cs`) is handed `EngagementBrokerConsumers.Register`, whose
`RegisterIntegrationEventConsumer<T>` calls register six consumers on the host's one queue
(`.../Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs`, the queue):
the four on this surface (`AttendeeCheckedIn`, the two feedback events, `UserDeleted`) plus `UserRegistered` and `UserEmailVerified`, which drive ticket
linking rather than points.

The two feedback events are new to the Conference module
(`.../Conference.Shared/Sessions/IntegrationEvents/SessionFeedbackSubmitted.cs`, `.../Conference.Shared/Events/IntegrationEvents/EventFeedbackSubmitted.cs`) and are raised on the
**answer-create path only**, never on the BR-107 upsert-update path. The aggregates raise them:
`Session.SubmitFeedbackAnswer` (`.../Conference.Domain/Sessions/Session.Feedback.cs`) and
`Event.SubmitFeedbackAnswer` (`.../Conference.Domain/Events/Event.Feedback.cs`) each add the answer and,
when that succeeds, raise one event for it. Their only callers are the two batch handlers,
`BatchAddSessionQuestionAnswersHandler.cs` and `BatchAddEventQuestionAnswersHandler.cs`, which call them
for a new answer only; a changed answer goes through `UpdateSessionQuestionAnswer` or
`UpdateEventQuestionAnswer`, which announce no feedback.
No single-answer add handler exists. One feedback form therefore produces one event per newly
created answer row, and the shared subject key collapses them to one award.

`QuestionAsked` rides the existing in-module `SessionQuestionChanged` domain event, filtered to
`DomainEntityState.Added` (`.../Points/DomainEventHandlers/SessionQuestionSubmittedPointsHandler.cs`),
keyed by session rather than by question.

### The leaderboard is opt-in, and opting in is a row
`LeaderboardOptIn` (`.../Engagement.Domain/Points/LeaderboardOptIn.cs`) holds `UserId` and a
`DisplayName` snapshot, resolved server-side from the caller's token claims rather than accepted from the
request body (`ResolveDisplayName` in `SetLeaderboardParticipationHandler.cs`, which reads the name through MMCA.Common's
`FindDisplayName`, `MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`: `ClaimTypes.Name`, then `name`, then
`unique_name`, a blank value counting as absent; the request carries only `Participate`, `.../Engagement.Shared/Points/SetLeaderboardParticipationRequest.cs`, dispatched at `SetLeaderboardParticipationHandler.cs`).
Opting out soft-deletes the row (`LeaveAsync`, `active.Delete()`) and rejoining
reactivates it (`JoinAsync`, the reactivation, the BR-135 pattern), so nobody's name is on the board without a
live opt-in. A concurrent opt-out that loses the rowversion check to an identical one is a success,
since being off the board is what was asked. A join from an erased account's
still-valid token is refused before anything else, by the same `ErasedUserGuard` the self-service
check-ins use, which returns `Forbidden` `Engagement.AccountErased`
(`.../Engagement.Application/ErasedUsers/ErasedUserGuard.cs`). The `ErasedUser` record
it checks is written during the same `UserDeleted` delivery that erases the name
(`.../SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs`), so
once erasure has finished that is the code an erased account's rejoin gets. A row whose name was
erased is also terminal on its own: when no `ErasedUser` record exists, rejoining it returns
`Forbidden` `Points.AccountErased` instead of reactivating, a backstop behind the guard. A join that loses a race to a concurrent
identical join (a unique-index violation on the insert path, or a concurrency conflict on the
reactivate path) is treated as the already-on-board success (`IsLostJoinRace`, catch filter). Erasure is a separate, irreversible promise: `EraseDisplayName()` (`LeaderboardOptIn.cs`, which the type's `IAnonymizable.Anonymize()` runs)
overwrites the published name in place when the account behind it is erased, and it is driven by the
`UserDeleted` broker consumer, `UserDeleted` -> `UserDeletedPointsHandler` (`EngagementBrokerConsumers.cs`, the mapping documented at `Program.cs`, the `UserDeleted` line), because the published
name lives in the Engagement database, beyond the reach of the Identity-side erasure. It is not the only
such data: the same consumer also runs the bookmark, session-question, poll-vote, badge and
ticket erasure handlers (`Program.cs`, which labels the last one "ticket (anonymize-then-unlink)"; the erasure
rationale there lists the linked tickets with the other rows). `UserDeletedTicketHandler` does more than
unlink: in one pass and one save it anonymizes every linked ticket's holder fields (`Ticket.Anonymize`)
and then clears the link, reading past the soft-delete filter so a deleted roster row stops naming the
erased person too (`.../Tickets/IntegrationEventHandlers/UserDeletedTicketHandler.cs`).
`UserDeletedBadgeHandler` deletes the attendee badge for the same reason,
its per-user credential being out of Identity's reach
(`.../CheckIns/IntegrationEventHandlers/UserDeletedBadgeHandler.cs`). The opt-in row itself survives (anonymize-in-place,
ADR-005). `GetLeaderboard`
(`.../Points/UseCases/GetLeaderboard/GetLeaderboardHandler.cs`) reads only opted-in users' entries, asks the database for one grouped `SUM` per attendee rather than reading the ledger rows
(`SumByAsync`, filtered to the opted-in ids), then orders by total and display name and assigns distinct sequential ranks.

`Engagement.CheckIn` and `Engagement.Points` are feature flags enforced with `[FeatureGate]` at the
controllers (`CheckInsController.cs`, `PointsController.cs`, ADR-031), and the two self-service
surfaces added two more, gated per action rather than per controller so each printed artifact can be
retired on its own: `Engagement.SponsorVisits` (`.../Engagement.Shared/EngagementFeatures.cs`) and
`Engagement.RoomCheckIn`. GDPR export is extended in the
same pass: `user_engagement_export.proto` gains `points_entries`, `leaderboard_opt_in` and
`leaderboard_display_name` plus an `EngagementPointsEntryExportItem` message; the
check-in history followed as `check_ins = 6` with an `EngagementCheckInExportItem` message carrying scope, event, session and sponsor. The same contract now also carries
`poll_votes = 7` and `question_upvotes = 8`
and `tickets = 9` (message `EngagementTicketExportItem`), which belong to the
live-poll, question-upvote and ticket-roster features rather than to this record.

## Rationale
- **An opaque credential makes the server the only interpreter.** A JWT or HMAC badge would verify
  offline, but the scanning device is online by necessity (it has to write a check-in row), so offline
  verification buys nothing. What it costs is real: a signed token is self-describing, so a screenshot
  leaks whatever claims it carries; it cannot be revoked without a revocation list, which is a second
  store; and it is long, which makes a denser QR that is harder to read off a dim phone screen. A GUID is
  short, meaningless to anyone holding it, and revoked by one `Regenerate()`.
- **Scanning direction decides who can cheat.** A code posted at a room door is a photograph away from
  remote check-in by anyone in the building or on social media. Making the organizer's device the scanner
  moves the trust to a person holding a permission, and the record of who scanned lands on every row.
  That is why the organizer scan remains the primary path, and it is unchanged.
  *Amended 2026-08-14:* ADC now also ships the other direction, as a bounded exception rather than a
  reversal. Sponsor booth visits and room self check-in are printed QRs the attendee scans, so the code
  **is** shareable and the argument above applies to them in full. What changed is that the exposure is
  now priced instead of avoided: the once-per-subject filtered unique index caps a leaked sponsor link at
  one award per attendee (`CheckInConfiguration.cs`), the award is a single per-sponsor grant
  and zero-able mid-conference (`PointsSettings.cs`), each surface has its own kill switch
  (`EngagementFeatures.cs`), and the row still records both parties even when they are the
  same person (`CheckIn.cs`), so a self-recorded row is identifiable as one rather than
  indistinguishable from an organizer scan. Both flags ship on
  (`.../MMCA.ADC.Engagement.Service/appsettings.json`), so the exception is live, not dormant.
  Those values are defaults: the service layers stored overrides over them
  (`AddReloadableFeatureFlags`, `.../MMCA.ADC.Engagement.Service/Program.cs`, ADR-031), so
  turning either off is a configuration change or a runtime override, set with `features:manage`
  through `Admin/Engagement/FeatureFlags`
  (`.../Engagement.API/Controllers/AdminFeatureFlagsController.cs`) with no new revision. Either
  one restores the original posture for that surface.
- **Session-first respects the product that already owns the door.** TicketLeap is the system of record
  for admission, and a second arrival check-in would create a disagreement rather than a capability. The
  scope enum leaves event check-in modelled and available without ADC asserting ownership of it.
- **One aggregate with a scope beats two aggregates that differ by a nullable column.** Splitting
  `EventCheckIn` and `SessionCheckIn` would duplicate the factory, the integration event, the idempotency
  rule, the query surface and the migration for a distinction that a single enum expresses. The filtered
  unique indexes give each scope its own exact constraint anyway.
- **The anti-farming rule and the idempotency rule are genuinely the same rule.** "Award this user once
  for this subject" is what makes a redelivered broker message safe and what makes a fifth question worth
  nothing. Expressing it once, as a unique index, means the two cannot drift apart, and the database is
  the arbiter rather than handler code. The one rule the index cannot express is session check-in's
  once per time slot, because "overlapping" is a schedule fact Conference owns: that rule lives in
  handler code (`SessionTimeSlotPoints`), whose overlap predicate is stated once and asked by both the
  award and the room response. The two callers do not share everything around it: the award lets a
  Conference NotFound stand (`AttendeeCheckedInPointsHandler.cs`) while the room path fails
  the request on any lookup failure (`RecordRoomCheckInHandler.cs`), and the room path asks
  at the request instant while the stored row takes a later clock read
  (`CheckInProcessor.cs`), so under concurrent check-ins the room's `EarnsPoints` is a prediction
  the eventual award can contradict. As a points rule it only ever withholds an award the index
  would otherwise allow. The index remains the arbiter for idempotency.
- **ADC-local is the honest place for the ledger today.** Moving it to MMCA.Common now would add a public
  API surface and a lockstep release obligation (ADR-016) for a single consumer, and the shape of a second
  consumer is guesswork until Store actually needs loyalty. The cost of waiting was paid up front instead:
  the awarding vocabulary carries no conference nouns and the subject key is an opaque string, so the move
  is a project relocation rather than a redesign.
- **Opt-in is the only defensible default for a leaderboard.** A ranked list of names is a publication of
  who attended what. Snapshotting the display name at opt-in additionally keeps the board query out of
  Identity, so the reward surface does not become a second read path onto user records.
- **Points are earned by facts the system already publishes.** Check-in, feedback and question-asked are
  events that exist for their own reasons; the ledger is a consumer of them, so gamification adds no new
  write path to the features it rewards.

## Trade-offs
- **The badge credential is a bearer value.** Anyone who photographs an attendee's screen can be checked
  in as that attendee. The mitigations are that a badge scan is organizer-side, that every row records who
  scanned, and that `Regenerate()` invalidates a leaked code, but the value itself carries no proof of
  possession.
- **`QuestionAsked` is at-most-once and says so.** It rides an in-process domain event dispatched after
  commit, so a crash in that window loses one five-point award and nothing else: no question is lost
  and no total is corrupted (`SessionQuestionSubmittedPointsHandler.cs`). The award additionally
  runs through MMCA.Common's `BestEffort.ExecuteAsync` (ADR-096), so a failing award never
  fails the question that already committed: a thrown award is logged as a Warning and counted on
  `besteffort.dispatch.failed`, and only the caller's own cancellation is rethrown
  (`MMCA.Common.Application/Services/Resilience/BestEffort.cs`). Only that pre-dispatch crash
  is silent; every path that declines to award logs it, at a level matching how surprising it is.
  Promotion to an integration event is a one-file change per side, deliberately deferred: five points
  do not justify an outbox row per question.
- **Turning the points game off drops awards rather than deferring them.** `[FeatureGate]` sits on the
  controllers and the two self-service actions, and no Engagement handler implements `IFeatureGated`,
  but `Engagement.Points` also reaches the ledger: `PointsSwitch` reads it at the one write path every
  award shares (`PointsAwarder.cs`), so with the game off the points API answers
  404 (`PointsController.cs`) and the event consumers write nothing (`EngagementFeatures.cs`).
  No UI page reads the flag: the points pages still route and render, and only their API calls get
  404. Turning the game back on
  never reveals points earned while it was off, which is what "off" means to an organizer, and the
  price is that activity during that window earns nothing retroactively.
- **Rule values are snapshotted, so history is mixed-rate.** Changing `SessionCheckIn` from 10 to 15 does
  not restate earlier entries, which is right for an audit ledger and confusing on a leaderboard where two
  attendees with identical activity can hold different totals.
- **Duplicate-key detection is an injected framework concern, not module code.** The Application layer
  references neither EF Core nor SqlClient, so it cannot read a provider error number itself. It asks
  someone who can: `IUniqueConstraintViolationDetector`
  (`MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IUniqueConstraintViolationDetector.cs`) is
  constructor-injected into the handlers on this surface that can lose an insert race, so `PointsAwarder`
  (catch filter), `SetLeaderboardParticipationHandler` (catch filter, the detector call, alongside `IConcurrencyConflictDetector`) and
  `GetOrCreateMyBadgeHandler` (catch filter) classify one way rather than three; other Engagement
  handlers outside this record inject it the same way (`CreateBookmarkHandler.cs`, `CastVoteHandler.cs`, `ToggleUpvoteHandler.cs`). The check-in write path reaches the same
  detector without injecting it: `CheckInProcessor` classifies its lost insert race through
  `unitOfWork is IUniqueConstraintViolationDetector` (`CheckInProcessor.cs`), which MMCA.Common's
  `UnitOfWork` implements (`MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs`). The registered
  implementation walks the inner exception chain and classifies each link by **provider code first**
  (`MMCA.Common.Infrastructure/Persistence/SqlServerUniqueConstraintViolationDetector.cs`):
  SQL Server error numbers 2601 and 2627, SQLite extended result codes 2067
  and 1555, and the provider-neutral SQLSTATE 23505 that PostgreSQL reports. Only
  then does it fall back to the message text "duplicate key" or "UNIQUE constraint failed", and that fallback runs on every link the code did not classify, whatever the
  engine: a `SqlException` carrying another number, or a `SqliteException` or other `DbException`
  whose code is not 2067, 1555 or 23505, still classifies when its message carries either text. The
  type summary's SQL Server paragraph and the inline comment say so, but its
  other-engine paragraph still says the fallback runs only for a link that carries no code, so the documentation gap is narrowed to non-SQL-Server engines, not closed. The fallback
  is provider-dependent string matching, kept because a wrapper (a retry decorator re-throwing its own
  type, a test double) carries the code nowhere but the message. The pre-check makes the
  whole path rare, not hot.
- **The leaderboard total is a database `SUM`, so ordering is the part that stays in memory.**
  `GetLeaderboardHandler` pushes the aggregation down (`SumByAsync`) and one grouped total
  comes back per opted-in attendee rather than every ledger row. What still runs in the handler is the
  ordering, the `Take` and the rank assignment, bounded by the opt-in population rather
  than by the size of the ledger. The remaining wrinkle is a type one: points are stored as `int` and
  the grouped sum speaks `decimal`, so the selector widens implicitly and the total narrows back on
  the way out.
- **Broker self-consumption for an in-service concern.** `AttendeeCheckedIn` is published and consumed by
  the same Engagement service, so an in-service award takes a broker round-trip. That is the price of
  keeping the award path identical to the cross-module ones (feedback arrives from Conference) and of
  leaving Engagement extractable, but it is a real hop for a local fact.
- **A once-per-subject rule caps engagement as well as farming.** The second question an attendee asks in
  a session earns nothing, which is the anti-farming rule working as designed and also a small
  disincentive at exactly the moment a room is warming up. Session check-in is capped harder, at once
  per time slot: an attendee who moves from one overlapping talk to another is checked in to both and
  earns points for the first only. The award also takes a cross-service Conference read, so a
  Conference outage delays session awards rather than granting them: the handler throws and the
  delivery runs MMCA.Common's bounded retry and redelivery schedule (5 in-process retries, `MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`, at exponential intervals from 1 to
  30 seconds, then redeliveries after 60, 600
  and 3600 seconds, the framework default that applies when no intervals are configured; a transport declares
  only an upper bound on the redelivery delay, not a schedule
  (`Messaging/Transports/IBrokerTransport.cs`), and ADC's Service Bus transport declares none, `MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`), and an
  outage that outlasts it dead-letters the award for an operator replay.
- **The export carries the activity as a number.** `activity_type` is an `int32` rather than a proto enum
  (`user_engagement_export.proto`, with the reasoning), because proto3 forces a zero member
  and 0 is reserved as "unset" on the C# side, so a reader of the raw export sees `3` rather than
  `SessionFeedback`. The check-in export item repeats the trade for `scope`.

## Revision (2026-10-01)
One content fact changed and is corrected in place in the Decision: a fourth handler raises the
feedback events. The event-side batch path, `BatchAddEventQuestionAnswersHandler.cs`, emits one
`EventFeedbackSubmitted` per newly created answer exactly as the session-side batch path does
(`BatchAddSessionQuestionAnswersHandler.cs`), so the create-path-only rule and the
one-award-per-subject collapse hold at all four raise sites. No decision or rationale changed. The
remaining edits are citation refreshes after files moved into feature subfolders
(`Engagement.Shared/CheckIns/Badges/`, `Engagement.UI/Pages/CheckIns/`, `EntityConfiguration/CheckIns/` and `EntityConfiguration/Points/`, and MMCA.Common's
`Interfaces/Infrastructure/Persistence/IUniqueConstraintViolationDetector.cs`) and line shifts in
`CheckInsController.cs`, `EngagementFeatures.cs`, `RecordRoomCheckInHandler.cs`,
`CheckInScan.razor(.cs)`, `SetLeaderboardParticipationHandler.cs`, the two single-answer feedback
handlers and the Engagement service `Program.cs`.

## Revision (2026-10-06)
Content corrections, made in place; no decision or rationale changed:
- The `QuestionAsked` award no longer has a hand-written CA1031-suppressed catch: it runs through
  MMCA.Common's `BestEffort.ExecuteAsync` (ADR-096), which logs a Warning, counts
  `besteffort.dispatch.failed` and rethrows only the caller's cancellation. The best-effort semantics
  are unchanged.
- The `/check-in` scan loop now reports a non-badge QR to the operator as a `NotABadge` outcome before
  continuing, rather than discarding it silently; the page's role attribute uses the
  `RoleNames.Organizer` constant.
- `SetLeaderboardParticipationHandler` refuses to reactivate an erased opt-in (`Points.AccountErased`)
  and also classifies a lost reactivation race through `IConcurrencyConflictDetector`.
- `IUniqueConstraintViolationDetector` is no longer injected into only three handlers; the
  Trade-offs passage now names the other Engagement handlers that inject it (outside Engagement, Conference's `CreateSessionHandler.cs` injects it too).
- The GDPR export contract gained `poll_votes` and `question_upvotes`, noted in the Decision.

Every path:line anchor in the live sections was re-verified against current source and refreshed
(`Program.cs`, `SetLeaderboardParticipationHandler.cs`, `SessionQuestionSubmittedPointsHandler.cs`,
`CheckInScan.razor(.cs)` and `user_engagement_export.proto`).

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale, behavior or count changed: the Engagement service
still self-consumes `AttendeeCheckedIn` through the broker, registers the same four consumers inside
`AddBrokerMessaging`, and drives the leaderboard display-name erasure from `UserDeleted`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the
ADC-local ledger, broker self-consumption with the same four consumers, and the opt-in leaderboard are
unchanged. Session check-in points moved from once per session to once per time slot, and the Decision,
Rationale and Trade-offs are amended in place for it.

1. Session check-in points are awarded once per time slot: `AttendeeCheckedInPointsHandler` skips the
   award when an earlier, overlapping check-in to another session of the same event exists
   (`AttendeeCheckedInPointsHandler.cs`), the rule stated once in
   `SessionTimeSlotPoints.cs`. A Conference NotFound lets the award stand
   (`AttendeeCheckedInPointsHandler.cs`); any other failure throws so the delivery retries
   (`AttendeeCheckedInPointsHandler.cs`). The Decision table row, the award prose, the
   "same index" Rationale bullet and the once-per-subject Trade-off now say so.
2. The room self check-in asks the same rule before it writes and returns `EarnsPoints` and
   `PointsPaused` (`RecordRoomCheckInHandler.cs`); a Conference failure there fails
   the request before the write, so on that path the rule's read can
   refuse attendance, and the Decision no longer says the check-in is recorded either way. The
   Rationale bullet now says only the overlap predicate is shared: the two callers differ on NotFound
   and on the instant they ask at (`RecordRoomCheckInHandler.cs`, `CheckInProcessor.cs`).
3. `CheckInProcessor` catches a lost insert race, re-reads the winner and answers already recorded
   (`CheckInProcessor.cs`), classifying through the `UnitOfWork` cast to
   `IUniqueConstraintViolationDetector` (`MMCA.Common.Infrastructure/Persistence/UnitOfWork.cs`);
   the Trade-offs list of insert-race handlers now names it.
4. The third `[HasPermission]` on `CheckInsController` is on the `GET stats` read, not a
   write, and all four POST actions carry `[Idempotent]`.
5. An absent `Points` entry does not disable a rule: the section binds without validation
   (`Source/Services/MMCA.ADC.Engagement.Service/Program.cs`), so a missing key keeps its
   property default (`SessionCheckIn` 10 at `PointsSettings.cs`); only a configured value of 0 or
   below is the kill switch (`RecordRoomCheckInHandler.cs`). The "Zero disables a rule" bullet and
   the `PointsPaused` prose are corrected.
6. A Conference outage delays a session award only for as long as MMCA.Common's bounded retry and
   redelivery schedule lasts (`MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`); past it the award dead-letters. The once-per-subject Trade-off now says so.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the
ledger index, the once-per-time-slot rule, broker self-consumption with the same four consumers, and
the opt-in leaderboard are unchanged; the `Points` section still binds without validation, so an
absent entry keeps its default and 0 is the kill switch. Items 1 to 3 add facts the Decision
omitted (item 3 also corrects its claim that the published name is the only personal data out of
Identity's reach), and item 4 restates the Trade-offs retry and redelivery schedule.

1. Both self-service check-ins refuse an erased account's still-valid token
   (`RecordRoomCheckInHandler.cs`, `RecordSponsorVisitHandler.cs`) and an unpublished event
   (`RecordRoomCheckInHandler.cs`, `RecordSponsorVisitHandler.cs`), the latter shown as a
   `NotPublished` state on the room page (`Pages/CheckIns/Rooms/RoomCheckIn.razor`); badge minting
   applies the same erased-account guard (`GetOrCreateMyBadgeHandler.cs`).
2. `LeaveAsync` treats a concurrent opt-out that loses the rowversion check as success
   (`SetLeaderboardParticipationHandler.cs`).
3. The `UserDeleted` consumer runs the bookmark, session-question, poll-vote and badge erasure
   handlers as well as the display-name one (`Program.cs`), and `UserDeletedBadgeHandler`
   deletes the attendee badge because its credential is also beyond the Identity-side erasure
   (`UserDeletedBadgeHandler.cs`), so the Decision no longer calls the published name the one
   piece of personal data out of Identity's reach.
4. The 5 retries before redelivery are in-process `UseMessageRetry` attempts at exponential
   intervals from 1 to 30 seconds (`MessageBusSettings.cs`), not immediate ones.
   The redelivery default of 60, 600 and 3600 seconds is now the framework default
   (`MessageBusSettings.cs`) that applies when no intervals are configured and the
   transport declares none; ADC's Service Bus transport declares none.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the ledger index,
the once-per-time-slot rule, broker self-consumption with the same four consumers (`AttendeeCheckedIn`,
`SessionFeedbackSubmitted`, `EventFeedbackSubmitted`, `UserDeleted`), and the opt-in leaderboard are
unchanged. Items 1 and 2 add erased-account guards the Decision omitted.

1. `PointsAwarder` awards nothing to an erased account: after the rule check it runs
   `ErasedUserGuard.EnsureNotErasedAsync` and returns a success no-op
   (`Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/Services/PointsAwarder.cs`),
   so one check covers every points adapter, the Conference feedback events included. The Decision
   gains an "An erased account earns nothing" bullet.
2. `SetLeaderboardParticipationHandler.JoinAsync` refuses a join from an erased account before
   anything else (`SetLeaderboardParticipationHandler.cs`) with `Engagement.AccountErased`
   (`ErasedUserGuard.cs`), so the terminal `Points.AccountErased` row check is now a
   backstop for an erased row with no `ErasedUser` record. The leaderboard paragraph now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the ledger index,
the once-per-time-slot rule, broker self-consumption of `AttendeeCheckedIn`, the `Points` binding without
validation and the opt-in leaderboard are unchanged. Items 1 to 4 correct content in place.

1. The Engagement service registers six broker consumers, not four. `AddBrokerMessaging`
   (`Source/Services/MMCA.ADC.Engagement.Service/Program.cs`) is handed
   `EngagementBrokerConsumers.Register`, which adds `UserRegistered` (on its own named queue, `EngagementBrokerConsumers.cs`) and `UserEmailVerified` for ticket linking
   beside the four on this surface. The Decision now says so.
2. The `UserDeleted` consumer also runs the ticket erasure handler
   (`Program.cs`; `Engagement.Application/Tickets/IntegrationEventHandlers/UserDeletedTicketHandler.cs`),
   which anonymizes the holder fields of every linked ticket (soft-deleted rows included) and clears
   the link in one save, so six handlers run on that one consumer. The erasure rationale at
   `Program.cs` does not list tickets.
3. The GDPR export contract also carries `tickets = 9` (`user_engagement_export.proto`, message), which belongs to the ticket roster rather than to this record; the Decision names it.
4. The duplicate-key detector's text fallback runs for every link in the chain the error number did
   not classify, a `SqlException` with another number included
   (`MMCA.Common.Infrastructure/Persistence/SqlServerUniqueConstraintViolationDetector.cs`); the Trade-offs no longer say it applies only to a non-`SqlException` link, and name
   the conflict with the detector's own comments as a gap.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-01)
Re-verified against current ADC source. The opaque credential, the scoped `CheckIn` aggregate, the
ledger index and the points model are unchanged. Two surfaces were added.

1. **A badge can be reissued.** `AttendeeBadge.Regenerate()`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Badges/AttendeeBadge.cs`) is
   reachable over HTTP. `POST my-badge/regenerate` on `CheckInsController` lets the attendee reissue
   their own credential and answers 200 with the new badge
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/CheckInsController.cs`);
   `POST badges/{userId}/regenerate` does it for an attendee under `engagement:checkin:manage` and
   answers 204. Both are `[NonIdempotent]`, since each call rotates the
   credential and revokes the previous one. Both handlers share `BadgeRegeneration.RegenerateAsync`
   (`.../Engagement.Application/CheckIns/UseCases/RegenerateBadge/BadgeRegeneration.cs`), which
   refuses an erased user (`ErasedUserGuard`) and a badge never issued before it
   calls `Regenerate()`.
2. **Every room carries a check-in code.** `Room.Create` issues one
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Events/Room.cs`, `RotateCheckInCode`), and `Event.AddRoom` builds its room through it
   (`.../Conference.Domain/Events/Event.cs`, `Room.Create`); the
   `20261201170154_BackfillRoomCheckInCodes` migration gives rooms created before then a code
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20261201170154_BackfillRoomCheckInCodes.cs`).
   `Room.AcceptsCheckInCode` (`Room.cs`) always refuses a wrong code; a request with no code,
   or a room with no code, is accepted only while `RoomCheckInSettings.RequireCode` is off, and that
   setting defaults to `false`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/Rooms/RoomCheckInSettings.cs`).

## Revision (2026-12-06)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the ledger index,
the once-per-time-slot rule, broker self-consumption of `AttendeeCheckedIn` with the same six consumers, the
`Points` binding without validation and the opt-in leaderboard are unchanged. Items 1 to 7 correct content in
place, item 7 narrowing the 2026-11-23 detector gap.

1. **The points flag now reaches the ledger.** `PointsAwarder` reads every award through
   `PointsSwitch.GetAwardAsync`, which answers 0 for a rule configured to 0 or below and for every
   rule while `Engagement.Points` is off
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Points/Services/PointsSwitch.cs`; `PointsAwarder.cs`; `EngagementFeatures.cs`), so with the game off nothing is
   written. The "Zero disables a rule" bullet and the feature-flag Trade-off, which said the consumers
   keep accruing entries, are rewritten.
2. The room response's `PointsPaused` is also true with the game flag off, since it asks the same
   switch (`RecordRoomCheckInHandler.cs`). The controller's documentation of the pause
   still names only `Points:SessionCheckIn` at 0 (`CheckInsController.cs`).
3. Both self-service check-ins require a verified participant (a linked ticket or a confirmed email)
   through `IVerifiedParticipantGate.EnsureVerifiedAsync`, after the erased-account check and before
   the lookup (`RecordRoomCheckInHandler.cs`, `RecordSponsorVisitHandler.cs`), while
   `Engagement:RequireVerifiedParticipant` is on: false passes everyone (`VerifiedParticipantGate.cs`),
   and it defaults to true (`VerifiedParticipantSettings.cs`) and is set true in the Engagement
   service (`appsettings.json`). The room request carries the scanned room code when the QR has
   one (`RecordRoomCheckInHandler.cs`), and a wrong code, or a missing one for a room
   that has one while Conference requires it (`Room.cs`), answers `RoomCodeRejected`
   (`RecordRoomCheckInHandler.cs`), the room page's `CodeRejected` state
   (`RoomCheckIn.razor`).
4. `CheckInsController` has six POST actions: four `[Idempotent]` and
   the two `[NonIdempotent]` badge reissues; `[HasPermission]` sits on the scan,
   manual and organizer reissue writes and the stats read.
5. `PointsEntry.Create` raises no domain event (`PointsEntry.cs`); `PointsEntryChanged` no longer
   exists in ADC source.
6. Only the two batch handlers raise the feedback events
   (`BatchAddSessionQuestionAnswersHandler.cs`, `BatchAddEventQuestionAnswersHandler.cs`);
   the single-answer add handlers no longer exist, superseding the four raise sites of the 2026-10-01
   revision.
7. The duplicate-key detector classifies by provider code first for three providers: SQL Server 2601
   and 2627, SQLite extended codes 2067 and 1555, and SQLSTATE 23505
   (`MMCA.Common.Infrastructure/Persistence/SqlServerUniqueConstraintViolationDetector.cs`),
   with the text fallback after it on every link the code did not classify, whatever the engine. The summary's SQL Server paragraph and the inline comment now state that, but the summary's other-engine paragraph still says the fallback runs only for a link
   that carries no code, so the gap the Trade-offs named is narrowed to non-SQL-Server
   engines, not closed, and the passage is rewritten to say so. The feature-flag Trade-off also no
   longer says the pages answer 404: only the points API does (`PointsController.cs`).
   The Engagement service's erasure rationale now lists the linked tickets
   (`Source/Services/MMCA.ADC.Engagement.Service/Program.cs`), so the Decision no longer says
   it omits them. `LeaderboardOptIn` implements `IAnonymizable`, its `Anonymize()` running
   `EraseDisplayName()` (`LeaderboardOptIn.cs`). The 2026-11-23 revision's "own named
   queue" for `UserRegistered` does not hold: every subscription lands on the host's one queue
   (`EngagementBrokerConsumers.cs`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the ledger index,
the once-per-time-slot rule, the ADC-local ledger and the opt-in leaderboard are unchanged. Items 1 to 4
correct or complete content in place.

1. **Reading a badge and minting one are separate steps.** `GET /checkins/my-badge` runs
   `GetMyBadgeQuery` first (`CheckInsController.cs`) and dispatches `GetOrCreateMyBadgeCommand`
   only when the query answers NotFound and the caller is not in a "View as" session. A "View as" session with
   no badge to show gets 404 and never mints. The
   Decision no longer says the read itself is a command, nor that `/my-badge` never writes: the page
   can mint the badge on first load and reissue it (`MyBadge.razor.cs`), and what it never
   writes is a `CheckIn` row.
2. The scan, manual, organizer reissue and stats requests implement `IRequiresPermission`
   (`CheckInAttendeeCommand.cs`, `ManualCheckInCommand.cs`, `RegenerateAttendeeBadgeCommand.cs`, `GetAttendanceStatsQuery.cs`), so `engagement:checkin:manage` is enforced by the authorization
   decorator (`MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`) as well as by
   `[HasPermission]` on the endpoint.
3. `CheckInsController` and `PointsController` carry `[RefuseMachineClients]`
   (`CheckInsController.cs`, `PointsController.cs`), so a machine client's token is answered 403
   whatever its role (`MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs`).
4. The `Engagement.*` flag values in `appsettings.json` are defaults, not necessarily the effective
   state: `AddReloadableFeatureFlags` layers stored overrides over them
   (`Source/Services/MMCA.ADC.Engagement.Service/Program.cs`), and an organizer holding
   `features:manage` (`EngagementPermissionGrants.cs`) sets one through
   `Admin/Engagement/FeatureFlags` (`AdminFeatureFlagsController.cs`). The Rationale now says a
   self-service surface can be turned off either way.
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The opaque credential, the scoped `CheckIn` aggregate, the ledger index,
the once-per-time-slot rule, the create-path-only feedback award and the opt-in leaderboard are unchanged.
Items 1 to 3 correct content in place.

1. **The aggregates raise the feedback events.** `Session.SubmitFeedbackAnswer`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/Session.Feedback.cs`) and
   `Event.SubmitFeedbackAnswer` (`.../Conference.Domain/Events/Event.Feedback.cs`) raise
   `SessionFeedbackSubmitted` and `EventFeedbackSubmitted` after a successful add. The two batch handlers
   are their only callers and call them for new answers only, so there is still one event per newly
   created answer. This supersedes item 6 of the 2026-12-06 revision, which named the handlers as the
   ones that raise the events.
2. **The leaderboard name lookup is shared.** `SetLeaderboardParticipationHandler.ResolveDisplayName` calls
   `FindDisplayName` (`MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`) instead of holding its own
   three claim lookups. A blank claim counts as absent and the next claim type is tried; the join fails
   with `Points.DisplayNameUnavailable` only when none of the three carries a name.
3. The documentation of `PointsPaused` on `CheckInsController.RecordRoomCheckInAsync` names both causes,
   `Points:SessionCheckIn` at 0 and the `Engagement.Points` flag off. This supersedes the note in item 2
   of the 2026-12-06 revision that it names only the first.

## Related
[ADR-071](071-barcode-scanning-and-qr-display.md) (the framework halves this consumes: the QR component on
`/my-badge` and the scanner capability behind `/check-in`),
[ADR-003](003-outbox-dual-dispatch.md) (the outbox path `AttendeeCheckedIn` and the two feedback events
take, and the at-least-once delivery the unique index makes safe),
[ADR-021](021-consumer-inbox-idempotency.md) (the broker-dedup sibling; the points ledger's unique index is
a stronger, persisted form of the same guarantee),
[ADR-020](020-permission-based-authorization.md) (`engagement:checkin:manage` and
`engagement:points:view-overview` as capability grants rather than roles),
[ADR-031](031-feature-flag-management.md) (the four `Engagement.*` gates on this surface, including the
two per-action ones, and the 404-not-403 posture), [ADR-005](005-soft-delete-vs-erasure.md) (the GDPR
export the points ledger, the check-in history and the leaderboard opt-in now extend, and the
anonymize-in-place rule `EraseDisplayName()` follows).
