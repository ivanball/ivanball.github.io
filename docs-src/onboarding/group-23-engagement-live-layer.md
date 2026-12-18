# 23. ADC Engagement Live Layer (Real-Time Polls & Session Q&A)

**What this chapter covers.** This is the conference-day layer of the Engagement bounded context:
the features that only matter while an event is actually happening in the room. There are two of
them, and they share one shape. **Live polls**, [`LivePoll`](#livepoll)
(`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:17`), let an organizer or a session's speaker
open a multiple-choice question for the audience, collect votes in real time, and project a running
tally. **Session Q&A**, [`SessionQuestion`](#sessionquestion)
(`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs:20`), lets attendees submit
questions to a live session, upvote each other's, and lets a moderator approve, dismiss, or
mark-answered from a queue. Three Blazor surfaces read them: the event-wide
[`HappeningNow`](#happeningnow) board
(`MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor.cs:26`), the routed per-session
[`SessionLive`](#sessionlive) page (`.../Pages/SessionLive/SessionLive.razor.cs:28`), and the
speaker-facing [`PresenterView`](#presenterview) (`.../Pages/SessionLive/PresenterView.razor.cs:21`).
What makes the layer distinct from the rest of Engagement (the bookmarks and points of
[Group 22](group-22-engagement-module.md)) is that state changes must fan out to every open page
while the room is still looking at the screen, so the whole chapter is really about one transport
decision: how a vote cast on one phone lights up the tally on two hundred others.

That transport is the SignalR **hub-channel** push introduced by
**[ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)**, and it is
deliberately the *opposite* of the durable notification pipeline
([ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)) that the same hub also
carries. A durable notification writes a per-user inbox row and is worth finding minutes later; a
live tally is broadcast to whoever is looking right now and is worthless a second later, so it is
never persisted and carries no delivery guarantee. Everything in this chapter treats a channel event
as a **cache-invalidation hint over fetchable state**, not as the state itself: if a client connects
late and misses an event, its next fetch still shows the truth. That single design rule explains
most of the code you will read here.

## The two aggregates and their invariants

Both aggregates are sealed
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
subclasses that follow the framework's factory-plus-[`Result`](group-01-result-error-handling.md#result)
discipline (primer §2). `LivePoll` holds an `EventId`, an optional `SessionId` (null for an
event-wide poll, BR-230, `LivePoll.cs:23`), a question, its authored
[`LivePollOption`](#livepolloption) children, and a strict lifecycle `Status`
([`LivePollStatus`](#livepollstatus)): Draft to Open to Closed, no reopen (BR-221, guarded at
`LivePoll.cs:106-113` and `:136-143`). Its `Create` factory (`LivePoll.cs:63`) combines four checks
from [`LivePollInvariants`](#livepollinvariants) (`.../LivePolls/LivePollInvariants.cs:10`), and
`Open` / `Close` / `Delete` each guard their transition: an open poll cannot be deleted (BR-228,
`LivePoll.cs:197-204`), and a successful delete soft-deletes the options first and the root last,
combining every child failure with the root's own so a failing option cannot leave a half-applied
delete behind (`LivePoll.cs:206-210`). `SessionQuestion` holds a `SessionId`, a denormalized
`EventId` (copied from the session at submission and validated like every other id,
`SessionQuestion.cs:32-33`, `:99-103`), the submitter's `UserId` (never exposed on a DTO,
BR-238, `:35-36`), the text, a [`QuestionStatus`](#questionstatus)
(`Pending`/`Approved`/`Dismissed`), and an `IsAnswered` flag; `Approve` (`SessionQuestion.cs:136`),
`Dismiss` (`:160`), and `MarkAnswered` (`:183`) are the moderation transitions (BR-234), each
rejecting the no-op repeat, and `Create` refuses any initial status other than Pending or Approved
(`SessionQuestion.cs:107-114`).

The size limits themselves are worth a look, because they are declared **once, in the lowest layer
every consumer can reach**. `LivePollInvariants.QuestionMaxLength` is an alias for
[`LivePollDTO`](#livepolldto)`.QuestionMaxLength` (`LivePollInvariants.cs:13`), and the number, 200,
lives on the Shared DTO (`MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs:16`) alongside
`MinOptions` = 2 (`:22`) and `MaxOptions` = 10 (`:28`); option text caps at 100 on
[`LivePollOptionDTO`](#livepolloptiondto) (`.../LivePolls/LivePollOptionDTO.cs:14`), and question
text at 500 on [`SessionQuestionDTO`](#sessionquestiondto)
(`.../SessionQuestions/SessionQuestionDTO.cs:18`, aliased by
[`SessionQuestionInvariants`](#sessionquestioninvariants) at
`.../SessionQuestions/SessionQuestionInvariants.cs:13`). The domain enforces the rule, the UI caps
its input, and EF sizes the column
(`MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/LivePolls/LivePollConfiguration.cs:29`)
from the same constant, so the three can never drift apart. Option-text uniqueness is compared
case-insensitively (`LivePollInvariants.cs:57-64`).

The one design idea worth internalizing early is the **live-window snapshot**. When a poll is opened
(`LivePoll.Open`, `LivePoll.cs:104`, stamping `LiveWindowEndUtc` at `:125`) or a question is
submitted (`SessionQuestion.Create`, `:91`, taking the window end as a parameter at `:97`), the
event's live-window end is copied *onto* the aggregate. From then on the aggregate answers "is this
vote still allowed?" (`CanAcceptVote`, `LivePoll.cs:158`) or "is this upvote still allowed?"
(`CanAcceptUpvote`, `SessionQuestion.cs:216`) against its own snapshotted field, with **no
cross-service call per vote** (BR-224/BR-237). That matters because votes and upvotes are the
high-frequency operations; paying a gRPC hop on each one would not scale. The two aggregates part
ways on domain events. The poll lifecycle raises **none**: the open and close broadcasts are
enqueued by their command handlers instead (`LivePoll.cs:14`). The question, like the bookmark
aggregate, uses a **single** domain event carrying a
[`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) discriminator,
[`SessionQuestionChanged`](#sessionquestionchanged) (BR-60, raised at `SessionQuestion.cs:124`,
`:149`, `:173`, `:205`, `:249`), rather than separate per-transition events. Those domain events are
durable [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent)s captured by the outbox
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).

A vote and an upvote are themselves small aggregates, [`LivePollVote`](#livepollvote) and
[`SessionQuestionUpvote`](#sessionquestionupvote), each with a "one active row per (poll/question,
user)" rule enforced by a filtered unique index
(`.../EntityConfiguration/LivePollVoteConfiguration.cs:34-37`) and the same
reactivate-instead-of-reinsert dance (BR-225/BR-135) the bookmark module uses:
[`CastVoteHandler`](#castvotehandler) reads active and soft-deleted rows in one call, then updates a
live vote, revives a deleted one, or inserts a new one
(`MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs:98-126`), so a user
who changes their mind never piles up tombstones. [`ToggleUpvoteHandler`](#toggleupvotehandler) does
the mirror image and additionally refuses to let an author upvote their own question (BR-235,
`.../SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs:67-75`). The unique index is
also what settles a race between two *first* votes (or upvotes) from the same user: the loser's
insert fails on save, and both handlers recognize that through
[`IUniqueConstraintViolationDetector`](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector)
and treat it as success rather than a 409, because the caller has voted either way and the fresh
read that follows shows the state the winning request produced (M146, `CastVoteHandler.cs:66-72`,
`ToggleUpvoteHandler.cs:123-149`). The update-shaped races get the same treatment through
`IConcurrencyConflictDetector`: a quick re-vote that loses the row's concurrency check (L205,
`CastVoteHandler.cs:73-80`), two re-upvotes reactivating the same soft-deleted row, and two
concurrent un-upvotes of one active row all answer as the idempotent success the operation promises
(`ToggleUpvoteHandler.cs:150-168`). Before any of that, all three attendee writes (vote, upvote,
question) refuse an account Identity has already erased whose access token is still valid, through
the shared [`ErasedUserGuard`](group-22-engagement-module.md#eraseduserguard) (L207,
`CastVoteHandler.cs:35-38`, `ToggleUpvoteHandler.cs:36-40`,
`.../UseCases/Submit/SubmitQuestionHandler.cs:65-68`), and then admit only a verified participant
(a linked ticket or a confirmed email) through the live-scope gate (`CastVoteHandler.cs:40-43`,
`ToggleUpvoteHandler.cs:42`, `SubmitQuestionHandler.cs:70-74`); removing an upvote skips that
second check (`ToggleUpvoteHandler.cs:28-31`). Both tables are indexed for the way they are actually read: the
vote table carries a second `(LivePollId, OptionId)` index for the grouped tally
(`LivePollVoteConfiguration.cs:40`).

## The write path, and where the realtime broadcast actually happens

Each operation is a vertical slice under `Application/{LivePolls|SessionQuestions}/UseCases/{Op}/`.
The three lifecycle commands do not hand-roll their load-mutate-save sequence at all: they derive
from the framework's
[`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
and fill in four template hooks, `EntityId`, `RowVersion`, `MutateAsync`, and the post-save
`OnMutatedAsync` ([`OpenLivePollHandler`](#openlivepollhandler)
(`.../UseCases/Open/OpenLivePollHandler.cs:30-36`, `:39`, `:83-89`),
[`CloseLivePollHandler`](#closelivepollhandler) (`.../UseCases/Close/CloseLivePollHandler.cs:27-33`,
`:36`, `:66-71`), and [`ModerateQuestionHandler`](#moderatequestionhandler)
(`.../UseCases/Moderate/ModerateQuestionHandler.cs:23`, `:41-48`, `:51`, `:93-97`)). That base is
also where the ADR-035 concurrency token is applied: each handler's `RowVersion` override hands back
the token the caller stated, so a transition decided against a stale view fails the save
(`OpenLivePollHandler.cs:36`, `CloseLivePollHandler.cs:33`, `ModerateQuestionHandler.cs:48`). The
fourth poll command, [`DeleteLivePollCommand`](#deletelivepollcommand)
(`.../UseCases/Delete/DeleteLivePollCommand.cs:12`), rides the same base through
[`DeleteLivePollHandler`](#deletelivepollhandler) (`.../UseCases/Delete/DeleteLivePollHandler.cs:18-21`)
but carries no concurrency token and broadcasts nothing; its one extra hook is worth knowing. The
aggregate's `Delete` cascades the soft-delete only over the children actually loaded, so the handler
overrides `Includes` to load `Options` (`DeleteLivePollHandler.cs:24`); loading nothing would leave
option rows active under a soft-deleted poll, where the results builder and exports could still
reach them (`:13-16`). Its `MutateAsync` applies the shared [`LivePollAuthorization`](#livepollauthorization)
speaker-or-organizer check before calling `poll.Delete()` (`:30-49`), which is what lets a speaker discard a draft prepared for
their own session from the moderation panel
(`.../Pages/SessionLive/SessionLiveModerationPanel.razor.cs:250-259`). What
differs between slices, and what is worth studying, is how the **ephemeral broadcast** leaves the
process. There are three shapes in the code today, and the differences are deliberate.

The **hot paths raise a domain event and broadcast from the handler for it.** Casting a vote
(`CastVoteHandler.cs:21`) and toggling an upvote (`ToggleUpvoteHandler.cs:19`) publish nothing
themselves. The vote and upvote aggregates raise [`LivePollVoteChanged`](#livepollvotechanged) and
[`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged), and the matching domain-event
handlers, [`LivePollVoteChangedHandler`](#livepollvotechangedhandler)
(`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:38`) and
[`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler)
(`.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs:39`), rebuild the
fresh tally and hand a
[`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) to
[`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue)
(`LivePollVoteChangedHandler.cs:81-86`, `SessionQuestionUpvoteChangedHandler.cs:88`). Both
in-code rationales are worth reading (`LivePollVoteChangedHandler.cs:18-24`,
`SessionQuestionUpvoteChangedHandler.cs:19-23`): domain-event dispatch inside a transactional
command is deferred until after the commit and dropped on rollback, so clients are never told about
a vote that never persisted, and the request never awaits a gRPC publish, so a hung Notification
peer cannot add its latency to every upvote. Both handlers are singletons that open their own DI
scope (`LivePollVoteChangedHandler.cs:53`, `SessionQuestionUpvoteChangedHandler.cs:56`), and neither
hand-rolls a catch: the whole body runs inside
[`BestEffort`](group-03-querying-specifications.md#besteffort)`.ExecuteAsync`
(`LivePollVoteChangedHandler.cs:51`, `SessionQuestionUpvoteChangedHandler.cs:53`), the framework
helper that turns a failed side effect into exactly one Warning plus one increment of
`besteffort.dispatch.failed` while still rethrowing the caller's own cancellation. A broadcast path
that has quietly stopped working is therefore countable, not just loggable.

The two poll-lifecycle handlers show the same queue used **directly** from `OnMutatedAsync`:
`CloseLivePollHandler.EnqueueClosed` picks the session or event channel key, serializes a
[`LivePollClosedPayload`](#livepollclosedpayload), and calls `Enqueue`
(`CloseLivePollHandler.cs:82-96`) with no guard at all, because `Enqueue` cannot fail and the queue
never refuses an item (`.../Live/ILiveChannelPublishQueue.cs:23-30`); the only log left on that path
is the Information "live poll closed" line the base emits through `LogMutated`
(`CloseLivePollHandler.cs:62-63`). `OpenLivePollHandler` is identical in shape
(`OpenLivePollHandler.cs:99-111`). The two question command handlers keep a best-effort wrapper
around their enqueue block: [`SubmitQuestionHandler`](#submitquestionhandler)
(`SubmitQuestionHandler.cs:213-241`) and `ModerateQuestionHandler`
(`ModerateQuestionHandler.cs:114-166`) resolve the session channel key, serialize a small payload
record to JSON, and enqueue, and on the Pending side they enqueue a bare queue-changed signal with no
count read at all (`SubmitQuestionHandler.cs:228-238`, `ModerateQuestionHandler.cs:150-161`). Both
route through `BestEffort.ExecuteAsync` (`SubmitQuestionHandler.cs:214`,
`ModerateQuestionHandler.cs:146`), so a broadcast path that stopped working lands on the
`besteffort.dispatch.failed` meter, and both deliberately withhold the caller's cancellation token,
so an abandoned request cannot turn a saved question into a cancelled broadcast
(`SubmitQuestionHandler.cs:202-211`, `ModerateQuestionHandler.cs:106-112`). (Both summaries still
say the Pending branch reads a fresh count, at `SubmitQuestionHandler.cs:200-201` and
`ModerateQuestionHandler.cs:102-104`; the code below them reads none.) One detail in
`ModerateQuestionHandler` is worth copying: the action-to-payload switch is built *outside* the guard
(`:121-144`) so an unknown moderation action faults loudly as an `ArgumentOutOfRangeException`
(`:143`) instead of being swallowed as a missed broadcast.
[`CreateLivePollHandler`](#createlivepollhandler) broadcasts nothing at all and takes no queue in its
constructor (`.../UseCases/Create/CreateLivePollHandler.cs:20-24`): a poll is created as Draft and
there is nothing for an audience to see yet. Channel keys come from the two contract classes shared
by publisher and subscriber, [`LivePollChannel`](#livepollchannel) (`ForEvent` gives `event:1`,
`ForSession` gives `session:123`, both delegating to Common's
[`NotificationScopeKey`](group-10-notifications.md#notificationscopekey),
`MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:24-30`) and
[`SessionQuestionChannel`](#sessionquestionchannel); questions reuse the session key, so a session's
polls and questions ride one channel
(`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionChannel.cs:6-8`).

Two rules govern what is allowed on the channel. First, **broadcasts never carry per-user data**
(BR-229): the results broadcast is built with `userId: null` so `MyVoteOptionId` stays null
(`LivePollVoteChangedHandler.cs:73`), and the upvote broadcast carries only the fresh count
(`SessionQuestionUpvoteChangedHandler.cs:83`, payload record at
`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionUpvoteChangedPayload.cs:16-20`). Second, **question text never
rides the channel** (BR-238, `SessionQuestionChannel.cs:8-10`): even the approved payload
([`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload)) names only the question and
its session, because every page reloads its question list on a question event
(`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionApprovedPayload.cs:3-12`). When a
pending question is submitted or leaves the queue the channel carries a
`question.pending-count-changed` event whose payload is a bare signal with only the session id, no
count, and moderators reload their queue on it
([`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload),
`.../SessionQuestions/SessionQuestionPendingCountChangedPayload.cs:3-11`;
`SubmitQuestionHandler.cs:218-238`, `ModerateQuestionHandler.cs:150-161`). Both tally payloads
also carry a monotonic `TalliedAtTicks` marker, the UTC ticks stamped just *before* the counts were
read (L206, `.../LivePolls/Services/LivePollResultsBuilder.cs:60-64`,
`SessionQuestionUpvoteChangedHandler.cs:75`): broadcasts are computed at dispatch and enqueued
unordered, so a stale tally can arrive after a fresher one, and a client keeps the highest marker it
has applied and ignores a payload carrying a lower one
(`MMCA.ADC.Engagement.Shared/LivePolls/LivePollResultsDTO.cs:40-46`,
`SessionQuestionUpvoteChangedPayload.cs:10-15`).

Server-side guards round out the write path. The two hot paths cannot rely on a rowversion conflict,
because a vote only touches the `LivePollVote` row and never the poll row, so they add an explicit
TOCTOU re-check instead: the handler re-reads the aggregate immediately before saving and documents
the accepted millisecond residue (`CastVoteHandler.cs:58-60`, `:128-152`;
`ToggleUpvoteHandler.cs:100-105`, `:170-194`). Only the upvote-*on* path re-checks; clearing an upvote is
deliberately still allowed after a dismissal or after the window closes
(`ToggleUpvoteHandler.cs:98-99`). And question submission carries a spam cap: a user may hold at most
ten open (non-dismissed) questions per session (`SessionQuestionInvariants.cs:22`), so an
auto-approving event default cannot be used to flood the channel. Because the count and the insert
are not one atomic statement, the handler counts, decides, inserts, and saves inside a cross-replica
claim on (session, user) taken through Common's
[`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock) (`SubmitQuestionHandler.cs:150-195`,
key at `:114-116`). The claim is taken *after* the gRPC live-window lookup, so no lock is ever held
across a cross-service call, and released before the post-commit broadcast (`:138-140`); it lives 30
seconds as a crash backstop (`:50`), a submit waits at most 2 seconds for it (`:58`), and a submit
that cannot get the claim receives the same cap failure as one the count refused, so contention
never surfaces as a 500 (`:118-129`, `:159-162`). The handler states its one honest limit: a host
with no Redis configured falls back to the in-process lock, where exclusion is per replica again
(`:143-147`).

## One WebSocket, one publisher port, and a cross-service ingress

The transport itself is framework-owned (ADR-039, [Group 10](group-10-notifications.md)). The single
[`NotificationHub`](group-10-notifications.md#notificationhub) carries both durable notifications and
channel events on one connection, and the application-layer port
[`ILiveChannelPublisher`](group-10-notifications.md#ilivechannelpublisher) keeps the handlers
transport-free. Which implementation resolves tells you the deployment topology, the same
"resolvable everywhere, active only where configured" convention as the rest of the framework:
[`SignalRLiveChannelPublisher`](group-10-notifications.md#signalrlivechannelpublisher) group-sends
over the hub in a host that maps it, and
[`NullLiveChannelPublisher`](group-10-notifications.md#nulllivechannelpublisher) is the no-op default.
In ADC the twist is that the Engagement service does **not** map the hub (the Notification service
does), so Engagement's composition root replaces the registration with a **gRPC adapter**,
[`LiveChannelPublisherGrpcAdapter`](group-10-notifications.md#livechannelpublishergrpcadapter), that
forwards the pre-serialized JSON payload to the Notification service's
[`LiveChannelGrpcService`](group-10-notifications.md#livechannelgrpcservice) ingress, which then does
the real group send. The host states that as one `.Register(...)` step in its application-pipeline
builder (`MMCA.ADC.Engagement.Service/Program.cs:318`, rationale at `:238-245`), and the extension
behind that line does a `Replace`, not a `TryAdd`, so the adapter beats the framework's Null default
(`MMCA.ADC.Notification.Contracts/DependencyInjection.cs:49-58`, the `Replace` itself at `:48`). This
is exactly the "a host that does not map the hub can replace the registration with its own
transport" extension point ADR-039 anticipates, and it rides the
[ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed-endpoint gRPC
profile (Notification serves a dedicated `Http2`-only endpoint for this ingress alongside its
WebSocket endpoint). Because the payload is an opaque string at every hop, no serializer dependency
crosses the wire.

The queue between the handlers and that adapter is the part to understand before you trust the
latency story. `LiveChannelPublishQueue` is a bounded `System.Threading.Channels` channel of capacity
1024 with `FullMode = DropOldest` and `SingleReader = true`
(`MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs:35`, `:33-40`): under sustained
backpressure the *freshest* broadcast wins, which is the right trade for ephemeral data, and every
discard is counted and logged as a Warning through the channel's `itemDropped` callback (`:40`,
`:61-70`), because `TryWrite` under `DropOldest` can never report the drop itself (`:30-32`). The
single reader is
[`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor)
(`MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:32`), a `BackgroundService`
that resolves the scoped publisher per item (`:50-51`) and wraps each publish in `BestEffort` keyed
by the event name (`:45-46`), so a peer that stops accepting broadcasts is visible on the same meter;
a shutdown mid-publish stops the drain quietly (`:60-65`). FIFO through one reader is what preserves
per-session event ordering (`:13-14`).

On the browser side, [`NotificationHubService`](group-15-common-ui-framework.md#notificationhubservice)
(Common, [Group 15](group-15-common-ui-framework.md)) owns the one connection and exposes
`JoinChannelAsync` / `LeaveChannelAsync` / a **multicast** `OnChannelEvent` subscription, and it
re-joins every tracked channel on reconnect (SignalR group membership does not survive an automatic
reconnect). None of the three pages talks to it directly: each holds a
[`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription) helper that owns
the join, the multicast handle, the already-joined flag, and the teardown as one disposable unit
(`SessionLive.razor.cs:74`, `:209-213`, `:396`; `HappeningNow.razor.cs:59`, `:156-160`, `:387`;
`PresenterView.razor.cs:59`, `:166-170`, `:261`). The join is deliberately **not** `firstRender`-gated:
the first render fires at the first `await` of the load while the session (or live event) is still
null, so a `firstRender`-only join never attached; the subscription's `IsJoined` doubles as the
already-joined guard, and the `RendererInfo.IsInteractive` check keeps the prerender pass and the
bUnit suite from dialing the hub (`SessionLive.razor.cs:196-201`, and the same reasoning at
`HappeningNow.razor.cs:143-147` and `PresenterView.razor.cs:154-159`). On the two session pages a
route change resets the session and leaves the old channel, so the first render after the new
session loads joins the new one (`SessionLive.razor.cs:197-199`). Each page also
hands the subscription a reconnect callback, so a restored hub connection re-reads what the page
missed while it was down, once per connection: `SessionLive` re-syncs through
`ResyncAfterReconnectAsync`, `HappeningNow` reloads its polls, and `PresenterView` reloads its view
(`SessionLive.razor.cs:204-211`, `HappeningNow.razor.cs:154-160`, `PresenterView.razor.cs:164-170`). `SessionLive` and `PresenterView`
also skip their data loads entirely on the prerender pass, since the interactive instance re-runs
`OnParametersSetAsync` and nothing here is cache-served for a logged-in user
(`SessionLive.razor.cs:84-91`, `PresenterView.razor.cs:72-77`); `HappeningNow` knowingly does not,
and says why in a NOTE at `HappeningNow.razor.cs:81-82`.

## The read path and how the UI reacts

Reads do not go through the generic entity-query machinery; the live views need shaped projections.
[`LivePollResultsBuilder`](#livepollresultsbuilder)
(`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs:14`) computes tallies
for a *whole set* of polls in a fixed number of round trips: one grouped `COUNT` pushed into SQL over
every poll in the set (`:66-73`) plus, only when a caller is present, one set-wide read of that
caller's own votes (`:77-92`), which broadcast payloads skip entirely by passing `userId: null`. The
per-poll loop that shape replaced issued two queries per poll, so a session with a dozen open polls
cost two dozen round trips (`:34-38`). Votes cast on an option later removed are excluded so the
per-option numbers still add up to the total (`:103-115`, `:122-124`), and the poll's concurrency
token travels back on the results DTO so a surface fed only by tallies can still issue an open or
close (`:127-129`), next to the `TalliedAtTicks` marker described above (`:130`). [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder)
(`.../SessionQuestions/Services/SessionQuestionViewBuilder.cs:12`) is its mirror for questions
(`:36-44`), adding per-caller `MyUpvote`/`IsMine` flags (`:48-58`). Those two feed the query handlers
behind `GET /livepolls/open`, `/livepolls/{id}/results`, `/sessionquestions`, and
`/sessionquestions/moderation` (the two poll reads are served by the attendee-facing
[`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller),
`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:39`, routes at `:48` and `:78`). [`GetOpenPollsHandler`](#getopenpollshandler) requires an explicit
event or session scope (`.../GetOpenPolls/GetOpenPollsHandler.cs:31-37`), excludes session-scoped
polls from the event-wide list (BR-230, `:53`), and then makes one batched build call for the whole
listing (`:57-62`). Before any of that it applies the **published-scope gate** (L105): unless the
scope belongs to a published event, and also when the Conference lookup fails, it answers an empty
list, so the read never confirms that an unpublished scope exists (`:16-18`, `:39-42`, `:67-81`).
The attendee question read applies the same gate (`GetSessionQuestionsHandler.cs:44-52`), and
casting a vote loads the poll through it too (`CastVoteHandler.cs:154-183`), as do the upvote-on
path (`ToggleUpvoteHandler.cs:218-231`) and question submission (`SubmitQuestionHandler.cs:76-87`). Both question reads are
bounded server-side so a flooded session cannot produce an unbounded payload, and the attendee read
is the more interesting of the two: [`GetSessionQuestionsHandler`](#getsessionquestionshandler)
spends **two separate budgets**, 200 approved questions ranked by upvote count *in the database*
before the cap applies (a correlated `COUNT` subquery over the upvote table, since question and
upvote are separate aggregates with no navigation between them,
`.../GetSessionQuestions/GetSessionQuestionsHandler.cs:34`, `:57-70`) plus 25 of the caller's own
non-approved questions taken newest first (`:37`, `:72-81`), because one shared budget filled by
oldest id let a flood of low-value questions push both the most upvoted question and the caller's
own newest submission out of the payload (`:19-24`). The moderation read
caps at 200 and orders Pending first
(`.../GetModerationQueue/GetModerationQueueHandler.cs:26`, `:46-47`, `:53-54`).
The poll's `Options` children need no navigation populator: every read that needs them names
`Options` as an EF include on its repository call (`.../GetEventPolls/GetEventPollsHandler.cs:25`,
`.../GetPollResults/GetPollResultsHandler.cs:38`, `CastVoteHandler.cs:145`, `:168`), the EF configurations
([`LivePollConfiguration`](group-22-engagement-module.md#livepollconfiguration) and siblings) keep the Conference references as
scalar FK columns under database-per-service
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html),
`.../EntityConfiguration/LivePollConfiguration.cs:11-15`) and index the conference-day hot filter
`(SessionId, Status)` (`:37-41`), and entity-to-DTO mapping is a compile-time Mapperly mapper,
[`LivePollDTOMapper`](#livepolldtomapper)
([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html),
`.../LivePolls/DTOs/LivePollDTOMapper.cs:12-14`).

When a channel event arrives, the page decides between **patch-in-place** and **reload**, and this is
the chapter's key performance lesson. The two high-frequency tally events (`poll.results-changed`,
`question.upvote-changed`) already carry the fresh counts in their payload, so the page patches its
in-memory model through the shared
[`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch) helper and calls
`StateHasChanged` with **no HTTP refetch** (`SessionLive.razor.cs:262-275`), running the patch inside
`InvokeAsync` because the hub callback arrives on a SignalR thread while the render tree enumerates
the same list (L215, `:262`), preserving this
circuit's own vote marker across the patch because the broadcast strips per-user data
(`preserveMyVote: true`, `:265`), and falling back to a targeted reload when the payload cannot be
applied (`:275`). The comment there records why: reloading on every broadcast turned V voters
times C viewers into V times C authenticated refetches per hot poll, which collided with the per-user
rate limiter under burst voting (`SessionLive.razor.cs:220`). `PresenterView` calls the same
helper with `preserveMyVote: false`, because the projector surface has no vote of its own to keep
(`PresenterView.razor.cs:188`). Structural events (opened, closed, approved, answered, dismissed,
pending-count-changed) are rarer and *do* trigger a targeted reload of the affected list
(`SessionLive.razor.cs:226-245`), and every reload path funnels through one `RefreshAsync` that names
the lists it wants, stops at the first failure, and degrades a failed background refresh to a generic error toast rather than crashing the page
(`:284-302`). `SessionLive` itself is the container that owns the
lists, the channel subscription, and the shared saving flag, while the three sections render through
the presentational [`SessionLivePollPanel`](#sessionlivepollpanel),
[`SessionLiveQuestionPanel`](#sessionlivequestionpanel), and
[`SessionLiveModerationPanel`](#sessionlivemoderationpanel) children (`SessionLive.razor.cs:27-28`).
The single session it renders is a point read through
[`ISessionLookupService`](group-22-engagement-module.md#isessionlookupservice) rather than a full catalog fetch
(`SessionLive.razor.cs:140`, `PresenterView.razor.cs:111`, contract at
`MMCA.ADC.Engagement.UI/Services/Lookups/ISessionLookupService.cs:21`, `:30-35`). Whether the layer is even
active is decided by [`LiveEventService`](group-22-engagement-module.md#liveeventservice)
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventService.cs:33`): it reads the published events
through a per-scope 60-second memo (`:39`, `:50`), picks the live, else next, else most recently ended
one through [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector) (`:64-69`), and
computes its live window with the same math the backend enforces (`:117-128`). A failed read returns
[`LiveEventLookup.Failed`](group-22-engagement-module.md#liveeventlookup) rather than throwing
(`:57-62`), so the ambient live layer simply stays dormant while a page can still show a load error
instead of "no published event" (`HappeningNow.razor.cs:107-112`); `HappeningNow`
joins the event channel only while `IsLiveAt` is true
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventContext.cs:22-23`, `HappeningNow.razor.cs:140-151`). The
cross-module [`ISessionLiveUIService`](#isessionliveuiservice) /
[`SessionLiveUIService`](group-22-engagement-module.md#sessionliveuiservice) contract is what lets a Conference session page light
up its "Live" button when Engagement is deployed
(`MMCA.ADC.Engagement.UI/Services/SessionLive/SessionLiveUIService.cs:10-14`).

## Authorization, feature gating, and the cross-service dependency on Conference

The three controllers, [`LivePollsController`](#livepollscontroller)
(`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:41`, authoring and lifecycle), its
attendee-facing sibling `LivePollVotingController` (split out to stay under the constructor-dependency
ceiling with the same route prefix, feature gate, and `[Authorize]` posture,
`LivePollVotingController.cs:26-35`), and
[`SessionQuestionsController`](#sessionquestionscontroller)
(`.../Controllers/SessionQuestionsController.cs:39`), sit behind
[`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase) and are gated two ways: a
plain `[Authorize]` (no anonymous participation, `LivePollsController.cs:40`,
`SessionQuestionsController.cs:37`) and a `[FeatureGate]` per feature
([`EngagementFeatures`](group-22-engagement-module.md#engagementfeatures) `LivePolls` / `SessionQA`)
that makes the whole surface vanish when toggled off (`LivePollsController.cs:39`, `SessionQuestionsController.cs:36`). The two attendee-facing
controllers add a third gate,
[`[RefuseMachineClients]`](group-08-auth.md#refusemachineclientsattribute), which answers a machine
client (ADR-140) with 403 before any action runs: voting, asking, and upvoting need a person,
whatever role stands behind the token (`SessionQuestionsController.cs:38`,
`LivePollVotingController.cs:36`; the attribute at
`MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs:34`). The authoring controller does
not carry it. The finer authoring/moderation rights (BR-236) are enforced **in
the handlers**, not by an attribute, through the shared
[`LivePollAuthorization`](#livepollauthorization) check
(`.../LivePolls/Services/LivePollAuthorization.cs:22-68`, with `EnsureCanManage` at `:22` and the
question-specific `EnsureCanModerateQuestions` at `:43`): a caller holding the LiveManage capability
(`engagement:live:manage`) manages everything (`:60-63`), and a speaker manages only content scoped
to a session they are assigned to (matched against the
[`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo)`.SpeakerIds` list from
Conference, `:65-67`). Only the organizer's event-wide manage list additionally carries
`[HasPermission(EngagementPermissions.LiveManage)]`
([`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute),
[ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html),
`LivePollsController.cs:159`); the delete endpoint and the per-session manage list deliberately do
not, so a session's assigned speakers reach the handler rule instead of an organizer-only 403
(`LivePollsController.cs:134-138`, `:172-178`). Crucially, the caller's identity (user id, `speaker_id` claim,
and the LiveManage capability) is always bound from the token via
[`ICurrentUserService`](group-08-auth.md#icurrentuserservice) and the authorization service, never
from the request body (`LivePollsController.cs:195-199`). Two Common API behaviors show up on these routes as well: every mutating POST is marked [`[Idempotent]`](group-12-api-hosting-mapping.md#idempotentattribute)
([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)) so a conference-day
retry over flaky wifi replays the first response instead of creating a second poll, question, or vote
(`LivePollsController.cs:58`, `:86`, `:116`, `LivePollVotingController.cs:106`,
`SessionQuestionsController.cs:55`, `:136`,
`:160`, `:184`, `:202`), and the five lifecycle POSTs add
[`[SupportsIfMatch]`](group-12-api-hosting-mapping.md#supportsifmatchattribute), which makes the
conditional write **mandatory**: each action hands a command builder to the base class helper
`HandleConditionalCommandAsync`, which reads the token with
`SupportsIfMatchAttribute.RequiredToken(HttpContext)`
(`MMCA.Common.API/Controllers/ApiControllerBase.cs:164-176`), a request with no `If-Match` header answers
428 Precondition Required and never reaches the handler, and a stale token answers 412 Precondition
Failed (`LivePollsController.cs:87`, `:117`, `SessionQuestionsController.cs:137`, `:161`,
`:185`, rationale at `LivePollsController.cs:78-82`). Casting a vote and submitting a question carry
no such token, because neither touches the aggregate row it read.

This makes the live layer **dependent on Conference**, the same modular-monolith boundary Group 22
demonstrated ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) /
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). Engagement
calls Conference's
[`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice) to fetch
the live window, the session's assigned speakers, the published flag, and the event's moderation
default ([`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault),
consumed at `SubmitQuestionHandler.cs:70-72`, `:169-172`); it resolves in-process when co-hosted and
over gRPC when extracted (`MMCA.ADC.Engagement.Service/Program.cs:317`, rationale at `:236-237`). On
the client side the Conference session page reaches back through the Engagement UI's
`ISessionLiveUIService` implementation for the Live route. The
[`EngagementModule`](group-22-engagement-module.md#engagementmodule) declares the dependency, and
the submit handler copies the session's `EventId` from that lookup onto the new question, where
`SessionQuestion.Create` requires it like every other id (`SubmitQuestionHandler.cs:180-186`,
`SessionQuestion.cs:79-82`, `:101`). The UI clients ([`LivePollUIService`](group-22-engagement-module.md#livepolluiservice),
[`SessionQuestionUIService`](group-22-engagement-module.md#sessionquestionuiservice)) extend Common's
[`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) and go back
through the Gateway's public REST routes, not a back channel
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LivePollUIService.cs:14-18`).

The layer also listens to Identity, in one direction only: account erasure. Votes, questions, and
upvotes are keyed by the user id and live in the Engagement database, which the Identity-side
deletion cannot reach, so two consumers of Identity's
[`UserDeleted`](group-24-identity-module.md#userdeleted) integration event finish the job.
[`UserDeletedVotesHandler`](#userdeletedvoteshandler)
(`MMCA.ADC.Engagement.Application/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandler.cs:21`)
soft-deletes the user's active live-poll votes (`:36-49`), and
[`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler)
(`.../SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs:34`) treats the
user-authored text more strictly: it overwrites each question's text with `SessionQuestion.ErasedText`
before soft-deleting the row, reads the questions with the soft-delete filter off so a question a
moderator already removed is erased too, and soft-deletes the user's active upvotes (`:48-71`,
`:118-140`). In the same commit it writes the `ErasedUser` record that the L207 guard on the write
handlers checks, so a write the erased account's still-valid token sends afterwards is refused
(`:84-116`). Both
derive from Common's
[`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent),
which opens a DI scope per event (`UserDeletedVotesHandler.cs:24`, `UserDeletedSessionQuestionsHandler.cs:37`). They are idempotent because broker delivery is
at-least-once: each read matches only rows still left to erase (for questions, a row that is still
active or still carries its text) and the erasure record is added only once, so a redelivery finds
nothing and returns without a save (`UserDeletedVotesHandler.cs:51-54`,
`UserDeletedSessionQuestionsHandler.cs:75-78`, `:103-106`), and
neither catches an exception, so a failed erasure is retried rather than acknowledged away (the
rationale is in each type's summary, `UserDeletedVotesHandler.cs:13-17`,
`UserDeletedSessionQuestionsHandler.cs:25-30`). A successful pass logs one Information line with the
counts (`UserDeletedVotesHandler.cs:60-61`, `UserDeletedSessionQuestionsHandler.cs:80-81`).

**Rubric lenses this chapter exercises.** `[Rubric §4, DDD]` (two aggregates with lifecycle state
machines, invariant guards, the live-window snapshot, and the single-event-with-state design);
`[Rubric §6, CQRS & Event-Driven]` (command/query slices over a shared mutate-entity base, durable
domain events through the outbox, the *separate* ephemeral channel broadcast that two of those
domain events trigger, and the idempotent `UserDeleted` integration-event consumers); `[Rubric §7, Microservices Readiness]` (the `ILiveChannelPublisher` port with
a SignalR implementation, a Null default, and a gRPC forwarding adapter swapped in by `Replace`, plus
the Conference validation boundary); `[Rubric §8, Data Architecture]` (filtered unique indexes behind
the create-or-reactivate rule, the `(SessionId, Status)` conference-day index, and cross-context
references kept as scalar FK columns); `[Rubric §12, Performance & Scalability]` (per-vote checks
against a snapshotted window with no cross-service hop, set-wide grouped-`COUNT` tallies instead of
two queries per poll, database-side ranking before a cap, a bounded drop-oldest publish queue off the
request path, and patch-in-place tally updates that avoid the V-times-C refetch storm against the
rate limiter); `[Rubric §11, Security]` (authentication plus feature gates plus handler-enforced
speaker-scoped rights plus `HasPermission`, machine clients refused on the attendee surfaces, identity from token, anonymous question display, the
claim-guarded open-question spam cap, question text kept off the channel, BR-238, the published-scope gate on the
reads, erasure of a deleted account's votes, question text, and upvotes, and refusal of the writes its
still-valid token sends afterwards); `[Rubric §9, API & Contract
Design]` (feature-gated, versioned REST endpoints returning Problem Details, idempotent mutations,
and a mandatory `If-Match` on every lifecycle transition); `[Rubric §18/§19, UI Architecture / State
Management]` (three live surfaces over one multicast hub subscription, a reusable subscription
helper, a container page with presentational panels, patch-vs-reload event handling, re-join on
reconnect, prerender-skipped loads); `[Rubric §29, Resilience]` (post-commit best-effort broadcasts
that never fail the command, a drain that swallows every publish failure, and a UI that treats
channel events as hints over fetchable state, degrading to dormant on failure); and `[Rubric §13,
Observability]` (every failed broadcast counted on `besteffort.dispatch.failed` and every broadcast
discarded under backpressure logged with a running total). Each is taught in full at the relevant
per-type section below.

### CastVoteCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommand.cs:14` · Level 0 · record

- **What it is**: the CQRS command an attendee sends to cast (or change) a vote on an open poll. A
  `sealed record` carrying three values: `PollId`, `OptionId`, and the voting `UserId`
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommand.cs:14-17`).
- **Depends on**: nothing first-party (three identifier-type aliases, `LivePollIdentifierType`,
  `LivePollOptionIdentifierType`, `UserIdentifierType`, plus the BCL `record`). It is dispatched to
  [CastVoteHandler](#castvotehandler) through the CQRS pipeline.
- **Concept introduced, the token-bound caller identity.** `[Rubric §11, Security]` (assesses whether
  identity and authorization derive from a trusted source rather than from client-supplied data). The
  doc comment is emphatic (`CastVoteCommand.cs:5-9`): `UserId` is bound from the caller's token at the
  API edge, never from the request body. That is literally what the controller does: the vote action
  reads the authenticated subject and passes it positionally, while the request body contributes only
  the chosen option
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:117,124`). The same shape recurs across
  every live-layer message in this group, so a client cannot vote as (or moderate on behalf of)
  someone else by forging a field. `[Rubric §6, CQRS & Event-Driven]`: this is a command (it mutates
  state and answers with a [Result](group-01-result-error-handling.md#result)); the read-side
  counterparts in this group are the `...Query` records.
- **Walkthrough**: three positional members. `PollId` (`CastVoteCommand.cs:15`) and `OptionId` (`:13`)
  name the vote target; `UserId` (`:14`) is the token-bound voter. There is no method here, a command
  is a pure data message; the behavior lives in its handler and its validator. Note what the record
  does *not* carry: no `RowVersion`, because a vote writes a `LivePollVote` row and never touches the
  poll row, so there is no poll-level precondition to state (see
  [CastVoteHandler](#castvotehandler)).
- **Why it's built this way**: a `record` gives value equality and immutability for free, and keeping
  the message a flat DTO is the vertical-slice convention (command, validator, and handler co-located
  under one `UseCases/CastVote/` folder, `[Rubric §5, Vertical Slice]`).
- **Where it's used**: constructed at the Engagement REST edge
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:124`, on the `POST
  /api/livepolls/{id}/votes` action at `:107`, which is `[Idempotent]` at `:108` so a retried vote
  replays rather than re-runs) and handled by [CastVoteHandler](#castvotehandler); shape-validated
  first by [CastVoteCommandValidator](#castvotecommandvalidator).

### CloseLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Close` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollCommand.cs:15` · Level 0 · record

- **What it is**: the command that closes an open poll (BR-221, no reopen). A `sealed record` carrying
  the target `PollId`, the two caller-rights fields, and the caller's concurrency token
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollCommand.cs:15-19`).
- **Depends on**: nothing first-party; handled by [CloseLivePollHandler](#closelivepollhandler).
- **Concept introduced, the caller-rights pair plus a stated precondition.** This record and its
  sibling [OpenLivePollCommand](#openlivepollcommand) share a byte-identical shape:
  `(LivePollIdentifierType PollId, SpeakerIdentifierType? CallerSpeakerId, bool CallerCanManageLive,
  byte[] RowVersion)`. `CallerCanManageLive` (`CloseLivePollCommand.cs:18`) says whether the caller
  holds the `LiveManage` capability (`engagement:live:manage`), which the Organizer role holds by
  default (param doc, `:10`), so the flag names a capability rather than a role; `CallerSpeakerId?`
  (`:14`) is the caller's `speaker_id` claim when present. Both are token-bound exactly like
  [CastVoteCommand](#castvotecommand)'s `UserId`. The doc
  comment states the BR-236 rule they feed (`CloseLivePollCommand.cs:5-9`): event-wide polls require an
  organizer or admin, session polls also allow the session's assigned speakers.
  `[Rubric §11, Security]`: the authorization *inputs* are declared on the command and the *decision*
  is made centrally by [LivePollAuthorization](#livepollauthorization) inside the handler, not
  scattered per controller. The fourth member, `RowVersion` (`:16`), is the caller's last-observed
  optimistic-concurrency token, documented at `:11` as read from the request's `If-Match` header
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §9, API & Contract Design]`: making the precondition an explicit field of the message means
  the handler never has to reach into HTTP to learn it.
- **Walkthrough**: four positional members (`:13-16`); no methods.
- **Why it's built this way**: passing the caller's *facts* (capability flag, speaker id) rather than the
  caller's *decision* keeps the authorization rule in one testable place, so open and close cannot
  drift apart. Carrying `RowVersion` on the command is what lets the shared write workflow stamp it
  without any handler-specific plumbing (see
  [MutateEntityHandlerCore<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlercoretcommand-tentity-tidentifiertype)).
- **Where it's used**: built by the close action inside the token lambda it hands to
  `HandleConditionalCommandAsync`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:128-131`), with the capability flag read
  once through `CanManageLiveAsync()` (`:127`, declared `:199`), on an endpoint marked `[Idempotent]`
  and `[SupportsIfMatch]` (`:116-117`) so a missing `If-Match` header answers 428 and a stale token
  answers 412 (doc comment, `:108-112`); handled by [CloseLivePollHandler](#closelivepollhandler).

### DeleteLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Delete` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Delete/DeleteLivePollCommand.cs:15` · Level 0 · record

- **What it is**: the command that soft-deletes a poll that is not open (BR-228). A `sealed record` carrying
  the target `PollId` and the two caller-rights fields, with no concurrency token
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Delete/DeleteLivePollCommand.cs:15-18`).
- **Depends on**: nothing first-party; handled by [DeleteLivePollHandler](#deletelivepollhandler).
- **Concept introduced, the caller-rights pair on a delete.** `[Rubric §11, Security]`. The shape is the
  open/close pair minus `RowVersion`: `(LivePollIdentifierType PollId, SpeakerIdentifierType?
  CallerSpeakerId, bool CallerCanManageLive)` (`:13-15`), where `CallerCanManageLive` is the
  `LiveManage` capability flag (`engagement:live:manage`, which the Organizer role holds by default,
  param doc `:11`). The doc comment (`:3-8`) states the BR-236 rule these feed: event-wide polls
  require that capability, session polls also allow the session's assigned speakers, so a speaker can
  discard a draft prepared ahead of their session. Like
  [CloseLivePollCommand](#closelivepollcommand), the record carries the caller's *facts* and the
  *decision* is made centrally by [LivePollAuthorization](#livepollauthorization) inside the handler.
  The identity fields are bound from the token at the API edge, never from the request body.
- **Walkthrough**: three positional members (`:13-15`); no methods.
- **Why it's built this way**: the poll has its own delete command because a bare id has
  no room for the caller's rights, and carrying them is what lets the handler enforce
  BR-236 before the aggregate's own refusal of an open poll runs.
- **Where it's used**: built by `LivePollsController.DeleteAsync`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:149`) from `GetCallerSpeakerId()` and
  `CanManageLiveAsync()` (declared `:196` and `:199`), and handled by
  [DeleteLivePollHandler](#deletelivepollhandler).

### GetOpenPollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetOpenPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsQuery.cs:14` · Level 0 · record

- **What it is**: the attendee-facing query for open polls with tallies and the caller's own vote. A
  `sealed record` carrying two nullable scopes and a `UserId`
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsQuery.cs:14-17`).
- **Depends on**: nothing first-party; handled by [GetOpenPollsHandler](#getopenpollshandler).
- **Concept introduced, the exactly-one-scope query.** The doc comment (`GetOpenPollsQuery.cs:5-9`)
  states the contract: exactly one scope applies. With `SessionId` set it returns that session's open
  polls, otherwise the event-wide open polls of `EventId`, with session-scoped polls excluded. Both are
  nullable (`EventId?` at `:12`, `SessionId?` at `:13`) so one message type serves both the event-wide
  board and the per-session live page. `UserId` (`:14`) is the token-bound caller, so each returned
  poll can surface that user's own vote. `[Rubric §9, API & Contract Design]`: one flexible read
  contract rather than two near-duplicate endpoints.
- **Walkthrough**: three positional members (`:12-14`); the "which scope wins" decision is enforced by
  [GetOpenPollsHandler](#getopenpollshandler), not by the type.
- **Why it's built this way**: collapsing the two scopes into one nullable pair keeps every live
  surface calling a single handler; the handler, not the record, rejects the "neither scope" case, so
  the message stays a plain data carrier.
- **Where it's used**: constructed on the `GET /api/livepolls/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:53,65`) and handled by
  [GetOpenPollsHandler](#getopenpollshandler), which returns
  [LivePollResultsDTO](#livepollresultsdto) tallies.

### GetPollResultsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetPollResults` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsQuery.cs:20` · Level 0 · record

- **What it is**: the query for one poll's result tallies, with the caller's own vote, scoped to what
  that caller is allowed to see. A four-field `sealed record` over `PollId`, `UserId`, and the
  caller-rights pair
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsQuery.cs:20-24`).
- **Depends on**: nothing first-party; handled by [GetPollResultsHandler](#getpollresultshandler).
- **Concept introduced, visibility scoping joins the push-then-pull read.** This is still the client
  half of the ADR-039 push-then-pull rule: the doc comment names its trigger
  (`GetPollResultsQuery.cs:5-7`), the UI calls it to refresh one card when a `poll.results-changed`
  channel event arrives (the event name is the constant at
  `MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:20`). `[Rubric §12, Performance &
  Scalability]`: the live push carries a signal that something changed and the client pulls the
  authoritative tally for just the affected poll, so a broadcast never has to fan out per-user vote
  state. What is new is the caller-rights pair, `CallerSpeakerId?` and `CallerCanManageLive`
  (`:20-21`; the latter is the `LiveManage` capability flag, which the Organizer role holds by
  default, param doc `:16`), the same shape [GetSessionManagePollsQuery](#getsessionmanagepollsquery) already carries:
  the doc comment states why (`:6-11`), an attendee may read a poll only once it reached Open or Closed
  on a published event or session, while the BR-236 rights holders (organizers, the `LiveManage`
  capability, and a session's assigned speakers) keep the any-status view. `[Rubric §11, Security]`:
  the inputs are token-bound at the API edge, never from the request, exactly like
  [CastVoteCommand](#castvotecommand)'s `UserId`.
- **Walkthrough**: four positional members, `PollId`, `UserId`, `CallerSpeakerId?`, and
  `CallerCanManageLive`, one per line (`:18-21`).
- **Why it's built this way**: refreshing one card by id (rather than re-listing every open poll) is
  the cheap reaction to a push signal, and it re-reads *this* caller's vote, which the shared broadcast
  deliberately omits. Carrying the caller's rights on the message (rather than deciding visibility at
  the controller edge) is what lets [GetPollResultsHandler](#getpollresultshandler) apply the same
  BR-236 rule the write paths already apply, in one place.
- **Where it's used**: constructed on the `GET /api/livepolls/{id}/results` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:83,94`), with the capability flag
  read through `CanManageLiveAsync()` (`:136`), and handled by
  [GetPollResultsHandler](#getpollresultshandler).

### GetSessionManagePollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetSessionManagePolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsQuery.cs:15` · Level 0 · record

- **What it is**: the query behind the per-session moderation panel: all of one session's polls
  regardless of status. A `sealed record` over `SessionId` plus the caller-rights pair
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsQuery.cs:15-18`).
- **Depends on**: nothing first-party; handled by
  [GetSessionManagePollsHandler](#getsessionmanagepollshandler).
- **Concept introduced, the authorization-gated read.** This is the read-side twin of the caller-rights
  shape [CloseLivePollCommand](#closelivepollcommand) introduces: it carries `CallerSpeakerId?` (`:14`)
  and `CallerCanManageLive` (`:15`, the `LiveManage` capability flag the Organizer role holds by
  default, param doc `:11`) so the *handler* can apply BR-236 to a query. The doc comment spells
  out why (`GetSessionManagePollsQuery.cs:5-10`): organizers and admins see everything, and a speaker
  sees the polls of a session they are assigned to. `[Rubric §11, Security]`. The reason a query needs
  its own caller facts at all is the pipeline: the CQRS decorator chain
  ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)) wraps commands with
  a validating decorator, but a read that must be gated has to check its own rights inside the handler.
  Contrast [GetEventPollsQuery](#geteventpollsquery), whose endpoint is gated by
  `[HasPermission(EngagementPermissions.LiveManage)]` and therefore needs no caller fields.
- **Walkthrough**: three positional members, `SessionId` first (`:13`), then the caller-rights pair
  (`:14-15`). No methods.
- **Why it's built this way**: the controller's own doc comment is the rationale
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:172-178`): the `manage` endpoint is
  deliberately *not* behind the organizer-only `LiveManage` permission, because a role-based gate would
  answer a session's assigned speaker with a 403 they then have to work around. Moving the decision
  into the handler (where the Conference module's assigned-speaker list is reachable) makes the rule
  expressible.
- **Where it's used**: constructed on the `GET /api/livepolls/manage?sessionId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:183,187`) and handled by
  [GetSessionManagePollsHandler](#getsessionmanagepollshandler).

### OpenLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Open` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollCommand.cs:15` · Level 0 · record

- **What it is**: the command that opens a Draft poll for voting (BR-221/BR-223). A `sealed record`
  structurally identical to [CloseLivePollCommand](#closelivepollcommand): `PollId`, the caller-rights
  pair, and `RowVersion`
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollCommand.cs:15-19`).
- **Depends on**: nothing first-party; handled by [OpenLivePollHandler](#openlivepollhandler).
- **Concept**: same caller-rights pair and same `If-Match` precondition as
  [CloseLivePollCommand](#closelivepollcommand) (see there for the BR-236 rule and ADR-035; the
  identical doc comments sit at `OpenLivePollCommand.cs:5-13`). What differs between open and close is
  the *handler's* behavior, not the message shape: open must additionally fetch and snapshot the live
  window.
- **Walkthrough**: four positional members, `PollId` (`:13`), `CallerSpeakerId?` (`:14`),
  `CallerCanManageLive` (`:15`, the LiveManage capability flag, `engagement:live:manage`, which
  Organizer holds by default per `:10`), `RowVersion` (`:16`); no methods.
- **Why it's built this way**: keeping open and close as separate one-purpose commands (rather than a
  single "SetStatus" command) makes each transition's rights and side effects explicit and
  independently testable, which is the vertical-slice convention (`[Rubric §5, Vertical Slice]`).
- **Where it's used**: built by the open action at
  `MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:100`, inside the factory lambda that
  `HandleConditionalCommandAsync` feeds the required `If-Match` token (`:98-101`), with the
  capability evaluated once beforehand (`:97`), on an endpoint marked `[Idempotent]` and
  `[SupportsIfMatch]` (`:86-87`); handled by [OpenLivePollHandler](#openlivepollhandler).

### CastVoteCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommandValidator.cs:8` · Level 1 · class

- **What it is**: the FluentValidation validator that shape-checks a
  [CastVoteCommand](#castvotecommand) before the handler runs. A `sealed class :
  AbstractValidator<CastVoteCommand>`
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommandValidator.cs:8`).
- **Depends on**: `FluentValidation.AbstractValidator<T>` (NuGet, imported at `:1`, see
  [primer §3](00-primer.md#3-the-external-stack-bcl--nuget--external-level-0)) and the command it
  validates.
- **Concept introduced, structural validation in the pipeline.** `[Rubric §24, Forms, Validation & UX
  Safety]` (assesses whether input is validated before mutation, with actionable, coded errors). Per
  [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html) the CQRS chain wraps
  a command handler with
  [ValidatingCommandDecorator<TCommand, TResult>](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult),
  which runs the registered validator before the handler and its transaction, so a malformed command
  never reaches the domain. Each rule pairs a human message with a stable error code
  (`WithErrorCode`), which the localization edge keys on. This is *shape* validation only: the business
  rules (poll open, inside the live window, option belongs to the poll) live in the domain, on
  `LivePoll.CanAcceptVote` (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:158-188`), not here.
  `[Rubric §15, Best Practices & Code Quality]`: that split is what keeps a validator from slowly becoming a second,
  divergent copy of the invariants.
- **Walkthrough**: the parameterless constructor (`:10`) declares three
  `RuleFor(...).NotEqual(default(...))` chains, one per command field, each with a message and a code:
  `PollId` (`:12-15`, code `LivePollVote.PollId.Required`), `OptionId` (`:17-20`, code
  `LivePollVote.OptionId.Required`), and `UserId` (`:22-25`, code `LivePollVote.UserId.Required`).
  `NotEqual(default(...))` is the idiomatic check for the identifier-type aliases, which are value
  types, so "missing" means "zero" rather than "null".
- **Why it's built this way**: FluentValidation validators are discovered by assembly scanning and run
  by the pipeline decorator, so "is the input well-formed" stays out of the handler (`[Rubric §5,
  Vertical Slice]` and `[Rubric §6, CQRS & Event-Driven Design]`). Note that the lifecycle commands in this unit
  ship *no* validator: [OpenLivePollCommand](#openlivepollcommand) and
  [CloseLivePollCommand](#closelivepollcommand) have nothing to shape-check beyond an id the route
  already bound, and their real guards are the domain transition plus the BR-236 rights check.
- **Where it's used**: resolved and run by the CQRS validating decorator ahead of
  [CastVoteHandler](#castvotehandler).

### CastVoteHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs:21` · Level 10 · class

- **What it is**: the command handler that records (or changes) a vote on an open poll and answers with
  the fresh tallies. It broadcasts nothing itself: the `poll.results-changed` push is raised as a
  domain event and enqueued post-commit by
  [LivePollVoteChangedHandler](#livepollvotechangedhandler) (stated in the doc comment,
  `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs:13-20`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's one published-scope
  gate and verified-participant check, `:23`), [LivePollResultsBuilder](#livepollresultsbuilder),
  the BCL `TimeProvider`,
  [IUniqueConstraintViolationDetector](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector),
  [IConcurrencyConflictDetector](group-07-persistence-ef-core.md#iconcurrencyconflictdetector) (`:27`),
  the static [ErasedUserGuard](group-22-engagement-module.md#eraseduserguard) called at the top of
  `HandleAsync` (`:35-38`), and `ILogger<T>` (primary constructor, `:21-28`); it implements
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  as `ICommandHandler<CastVoteCommand, Result<LivePollResultsDTO>>` (`:28`), and it works over
  [LivePoll](#livepoll), [LivePollVote](#livepollvote), and
  [LivePollResultsDTO](#livepollresultsdto). Note two things that are *absent*: there is no live-channel
  dependency at all (neither publisher port nor
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue)), and unlike its
  lifecycle siblings this handler does **not** derive from
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype),
  because the aggregate it writes (the vote) is not the aggregate the command names (the poll).
- **Concept introduced, the one-active-vote soft-delete dance (BR-225/BR-135).** `[Rubric §8, Data
  Architecture]` (assesses how soft-delete coexists with uniqueness without duplicate rows). A user may
  vote, change their vote, retract it, then vote again; the invariant is exactly one active vote per
  (poll, user), backed by a filtered unique index. The handler realizes that with a three-way branch
  in the private `ApplyVoteAsync` (`:98-126`):
  - Load *all* rows for (poll, user) through the repository's
    `FindIncludingDeletedAsync` (`:101-104`), whose contract returns a named tuple of `(Active,
    SoftDeleted)` collections
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:217`), so
    the soft-deleted row is visible without a caller having to remember an `ignoreQueryFilters` flag.
    The two heads are taken at `:105-106`, and the load is tracked (`asTracking: true`, `:103`) because
    the branch below mutates them.
  - If an active vote exists, `activeVote.ChangeOption(command.OptionId)` (`:110`) updates the row in
    place.
  - Else if a soft-deleted vote exists, `deletedVote.Reactivate(command.OptionId)` (`:116`) un-deletes
    and re-points it, rather than inserting a duplicate that would collide with the index.
  - Else `LivePollVote.Create(...)` builds a fresh vote (`:120`), `createResult.TryGetValue(out var vote)`
    unwraps it (`:121`), and `AddAsync(vote, ...)` stages it (`:124`).

  Every branch propagates its [Result](group-01-result-error-handling.md#result) failure rather than
  throwing (`:111`, `:117`, `:121-122`), and a success carries a `bool` that is `true` only when a
  brand-new row was inserted (`:125`), the one case a concurrent request can collide with on the
  unique index (doc comment, `:92-97`). This is the exact pattern the bookmark feature (BR-135)
  established, reused so a hot, re-votable poll never accumulates dead rows.
- **Concept introduced, the concurrent first vote.** `[Rubric §29, Resilience & Business Continuity]`.
  Two requests from the same user can both see "no row" and both insert. The loser's
  `SaveChangesAsync` (`:64`) then fails on the filtered unique index, and the handler catches exactly
  that case with an exception filter: `applied.Value` (a fresh insert) and
  `uniqueConstraintViolationDetector.IsUniqueConstraintViolation(exception)` (`:66`). It does not turn
  that into a 409: the caller has voted either way, so it logs at Debug level through
  `LogConcurrentFirstVote` (`:71`, declared `:185-186`) and falls through to read fresh tallies that
  show the winning request's state (comment, `:68-70`). Any other exception still propagates.
- **Concept introduced, the concurrent re-vote (L205).** `[Rubric §29, Resilience & Business Continuity]`.
  The unique-index catch covers only a fresh insert. A re-vote (`ChangeOption`) or a reactivation updates
  a *tracked* row, so two overlapping requests by the same user (a quick A-B-C switch, a client retry)
  make one save lose the row's concurrency check. A second exception filter,
  `!applied.Value && concurrencyConflictDetector.IsConcurrencyConflict(exception)` (`:73`), absorbs it
  as the same idempotent success: the caller has voted either way, it logs at Debug through
  `LogConcurrentReVote` (`:79`, declared `:188-189`), and the results are read fresh. The two filters
  are mutually exclusive on `applied.Value`, so each exception class is swallowed only for the write
  shape that can produce it (comment, `:75-78`).
- **Concept introduced, the erased-account guard (L207).** `[Rubric §11, Security]`. An erased account's
  still-valid token must not leave a vote under its id, so the first statement of `HandleAsync`
  (`:35-38`) calls `ErasedUserGuard.EnsureNotErasedAsync` and short-circuits with its failure before any
  poll is loaded.
- **Concept introduced, the verified-participant rule (S-ADC-identity-02).** `[Rubric §11, Security]`.
  Right after the erased-account guard, `liveScopeGate.EnsureVerifiedParticipantAsync(command.UserId,
  ...)` (`:40-43`) admits only an account with a linked ticket or a confirmed email (comment, `:40`).
  The gate's contract
  (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:48-57`) is to succeed for such an account (or
  when the rule is switched off) and otherwise fail with the forbidden
  `Engagement.VerifiedParticipantRequired` error, which this handler returns unchanged. The gate
  applies it to the live layer's writes only (a vote, an upvote, a question); reads never ask
  (`LiveScopeGate.cs:29-33`).
- **Concept introduced, the published-scope gate (L105).** `[Rubric §11, Security]`. The poll is loaded
  through `LoadPublishedPollAsync` (`CastVoteHandler.cs:161-180`), which returns a `Result<LivePoll>` rather than a
  nullable poll. A poll that does not exist and a poll whose scope is unpublished both fail with the
  same NotFound from `PollNotFound()` (`:172-173`, `:179`, declared `:182-183`), so a poll on an
  unpublished event or session is indistinguishable from a poll that never existed (doc comment,
  `:154-160`). The published question is not answered here: the handler asks
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) through
  `liveScopeGate.IsPublishedAsync(poll.EventId, poll.SessionId, ...)` (`:175`), the same gate the
  other six published-scope sites of the live layer use (`LiveScopeGate.cs:8-13`), which reads the
  session's owning event for a session scope and the event otherwise, and memoizes Conference's answer
  per scope for a short window (`LiveScopeGate.cs:11-13`, `:98-106`).
- **Concept introduced, an unreadable published state is retryable, not NotFound.** `[Rubric §29,
  Resilience & Business Continuity]`. The gate gives one documented answer per case
  (`LiveScopeGate.cs:15-28`): a scope Conference refuses (NotFound or Invariant) reads as unpublished,
  so this handler answers NotFound; a Conference outage is the gate's `Unavailable()` error, a 503 the
  client may retry, never a 500 and never "does not exist", and never memoized (`:25-26`, code
  `Engagement.LiveScopeUnavailable` at `:46`, built at `:134-136`); the caller's own cancellation
  propagates as a cancellation (`:27`). `LoadPublishedPollAsync` returns a failed gate answer's errors
  unchanged (`CastVoteHandler.cs:176-177`), so a vote during a Conference outage is retryable instead
  of being told the poll does not exist (doc comment, `:158-160`). The NotFound answer for an
  unpublished scope is the rule [GetPollResultsHandler](#getpollresultshandler) applies, and the
  sibling listing [GetOpenPollsHandler](#getopenpollshandler) applies it too; both propagate the
  gate's 503 the same way (`GetPollResultsHandler` tests it with `LiveScopeGate.IsUnavailable`,
  `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs:101-104,113-116`).
- **Concept introduced, the TOCTOU re-check.** `[Rubric §29, Resilience & Business Continuity]`. Between
  the eligibility check and the save, a concurrent close can commit. A rowversion conflict cannot catch
  that race, and the handler's own doc comment explains exactly why (`:128-137`): casting a vote only
  inserts or updates a `LivePollVote` row and never touches the poll row, so the poll's concurrency
  token is never part of this unit of work. Instead `RecheckPollAcceptsVoteAsync` (`:138-152`) re-reads
  the poll fresh immediately before saving (`:143-147`) and re-runs `CanAcceptVote` (`:151`). The
  comment is honest that a millisecond window remains and is accepted, since such a vote is
  indistinguishable from one cast just before the close.
- **Concept reinforced, broadcast privacy (BR-229), enforced one layer out.** `[Rubric §11, Security]`
  and `[Rubric §12, Performance]`. The command returns the caller's full tally *including* their own
  vote (`:87`), while the fan-out payload must not leak one user's choice to every subscriber. Neither
  concern is settled here: the vote aggregate raises
  [LivePollVoteChanged](#livepollvotechanged), and
  [LivePollVoteChangedHandler](#livepollvotechangedhandler) rebuilds the tally with `userId: null` so
  `MyVoteOptionId` stays null
  (`MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:71-73`)
  before enqueueing (`:81-86`).
  The comment left behind here (`CastVoteHandler.cs:84-86`) names the reason for the move: enqueuing
  inside the command would publish tallies for a vote that a later rollback discards. Each client then
  refreshes its own card via [GetPollResultsQuery](#getpollresultsquery), which re-reads *its* vote.
- **Walkthrough**: the erased-user guard (`CastVoteHandler.cs:35-38`); the verified-participant check
  (`:40-43`); resolve the poll repository and load the published poll with its `Options`,
  no-tracking, through `LoadPublishedPollAsync` (`:45-46`); unwrap it with
  `published.TryGetValue(out var poll)` and return its errors (NotFound or the gate's retryable 503)
  on failure (`:47-48`); the domain gate
  `poll.CanAcceptVote(timeProvider.GetUtcNow().UtcDateTime, command.OptionId)` (`:50`), which enforces
  open plus inside the snapshotted window plus option-belongs-to-poll
  (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:158-188`), with a short-circuit on failure
  (`:51-52`); the three-way vote branch via `ApplyVoteAsync` (`:54-56`); the TOCTOU re-check
  (`:58-60`); `SaveChangesAsync` inside the concurrent-vote `try`/`catch` (`:62-80`); a
  source-generated `LoggerMessage` at Information level (`:82`, declared `:191-192`),
  `[Rubric §13, Observability]`; then rebuild the caller's tallies through
  [LivePollResultsBuilder.BuildAsync](#livepollresultsbuilder) (`:87`) and return them (`:89`).
- **Why it's built this way**: including soft-deleted rows in the lookup is load-bearing, because
  without it a re-vote would try to insert a second row and hit the unique index. Moving the broadcast
  to the domain-event handler keeps a shared push from carrying anyone's individual vote *and* keeps it
  from ever describing a vote that never committed
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
- **Where it's used**: dispatched by the attendee vote endpoint
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:112,124`); shape-checked first by
  [CastVoteCommandValidator](#castvotecommandvalidator).

### CloseLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Close` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollHandler.cs:19` · Level 10 · class

- **What it is**: the command handler for the Open to Closed transition (BR-221). It authorizes the
  caller, drives the domain transition, and after the commit enqueues a `poll.closed` channel event
  best-effort for the off-request-path drain worker (doc comment,
  `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollHandler.cs:14-18`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the
  Conference gRPC boundary),
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue) (`:22`), and
  `ILogger<T>` (`:20-23`); it derives from
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  closed over `(CloseLivePollCommand, LivePoll, LivePollIdentifierType)` (`:24`). It also uses
  [LivePollAuthorization](#livepollauthorization), [LivePoll](#livepoll),
  [LivePollChannel](#livepollchannel),
  [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem), and the BCL
  `System.Text.Json`.
- **Concept introduced, the write handler as a set of template-method hooks.** `[Rubric §2, Design
  Patterns]` and `[Rubric §15, Best Practices & Code Quality]`. This handler writes no `HandleAsync` at all. The base
  class owns the whole load-mutate-save workflow
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:285-336`) and
  the subclass fills in only what is specific to closing a poll:
  1. **`EntityId`** (`CloseLivePollHandler.cs:27`) tells the base which key to load. The base resolves
     the repository and issues a by-id load using its `Includes` and `AsTracking` defaults (empty and
     `true` respectively, `MutateEntityHandlerBase.cs:70,76,294-295`); a missing aggregate becomes
     `Error.NotFound` without a line of handler code (`:296-297`).
  2. **`RowVersion`** (`CloseLivePollHandler.cs:33`) hands the base `command.RowVersion`, and the base
     stamps it as the entity's original token (`MutateEntityHandlerBase.cs:306-310`), then touches the
     root's concurrency token just before the save (`:327-328`), so a close decided
     against a stale view fails the save. The intent is spelled out both in the base
     (`:299-304`) and in the handler's own comment (`CloseLivePollHandler.cs:29-30`): 412 Precondition
     Failed instead of silent last-write-wins
     ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  3. **`MutateAsync`** (`CloseLivePollHandler.cs:36-59`) is the only place the domain rule lives, and it
     is async precisely so a cross-service rights lookup fits inside it
     (`MutateEntityHandlerBase.cs:101-105`).
  4. **`LogMutated`** (`CloseLivePollHandler.cs:62-63`) fires the module's own
     `[LoggerMessage]` partial (`:96-97`) after a successful save, `[Rubric §13, Observability &
     Operability]`. The template names the conference event `{ConferenceEventId}`, not `{EventId}`:
     Microsoft.Extensions.Logging stamps every entry with its own `EventId`, which overwrites a template
     property of that name, so the domain id would never reach the log store. The shared rule
     `LogTemplatesAvoidReservedPropertyNames` states that reason and fails the architecture tests
     on a reserved name
     (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs:7-14,26-56`),
     run through [NamingConventionTestsBase](group-29-testing-infrastructure.md#namingconventiontestsbase).
  5. **`OnMutatedAsync`** (`:66-74`) is the base's post-save hook for follow-up work such as enqueuing a
     broadcast (`MutateEntityHandlerBase.cs:203-225`); here it calls `EnqueueClosed`. The base's remarks
     explain when "post-save" also means "post-commit": only for a command that is not `ITransactional`
     (`:209-213`), and [CloseLivePollCommand](#closelivepollcommand) does not implement it, so the save
     is the commit.

  The base runs them in exactly that order and skips both post-save hooks when the mutation
  short-circuited (`MutateEntityHandlerBase.cs:312-335`), and its `HandleAsync` flattens the workflow's
  `Result<LivePoll>` down to the bare `Result` this verb-style command answers with (`:354-359`).
- **Concept, the cross-module rights lookup (L228).** `[Rubric §7, Microservices Readiness]`. Inside
  `MutateAsync` the handler starts from `SessionLiveInfo? sessionInfo = null` (`:43`) and fetches the
  session's live info only when the caller lacks the `LiveManage` capability and the poll is
  session-scoped (`!command.CallerCanManageLive && poll.SessionId is { } sessionId`, `:44`). That call goes to
  Conference over the typed gRPC client `GetSessionLiveInfoAsync` (`:46`), and its failure propagates
  verbatim (`:47-48`). The comment states why the lookup is skipped for an organizer (`:41-42`): it only
  decides a speaker's rights, and an organizer manages every poll without it, so a poll whose session
  was deleted or turned ineligible can still be closed. A single call to
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) then decides with whatever
  `sessionInfo` holds, passing `command.CallerCanManageLive` as the capability flag (`:53-54`), and
  short-circuits on refusal (`:55-56`): for an event-wide poll it is still `null`, so only a caller
  holding `LiveManage` (the Organizer role by default) passes
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs:55-68`). Engagement never reaches into Conference's tables,
  it asks across the boundary
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). Only after rights are
  settled does it return `poll.Close()` (`:58`), which enforces "only an Open poll can close" and sets
  the status to `Closed` (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:134-148`). It raises no
  domain event, so the channel push below is the only broadcast this transition makes.
- **The best-effort guarantee (BR-229).** `[Rubric §29, Resilience & Business Continuity]`. There is no
  `try`/`catch` around the enqueue, and that is a property of the port rather than an oversight:
  `Enqueue` returns `void` and never rejects, so there is no failure for the handler to branch on. The
  method's doc comment states the contract (`:76-81`): the request never awaits the gRPC publish, so a
  hung Notification peer cannot stall the close, and under backpressure the queue discards the oldest
  pending broadcast and logs that. The live push is a transient convenience (SignalR fan-out,
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), not the source of truth:
  if Notification is momentarily unreachable, the close already committed and clients recover on their
  next fetch.
- **Walkthrough of `EnqueueClosed`** (`:82-94`): build the channel key,
  `LivePollChannel.ForSession(sessionId)` for a session poll or `.ForEvent(poll.EventId)` for an
  event-wide one (`:84-86`, the helpers at
  `MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:24-30`); serialize a
  `LivePollClosedPayload(poll.Id, poll.EventId)` with `JsonSerializerOptions.Web` (`:88-90`); hand a
  `LiveChannelPublishWorkItem` carrying that key, the `LivePollChannel.PollClosed` event name
  (`"poll.closed"`, `LivePollChannel.cs:17`), and the payload to
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue) (`:92-93`).
- **Why it's built this way**: separating the durable state change (the poll's status, committed by the
  base's save) from the transient UI push (queued in process, forwarded to the hub by
  the [LiveChannelPublishProcessor](group-22-engagement-module.md#livechannelpublishprocessor) drain)
  keeps correctness *and* request latency independent of the real-time layer's availability
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html),
  [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)). Deriving from the shared
  base means the ADR-035 stamping, the NotFound mapping, and the "log and post-process only after a
  real save" ordering are decided once for the whole codebase, not re-typed per handler.
- **Where it's used**: dispatched by the `POST /api/livepolls/{id}/close` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:123,130`); a member of the
  poll-lifecycle family with [OpenLivePollHandler](#openlivepollhandler).

### GetOpenPollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetOpenPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsHandler.cs:21` · Level 10 · class

- **What it is**: the read handler returning the open polls for a scope, with live tallies and the
  caller's own vote
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsHandler.cs:21`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate), and
  [LivePollResultsBuilder](#livepollresultsbuilder) (`:21-24`); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetOpenPollsQuery, Result<IReadOnlyList<LivePollResultsDTO>>>` (`:24`) over
  [LivePoll](#livepoll), [LivePollStatus](#livepollstatus), and
  [LivePollResultsDTO](#livepollresultsdto).
- **Concept, in-handler scope validation.** `[Rubric §24, Forms, Validation & UX Safety]`. Because a
  query has no validating decorator, this handler opens by rejecting the "neither scope" case itself:
  if both `SessionId` and `EventId` are null it returns
  `Error.Validation(code: "LivePoll.Scope.Required", ...)` (`:31-37`), a coded failure the API edge can
  map and localize like any other. It then picks the query shape by scope: session scope filters
  `p.SessionId == sessionId && p.Status == LivePollStatus.Open` (`:50-54`), event scope filters
  `p.EventId == query.EventId && p.SessionId == null && p.Status == LivePollStatus.Open` (`:55-59`).
  That `p.SessionId == null` clause is what BR-230's "session-scoped polls are excluded from the
  event-wide feed" means in code (doc comment, `:11-14`).
- **Concept, the published-scope gate (L105).** `[Rubric §11, Security]`. Before any poll is read, the
  handler asks [LiveScopeGate](group-22-engagement-module.md#livescopegate) whether the scope belongs
  to a published event, through
  `liveScopeGate.IsPublishedAsync(query.EventId.GetValueOrDefault(), query.SessionId, ...)`
  (`:39-41`); the gate reads the session's owning event when `SessionId` is set, otherwise the event
  itself, and a scope Conference refuses reads as unpublished
  (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:98-106`). An unpublished scope answers an
  empty success list rather than an error (`:45-46`), so the listing never confirms that an
  unpublished scope exists (doc comment, `:15-19`). A failed gate answer is different: a Conference
  outage propagates the gate's 503 (`:42-43`) rather than an empty list that would read as "no open
  polls" (doc comment, `:17-18`). It is the same gate
  [GetPollResultsHandler](#getpollresultshandler) and
  [SubmitQuestionHandler](#submitquestionhandler) use, and the one
  [CastVoteHandler](#castvotehandler) applies before a vote.
- **Concept, the batched tally.** `[Rubric §12, Performance & Scalability]`. The whole listing's tallies
  are computed in a single call to
  [LivePollResultsBuilder.BuildManyAsync](#livepollresultsbuilder) (`:63-66`), not in a per-poll loop.
  The comment states the budget (`:61-62`): three queries total for the listing, the poll read plus the
  builder's two set-wide reads, never two per poll. Inside the builder those two reads are one grouped
  `COUNT` over every poll in the set
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs:69-74`) and, only when
  a caller is present, one read of that caller's votes across the same set (`:75-79`). This is the
  handler where an N+1 would hurt most (it backs the page the whole room refreshes), and it is the one
  place the code spends effort to avoid it.
- **Walkthrough**: scope guard (`GetOpenPollsHandler.cs:31-37`); published-scope gate (`:39-41`),
  returning the gate's failure (`:42-43`) or an empty list for an unpublished scope (`:45-46`);
  resolve the repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityQuerier<LivePoll, LivePollIdentifierType>` (`:48`); scope-selected `GetAllAsync`
  eager-loading `Options` no-tracking (`:49-59`); order by id and hand the whole set to
  `BuildManyAsync` with the caller's `UserId` (`:63-66`); return the results (`:68`).
- **Why it's built this way**: reusing [LivePollResultsBuilder](#livepollresultsbuilder) means the
  event-wide board, the session live page, and the post-vote response all compute tallies identically,
  so a pushed change and a pulled refresh can never disagree (`[Rubric §1, SOLID]`).
- **Where it's used**: dispatched by the `GET /api/livepolls/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:53,65`), which is the attendee-facing
  poll list on both live surfaces.

### GetPollResultsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetPollResults` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs:24` · Level 10 · class

- **What it is**: the read handler returning one poll's live tallies with the caller's own vote, scoped
  to what that caller is allowed to see
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs:24`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's one published-scope
  gate over Conference), and [LivePollResultsBuilder](#livepollresultsbuilder) (`:24-27`); it
  implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetPollResultsQuery, Result<LivePollResultsDTO>>` (`:27`) over
  [LivePoll](#livepoll), [LivePollResultsDTO](#livepollresultsdto), and
  [LivePollAuthorization](#livepollauthorization).
- **Concept**: this is still the single-poll refresh a client runs when a `poll.results-changed` push
  arrives (see [GetPollResultsQuery](#getpollresultsquery)). `[Rubric §12, Performance]`: it re-reads
  exactly one card rather than the whole open-poll list, which is the pull half of ADR-039's
  push-a-signal-then-fetch model.
- **Concept introduced, the BR-236 visibility gate (SEC-ADC-27), converted to NOT FOUND.** `[Rubric
  §11, Security]`. The class doc comment states the scope
  (`GetPollResultsHandler.cs:13-17`): an attendee reads a poll that reached Open or Closed on a
  published event or session; organizers, the `LiveManage` capability, and a session's assigned
  speakers keep the any-status view including Draft. The published flag is the Conference module's
  fact, so `EnsureVisibleAsync` (`:93-123`) reads it through
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) (doc comment, `:86-92`): a session poll
  calls `liveScopeGate.GetSessionAsync` (whose facts also carry the assigned speakers the BR-236
  fallback needs, `:98-110`), an event-wide poll calls `liveScopeGate.GetEventAsync` (`:112-122`).
  Only the outage short-circuits: each branch tests `LiveScopeGate.IsUnavailable(...)` and returns the
  gate's 503 errors (`:101-104`, `:113-116`). A scope Conference refuses (NotFound or Invariant) is not
  an outage, so it reads as unpublished, with a `null` session info for the fallback (`:106-107`,
  `:120`), and only the rights fallback can still show that poll. `IsAudienceReadable` (`:66-67`) is
  the readable test (published and `Open` or `Closed`); a poll that fails it falls back to
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) through `EnsureManageRights`
  (`:74-81`), passing `query.CallerCanManageLive` as the capability flag (`:76`). The doc comment is
  explicit about why a denial maps to the same `NotFoundError()` (`:83-84`) as a missing poll
  (`:18-21`): poll ids are sequential, so a distinct forbidden answer would turn this endpoint into an
  existence oracle over every unopened draft of the conference.
- **Walkthrough**: `ArgumentNullException.ThrowIfNull(query)` (`GetPollResultsHandler.cs:34`); resolve
  the repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityReader<LivePoll, LivePollIdentifierType>` (`:36`);
  load the poll with `Options`, no-tracking (`:37-41`); NotFound guard via `NotFoundError()` (`:43-46`);
  the visibility gate, `EnsureVisibleAsync(poll, query, ...)` (`:48`), whose failure short-circuits the
  same way (`:49-52`); delegate the tally to
  [LivePollResultsBuilder.BuildAsync(poll, query.UserId, ...)](#livepollresultsbuilder) (`:54`) and
  return it (`:56`). It still applies no status filter beyond the gate, so results stay readable for a
  Closed poll, which is why the UI can still show a final tally after a poll closes.
- **Why it's built this way**: the compact "load one, gate it, build the tally, return" shape keeps the
  read half of the same [LivePollResultsBuilder](#livepollresultsbuilder) that
  [CastVoteHandler](#castvotehandler) writes through, and passing `query.UserId` (rather than `null`,
  as the broadcast path does) is exactly what makes this the *personalized* view of numbers the shared
  push deliberately depersonalizes. Reusing `LivePollAuthorization.EnsureCanManage` for the rights
  fallback rather than a second copy of BR-236 is what keeps the read and write paths from drifting
  apart.
- **Where it's used**: dispatched by the `GET /api/livepolls/{id}/results` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs:83,94`).

### GetSessionManagePollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetSessionManagePolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsHandler.cs:20` · Level 10 · class

- **What it is**: the read handler for the per-session moderation panel. It returns all of one session's
  polls (Draft, Open, and Closed) with their options, newest first, after enforcing the BR-236 rights
  rule itself
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsHandler.cs:20`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice), and
  [LivePollDTOMapper](#livepolldtomapper) (`:20-23`); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetSessionManagePollsQuery, Result<IReadOnlyList<LivePollDTO>>>` (`:23`) and uses
  [LivePollAuthorization](#livepollauthorization), [LivePoll](#livepoll), and
  [LivePollDTO](#livepolldto).
- **Concept introduced, authorization on the read path.** `[Rubric §11, Security]` and `[Rubric §7,
  Microservices Readiness]`. This is the one query in the poll family that gates itself, and its own
  comment says why it has to reach across a module boundary to do it (`:32-33`): the assigned-speaker
  list is the Conference module's fact, so the rights check reads it exactly as the create, open, and
  close paths do. The sequence is: `GetSessionLiveInfoAsync(query.SessionId, ...)` (`:34-36`) with a
  verbatim propagation of that call's failure (`:37-40`), then
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) with the caller's capability flag
  (`query.CallerCanManageLive`), speaker claim, and the fetched session info (`:42-46`),
  short-circuiting on refusal (`:47-50`). The rule itself is small and shared: a caller holding the
  `LiveManage` capability (the Organizer role by default) passes unconditionally, a speaker passes when
  the session's `SpeakerIds` contains their claim, everyone else gets `Error.Forbidden` with the code
  `LivePoll.NotAuthorized`
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs:22-32`, decided by
  `CanManage` at `:55-68`).
- **Concept, the read repository.** Once past the gate the handler asks for
  `GetReadRepository<LivePoll, LivePollIdentifierType>()` (`:52`) rather than the read-write
  `GetRepository` its sibling [GetEventPollsHandler](#geteventpollshandler) uses. `[Rubric §8, Data
  Architecture]`: a query that cannot write is easier to reason about than one that merely chooses not
  to.
- **Walkthrough**: `ArgumentNullException.ThrowIfNull(query)` (`:30`); the two-step authorization
  (`:34-50`); `GetAllAsync([nameof(LivePoll.Options)], where: p => p.SessionId == query.SessionId,
  asTracking: false, ...)` (`:53-57`); then the same ordering and projection as the event-wide list,
  `[.. polls.OrderByDescending(p => p.Id).Select(dtoMapper.MapToDTO)]` (`:60`), with the comment
  spelling out that the match is intentional so both moderation surfaces agree (`:59`).
- **Why it's built this way**: the class doc comment states the design decision plainly (`:12-19`).
  Rights here follow BR-236 rather than the organizer-only `LiveManage` capability the event-wide manage
  list carries, so a speaker moderating their own session gets the real list instead of a 403 they have
  to work around. That is a case where a coarse role-based gate at the controller edge could not express
  the rule, and the handler is the only layer that can reach both the caller's claims (on the query)
  and the Conference-owned speaker assignment.
- **Where it's used**: dispatched by the `GET /api/livepolls/manage?sessionId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:183,187`), which deliberately carries no
  `[HasPermission]` attribute (`:179-182`).

### DeleteLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Delete` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Delete/DeleteLivePollHandler.cs:18` · Level 10 · class (sealed)

- **What it is**: the poll delete use case: a mutate handler that enforces the BR-236 authoring rights,
  then runs the aggregate's own `Delete()`, loading the option collection the cascade has to see.
- **Depends on**:
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  (base, closed over [DeleteLivePollCommand](#deletelivepollcommand), [LivePoll](#livepoll) and
  `LivePollIdentifierType`, `:21`), [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (forwarded to
  the base) and
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the
  cross-module read of a session's assigned speakers, `:18-20`), and
  [LivePollAuthorization](#livepollauthorization) for the rights decision.
- **Concept introduced, rights check before the aggregate rule.** `[Rubric §11, Security]` assesses
  that authorization is enforced in the use case, not left to the endpoint. The base owns the workflow
  (load by id with `Includes`, return NotFound when missing, call `MutateAsync`, save on success; the
  same shared write workflow [CloseLivePollHandler](#closelivepollhandler) uses, see
  `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:347-359`).
  This handler supplies three members: `Includes` (`:24`), `EntityId` (`:27`) and `MutateAsync`
  (`:30-51`). `[Rubric §8, Data Architecture]` assesses whether a soft-delete leaves the store
  consistent, and the class comment names the failure mode `Includes` avoids:
  [LivePoll.Delete](#livepoll) cascades soft-delete to its owned options
  (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:208-210`), but only over the children **actually
  loaded**, so an unloaded collection would leave the option rows active under a soft-deleted poll,
  still reachable by the results builder and by exports.
- **Walkthrough**
  - `Includes` (`:24`): `[nameof(LivePoll.Options)]`, so the aggregate arrives with its options
    materialized.
  - `EntityId` (`:27`): returns `command.PollId`, the key the base loads by.
  - `MutateAsync` (`:30-51`): `sessionInfo` starts `null` (`:37`). Only for a caller without the
    `LiveManage` capability on a session poll
    (`!command.CallerCanManageLive && poll.SessionId is { } sessionId`, `:38`) does it
    read the session's live info through `GetSessionLiveInfoAsync` (`:40`), returning the lookup's
    failure unchanged if that fails (`:41-42`). The L228 comment (`:35-36`) gives the reason: the
    lookup only decides a speaker's rights, so an organizer can still delete a poll whose session was
    deleted or turned ineligible. An event-wide poll, or a caller holding `LiveManage`, passes `null`.
    It then calls `LivePollAuthorization.EnsureCanManage(command.CallerCanManageLive, command.CallerSpeakerId,
    sessionInfo, nameof(DeleteLivePollHandler))` (`:47-48`) and returns either that refusal or
    `poll.Delete()` (`:50`).
  - No domain event is raised by the handler: that belongs to [LivePoll.Delete](#livepoll), which is also
    where the BR-228 "close an open poll before deleting it" refusal lives
    (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:197-204`).
- **Why it's built this way**: the rights rule is shared with open and close through
  [LivePollAuthorization](#livepollauthorization), so a speaker's reach cannot drift between verbs, while
  the delete rules that are *domain* rules stay on the aggregate. Subclassing the mutate base keeps the
  load-refuse-save workflow identical to the module's other lifecycle verbs.
- **Where it's used**: dispatched by
  [LivePollsController.DeleteAsync](#livepollscontroller)
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:148-150`), an endpoint with no
  `[HasPermission]` attribute (`:139-143`) because rights are the BR-236 rule this handler enforces
  (doc comment, `:135-137`), as `ICommandHandler<DeleteLivePollCommand, Result>`
  (`LivePollsController.cs:45`).

### OpenLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Open` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollHandler.cs:21` · Level 10 · class

- **What it is**: the command handler for the Draft to Open transition. It authorizes the caller,
  fetches the live window from Conference and snapshots it onto the poll, and after the commit enqueues
  `poll.opened` best-effort (doc comment,
  `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollHandler.cs:14-20`).
- **Depends on**: the same set as [CloseLivePollHandler](#closelivepollhandler), including
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue) (`:24`), plus a BCL
  `TimeProvider` for the current instant (`:25`); it derives from the same
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  closed over `(OpenLivePollCommand, LivePoll, LivePollIdentifierType)` (`:27`).
- **Concept introduced, snapshotting a cross-service window to avoid per-vote chatter.** `[Rubric §12,
  Performance & Scalability]` and `[Rubric §7, Microservices Readiness]`. This handler overrides the
  same four hooks as [CloseLivePollHandler](#closelivepollhandler) (`EntityId` at `:30`, `RowVersion` at
  `:36`, `LogMutated` at `:79-80`, `OnMutatedAsync` at `:83-91`), with one added responsibility inside
  `MutateAsync`: before opening, it resolves the live window. For a session poll it reuses the
  `SessionLiveInfo` it already fetched for authorization (unwrapped by a `TryGetValue` guard at
  `:49-50`), reading `LiveWindowStartUtc` and `LiveWindowEndUtc` off it (`:48-58`); for an event-wide
  poll it authorizes first and then makes a different gRPC call, `GetEventLiveInfoAsync(poll.EventId, ...)`
  (`:67`), unwrapping it the same way (`:68-69`) and reading the window off that (`:71-72`). It then
  returns `poll.Open(timeProvider.GetUtcNow().UtcDateTime, windowStartUtc, windowEndUtc)` (`:75`). Inside
  the domain, `Open` refuses a poll that is not Draft or an instant outside the window, then stores the
  live-window end on the poll (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:106-125`), so that
  afterwards every vote can be window-checked locally by `CanAcceptVote`
  (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:169-176`) with no further cross-service call. That
  is the performance point: one lookup at open time replaces one lookup per vote, on the highest
  frequency operation in the whole layer.
- **Walkthrough**: the base runs load, NotFound guard, and ADR-035 rowversion stamping before this class
  sees anything (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:294-310`,
  fed by `EntityId` at `:30` and `RowVersion` at `:36`). `MutateAsync` (`:39-76`) declares the two window
  locals (`:44-45`), branches on `poll.SessionId` (`:46`), and in each arm authorizes through
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization), passing `command.CallerCanManageLive`
  and `command.CallerSpeakerId` (`:52-55` for a session, `:62-65` for an event, where the event arm
  passes `sessionInfo: null` so only the LiveManage capability can pass) before resolving the window;
  it ends with the domain call at `:75`, whose
  failure the base turns into the handler's failure without saving
  (`MutateEntityHandlerBase.cs:312-314`). After the commit the base calls `LogMutated` (`:79-80`, the
  `[LoggerMessage]` partial at `:113-114`, whose template uses `{ConferenceEventId}` for the reason given
  in [CloseLivePollHandler](#closelivepollhandler)) and then `OnMutatedAsync` (`:83-91`), which calls
  `EnqueueOpened` (`:99-111`): same channel-key choice as the close path (`:101-103`), but the payload
  is a `LivePollOpenedPayload(poll.Id, poll.EventId, poll.Question)` (`:106`), carrying the question so
  a subscriber can render the new card without a fetch, published under the
  `LivePollChannel.PollOpened` event name (`"poll.opened"`,
  `MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:14`). As with the close path there is no
  swallow-and-log guard, because the enqueue never rejects (doc comment, `:93-98`).
- **Why it's built this way**: snapshotting the window end at Open is the
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) live-layer design. It keeps
  the hot vote path free of Conference round-trips and makes vote acceptance deterministic even if
  Conference is briefly unreachable, at the accepted cost that a window changed after the open is not
  reflected on an already-open poll.
- **Caveats / not-in-source**: the session arm reuses the `SessionLiveInfo` fetched for the rights check
  and the event arm issues a separate `GetEventLiveInfoAsync`, so an event-wide open costs one gRPC call
  and a session open also costs one; whether those two live-window sources can ever disagree for the
  same session is a Conference-side question and is not determinable from this file.
- **Where it's used**: dispatched by the `POST /api/livepolls/{id}/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:85,100`); paired with
  [CloseLivePollHandler](#closelivepollhandler).

### GetModerationQueueQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetModerationQueue` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueQuery.cs:14` · Level 0 · record

- **What it is**: the read message behind the moderator's Q&A queue for one session. It asks for a session's questions in **every** status (BR-236) and carries the caller's rights alongside the target, as a `sealed record` with three positional members (`GetModerationQueueQuery.cs:14-17`).
- **Depends on**: the identifier aliases `SessionIdentifierType` and `SpeakerIdentifierType?` (`GetModerationQueueQuery.cs:15-16`), the per-module `global using` aliases introduced in the [primer](00-primer.md#2-architectural-styles-this-codebase-commits-to). No first-party class dependencies: a query record is data only. It is answered by [GetModerationQueueHandler](#getmoderationqueuehandler) through the read side of the CQRS pipeline ([IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)).
- **Concept introduced**: **carrying the caller's authorization facts on the message instead of resolving them in the handler.** The two extra members are not filters, they are the inputs to a rights check: `CallerSpeakerId` is the caller's `speaker_id` claim when present, and `CallerCanManageLive` says whether the caller holds the LiveManage capability (`engagement:live:manage`), which Organizer holds by default (`GetModerationQueueQuery.cs:11-12`). Both are bound at the API edge (`:4-6`): the controller evaluates the capability through `LiveCallerRights.CanManageLiveAsync`, the same `perm:` policy a `[HasPermission]` endpoint uses, so role grants, stored grants and permission claims all count (`MMCA.ADC.Engagement.API/Authorization/LiveCallerRights.cs:14-16`, `:37-43`). The handler therefore never reaches for ambient `HttpContext` state and stays a pure function of its message. `[Rubric §11, Security]` assesses whether identity is derived from a trustworthy source; both rights inputs come from the authenticated principal in [SessionQuestionsController](#sessionquestionscontroller) rather than from the request body, so a client cannot self-declare the manage right. `[Rubric §14, Testability]` assesses how easily a unit can be exercised; because the rights inputs are message fields, every BR-236 branch is a plain constructor argument in a unit test with no auth stack to stand up.
- **Walkthrough**: `SessionId` (`GetModerationQueueQuery.cs:15`) selects the session; `CallerSpeakerId` (`:13`) is the nullable speaker claim; `CallerCanManageLive` (`:14`) is the capability flag. Positional record members are `init`-only, so the query is immutable once built.
- **Why it's built this way**: the moderation view is a different projection of the same table than the attendee view, with a different audience, so it gets its own message rather than a `bool includeAll` flag on [GetSessionQuestionsQuery](#getsessionquestionsquery). Two messages keep each read's authorization contract explicit.
- **Where it's used**: constructed in [SessionQuestionsController](#sessionquestionscontroller) on the `GET /SessionQuestions/moderation` route (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:108-118`, the query built at `:116`) and dispatched to [GetModerationQueueHandler](#getmoderationqueuehandler).

### GetSessionQuestionsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetSessionQuestions` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsQuery.cs:15` · Level 0 · record

- **What it is**: the read message for the attendee view of a session's Q&A. It asks for one session's questions from the calling user's perspective, as a `sealed record` with two positional members (`GetSessionQuestionsQuery.cs:15-17`).
- **Depends on**: the aliases `SessionIdentifierType` and `UserIdentifierType` (`GetSessionQuestionsQuery.cs:16-17`). No first-party class dependencies; it is answered by [GetSessionQuestionsHandler](#getsessionquestionshandler).
- **Concept introduced**: the **caller-scoped read**. The same session yields a different result set per caller: the handler returns the Approved questions plus *the caller's own* submissions the ranked Approved slice did not return (Pending, Dismissed, or an Approved one ranked below the cap), so authors can track their submissions (`GetSessionQuestionsQuery.cs:5-11`). The XML summary is careful about provenance: that visibility split is a contract of this read rather than a numbered business rule, because BR-238 covers anonymity only (`:6-8`). Carrying `UserId` in the message rather than reading ambient context inside the handler keeps the read pure and testable. `[Rubric §6, CQRS and Event-Driven]` assesses whether reads and writes are cleanly separated; this record is a read message with no mutation surface and no handler-side state. `[Rubric §11, Security]` assesses data scoping; `UserId` is not a client-supplied field: the controller takes it from `currentUserService.RequireUserId(...)` and rejects an unauthenticated caller before building the query (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:89-96`), so a user cannot request another user's private submissions.
- **Walkthrough**: `SessionId` (`GetSessionQuestionsQuery.cs:16`) selects the session; `UserId` (`:13`) scopes both the personal non-approved rows and the caller's own-upvote flags. Both members are `init`-only.
- **Why it's built this way**: a per-caller read cannot be output-cached the way the anonymous Conference reads are, so it is modeled as a plain live query; two fields are the minimum needed to express "this session, as seen by this user."
- **Where it's used**: constructed in [SessionQuestionsController](#sessionquestionscontroller) on the `GET /SessionQuestions` route (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:82-97`) and dispatched to [GetSessionQuestionsHandler](#getsessionquestionshandler) behind the session live Q&A panel.

### SubmitQuestionCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommand.cs:14` · Level 0 · record

- **What it is**: the write message for asking a question in a live session (BR-231/BR-233). A `sealed record` with three positional members (`SubmitQuestionCommand.cs:14-17`).
- **Depends on**: the aliases `SessionIdentifierType` and `UserIdentifierType` plus a `string Text` payload (`SubmitQuestionCommand.cs:15-17`). Consumed by [SubmitQuestionCommandValidator](#submitquestioncommandvalidator) and [SubmitQuestionHandler](#submitquestionhandler).
- **Concept introduced**: the first Q&A **command message**, and with it the trust boundary the XML summary states outright (`SubmitQuestionCommand.cs:6-8`): `UserId` is bound from the caller's token at the API edge, **never** from the request body. The controller builds the command from the authenticated principal (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:64-70`), so a client cannot post as another author. `[Rubric §11, Security]` assesses trust boundaries around identity; the author id is deliberately kept off the client-controlled surface. `[Rubric §6, CQRS and Event-Driven]` assesses read/write separation; this is a mutation message that flows through the validating and transactional decorators (see [group-05](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)) that queries skip.
- **Walkthrough**: `SessionId` (`SubmitQuestionCommand.cs:15`) is the target session; `Text` (`:13`) is the question body, documented as 1 to 500 characters per BR-231 (`:9`) but enforced by the validator and the domain, not by the record; `UserId` (`:14`) is the token-bound author.
- **Why it's built this way**: length and presence rules live in a FluentValidation validator so the message stays a plain data carrier and the rules run in the pipeline's validating stage before a transaction opens or a cross-service lookup is made.
- **Where it's used**: validated by [SubmitQuestionCommandValidator](#submitquestioncommandvalidator), handled by [SubmitQuestionHandler](#submitquestionhandler), dispatched from the `POST /SessionQuestions` route of [SessionQuestionsController](#sessionquestionscontroller).

### ToggleUpvoteCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteCommand.cs:14` · Level 0 · record

- **What it is**: the write message that sets or clears the caller's upvote on a session question (BR-235/BR-237). A `sealed record` with three positional members (`ToggleUpvoteCommand.cs:14-17`).
- **Depends on**: `SessionQuestionIdentifierType` (the question being voted on), `UserIdentifierType`, and a `bool Upvote` intent flag (`ToggleUpvoteCommand.cs:15-17`). Consumed by [ToggleUpvoteCommandValidator](#toggleupvotecommandvalidator) and [ToggleUpvoteHandler](#toggleupvotehandler).
- **Concept introduced**: the **explicit desired-state toggle**. Instead of separate "add upvote" and "remove upvote" commands, one command carries a `bool` naming the state the caller wants to end up in, and the summary makes the idempotency contract explicit: "Toggling to a state the caller is already in is a no-op success" (`ToggleUpvoteCommand.cs:8`). That shape lets a flaky mobile client retry safely, since the second identical tap changes nothing and still returns success (the handler's no-op branches at `ToggleUpvoteHandler.cs:135-138` and `:167-170` are where the contract is honored). As with the other write messages, `UserId` is token-bound, never from the body (`ToggleUpvoteCommand.cs:6-8`). `[Rubric §9, API and Contract Design]` assesses whether a contract is safe to call twice; the desired-state design makes the operation naturally idempotent without a request id. `[Rubric §11, Security]` again: the voter identity is not client-supplied.
- **Walkthrough**: `QuestionId` (`ToggleUpvoteCommand.cs:15`) targets the question; `UserId` (`:13`) is the token-bound voter; `Upvote` (`:14`) is `true` to upvote and `false` to remove.
- **Why it's built this way**: a single toggle keeps both the HTTP surface and the client state machine small, and pushes the "already in that state" branch into the handler where the [SessionQuestionUpvote](#sessionquestionupvote) soft-delete and reactivate dance already lives.
- **Where it's used**: validated by [ToggleUpvoteCommandValidator](#toggleupvotecommandvalidator), handled by [ToggleUpvoteHandler](#toggleupvotehandler), dispatched from the `POST /SessionQuestions/{id}/upvotes` (set) and `DELETE /SessionQuestions/{id}/upvotes` (withdraw) routes of [SessionQuestionsController](#sessionquestionscontroller) (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:202-220`), both of which build the command in `ToggleUpvoteAsync` (`:234-252`).

### ToggleUpvoteCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteCommandValidator.cs:8` · Level 1 · class

- **What it is**: the FluentValidation rule set for [ToggleUpvoteCommand](#toggleupvotecommand), run before the handler by the validating decorator. A `sealed class` extending `AbstractValidator<ToggleUpvoteCommand>` (`ToggleUpvoteCommandValidator.cs:8`).
- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet, `ToggleUpvoteCommandValidator.cs:1`) and the identifier aliases the rules compare against. It is discovered by assembly scanning and invoked by the validating stage of the command pipeline (see [group-06](group-06-validation.md) and [group-05](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)).
- **Concept introduced**: the two-part message convention every validator in this codebase follows. Each rule attaches both a human `WithMessage` and a machine `WithErrorCode`, and the codes are namespaced by feature: `SessionQuestionUpvote.QuestionId.Required` (`ToggleUpvoteCommandValidator.cs:15`) and `SessionQuestionUpvote.UserId.Required` (`:20`). A client or a test asserts on the stable code, never on the prose. `[Rubric §24, Forms/Validation/UX Safety]` assesses whether input is rejected structurally and legibly; the paired message and code do both. `[Rubric §6, CQRS and Event-Driven]` assesses pipeline discipline; validation is a decorator concern here, not hand-rolled inside the handler.
- **Walkthrough**: the constructor declares exactly two rules (`ToggleUpvoteCommandValidator.cs:10-21`). `QuestionId` must not equal `default(SessionQuestionIdentifierType)` (`:12-15`) and `UserId` must not equal `default(UserIdentifierType)` (`:17-20`). Both are structural presence guards. The behavioral rules (an author cannot upvote their own question, the question must be Approved, the live window must still be open) deliberately live in [ToggleUpvoteHandler](#toggleupvotehandler) and on the [SessionQuestion](#sessionquestion) aggregate, because they need loaded state a validator does not have.
- **Why it's built this way**: cheap stateless guards run first so a malformed command never reaches a repository or opens a transaction; anything that needs the persisted question is left to the handler.
- **Where it's used**: resolved and executed by the validating command decorator for [ToggleUpvoteCommand](#toggleupvotecommand).

### SubmitQuestionCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommandValidator.cs:9` · Level 7 · class

- **What it is**: the FluentValidation rule set for [SubmitQuestionCommand](#submitquestioncommand) (BR-231). A `sealed class` extending `AbstractValidator<SubmitQuestionCommand>` (`SubmitQuestionCommandValidator.cs:9`).
- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet, `SubmitQuestionCommandValidator.cs:1`) and, notably, the domain type [SessionQuestionInvariants](#sessionquestioninvariants) from `MMCA.ADC.Engagement.Domain.SessionQuestions` (`:2`).
- **Concept introduced**: **one number, one home.** The text-length rule does not hardcode 500. It reads `SessionQuestionInvariants.TextMaxLength` both for the `MaximumLength(...)` call and for the interpolated message (`SubmitQuestionCommandValidator.cs:22-23`), and that constant is itself an alias of `SessionQuestionDTO.TextMaxLength` (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs:13`), where the literal `500` is declared once in the Shared layer that the UI, the application validator, and the domain factory can all reach (`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs:18`). Application-layer validation and the domain's `EnsureTextIsValid` (`SessionQuestionInvariants.cs:30-38`) therefore enforce the same bound and cannot drift. `[Rubric §4, DDD]` assesses whether rules belong to the domain; the limit is owned there and merely referenced here. `[Rubric §15, Best Practices & Code Quality]` assesses duplication of business constants; the chain from DTO to invariant to validator means changing the cap is a one-line edit.
- **Walkthrough**: three rules in the constructor (`SubmitQuestionCommandValidator.cs:11-30`). `SessionId` must not be `default`, code `SessionQuestion.SessionId.Required` (`:13-16`). `Text` must be `NotEmpty` (code `SessionQuestion.Text.Required`) and within `SessionQuestionInvariants.TextMaxLength` (code `SessionQuestion.Text.Invalid`), with the "1-N characters" message built from the same constant (`:18-24`). `UserId` must not be `default`, code `SessionQuestion.UserId.Required` (`:26-29`).
- **Why it's built this way**: the presence checks fail fast, before [SubmitQuestionHandler](#submitquestionhandler) spends a cross-service gRPC call resolving the session; reading the max length from the domain keeps the validator honest if the business limit moves.
- **Where it's used**: executed by the validating command decorator ahead of [SubmitQuestionHandler](#submitquestionhandler).

### ToggleUpvoteHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs:20` · Level 9 · class

- **What it is**: the command handler that applies an upvote toggle, enforces the Q&A upvote rules, and returns the fresh active-upvote count. It broadcasts nothing itself: the `question.upvote-changed` push (count only, BR-238) is raised as a domain event by the aggregate and enqueued post-commit by [SessionQuestionUpvoteChangedHandler](#sessionquestionupvotechangedhandler) (`ToggleUpvoteHandler.cs:16-18`). A `sealed partial class` implementing [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) as `ICommandHandler<ToggleUpvoteCommand, Result<int>>` (`ToggleUpvoteHandler.cs:20-26`).
- **Depends on**: six primary-constructor parameters (`ToggleUpvoteHandler.cs:20-26`): [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) for repositories, [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the Engagement-side gate over the Conference cross-module lookup) for the verified-participant rule and the published-scope gate (`:22`), `TimeProvider` (BCL) for a testable clock, [IUniqueConstraintViolationDetector](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector) to recognize a lost unique-index race, [IConcurrencyConflictDetector](group-07-persistence-ef-core.md#iconcurrencyconflictdetector) to recognize a lost row-version race (`:25`), and `ILogger<ToggleUpvoteHandler>`. Note what is absent: no live-channel dependency at all, neither [ILiveChannelPublisher](group-10-notifications.md#ilivechannelpublisher) nor the [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue) that its sibling [SubmitQuestionHandler](#submitquestionhandler) takes. It works with the [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) aggregates and returns [Error](group-01-result-error-handling.md#error) failures through [Result](group-01-result-error-handling.md#result).
- **Concept introduced**: the **soft-delete and reactivate toggle behind a filtered unique index**, called the BR-135 dance in the summary (`ToggleUpvoteHandler.cs:11-13`). A user may hold at most one *active* upvote per question (BR-235, `:80-82`). Un-upvoting soft-deletes the row instead of hard-deleting it, and a later re-upvote reactivates that same row rather than inserting a duplicate the unique index would reject. That is why the load uses the repository's resurrection read, `FindIncludingDeletedAsync`, which returns the matching rows already partitioned into active and soft-deleted in one round trip (`:83-86`, contract at `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs:217-221`). `[Rubric §8, Data Architecture]` assesses soft-delete discipline and uniqueness; reactivation plus the filtered index keep at most one live vote without churning keys (see [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)). `[Rubric §12, Performance and Scalability]` assesses hot-path write cost; upvotes never touch the question row, so a popular question does not serialize its voters behind one rowversion.
- **Walkthrough**: first run the caller checks through `EnsureCallerMayWriteAsync` and return its failure (`ToggleUpvoteHandler.cs:51-53`, helper at `:37-44`). The helper calls `ErasedUserGuard.EnsureNotErasedAsync(...)`, so an erased account's still-valid token cannot leave an upvote under its id (L207, `:39`), and for an upvote-on only it then applies the verified-participant rule through `LiveScopeGate.EnsureVerifiedParticipantAsync` (S-ADC-identity-02, `:40-43`), which refuses an account with neither a linked ticket nor a confirmed email with the forbidden `Engagement.VerifiedParticipantRequired` error (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:48-58`); removing an upvote stays open to every caller that is not erased (`:31-32`). Then load the question untracked by id (`:55-60`) and fail with `Error.NotFound` when missing (`:62-66`). Refuse an upvote on the caller's own question by comparing `question.UserId` with the caller, returning `Error.Invariant` code `SessionQuestionUpvote.OwnQuestion` (`:69-76`); this is a handler rule, and both the class summary and the inline comment say no business rule states it (BR-235 does not, `:13-14`, `:68`). Take the upvote repository (`:78`) and run the resurrection read for `(question, user)` **with tracking** so a reactivation actually saves (`:83-86`), then pick the first of each partition (`:87-88`). Branch on intent (`:90-92`): `ApplyUpvoteAsync` for `Upvote == true`, `RemoveUpvote` otherwise, propagating any failure (`:93-94`). `ApplyUpvoteAsync` (`:202-249`) returns a no-op success when an active row already exists (`:210-213`), otherwise checks BR-237 through the aggregate's `question.CanAcceptUpvote(nowUtc)` (`:215-217`, which rejects a non-Approved question or one past its snapshotted `LiveWindowEndUtc`, `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs:216-237`). It then applies the published-scope gate (L105) that mirrors [SubmitQuestionHandler](#submitquestionhandler): `liveScopeGate.IsPublishedAsync(default, question.SessionId, ...)` (`:222-224`) answers a session scope by its owning event and reads a scope Conference refuses as unpublished (`LiveScopeGate.cs:98-117`). A gate failure is only ever the outage, the retryable 503 with code `Engagement.LiveScopeUnavailable` (`LiveScopeGate.cs:25-26`, `:46`), and is propagated (`:225-226`); an unpublished session answers the same `Error.NotFound` as a question that does not exist, so the toggle never confirms that an unpublished session exists (`:219-221`, `:228-232`). Finally it either `Reactivate()`s the soft-deleted row (`:234-240`) or creates a new one through `SessionQuestionUpvote.Create(...)`, unwraps it with `TryGetValue` (propagating a factory failure), and adds it (`:242-248`). `RemoveUpvote` (`:255-266`) soft-deletes the active row via `Delete()` or no-ops; like the eligibility re-check and the verified-participant rule, the published gate sits only on the upvote-on path, so withdrawing stays allowed. Only when something actually changed (`:96-97`) does the upvote-on path re-check eligibility (`:101-106`) and then save through `SaveUpvoteAsync` and log (`:108-110`); removing an upvote deliberately skips the re-check so a voter can still withdraw after a dismissal or after the window closes, because BR-237 restricts upvoting only (`:99-100`). `SaveUpvoteAsync` (`:134-159`) wraps `SaveChangesAsync` and classifies the save into three shapes (`:140-142`): a first insert (upvote on, no active and no soft-deleted row), a reactivation (upvote on, no active row, a soft-deleted row exists), and a removal (upvote off, an active row exists). Each shape has its own `catch ... when` filter that absorbs only its own lost race and logs it at Debug: a first insert absorbs a unique-constraint violation (`:147-150`); a reactivation absorbs either a concurrency conflict or a unique-constraint violation through `IsLostReactivationRace` (`:151-154`, helper at `:167-169`); a removal absorbs a concurrency conflict (`:155-158`). Finally the handler recomputes the count with `CountAsync` filtered on `SessionQuestionId` alone (`:113-115`), relying on the global soft-delete query filter to exclude withdrawn votes, and returns `Result.Success(upvoteCount)` (`:121`).
- **Why it's built this way**: three same-user concurrency cases are absorbed, each only in its own shape. A concurrent first upvote by the same user (two taps, two requests) can lose the filtered unique index to the other request; a concurrent re-upvote after a removal can lose the concurrency check on the soft-deleted row both requests reactivated (or the unique index); and two concurrent un-upvotes both soft-delete the one active row, so the second save fails the row's concurrency check. The doc comment at `:124-133` explains why none of these is a 409: the caller's intent is satisfied either way (upvoted, or the idempotent no-op the toggle promises under BR-235), and the count read that follows reports the state the winning request produced. Each filter is gated on the shape (`:140-142`), so any other save failure still throws. The fourth case is the moderator race: `RecheckQuestionAcceptsUpvoteAsync` (`:181-195`) exists because of a race a rowversion cannot catch, and the doc comment says so precisely (`:171-180`): the upvote only inserts or updates a `SessionQuestionUpvote` row and never touches the question row, so the question's concurrency token is never part of this unit of work. A moderator's dismissal committing between the first eligibility check and the save would otherwise slip through, so the handler re-reads the question fresh immediately before saving. A millisecond residue remains and is explicitly accepted (`:176-179`): such an upvote is indistinguishable from one cast just before the dismissal. This handler does not publish, for two reasons recorded at `:117-120`: publishing here would await a gRPC call on the request path, and it could announce an upvote that a later rollback discards. `TimeProvider` injection makes the live-window check deterministic under test. See [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) for the live-channel transport the downstream event uses.
- **Where it's used**: dispatched by [SessionQuestionsController](#sessionquestionscontroller) when an attendee taps upvote; the returned `int` updates the caller's own UI immediately, while the post-commit [SessionQuestionUpvoteChanged](#sessionquestionupvotechanged) domain event carries the count-only broadcast to everyone else.
- **Caveats / not-in-source**: the filtered unique index that makes the reactivate path necessary is declared in the EF configuration, not in this handler.

### GetModerationQueueHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetModerationQueue` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueHandler.cs:19` · Level 9 · class

- **What it is**: the query handler behind the moderation queue. It returns a session's questions in every status, Pending first, to callers holding the LiveManage capability (Organizer by default) and to the session's assigned speakers (BR-236). A `sealed class` implementing [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) as `IQueryHandler<GetModerationQueueQuery, Result<IReadOnlyList<SessionQuestionDTO>>>` (`GetModerationQueueHandler.cs:19-23`).
- **Depends on**: four primary-constructor parameters (`GetModerationQueueHandler.cs:19-23`): [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) (the abstraction that keeps the EF Core `ToListAsync` extension out of the Application layer), [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the Conference cross-module contract), and [SessionQuestionViewBuilder](#sessionquestionviewbuilder). It also uses the module-internal [LivePollAuthorization](#livepollauthorization) helper and projects to [SessionQuestionDTO](#sessionquestiondto).
- **Concept introduced**: **authorization that depends on data another service owns.** Engagement cannot answer "is this caller a speaker on this session" by itself: the speaker assignment lives in Conference. So the handler first fetches [SessionLiveInfo](group-17-conference-domain.md#sessionliveinfo) over the cross-module contract (`GetModerationQueueHandler.cs:33`) and then hands the caller's rights (`query.CallerCanManageLive` and `query.CallerSpeakerId`) plus that remote fact to `LivePollAuthorization.EnsureCanModerateQuestions` (`:37-38`), which applies the same private `CanManage` rule as the poll path (a caller holding the LiveManage capability passes outright, otherwise the caller's speaker id must appear in `sessionInfo.SpeakerIds`; called at `MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs:48`, rule at `:55-68`, capability short-circuit at `:60-63`) but fails with `Error.Forbidden` code `SessionQuestion.NotAuthorized` and a question-specific message (`:50-53`), so a speaker is not told they cannot manage a poll. Sharing the `CanManage` rule with the live-poll use cases means one BR-236 rule, one implementation. `[Rubric §7, Microservices Readiness]` assesses whether modules respect ownership across a process boundary; the speaker list is fetched, never joined (see [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). `[Rubric §11, Security]` assesses authorization placement; the check runs in the application layer before any data is read, so a forbidden caller never sees a row.
- **Walkthrough**: fetch the session's live facts and short-circuit on failure (`GetModerationQueueHandler.cs:33-35`), which also enforces the Conference-owned session eligibility rules. Run the rights check and short-circuit on failure (`:37-40`). Take the question repository (`:47`) and compose an untracked query filtered to the session, ordered by `Status` ascending then `Id` **descending**, capped at `MaxReturnedQuestions` (`:48-54`); the cap is a public `const int` of 200 (`:26`), a server-side bound so a flooded session cannot return an unbounded payload. Descending id is deliberate (comment at `:42-46`): the cap keeps every Pending row first, then the newest Approved rows (the ones just auto-approved under BR-233), then the newest Dismissed rows if room remains, because capping oldest-first would hide exactly the questions a moderator most needs to act on. Build DTOs through the shared view builder with `callerUserId: null` (`:56`), because `MyUpvote` and `IsMine` are not meaningful in a moderation view (`:16-17`), and the builder skips the caller-scoped upvote query entirely when the caller is null (`MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs:51-58`). Re-sort the DTOs by `Status` then `Id` ascending (`:58-59`) so the queue reads Pending, Approved, Dismissed in [QuestionStatus](#questionstatus) declaration order, oldest first within each status, and return them (`:61`).
- **Why it's built this way**: the ordering rides the enum's numeric values rather than a hand-written comparator, which is why the enum's member order is load-bearing and documented as such (`MMCA.ADC.Engagement.Shared/SessionQuestions/QuestionStatus.cs:8-21`). The re-sort after building is what makes the final order stable against the order the builder returns, since the builder preserves input order rather than imposing one.
- **Where it's used**: dispatched from `GET /SessionQuestions/moderation` in [SessionQuestionsController](#sessionquestionscontroller) for [GetModerationQueueQuery](#getmoderationqueuequery); the moderator UI turns the result into the approve, dismiss, and answered actions handled by [ModerateQuestionHandler](#moderatequestionhandler).
- **Caveats / not-in-source**: the query orders and caps in the database but does not paginate; a session with more than 200 questions silently returns 200 rows chosen by status and then newest id, so the oldest rows of the lowest-priority status are the ones dropped.

### GetSessionQuestionsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetSessionQuestions` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsHandler.cs:28` · Level 9 · class

- **What it is**: the query handler for the attendee view of a session's questions: every Approved question, most upvoted first, followed by every other question of the caller's own that the ranked slice did not return (any status, so a fresh approved one is not lost). A `sealed class` implementing [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) as `IQueryHandler<GetSessionQuestionsQuery, Result<IReadOnlyList<SessionQuestionDTO>>>` (`GetSessionQuestionsHandler.cs:28-32`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the Engagement-side gate over the Conference cross-module lookup, used for the published-scope gate), [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor), and [SessionQuestionViewBuilder](#sessionquestionviewbuilder) (`GetSessionQuestionsHandler.cs:28-32`). It reads the [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) tables, and returns [SessionQuestionDTO](#sessionquestiondto) rows, filtering on [QuestionStatus](#questionstatus).
- **Concept introduced**: **two separate server-side budgets instead of one shared cap**, and **ranking in the database before the cap applies**. Both are defended in the class summary (`GetSessionQuestionsHandler.cs:18-26`). The read returns at most `MaxReturnedQuestions` Approved questions (a `const int` of 200, `:35`) plus at most `MaxReturnedOwnQuestions` of the caller's own questions beyond the ranked slice (a `const int` of 25, `:38`). A single shared budget filled by oldest id would let a flood of low-value questions push both the most upvoted question and the caller's own newest submission out of the payload. The ranking is a correlated `COUNT` subquery over the upvote table (`:70`) rather than a navigation, because [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) are deliberately separate aggregates with no navigation between them; the comment notes the subquery seeks the `SessionQuestionId` index and that the global soft-delete filter keeps withdrawn upvotes out of the count without an explicit predicate (`:60-65`). `[Rubric §12, Performance and Scalability]` assesses whether a hot read stays bounded and pushes work to the database; ordering and capping both happen in SQL, so a plenum session cannot materialize an unbounded set. `[Rubric §11, Security]` assesses data scoping; other users' Pending and Dismissed rows are excluded by the predicates themselves (the ranked read takes Approved only, the own read takes only `query.UserId` rows), and a session whose event is not published lists nothing at all.
- **Walkthrough**: first apply the published-scope gate (L105), the rule [SubmitQuestionHandler](#submitquestionhandler) also enforces: call `liveScopeGate.IsPublishedAsync(default, query.SessionId, ...)` (`GetSessionQuestionsHandler.cs:48-50`), which judges a session scope by its owning event and reads a session Conference refuses (unknown or ineligible) as unpublished (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:98-117`). A gate failure is only ever the outage, so it is returned as is (`:51-52`); an unpublished answer returns an empty success list (`:54-55`). Then take read repositories for questions and for upvotes (`:57-58`). Capture `upvotes = upvoteRepo.TableNoTracking` (`:66`) and compose the Approved read: filter by session and `QuestionStatus.Approved`, order by the correlated upvote count descending with `Id` as the tiebreak, take 200 (`:67-73`). Capture the ranked ids (`rankedIds`, `:81`) and compose the caller's own read separately: same session, `UserId == query.UserId`, `!rankedIds.Contains(q.Id)`, newest first by descending `Id`, take 25 (`:82-87`). Excluding the ranked ids rather than the Approved status is load-bearing and the comment says why (`:75-80`): an approved question of the caller's that ranks outside the capped slice (a fresh auto-approved one has no upvotes and the highest id, so it ranks last) would otherwise vanish from both reads, while the exclusion (a `NOT IN` over at most 200 ids) still keeps an approved question from coming back twice. Flip the caller's slice back to ascending id (`:91`) because the panel renders a user's own submissions oldest first. Build the DTOs for both slices in one call, passing the caller id so `MyUpvote` and `IsMine` resolve (`:93`). Compose the final list with a collection expression (`:98-102`): the leading `approved.Count` DTOs re-sorted by `UpvoteCount` then `Id`, then the caller's own slice unchanged. Return `Result.Success(ordered)` (`:104`).
- **Why it's built this way**: the gate answers an unpublished or unknown session with an empty list rather than an error, so the read never confirms the session exists, while a Conference outage answers the gate's retryable 503 (code `Engagement.LiveScopeUnavailable`, `LiveScopeGate.cs:25-26`, `:46`) rather than an empty list that would look like a quiet session (`:45-47`). The re-sort at `:100` is not redundant with the database order. The view builder computes the counts it returns, and re-sorting on those computed values keeps the presented order tie-stable against the numbers the user actually sees (`:95-97`). Splitting the two reads is also what lets each carry its own `ORDER BY`: one by popularity, one by recency, which no single query could do.
- **Where it's used**: dispatched from `GET /SessionQuestions` in [SessionQuestionsController](#sessionquestionscontroller) for [GetSessionQuestionsQuery](#getsessionquestionsquery), behind the session live Q&A panel; the same DTO shape is refreshed live by the [SessionQuestionChannel](#sessionquestionchannel) events.

### SubmitQuestionHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:33` · Level 9 · class

- **What it is**: the command handler that creates a question against a live session under a cross-replica claim, honoring the event's moderation default, then enqueues the live broadcast best-effort. A `sealed partial class` implementing [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) as `ICommandHandler<SubmitQuestionCommand, Result<SessionQuestionDTO>>` (`SubmitQuestionHandler.cs:33-40`).
- **Depends on**: seven primary-constructor parameters (`SubmitQuestionHandler.cs:33-40`): [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork); [LiveScopeGate](group-22-engagement-module.md#livescopegate), the Engagement-side gate over the Conference cross-module lookup that also carries the verified-participant rule (`:35`); [IDistributedLock](group-05-cqrs-pipeline.md#idistributedlock), the per-(session, user) submit claim; [SessionQuestionViewBuilder](#sessionquestionviewbuilder); [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue), the in-process queue a hosted drain later forwards to the publisher, deliberately not the publisher itself; `TimeProvider` (BCL); and `ILogger<SubmitQuestionHandler>`. It creates [SessionQuestion](#sessionquestion) aggregates, reads [QuestionModerationDefault](group-17-conference-domain.md#questionmoderationdefault) and [QuestionStatus](#questionstatus), routes through [BestEffort](group-03-querying-specifications.md#besteffort), and serializes either a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) or a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) into a [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem).
- **Concept introduced**: the **cross-service validation boundary in front of a write**, the **signal-only broadcast** on the live channel, and a **cross-replica claim closing a soft cap's race window**. Engagement owns neither sessions nor events, so it calls `LiveScopeGate.GetSessionAsync(...)` (`SubmitQuestionHandler.cs:80`) to learn the published flag, the live window, and the event's `QuestionModerationDefault`; the gate wraps `IEventLiveValidationService.GetSessionLiveInfoAsync` and remembers non-outage answers per replica (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:64-77`), and the Conference side of that lookup enforces the eligibility rules BR-49 and BR-91. On the broadcast side, no question text and no count rides the channel: an auto-approved question sends a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) carrying only the question and session ids, a pending one a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) carrying only the session id, and every receiving page reloads its own list on the signal, so unmoderated content is never fanned out (BR-238, `:220-240`). The per-user open-question count and the insert are not one atomic statement, so on their own a burst of concurrent submits from one account could each observe a count under the cap and all commit, and under an auto-approving event default each would then be shown to the session's audience and signalled on the session channel (`:136-139`); `CreateUnderClaimAsync` closes that window by taking an `IDistributedLock` claim on `(sessionId, userId)` before counting and inserting, and releasing it before the post-commit broadcast so the broadcast still follows the commit (BR-229, `:141`, method at `:151-196`). `[Rubric §7, Microservices Readiness]` assesses ownership across a boundary; Conference facts arrive as a remote query rather than a join (see [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). `[Rubric §13, Observability and Operability]` assesses whether silent failures are visible; the broadcast runs through the shared [BestEffort](group-03-querying-specifications.md#besteffort) helper, so a failure becomes one Warning plus a `besteffort.dispatch.failed` counter increment tagged with the operation name (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:66-73`) instead of only a log line.
- **Walkthrough**: first call `ErasedUserGuard.EnsureNotErasedAsync(...)` and return its failure for an erased account, so a still-valid token cannot leave free text under an erased id (L207, `SubmitQuestionHandler.cs:66-69`). Then apply the verified-participant rule through `liveScopeGate.EnsureVerifiedParticipantAsync(...)`, because only a verified participant (a linked ticket or a confirmed email) asks and a question also awards points (S-ADC-identity-02, `:71-75`); a refusal is the forbidden `Engagement.VerifiedParticipantRequired` error (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:48-58`). Then fetch the session's live facts through `liveScopeGate.GetSessionAsync(...)` (`:80`) and return the gate's outage failure as is when `LiveScopeGate.IsUnavailable` says Conference could not answer (`:81-82`), the retryable 503 with code `Engagement.LiveScopeUnavailable` (`LiveScopeGate.cs:25-26`, `:46`, `:128-132`). Any other failure (Conference refused the session) and an unpublished event both answer `Error.NotFound`, the `TryGetValue` guard unwrapping the live info in the same step (`:84-88`), so a submit never confirms that an unpublished session exists (`:77-79`). Snapshot `nowUtc` from `timeProvider` (`:90`) and reject a submission outside the half-open window `[LiveWindowStartUtc, LiveWindowEndUtc)` with code `SessionQuestion.OutsideLiveWindow` (`:91-98`). Run the spam cap and the creation itself inside one claim via `CreateUnderClaimAsync`, unwrapping the created question with `TryGetValue` or propagating its failure (`:102-104`, method at `:151-196`): acquire the claim keyed by `ClaimKey(sessionId, userId)` (`:116-117`, `:156-158`) with `ClaimTimeToLive` 30 seconds and `ClaimWait` 2 seconds (`:51`, `:59`); if the claim is not granted within the wait, fail with `SessionQuestion.OpenQuestionLimitReached` through the shared `OpenQuestionLimitReached()` factory (`:125-130`, `:160-163`), the same code a count over the cap returns, so a contention answer never surfaces as a different error shape. Inside the claim, count the caller's non-Dismissed questions for this session (`:167-170`) and reject at `SessionQuestionInvariants.MaxOpenQuestionsPerUserPerSession`, which is 10 (`:171-174`, constant at `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs:22`). Derive the initial status from the event's moderation default, `Approved` when `QuestionModerationDefault.Approved` and `Pending` otherwise (BR-233, `:176-179`). Create the aggregate through `SessionQuestion.Create(...)`, passing the session, `sessionInfo.EventId`, the author, the text, the initial status, and the snapshotted `LiveWindowEndUtc` (`:181-187`), returning the factory's failure unchanged when `TryGetValue` finds none (`:188-189`); snapshotting the window end onto the row is BR-237 and is what later lets [ToggleUpvoteHandler](#toggleupvotehandler) check the window without another remote call. Add and save inside the claim, then return the created question (`:191-195`); the claim is released when the `await using` handle disposes at the end of `CreateUnderClaimAsync`. Back in `HandleAsync`, log through the source-generated message (`:106`), enqueue the broadcast (`:108`), then build and return the DTO for the author's own view (`:110-112`). `EnqueueSubmittedAsync` (`:215-243`) wraps everything in `BestEffort.ExecuteAsync` with the low-cardinality operation name `session-question-submit-broadcast` (`:43`, `:216`), derives the channel key from `LivePollChannel.ForSession(...)` so questions and polls share one session channel (`:218`), and branches: Approved serializes a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) of the question id and session id onto `SessionQuestionChannel.QuestionApproved`, a signal on which every page reloads its list (`:220-229`); Pending serializes a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) of the session id alone onto `SessionQuestionChannel.QuestionPendingCountChanged`, a bare signal on which moderators reload their queue, so no count is read (`:230-240`). Both call `liveChannelPublishQueue.Enqueue(...)` with a [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem) rather than awaiting a publish, and the delegate completes synchronously (`:242`).
- **Why it's built this way**: reading the moderation default from Conference at submit time keeps the auto-approve policy owned by the event instead of duplicated in Engagement. The claim is taken AFTER the gRPC live-window lookup, so no lock is ever held across a cross-service call (`:139-141` in the doc comment above `CreateUnderClaimAsync`). It is a documented, honest partial fix, not a full guarantee: a host with no Redis configured falls back to the in-process `IDistributedLock` implementation, where exclusion is only per replica again, strictly better than an unguarded count but not a database constraint; a per-(user, session) counter row updated in the same transaction is named as the follow-up that would close it for every deployment, and it needs a migration (`:144-148`). `ClaimTimeToLive` (30 seconds) is sized comfortably above the guarded section (one count, one insert, one save) so a replica killed mid-submit cannot lock a user out for more than a few seconds; `ClaimWait` (2 seconds) is sized so a human double-tap queues instead of being refused, while a burst that cannot get in within the wait is treated as the abuse the cap exists to refuse and gets the cap failure (`:45-59`). Enqueueing rather than awaiting the gRPC publish keeps a hung Notification peer off the submit's latency path (the off-request-path drain the doc comment tags BR-229, `:199-200`), which is the queueing model [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) describes. Because neither branch reads anything (each payload carries ids only, BR-238), the best-effort guard covers only the serialization and the enqueue, which must never fail a question that has already committed (`:201-203`). Two details in the `BestEffort` call are deliberate and documented (`:205-212`): the caller's cancellation token is **not** passed, because the question is already committed and the broadcast must outlive an abandoned request rather than turn a saved question into a cancelled one; and the cost of using the generic helper is that the warning does not carry the question id, which sits one log line above in `LogQuestionSubmitted`.
- **Where it's used**: dispatched from `POST /SessionQuestions` in [SessionQuestionsController](#sessionquestionscontroller) for [SubmitQuestionCommand](#submitquestioncommand); the returned [SessionQuestionDTO](#sessionquestiondto) renders the author's own row immediately, while the queued channel event updates every other connected attendee or moderator.
- **Caveats / not-in-source**: the eligibility rules behind `GetSessionLiveInfoAsync` (BR-49 and BR-91) are implemented in the Conference service and its gRPC adapter, not here; the drain that turns a queued work item into an actual channel push lives in the Engagement module composition, not in this handler; and the per-replica limit of the in-process `IDistributedLock` fallback (no Redis configured) is a documented tradeoff, not a bug.

### CastVoteRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/CastVoteRequest.cs:8` · Level 0 · record

- **What it is**: the request body for casting (or changing) a vote on an open live poll. It carries exactly one field, the chosen option.
- **Depends on**: the `LivePollOptionIdentifierType` alias (`= int`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs:5`); no first-party types.
- **Concept, identity-from-token, not from body.** `[Rubric §11, Security]` (assesses that a caller cannot act as another principal). The most important thing about this DTO is what it deliberately *omits*: there is no `UserId`. The doc comment (`CastVoteRequest.cs:3-6`) states the rule the [`CastVoteHandler`](#castvotehandler) enforces, the voting user is taken from the caller's token server-side, so a request can never cast a vote on behalf of another user. This is the same "bind identity from [`ICurrentUserService`](group-08-auth.md#icurrentuserservice), never from the request" convention the whole live layer follows (see the overview). `[Rubric §9, API & Contract Design]` (small, intention-revealing contracts): the request models only the one decision the client actually owns.
- **Walkthrough**: a single member, `required LivePollOptionIdentifierType OptionId { get; init; }` (`CastVoteRequest.cs:11`). `required` forces the client to supply it; `init` makes it immutable once bound. The doc note (`CastVoteRequest.cs:10`) records the server-side invariant that `OptionId` must belong to the poll (BR-226), checked in the handler, not here.
- **Why it's built this way**: keeping the request to one field means the vote endpoint cannot be spoofed with a foreign user id and cannot smuggle option text; the option is referenced by id so the poll's authored options are the only valid targets.
- **Where it's used**: the body of the cast-vote endpoint on [`LivePollsController`](#livepollscontroller), mapped into the command handled by [`CastVoteHandler`](#castvotehandler).

### CreateLivePollRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/CreateLivePollRequest.cs:6` · Level 0 · record

- **What it is**: the request body for authoring a new live poll, which is always created in the `Draft` state (BR-221/BR-222).
- **Depends on**: the `EventIdentifierType` and `SessionIdentifierType` aliases (both `= int`, defined in the Conference module and linked solution-wide, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs:12,21`); BCL `IReadOnlyList<string>`.
- **Concept, request DTO carrying only client-owned authoring data.** `[Rubric §9, API & Contract Design]` (assesses request contracts that mirror the business operation and defer validation). Every field maps to a decision the poll author actually makes: which event, an optional session scope, the question, and the answer option texts. The field-level constraints are documented as business rules but are *not* enforced by the record itself, they are checked downstream by the FluentValidation validator and by [`LivePollInvariants`](#livepollinvariants) inside `LivePoll.Create`, so an invalid request fails with Problem Details rather than being unconstructable at the DTO level.
- **Walkthrough**: four members.
  - `required EventIdentifierType EventId` (`CreateLivePollRequest.cs:9`): the owning event, which must be published (BR-222).
  - `SessionIdentifierType? SessionId` (`CreateLivePollRequest.cs:12`): optional session scope; `null` means an event-wide poll, and a value scopes the poll to that session (BR-230).
  - `required string Question` (`CreateLivePollRequest.cs:15`): the poll question (1 to 200 characters, BR-220).
  - `required IReadOnlyList<string> Options` (`CreateLivePollRequest.cs:18`): the answer texts in display order (2 to 10 options, each 1 to 100 characters, unique, BR-220).
- **Why it's built this way**: options arrive as a plain string list (not pre-built option DTOs) because the poll owns option identity, the aggregate assigns ids and sort order when [`LivePoll`](#livepoll) materializes its [`LivePollOption`](#livepolloption) children. Modelling the request as raw texts keeps the client from inventing ids.
- **Where it's used**: the body of the create endpoint on [`LivePollsController`](#livepollscontroller), mapped into the command handled by [`CreateLivePollHandler`](#createlivepollhandler).

### LivePollChannel
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:11` · Level 0 · class (static)

- **What it is**: the shared contract for the live-poll push channel, the event-name string constants that ride the SignalR channel plus the helpers that build a channel key from an event or session id. It is the one vocabulary both the publisher (Engagement handlers) and the subscriber (the Blazor UI) agree on.
- **Depends on**: MMCA.Common's `NotificationScopeKey` (`using MMCA.Common.Shared.Notifications;`, `LivePollChannel.cs:1`); it references the payload records [`LivePollOpenedPayload`](#livepollopenedpayload), [`LivePollClosedPayload`](#livepollclosedpayload), and [`LivePollResultsDTO`](#livepollresultsdto) in its doc comments as the shapes each event carries.
- **Concept introduced, the channel-key + event-name contract.** `[Rubric §7, Microservices Readiness]` (assesses shared contracts that let independently deployed parts agree without shared code paths) and `[Rubric §6, CQRS & Event-Driven]` (assesses a well-named event vocabulary). The ephemeral push mechanism itself is taught in this chapter's overview and framed by [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html); this class is where the *names* live. A publisher calls `ILiveChannelPublisher.PublishAsync(channelKey, eventName, payloadJson)` and a subscriber matches on the same `eventName`, so if the two ends disagree on a string the broadcast silently no-ops. Putting the strings in one shared type is the single source of truth that prevents that drift. `[Rubric §15, Best Practices & Code Quality]`: rename an event once, here, and both ends move together. `[Rubric §27, i18n]`: the key builders delegate to `NotificationScopeKey`, which formats with `CultureInfo.InvariantCulture` (`NotificationScopeKey.cs:17-18`, `:48-55`) so a channel key is byte-identical regardless of the server's locale (a locale-formatted integer would break the key match).
- **Walkthrough**
  - Three event-name constants, all `public const string`: `PollOpened = "poll.opened"` (`LivePollChannel.cs:14`), `PollClosed = "poll.closed"` (`LivePollChannel.cs:17`), and `PollResultsChanged = "poll.results-changed"` (`LivePollChannel.cs:20`). Each doc comment names the payload record it carries and, for `PollResultsChanged`, records the rule that its [`LivePollResultsDTO`](#livepollresultsdto) payload has `MyVoteOptionId` null (no per-user data on a broadcast).
  - `ForEvent(EventIdentifierType eventId)` (`LivePollChannel.cs:24-25`): returns the event-wide key `event:{id}` by delegating to MMCA.Common's `NotificationScopeKey.ForEvent`, which formats it with `string.Create(CultureInfo.InvariantCulture, ...)` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs:48-49`).
  - `ForSession(SessionIdentifierType sessionId)` (`LivePollChannel.cs:29-30`): returns the session-scoped key `session:{id}` the same way, through `NotificationScopeKey.ForSession` (`NotificationScopeKey.cs:54-55`; Wave 2 scope).
- **Why it's built this way**: the keys deliberately match MMCA.Common's default `PushNotificationSettings.ChannelKeyPattern` (`^(event|session):[0-9]+\z`, quoted in the class doc comment, `LivePollChannel.cs:9`), so the framework hub accepts these joins without ADC-specific configuration (see [`PushNotificationSettings`](group-14-module-system-composition.md#pushnotificationsettings)). A `static` class of `const` strings has no state and no DI cost, so any layer, transport edge, or the browser client can reference it freely.
- **Where it's used**: the poll command handlers resolve a key with `ForEvent`/`ForSession` and enqueue a work item carrying it under these event names; the hosted drain (`LiveChannelPublishProcessor`) is what calls `ILiveChannelPublisher`, off the request path. The Blazor live surfaces join the same key and switch on the same names to decide patch-in-place versus reload.

### LivePollClosedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollClosedPayload.cs:8` · Level 0 · record

- **What it is**: the broadcast payload for the [`LivePollChannel.PollClosed`](#livepollchannel) channel event, a minimal record naming the poll that closed and the event it belongs to.
- **Depends on**: the `LivePollIdentifierType` and `EventIdentifierType` aliases; no first-party types.
- **Concept, ephemeral broadcast payload carrying only a hint.** `[Rubric §6, CQRS & Event-Driven]` (assesses events that carry just enough context to act on). A close is a structural event, so the payload holds no tally, just the two ids a subscriber needs to reload the affected poll. This is the "channel event as a cache-invalidation hint over fetchable state" rule ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)): the payload is a nudge, and the fresh closed state comes from the next fetch.
- **Walkthrough**: a positional `sealed record` with two members, `LivePollIdentifierType PollId` and `EventIdentifierType EventId` (`LivePollClosedPayload.cs:8-10`). Positional records give compiler-generated construction, equality, and JSON round-trip for free.
- **Why it's built this way**: a close needs no per-user framing and no counts, so the payload is the smallest thing that identifies which card to reload. `sealed` keeps the wire shape closed to subclassing.
- **Where it's used**: serialized to JSON and published by the close-poll handler ([`CloseLivePollHandler`](#closelivepollhandler)); consumed by the live surfaces to trigger a targeted reload of the poll.

### LivePollOpenedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOpenedPayload.cs:11` · Level 0 · record

- **What it is**: the broadcast payload for the [`LivePollChannel.PollOpened`](#livepollchannel) channel event. Like its closed sibling it is a small positional record, but it additionally carries the question text for an immediate preview.
- **Depends on**: the `LivePollIdentifierType` and `EventIdentifierType` aliases; no first-party types.
- **Concept, universally-visible-only broadcast data.** `[Rubric §11, Security]` (assesses that broadcasts leak no privileged or per-user data). The doc comment (`LivePollOpenedPayload.cs:5`) states the constraint directly: the payload carries only universally visible data, because every subscriber of the channel receives the same payload (the rule [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) frames for every live broadcast). The question is safe to broadcast because an open poll is public to everyone in the room; there is nothing per-user here to strip.
- **Walkthrough**: a positional `sealed record` with three members (`LivePollOpenedPayload.cs:11-14`), `LivePollIdentifierType PollId`, `EventIdentifierType EventId`, and `string Question`. The question rides along (unlike the close payload) so a client can render a snackbar or preview card without a follow-up fetch, per the member doc (`LivePollOpenedPayload.cs:10`).
- **Why it's built this way**: an open is worth surfacing instantly ("a new poll just went live"), so the one universally visible field that makes the notification useful, the question, travels with the event, while everything per-user (the caller's own vote) is deliberately absent.
- **Where it's used**: serialized and published by the open-poll handler ([`OpenLivePollHandler`](#openlivepollhandler)); consumed by the live surfaces to announce and reload the newly opened poll.

### LivePollOptionDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOptionDTO.cs:6` · Level 0 · record

- **What it is**: the read-side representation of a single answer option of a live poll: its id, display text, and sort order.
- **Depends on**: the `LivePollOptionIdentifierType` alias; no first-party types.
- **Concept, the read DTO (the query-side counterpart of the domain entity).** `[Rubric §9, API & Contract Design]` (assesses stable read contracts distinct from the domain model). This is the wire shape of a [`LivePollOption`](#livepolloption), it exposes only what a client renders and hides domain internals like the poll back-reference or audit fields. `required`/`init` give it immutability once mapped.
- **Walkthrough**: three members, `required LivePollOptionIdentifierType Id` (`LivePollOptionDTO.cs:9`), `required string Text` (`LivePollOptionDTO.cs:12`), and `int Sort` (`LivePollOptionDTO.cs:15`) for display order. `Sort` is a plain (non-`required`) value, defaulting to 0.
- **Why it's built this way**: options are authored data (they carry no live tally), so this DTO stays purely descriptive; the running counts live in the separate [`LivePollOptionResultDTO`](#livepolloptionresultdto). Splitting "what the option is" from "how many votes it has" keeps the authoring view and the results view independent.
- **Where it's used**: nested in [`LivePollDTO.Options`](#livepolldto); produced by the [`LivePollDTOMapper`](#livepolldtomapper) from a poll whose `Options` the read handler loads as an include (for example `[nameof(LivePoll.Options)]` in `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsHandler.cs:25`).

### LivePollOptionResultDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOptionResultDTO.cs:6` · Level 0 · record

- **What it is**: the per-option vote tally that sits inside a [`LivePollResultsDTO`](#livepollresultsdto): the option, its text, and its active vote count.
- **Depends on**: the `LivePollOptionIdentifierType` alias; no first-party types.
- **Concept, the results projection.** `[Rubric §6, CQRS & Event-Driven]` (assesses shaped read models for a specific view). Where [`LivePollOptionDTO`](#livepolloptiondto) describes the option, this record describes the *outcome*: it repeats the id and text (so a results card can render standalone) and adds `VoteCount`. It is a computed projection, not a stored row.
- **Walkthrough**: three members, `required LivePollOptionIdentifierType OptionId` (`LivePollOptionResultDTO.cs:9`), `required string Text` (`LivePollOptionResultDTO.cs:12`), and `int VoteCount` (`LivePollOptionResultDTO.cs:15`), the number of *active* votes (soft-deleted votes are excluded).
- **Why it's built this way**: carrying the text inline means the `poll.results-changed` broadcast payload is self-contained, a late-joining client can draw the whole bar chart from the results payload alone without first fetching the option list.
- **Where it's used**: the `Options` collection of [`LivePollResultsDTO`](#livepollresultsdto); computed by the [`LivePollResultsBuilder`](#livepollresultsbuilder).

### LivePollStatus
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollStatus.cs:7` · Level 0 · enum

- **What it is**: the lifecycle status of a [`LivePoll`](#livepoll): `Draft`, `Open`, or `Closed`.
- **Depends on**: nothing first-party.
- **Concept, the lifecycle enum as ubiquitous language.** `[Rubric §4, DDD]` (assesses a model that mirrors the business, including named state). The doc comment (`LivePollStatus.cs:4-5`) pins the state machine: transitions are strictly `Draft` to `Open` to `Closed`, with **no reopen** (BR-221). The enum is only the vocabulary; the transition guards live on the [`LivePoll`](#livepoll) aggregate's `Open`/`Close` methods, which is where an illegal move is actually rejected. Because this enum crosses the wire on [`LivePollDTO`](#livepolldto) and [`LivePollResultsDTO`](#livepollresultsdto), it is also a small `[Rubric §9, API & Contract Design]` contract.
- **Walkthrough**: three explicitly numbered members, `Draft = 0` (`LivePollStatus.cs:10`), `Open = 1` (`LivePollStatus.cs:13`), `Closed = 2` (`LivePollStatus.cs:19`). The member docs record the behavior tied to each: `Draft` and `Closed` reject votes, `Open` accepts them only while inside the event's live window (BR-224), and `Closed` is set by an organizer or, for a session poll, by one of the session's assigned speakers (BR-236, `LivePollStatus.cs:15-18`), with results staying visible.
- **Why it's built this way**: explicit numeric values make the enum stable across JSON serialization (reordering the members will not silently change the wire meaning), and `Draft = 0` makes the default value the safe, non-visible state.
- **Where it's used**: the `Status` field of [`LivePollDTO`](#livepolldto) and [`LivePollResultsDTO`](#livepollresultsdto); set and guarded by the [`LivePoll`](#livepoll) aggregate.

### LivePollDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs:8` · Level 1 · record

- **What it is**: the read-side representation of a whole live poll, including its answer options. It is what the authoring and management views render.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) (implemented, `LivePollDTO.cs:8`, via `MMCA.Common.Shared.DTOs`), [`LivePollStatus`](#livepollstatus), [`LivePollOptionDTO`](#livepolloptiondto), and the `LivePollIdentifierType`/`EventIdentifierType`/`SessionIdentifierType` aliases.
- **Concept, the identified DTO.** `[Rubric §9, API & Contract Design]` (assesses read contracts with a stable identity). By implementing [`IBaseDTO<LivePollIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) (the DTO counterpart of the entity's identity contract) the record slots into the generic entity-query and mapping machinery that keys results by `Id`. Unlike the results DTO, this shape is descriptive (the authored poll) rather than computed (the tally).
- **Walkthrough**: three constants and eight properties. The record also implements [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (`LivePollDTO.cs:8`). The BR-220 limits live here because Shared is the lowest layer every consumer reaches: `QuestionMaxLength = 200` (`LivePollDTO.cs:16`), `MinOptions = 2` (`LivePollDTO.cs:22`) and `MaxOptions = 10` (`LivePollDTO.cs:28`), read by `LivePollInvariants` and by the UI poll builder. Properties: `required LivePollIdentifierType Id` (`LivePollDTO.cs:31`, the `IBaseDTO` key); `required EventIdentifierType EventId` (`LivePollDTO.cs:34`); `SessionIdentifierType? SessionId` (`LivePollDTO.cs:37`, null for an event-wide poll); `required string Question` (`LivePollDTO.cs:40`); `LivePollStatus Status` (`LivePollDTO.cs:43`); `DateTime CreatedOn` (`LivePollDTO.cs:46`); `IReadOnlyCollection<LivePollOptionDTO> Options` (`LivePollDTO.cs:49`), defaulted to an empty collection `[]` so the property is never null; and `byte[] RowVersion` (`LivePollDTO.cs:57`, defaulted to `[]`), the optimistic-concurrency token (ADR-035) the client echoes in `If-Match` on an open or close transition so a stale decision surfaces as 412 Precondition Failed.
- **Why it's built this way**: `Options` defaults to `[]` so a DTO built without its children is still safe to render; the poll read handlers load the children explicitly by naming `nameof(LivePoll.Options)` as an include on the read repository (`GetEventPollsHandler.cs:24-28`), and the EF mapping reads the encapsulated collection through its backing field (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/LivePolls/LivePollConfiguration.cs:49-50`). Mapping from the [`LivePoll`](#livepoll) entity is a compile-time Mapperly mapper ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Where it's used**: returned by the poll read endpoints on [`LivePollsController`](#livepollscontroller); produced by [`LivePollDTOMapper`](#livepolldtomapper) from polls the read handlers load with `Options` included (`GetEventPollsHandler.cs:25`).

### LivePollResultsDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollResultsDTO.cs:9` · Level 1 · record

- **What it is**: the live tally for a poll, the question, status, total and per-option vote counts, and (for the requesting user only) which option they voted for. It does double duty as both a query response and the `poll.results-changed` broadcast payload.
- **Depends on**: [`LivePollStatus`](#livepollstatus), [`LivePollOptionResultDTO`](#livepolloptionresultdto), and the `LivePollIdentifierType`/`LivePollOptionIdentifierType` aliases; no external NuGet types.
- **Concept, one shape, two audiences, one security rule.** `[Rubric §11, Security]` (assesses that per-user data never leaks to a broadcast) and `[Rubric §12, Performance & Scalability]` (assesses reusing a self-contained payload to avoid refetches). The doc comment (`LivePollResultsDTO.cs:3-8`) records the dual role: when this DTO is returned to one caller it includes their `MyVoteOptionId`; when it is broadcast on the channel that field is `null`, because broadcast payloads must never contain per-user data: every subscriber of the channel receives the same payload. The null is produced by the broadcasting handler, not by this record: [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) builds the tally with `userId: null` (`LivePollVoteChangedHandler.cs:73`, its comment tying the rule to BR-229/[ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) at `LivePollVoteChangedHandler.cs:71`), so [`LivePollResultsBuilder`](#livepollresultsbuilder) finds no caller vote and leaves `MyVoteOptionId` null (`LivePollResultsBuilder.cs:127`). The contract is documented here so both ends honor it. Because the payload is self-contained (question, status, all counts), a client can patch its tally in place from the broadcast alone, no follow-up fetch, which is the overview's patch-in-place performance win.
- **Walkthrough**: eight members. `required LivePollIdentifierType PollId` (`LivePollResultsDTO.cs:12`); `required string Question` (`LivePollResultsDTO.cs:15`, repeated so a card can render from results alone); `LivePollStatus Status` (`LivePollResultsDTO.cs:18`); `int TotalVotes` (`LivePollResultsDTO.cs:21`, the sum of active votes); `IReadOnlyCollection<LivePollOptionResultDTO> Options` (`LivePollResultsDTO.cs:24`, defaulted to `[]`); the nullable `LivePollOptionIdentifierType? MyVoteOptionId` (`LivePollResultsDTO.cs:30`), which is null when the caller has not voted or when the DTO is a broadcast payload; `byte[] RowVersion` (`LivePollResultsDTO.cs:38`, the poll's optimistic-concurrency token per ADR-035, so a moderator surface that only received results still holds the token for the `If-Match` header of an open or close; it describes the poll row, not the caller, so it is safe on the broadcast); and `long TalliedAtTicks` (`LivePollResultsDTO.cs:46`), the monotonic marker of the tally, the UTC ticks of the moment the counts were read, stamped just before the read. Broadcasts are computed at dispatch and enqueued unordered, so a stale tally can arrive after a fresher one; a client keeps the highest marker it has applied per poll and ignores a payload carrying a lower one. Zero means unstamped.
- **Why it's built this way**: making `MyVoteOptionId` nullable lets the exact same type serve both the personalized query response and the anonymized broadcast, so there is only one results shape to build and one to consume; the difference is a single nulled field rather than a second DTO. `TalliedAtTicks` exists because the self-contained payload is patched in place: without an ordering marker, an out-of-order broadcast would overwrite a fresher tally with a stale one. Repeating `Question` and each option's `Text` inline is what makes the broadcast self-sufficient for a late joiner.
- **Where it's used**: returned by the open-polls, results and cast-vote endpoints on [`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller) (`LivePollVotingController.cs:53`, `LivePollVotingController.cs:83`, `LivePollVotingController.cs:112`) and published (with `MyVoteOptionId` null) as the [`LivePollChannel.PollResultsChanged`](#livepollchannel) payload by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) (`LivePollVoteChangedHandler.cs:81-86`); computed by [`LivePollResultsBuilder`](#livepollresultsbuilder).

### ISessionLiveUIService
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/ISessionLiveUIService.cs:10` · Level 0 · interface

- **What it is**: the cross-module UI extension point the Conference session-detail page uses to link to a session's Live page (session polls plus Q&A) without depending on the Engagement module at all.
- **Depends on**: the `SessionIdentifierType` alias (`= int`, defined in the Conference module and linked solution-wide); no first-party types in its own surface.
- **Concept introduced, the optional cross-module UI service.** `[Rubric §7, Microservices Readiness]` (assesses whether one module can render a link into another without a hard reference) and `[Rubric §18, UI Architecture]` (assesses feature-flagged composition of module UIs). The rule is stated in the doc comment (`ISessionLiveUIService.cs:3-9`): when the Engagement module is enabled its UI registers an implementation and the Conference session-detail page's Live button lights up; when Engagement is disabled the service is absent and the button simply does not render. Neither module references the other's UI project, the contract lives here in `Shared`, so the two can be deployed together or apart. The doc comment names the [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) precedent, the same optional-service idiom Engagement already uses for the bookmark button. `[Rubric §1, SOLID]`: a single-method boundary means a consumer depends only on "give me the Live path", not on how Engagement routes.
- **Walkthrough**: one method, `string GetSessionLivePath(SessionIdentifierType sessionId)` (`ISessionLiveUIService.cs:14`), which builds the route path of the session's Live page from a session id. It returns a plain route string, so the Conference page can render an anchor without knowing Engagement's route table.
- **Why it's built this way**: routing a link into another module's page through an optional service (rather than a shared route constant) keeps the modular monolith honest. The button and its target live entirely inside Engagement, and Conference stays ignorant of whether the live layer is present.
- **Where it's used**: resolved by the Conference public session-detail page, which holds it as a nullable property and fills it in `OnInitialized` with `ServiceProvider.GetService<ISessionLiveUIService>()` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs:41,52`). The implementation is [`SessionLiveUIService`](group-22-engagement-module.md#sessionliveuiservice), registered by the Engagement UI's DI module (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/DependencyInjection.cs:84`), and it just delegates to `EngagementRoutePaths.SessionLive` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/SessionLiveUIService.cs:13-14`).
- **Caveats / not-in-source**: the interface doc comment says the Conference UI "injects this interface as NULLABLE" (`ISessionLiveUIService.cs:5`), but the consumer does not use `[Inject]`. The comment at `PublicSessionDetail.razor.cs:39-40` records why: Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), so the page resolves it through `IServiceProvider.GetService` instead. The effect is what the doc describes; the mechanism is `GetService`, not a nullable inject.

### ModerationAction
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/ModerationAction.cs:7` · Level 0 · enum

- **What it is**: the moderation action a moderator applies to a session question (BR-234): approve, dismiss, or mark answered. Each value maps to exactly one domain transition on [`SessionQuestion`](#sessionquestion).
- **Depends on**: nothing first-party.
- **Concept, the action enum as an intent contract.** `[Rubric §9, API & Contract Design]` (assesses a small, closed vocabulary crossing the wire) and `[Rubric §4, DDD]` (assesses naming that mirrors the business). This enum is the request-side counterpart to [`QuestionStatus`](#questionstatus): where `QuestionStatus` names *where the question is*, `ModerationAction` names *what the moderator asks for*. The mapping from action to transition is enforced on the [`SessionQuestion`](#sessionquestion) aggregate, not here; the enum only carries the intent.
- **Walkthrough**: three explicitly numbered members. `Approve = 0` (`ModerationAction.cs:10`), valid from Pending or Dismissed; `Dismiss = 1` (`ModerationAction.cs:13`), valid from Pending or Approved; `MarkAnswered = 2` (`ModerationAction.cs:16`), which marks an approved question answered once. The member docs pin the allowed source states for each.
- **Why it's built this way**: explicit numeric values keep the enum stable across JSON serialization (reordering members will not silently change wire meaning), and a single action enum lets one moderation endpoint accept every moderator move rather than one endpoint per transition.
- **Where it's used**: bound on the moderation request accepted by [`SessionQuestionsController`](#sessionquestionscontroller) and dispatched into the moderation command handler, which calls the matching transition method on [`SessionQuestion`](#sessionquestion).

### QuestionStatus
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/QuestionStatus.cs:8` · Level 0 · enum

- **What it is**: the moderation status of a [`SessionQuestion`](#sessionquestion): `Pending`, `Approved`, or `Dismissed`. It is the small state vocabulary the whole Q&A feature is built around.
- **Depends on**: nothing first-party.
- **Concept, the moderation state machine as ubiquitous language.** `[Rubric §4, DDD]` (assesses a model that names its states) and `[Rubric §11, Security]` (assesses visibility rules encoded in the model). The doc comments pin both the starting state and the visibility rule per state: a new question starts at the event's moderation default, Pending or Approved (BR-233, `QuestionStatus.cs:4-6`); a Pending question is visible only to its author and moderators (`QuestionStatus.cs:10`); an Approved one is visible to all attendees and open to upvotes (`QuestionStatus.cs:13`); a Dismissed one is hidden from other attendees while its author still sees it, and a re-approve brings it back (`QuestionStatus.cs:17-18`, BR-234). The enum is only the vocabulary; the legal transitions are guarded on the [`SessionQuestion`](#sessionquestion) aggregate and requested via [`ModerationAction`](#moderationaction).
- **Walkthrough**: three explicitly numbered members, `Pending = 0` (`QuestionStatus.cs:11`), `Approved = 1` (`QuestionStatus.cs:14`), `Dismissed = 2` (`QuestionStatus.cs:20`). `Pending = 0` makes the default value the safe, non-public state.
- **Why it's built this way**: explicit values keep the enum stable across the wire (it rides on [`SessionQuestionDTO`](#sessionquestiondto)), and pinning visibility to the status in one place means every reader (query filter, DTO, UI) agrees on who may see a question.
- **Where it's used**: the `Status` field of [`SessionQuestionDTO`](#sessionquestiondto); set and guarded by the [`SessionQuestion`](#sessionquestion) aggregate and [`SessionQuestionInvariants`](#sessionquestioninvariants); read by the moderation and read paths and by the live Q&A surfaces.

### SessionQuestionAnsweredPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionAnsweredPayload.cs:8` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionAnswered` channel event, a minimal record naming the question that was marked answered and the session it belongs to.
- **Depends on**: the `SessionQuestionIdentifierType` alias (`= int`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs:12`) and the Conference-owned `SessionIdentifierType` alias; no first-party types.
- **Concept, the ephemeral broadcast payload as a reload hint.** `[Rubric §6, CQRS & Event-Driven]` (assesses events that carry just enough to act on). Marking-answered is a structural change, so the payload holds no question body, only the two ids a subscriber needs to locate and refresh the affected question card. This is the same "channel event as a cache-invalidation hint over fetchable state" rule the poll payloads follow (see [`LivePollClosedPayload`](#livepollclosedpayload) and [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)): the push is a nudge, the fresh state comes from the next fetch.
- **Walkthrough**: a positional `sealed record` with two members, `SessionQuestionIdentifierType QuestionId` and `SessionIdentifierType SessionId` (`SessionQuestionAnsweredPayload.cs:8-10`). The positional form gives compiler-generated construction, equality, and JSON round-trip for free.
- **Why it's built this way**: an answered mark needs no per-user framing and no content, so the payload is the smallest thing that identifies which card to update; `sealed` closes the wire shape to subclassing.
- **Where it's used**: serialized to JSON and published under [`SessionQuestionChannel.QuestionAnswered`](#sessionquestionchannel) by the mark-answered moderation path; consumed by the session Live and presenter surfaces to refresh the question.

### SessionQuestionApprovedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionApprovedPayload.cs:10` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionApproved` channel event: which question became approved, and nothing else. It has the same id-only shape as its answered and dismissed siblings.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; no first-party types.
- **Concept, the id-only reload hint, even for the public moment.** `[Rubric §11, Security]` (assesses that broadcasts leak no privileged or per-user data). The doc comment (`SessionQuestionApprovedPayload.cs:4-6`) states the constraint directly: every page reloads its question list on a question event, so the text is never sent, and no author identity rides the channel either (BR-238). Approval is the moment a question becomes public to the room, yet the payload still carries no content: the fresh list (with the per-caller flags only an authenticated fetch can compute, see [`SessionQuestionDTO`](#sessionquestiondto)) comes from the reload, so the push is only the nudge described under [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload).
- **Walkthrough**: a positional `sealed record` with two members (`SessionQuestionApprovedPayload.cs:10-12`), `SessionQuestionIdentifierType QuestionId`, the question that became approved, and `SessionIdentifierType SessionId`, the session it was asked in (`SessionQuestionApprovedPayload.cs:8-9`).
- **Why it's built this way**: because the subscriber reloads the list anyway, sending the text would add bytes and a second place for content to leak without saving a fetch; keeping the approved payload as small as the answered and dismissed ones makes every structural question event uniform.
- **Where it's used**: serialized and enqueued under [`SessionQuestionChannel.QuestionApproved`](#sessionquestionchannel) by [`SubmitQuestionHandler`](#submitquestionhandler) under an Approved default (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:220-228`) and by [`ModerateQuestionHandler`](#moderatequestionhandler) on an approve (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:129-131`); [`SessionLive`](#sessionlive) answers any `question.` event by reloading its question lists (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs:228-231`).

### SessionQuestionChannel
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionChannel.cs:12` · Level 0 · class (static)

- **What it is**: the shared contract for the session Q&A push channel, the event-name string constants that ride the SignalR channel. It is the one vocabulary both the publisher (Engagement handlers) and the subscriber (the Blazor UI) agree on for questions, and it shares the session channel key with polls.
- **Depends on**: BCL only; it references the payload records [`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), [`SessionQuestionDismissedPayload`](#sessionquestiondismissedpayload), [`SessionQuestionUpvoteChangedPayload`](#sessionquestionupvotechangedpayload), and [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload) in its doc comments as the shape each event carries. The class doc points at [`LivePollChannel.ForSession`](#livepollchannel) as the source of the channel key.
- **Concept, the event-name contract that mirrors the poll channel.** `[Rubric §7, Microservices Readiness]` (assesses shared contracts that let independently deployed parts agree without shared code paths) and `[Rubric §6, CQRS & Event-Driven]` (assesses a well-named event vocabulary). The ephemeral push mechanism itself is taught in this chapter's overview and framed by [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html); this class is where the *names* live. A publisher pushes a `(channelKey, eventName, payloadJson)` triple and a subscriber matches on the same `eventName`, so if the two ends disagree on a string the broadcast silently no-ops. The doc comment (`SessionQuestionChannel.cs:6-8`) records that channel keys come from the existing [`LivePollChannel.ForSession`](#livepollchannel) helper, so questions and polls ride **one** session channel rather than two, and pins the security rule: broadcast payloads carry only universally visible data (BR-238), question ids and upvote counts, never question text, while pending question content never rides the channel because moderators get a bare queue-changed signal instead (`SessionQuestionChannel.cs:8-10`). `[Rubric §11, Security]`: encoding "ids and counts, never text" into the channel's contract is what keeps every question body, moderated or not, off the wire.
- **Walkthrough**: five `public const string` event names. `QuestionApproved = "question.approved"` (`SessionQuestionChannel.cs:15`), raised when a question becomes Approved on submit under an Approved default or on moderation; `QuestionAnswered = "question.answered"` (`SessionQuestionChannel.cs:18`); `QuestionDismissed = "question.dismissed"` (`SessionQuestionChannel.cs:21`); `QuestionUpvoteChanged = "question.upvote-changed"` (`SessionQuestionChannel.cs:24`), raised after an upvote toggle commits; and `QuestionPendingCountChanged = "question.pending-count-changed"` (`SessionQuestionChannel.cs:27`), raised when the session's Pending queue changes, a bare signal (BR-238). The constant keeps its historical "count" name although its payload no longer carries a count (see [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload)). Each doc comment names the payload record it carries.
- **Why it's built this way**: reusing the poll channel key (rather than minting a second session channel) means an attendee on a session's Live page receives both poll and question events from one join, halving the SignalR group membership. A `static` class of `const` strings has no state and no DI cost, so any layer, transport edge, or the browser client can reference it freely; renaming an event once here moves both ends together (`[Rubric §15, Best Practices & Code Quality]`).
- **Where it's used**: the session-question command and domain-event handlers *enqueue* under these names onto [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue), and the hosted drain [`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor) is what calls [`ILiveChannelPublisher`](group-10-notifications.md#ilivechannelpublisher) off the request path; the live Q&A surfaces join the shared session key and switch on these names. [`SessionLive`](#sessionlive) patches `QuestionUpvoteChanged` in place, reloads only the moderation queue on `QuestionPendingCountChanged` (and only when the caller can moderate), and reloads its question lists on every other `question.` event (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs:200-231`).

### SessionQuestionDismissedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDismissedPayload.cs:8` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionDismissed` channel event, structurally identical to [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), naming the dismissed question and its session.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; no first-party types.
- **Concept**: the ephemeral reload-hint payload introduced by [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload). A dismiss removes a question from attendees' view, so the payload carries no content, only the two ids a subscriber uses to drop the card. `[Rubric §11, Security]`: pushing no text on a dismiss means a moderator's removal never re-broadcasts the (now hidden) question body.
- **Walkthrough**: a positional `sealed record` with two members, `SessionQuestionIdentifierType QuestionId` and `SessionIdentifierType SessionId` (`SessionQuestionDismissedPayload.cs:8-10`).
- **Why it's built this way**: a dismiss is a structural event, so the smallest id-only payload is enough to tell a client which card to hide; an identical shape to the answered payload keeps the channel's payload family uniform.
- **Where it's used**: published under [`SessionQuestionChannel.QuestionDismissed`](#sessionquestionchannel) by the moderation path; consumed by the live Q&A surfaces to remove the question.

### SessionQuestionPendingCountChangedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionPendingCountChangedPayload.cs:10` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionPendingCountChanged` channel event, a bare signal that a session's moderation queue changed. Despite the type's name it carries no count.
- **Depends on**: the `SessionIdentifierType` alias; no first-party types.
- **Concept, the bare moderator signal.** `[Rubric §11, Security]` (assesses that unmoderated content never leaves the server). The doc comment (`SessionQuestionPendingCountChangedPayload.cs:3-7`) states the rule that shapes this record: moderators reload the queue on it, so no count is computed or sent, and Pending question content never rides the channel (BR-238). The actual text stays gated behind the authenticated moderation-queue fetch. Like [`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), it is a reload hint, not data.
- **Walkthrough**: a positional `sealed record` with a single member (`SessionQuestionPendingCountChangedPayload.cs:10-11`), `SessionIdentifierType SessionId`, the session whose moderation queue changed (`SessionQuestionPendingCountChangedPayload.cs:9`). Note there is no `QuestionId`: the signal is about the queue, not a single question.
- **Why it's built this way**: because the moderator view reloads the queue on the signal, computing a count server-side would cost a query per change for a number the subscriber never needs; a session id alone keeps unmoderated (possibly abusive) text off the wire while still telling moderators, without polling, that work has arrived.
- **Where it's used**: enqueued under [`SessionQuestionChannel.QuestionPendingCountChanged`](#sessionquestionchannel) by [`SubmitQuestionHandler`](#submitquestionhandler) when a new question lands Pending (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:230-239`) and by [`ModerateQuestionHandler`](#moderatequestionhandler) when an approve or dismiss takes a question out of Pending (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:150-159`); [`SessionLive`](#sessionlive) reloads its moderation queue on it when the caller can moderate (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs:218-226`), which is what [`SessionLiveModerationPanel`](#sessionlivemoderationpanel) renders.

### SessionQuestionUpvoteChangedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionUpvoteChangedPayload.cs:16` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionUpvoteChanged` channel event, carrying the question, its session, and the fresh active-upvote count.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; BCL `int`.
- **Concept, the counter broadcast that strips voter identity.** `[Rubric §11, Security]` (assesses that broadcasts never reveal who acted) and `[Rubric §12, Performance & Scalability]` (assesses patch-in-place over refetch). The doc comment (`SessionQuestionUpvoteChangedPayload.cs:4-5`) records the rule: the payload carries only the fresh count, never who voted (BR-238). Sending the new `UpvoteCount` inline lets each subscribed circuit patch the vote number in place without a refetch, the same burst-safe patch-in-place win the poll tallies use (see the overview and [`LivePollResultsDTO`](#livepollresultsdto)); each circuit keeps its own "did *I* upvote" marker locally because that per-user bit never rides the broadcast.
- **Walkthrough**: a positional `sealed record` with four members (`SessionQuestionUpvoteChangedPayload.cs:16-20`), `SessionQuestionIdentifierType QuestionId`, `SessionIdentifierType SessionId`, `int UpvoteCount`, the fresh active-upvote count, and `long TalliedAtTicks = 0`, a monotonic marker (the UTC ticks of the moment the count was read, stamped just before the read). Broadcasts are computed at dispatch and enqueued unordered, so a stale count can arrive after a fresher one; a client keeps the highest marker it has applied per question and ignores a payload carrying a lower one. Zero means unstamped.
- **Why it's built this way**: broadcasting the count rather than the delta means a late joiner and an existing viewer converge on the same number without ordering assumptions, and omitting the voter id both protects privacy and keeps the payload tiny under burst voting.
- **Where it's used**: published under [`SessionQuestionChannel.QuestionUpvoteChanged`](#sessionquestionchannel) by [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler) after an upvote toggle commits; consumed by the live Q&A surfaces through [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch) to patch the upvote count in place.

### SubmitQuestionRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SubmitQuestionRequest.cs:8` · Level 0 · record

- **What it is**: the request body for submitting a question to a live session (BR-231/BR-233), carrying the target session and the question text.
- **Depends on**: the `SessionIdentifierType` alias; BCL `string`.
- **Concept, identity-from-token, not from body.** `[Rubric §11, Security]` (assesses that a caller cannot act as another principal) and `[Rubric §9, API & Contract Design]` (assesses request contracts that model only client-owned data). Like [`CreateLivePollRequest`](#createlivepollrequest) and the poll `CastVoteRequest`, the most important thing about this DTO is what it deliberately omits: there is no `UserId`. The doc comment (`SubmitQuestionRequest.cs:3-6`) states the rule the handler enforces, the submitting user is taken from the caller's token server-side via [`ICurrentUserService`](group-08-auth.md#icurrentuserservice), never from the request body, so a question cannot be submitted on behalf of another user. The field-length limit (1 to 500 characters, BR-231) is documented here but validated downstream, so an invalid request fails with Problem Details rather than being unconstructable at the DTO level.
- **Walkthrough**: two members, `required SessionIdentifierType SessionId { get; init; }` (`SubmitQuestionRequest.cs:11`), the target session, which must be live-eligible (BR-49/BR-91); and `required string Text { get; init; }` (`SubmitQuestionRequest.cs:14`), the question text. `required` forces the client to supply both; `init` makes them immutable once bound.
- **Why it's built this way**: keeping the request to the session id plus the text means the submit endpoint cannot be spoofed with a foreign user id and cannot smuggle a status: the moderation default is decided server-side from the event (BR-233), not by the client.
- **Where it's used**: the body of the submit endpoint on [`SessionQuestionsController`](#sessionquestionscontroller); mapped into the submit command handled in the Application layer, which stamps the caller as author and creates a [`SessionQuestion`](#sessionquestion).

### SessionQuestionDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs:10` · Level 1 · record

- **What it is**: the read-side representation of a session question: its text, moderation status, answered flag, upvote count, two per-caller flags (did I upvote, is this mine), and a concurrency token. It is what every Q&A list renders.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both implemented, `SessionQuestionDTO.cs:10`, from `MMCA.Common.Shared.DTOs`), [`QuestionStatus`](#questionstatus), and the `SessionQuestionIdentifierType`/`SessionIdentifierType`/`EventIdentifierType` aliases.
- **Concept, the anonymized identified read DTO.** `[Rubric §9, API & Contract Design]` (assesses stable read contracts distinct from the domain model) and `[Rubric §11, Security]` (assesses deliberate omission of identity). By implementing [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) (the DTO counterpart of the entity identity contract) the record slots into the generic mapping and list machinery that keys results by `Id`. The doc comment (`SessionQuestionDTO.cs:5-9`) records the deliberate design: the DTO carries **no** user-identity fields at all, because questions display anonymously; the caller is related to the question only through the two per-caller flags `MyUpvote` and `IsMine` (BR-238). Those flags are computed per request against the calling user, they are not stored on the entity.
- **Concept, the shared-layer constant as the single source of a number.** `[Rubric §15, Best Practices & Code Quality]`. `TextMaxLength = 500` (`SessionQuestionDTO.cs:18`) lives on the DTO, and the doc comment explains why (`SessionQuestionDTO.cs:12-17`): `Shared` is the lowest layer every consumer can reach, so the UI caps its input from here and `SessionQuestionInvariants.TextMaxLength` reads the same constant. The 500 is written once, and the client-side cap and the server-side invariant cannot drift apart.
- **Walkthrough**: one constant plus ten members.
  - `public const int TextMaxLength = 500` (`SessionQuestionDTO.cs:18`), the BR-231 text cap shared with [`SessionQuestionInvariants`](#sessionquestioninvariants).
  - `required SessionQuestionIdentifierType Id` (`SessionQuestionDTO.cs:21`), the `IBaseDTO` key.
  - `required SessionIdentifierType SessionId` (`SessionQuestionDTO.cs:24`) and `required EventIdentifierType EventId` (`SessionQuestionDTO.cs:27`), the event id denormalized at submission so the read model needs no join back to Conference.
  - `required string Text` (`SessionQuestionDTO.cs:30`), the question body.
  - `QuestionStatus Status` (`SessionQuestionDTO.cs:33`) and `bool IsAnswered` (`SessionQuestionDTO.cs:36`), the moderation state and the answered mark.
  - `int UpvoteCount` (`SessionQuestionDTO.cs:39`), the number of active upvotes.
  - `bool MyUpvote` (`SessionQuestionDTO.cs:42`) and `bool IsMine` (`SessionQuestionDTO.cs:45`), the per-caller flags: whether the calling user has an active upvote, and whether the calling user authored the question.
  - `DateTime CreatedOn` (`SessionQuestionDTO.cs:48`), when the question was submitted.
  - `byte[] RowVersion { get; init; } = []` (`SessionQuestionDTO.cs:56`), the optimistic-concurrency token that satisfies [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware). The doc comment (`SessionQuestionDTO.cs:50-55`) pins the contract: it is always present, and the client echoes it in the `If-Match` header of a moderation transition, so two moderators racing approve-versus-dismiss surface as a 412 Precondition Failed instead of the second decision silently applying ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). `[Rubric §8, Data Architecture]`: the lost-update guard is carried by the read contract, not bolted on at the controller.
- **Why it's built this way**: keeping author identity off the DTO entirely (rather than sending it and hoping the UI hides it) means an anonymous-by-design feature cannot leak an author through the wire; the only caller-relative facts, `MyUpvote`/`IsMine`, are booleans computed for the one requester, so no other attendee's relationship to the question is ever exposed. Denormalizing `EventId` keeps the read model self-contained for filtering.
- **Where it's used**: returned by the Q&A endpoints on [`SessionQuestionsController`](#sessionquestionscontroller). It is built by [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs:12`), which is shared by the submit, list, and moderation use cases so every surface computes the counts and per-caller flags the same way; the moderation view passes a `null` caller id, where `MyUpvote`/`IsMine` are not meaningful (`SessionQuestionViewBuilder.cs:18`). It is rendered by [`SessionLive`](#sessionlive), [`PresenterView`](#presenterview), and [`SessionLiveModerationPanel`](#sessionlivemoderationpanel), and patched in place by [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch).

### CreateLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommand.cs:16` · Level 1 · record

- **What it is**: the CQRS command that requests creation of a live poll (as Draft). It wraps the transport [CreateLivePollRequest](#createlivepollrequest) together with two facts about the caller: their `speaker_id` claim (if any) and whether they hold the LiveManage capability.
- **Depends on**: [CreateLivePollRequest](#createlivepollrequest) (the request body shape, `MMCA.ADC.Engagement.Shared.LivePolls`) and `SpeakerIdentifierType?` (Conference alias). It is dispatched to [CreateLivePollHandler](#createlivepollhandler).
- **Concept introduced**: **identity travels beside the request, never inside it.** The doc comment (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommand.cs:8-9`) states the caller fields are "bound from the token at the API edge (never from the request)". This is the standard guard against a client claiming to be a speaker or organizer by putting it in the JSON body: the controller reads the speaker id from the validated JWT and evaluates the capability through the authorization service, then stamps both onto the command (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:66`). The manage flag is a capability check, not a role check: `CanManageLiveAsync` asks whether the caller holds `EngagementPermissions.LiveManage` "not merely the Organizer role" (`LivePollsController.cs:198-199`, [ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)). `[Rubric §11, Security]` assesses exactly this boundary between attacker-controlled input and trusted claims; splitting `Request` from the caller fields makes the trust boundary a compile-time shape. `[Rubric §6, CQRS & Event-Driven]` applies because this is the command half of the pattern taught in [Group 05](group-05-cqrs-pipeline.md).
- **Walkthrough**: positional `sealed record (CreateLivePollRequest Request, SpeakerIdentifierType? CallerSpeakerId, bool CallerCanManageLive)` (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommand.cs:16-19`). The nullable `CallerSpeakerId` encodes "the caller is not a speaker"; `CallerCanManageLive` is the capability bypass, true when the caller holds `engagement:live:manage`, which Organizer holds by default (`CreateLivePollCommand.cs:14`). The doc comment records the split rule the handler enforces: event-wide polls require an organizer, session polls also allow the session's assigned speakers (BR-236 shape, `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommand.cs:9-10`).
- **Why it's built this way**: keeping authorization inputs on the command (rather than re-reading the HTTP context deep in the handler) keeps the Application layer host-agnostic and unit-testable: a test constructs the command with arbitrary claims and asserts the rights outcome.
- **Where it's used**: validated by [CreateLivePollCommandValidator](#createlivepollcommandvalidator), handled by [CreateLivePollHandler](#createlivepollhandler), constructed by [LivePollsController](#livepollscontroller).

### CreateLivePollRequestValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollRequestValidator.cs:10` · Level 7 · class

- **What it is**: the FluentValidation validator for the [CreateLivePollRequest](#createlivepollrequest) body: it checks the event id, question text, and the option list before the handler runs (BR-220).
- **Depends on**: `AbstractValidator<CreateLivePollRequest>` (FluentValidation), [LivePollInvariants](#livepollinvariants) (the domain's shared limits, imported at `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollRequestValidator.cs:2`), and the `EventIdentifierType` alias.
- **Concept introduced**: **input validation reusing domain constants, not magic numbers.** Every length and count bound comes from `LivePollInvariants` (`QuestionMaxLength`, `MinOptions`, `MaxOptions`, `OptionTextMaxLength`), so the edge validator and the aggregate's own `Create` guard agree by construction rather than by two copies of the same number. `[Rubric §24, Forms/Validation/UX Safety]` assesses layered validation with actionable messages; each rule carries both a human `WithMessage` and a machine `WithErrorCode` (for example `"LivePoll.Question.Required"`, `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollRequestValidator.cs:22`) so a client can branch or localize on the code. `[Rubric §14, Testability]` applies because a pure validator with no dependencies is trivially unit-tested.
- **Walkthrough**: `EventId` must not equal `default(EventIdentifierType)` (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollRequestValidator.cs:14-17`). `Question` is `NotEmpty` then `MaximumLength(LivePollInvariants.QuestionMaxLength)` (`:19-25`). `Options` is `NotNull` then constrained by a `Must` list-pattern predicate `options is { Count: >= LivePollInvariants.MinOptions and <= LivePollInvariants.MaxOptions }` (`:31`), which also handles the null case in the same expression. `RuleForEach(x => x.Options)` (`:35`) then applies `NotEmpty` plus `MaximumLength(LivePollInvariants.OptionTextMaxLength)` to each option string (`:36-41`). Every rule pairs a message with an error code.
- **Why it's built this way**: validating shape at the edge lets the handler assume a well-formed request and spend its logic on authorization and cross-service checks; sourcing bounds from [LivePollInvariants](#livepollinvariants) keeps edge and domain in lockstep even when a limit changes.
- **Where it's used**: invoked by [CreateLivePollCommandValidator](#createlivepollcommandvalidator) via `SetValidator`, which is how it reaches the Validating decorator of the CQRS pipeline (see [Group 05](group-05-cqrs-pipeline.md)).

### CreateLivePollCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommandValidator.cs:9` · Level 8 · class

- **What it is**: the validator the pipeline actually resolves for [CreateLivePollCommand](#createlivepollcommand): it asserts the command carries a non-null `Request` and delegates the request's field rules to [CreateLivePollRequestValidator](#createlivepollrequestvalidator) (BR-220).
- **Depends on**: `AbstractValidator<CreateLivePollCommand>` (FluentValidation) and [CreateLivePollRequestValidator](#createlivepollrequestvalidator).
- **Concept introduced**: **composed validators via `SetValidator`.** The command validator does not restate the body rules; it validates the wrapper concern (a `Request` must be present) and then `SetValidator(new CreateLivePollRequestValidator())` (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommandValidator.cs:16`) reuses the request validator for the nested shape. This is the FluentValidation composition idiom, and it is why the pipeline (which resolves a validator for the *command* type) still enforces the body rules. `[Rubric §24, Forms/Validation/UX Safety]` and `[Rubric §15, Best Practices & Code Quality]` apply: one source of truth for body rules, composed rather than duplicated.
- **Walkthrough**: the constructor is a single expression-bodied `RuleFor(x => x.Request)` chain (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommandValidator.cs:11-16`): `NotNull` with message "Request body is required." and code `"LivePoll.Request.Required"` (`:13-15`), then `SetValidator` delegating to the request validator (`:16`). The caller-identity members of the command (`CallerSpeakerId`, `CallerIsOrganizer`) carry no rules here, deliberately: they are token-derived, so there is nothing a client could get wrong, and the authorization decision belongs to [CreateLivePollHandler](#createlivepollhandler).
- **Why it's built this way**: the Validating decorator resolves a validator for the command type, so a thin command validator is needed to bridge to the reusable request validator without copying its rules.
- **Where it's used**: auto-discovered by assembly scanning and applied by the Validating decorator before [CreateLivePollHandler](#createlivepollhandler) runs.

### CreateLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollHandler.cs:20` · Level 10 · class

- **What it is**: the command handler that creates a live poll as Draft, enforcing the poll business rules (BR-220 shape, BR-221 created as Draft, BR-222 published event, BR-236 authoring rights) before persisting a [LivePoll](#livepoll) aggregate and returning its [LivePollDTO](#livepolldto).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (repository plus save), [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's published-scope gate, which wraps the Conference [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) lookups returning [SessionLiveInfo](group-17-conference-domain.md#sessionliveinfo)/[EventLiveInfo](group-17-conference-domain.md#eventliveinfo)), [LivePoll](#livepoll) and its [LivePollAuthorization](#livepollauthorization) helper, [LivePollDTOMapper](#livepolldtomapper), [Result](group-01-result-error-handling.md#result)/[Error](group-01-result-error-handling.md#error), `ILogger<CreateLivePollHandler>`, and [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult). It is a `sealed partial class` so the source generator can emit its logger method.
- **Concept introduced**: **branching authorization across a service boundary before touching the aggregate.** The handler splits on whether the request is session-scoped (`request.SessionId is { } sessionId`, `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollHandler.cs:33-35`) and hands each scope to a private helper that returns `Result<bool>` (is the target published). `CheckSessionScopeAsync` (`:66`) fetches the session through `liveScopeGate.GetSessionAsync` (`:73`), guards that the session belongs to the given event (`:77`), then calls `LivePollAuthorization.EnsureCanManage` *with* the session info so assigned speakers are allowed (`:86-87`). `CheckEventScopeAsync` (`:95`) instead requires the manage capability by passing `sessionInfo: null` to the same helper (`:97-98`) and only then reads the event through `liveScopeGate.GetEventAsync` (`:102`). Only after rights and publish state pass does `HandleAsync` call `LivePoll.Create` (`:48`). `[Rubric §6, CQRS & Event-Driven]` assesses the command-handler shape; `[Rubric §7, Microservices Readiness]` applies because the session and event facts come from Conference through a service interface behind the gate rather than a database join; `[Rubric §11, Security]` applies because rights are enforced server-side from the token-derived facts carried on [CreateLivePollCommand](#createlivepollcommand).
- **Walkthrough**: the primary constructor injects the four collaborators (`:20-24`). `HandleAsync` (`:27`) awaits the scope helper with `ConfigureAwait(false)` and binds `isPublished` from it with `scope.TryGetValue`, short-circuiting with the helper's errors (`:33-37`). Every `Result` unwrap uses the `TryGetValue(out var ...)` pattern, so the success value is bound in the same statement that tests for failure and no `Value!` null-forgiving access appears anywhere in the handler. In the session helper, Conference's refusal (no such session, a service session) is passed on as given, because "the caller is a speaker or organizer, entitled to the reason" (`:71-75`); a session in another event fails with `Error.Invariant("LivePoll.SessionNotInEvent", ...)` targeting `SessionId` (`:77-84`), and the helper returns either the rights errors or `Result.Success(sessionInfo.IsPublished)` (`:88`). The event helper returns the rights errors, the gate's errors, or `Result.Success(eventInfo.IsPublished)` (`:99-105`). Back in `HandleAsync`, an unpublished target is rejected with `Error.Invariant("LivePoll.EventNotPublished", "Polls can only be created for a published event.", ...)` (`:39-46`). The aggregate is built with `LivePoll.Create(request.EventId, request.SessionId, request.Question, request.Options)` (`:48`), whose failure is propagated as-is while `TryGetValue` binds `poll` (`:49-50`). On success the handler takes the typed repository `unitOfWork.GetRepository<LivePoll, LivePollIdentifierType>()` (`:52`), `AddAsync`es the poll (`:53`), commits with `SaveChangesAsync(cancellationToken).ConfigureAwait(false)` (`:55`), emits the source-generated `LogLivePollCreated(logger, poll.Id, request.EventId)` (`:57`, declared `[LoggerMessage(Level = LogLevel.Information, ...)]` at `:108-109` with the template `"Live poll {PollId} created for Event {ConferenceEventId}"`), and returns `Result.Success(dtoMapper.MapToDTO(poll))` (`:59`). Every early guard returns `Result.Failure`, carrying either the upstream errors or an `Error.Invariant` built on the spot, so no exception is used for control flow.
- **Why it's built this way**: keeping authorization and publish-state checks in the handler (not the aggregate) lets [LivePoll](#livepoll)`.Create` stay purely about poll shape, while cross-service facts come from the Conference boundary through [LiveScopeGate](group-22-engagement-module.md#livescopegate), the one published-scope gate the live layer shares. That gate memoizes Conference's answer per scope for a short window and turns an unreachable Conference into a retryable 503 rather than a 500; poll creation is its one manager-facing site, so it passes Conference's refusal on and names an unpublished event instead of answering NOT FOUND (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs:9-26`). Splitting the two scopes into `Result<bool>` helpers keeps `HandleAsync` a straight line. The class doc records that the same boundary "also enforces the session eligibility rules BR-49/BR-91" (`:17-18`), so Engagement does not re-implement Conference's rules. The source-generated `[LoggerMessage]` gives allocation-free structured logging (`[Rubric §13, Observability & Operability]`). Its placeholder is `{ConferenceEventId}`, not `{EventId}`, because Microsoft.Extensions.Logging stamps every entry with its own `EventId` and the Serilog provider writes it under that same name, so a template's `{EventId}` is overwritten and the domain id never reaches the log store (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs:7-14`). The rule is a fitness function on [NamingConventionTestsBase](group-29-testing-infrastructure.md#namingconventiontestsbase) (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/NamingConventionTestsBase.cs:44`), which ADC runs through its own [NamingConventionTests](group-29-testing-infrastructure.md#namingconventiontests) (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/NamingConventionTests.cs:3`).
- **Where it's used**: dispatched for [CreateLivePollCommand](#createlivepollcommand) through the CQRS decorator pipeline; reached from the `/livepolls` POST on [LivePollsController](#livepollscontroller) that [LivePollUIService](group-22-engagement-module.md#livepolluiservice)'s `CreateAsync` calls.

### ModerateQuestionCommand
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Moderate` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionCommand.cs:17` · Level 1 · record

- **What it is**: the CQRS command that carries one moderation action (approve, dismiss, mark-answered) against a single session question, together with the caller's identity and live-management capability as resolved at the API edge, and the concurrency token the caller stated in `If-Match`.
- **Depends on**: [`ModerationAction`](#moderationaction) (the action enum, same group) and the module identifier aliases `SessionQuestionIdentifierType` (Engagement `Shared`) / `SpeakerIdentifierType` (Conference `Shared`); handled through the [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) workflow, which is itself an [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult).
- **Concept introduced, identity-from-token commands.** `[Rubric §11, Security]` assesses whether authorization inputs come from a trusted source rather than the request body. Here the command records `CallerSpeakerId` and `CallerCanManageLive` (`ModerateQuestionCommand.cs:20-21`), which the controller derives from the authenticated principal (the `speaker_id` claim and a capability check), never from client-supplied JSON, so an attacker cannot claim moderation rights by editing the payload. The flag is a **capability**, not a role name: its doc comment defines it as holding the LiveManage capability, `engagement:live:manage` (`ModerateQuestionCommand.cs:14`, the constant [`EngagementPermissions`](group-22-engagement-module.md#engagementpermissions)`.LiveManage` at `EngagementPermissions.cs:17`), which the Organizer role holds by default. The summary states the rule the pair encodes (BR-236: organizers moderate everything, a session's assigned speakers moderate their own session's questions, `ModerateQuestionCommand.cs:7-9`). `[Rubric §6, CQRS & Event-Driven]` is the plain command-as-record shape.
- **Walkthrough**: a `sealed record` with five positional members (`ModerateQuestionCommand.cs:17-22`): `QuestionId` (which question), `Action` (the [`ModerationAction`](#moderationaction) to apply), `CallerSpeakerId` (nullable `SpeakerIdentifierType?`, present only for speakers), `CallerCanManageLive` (a `bool`, true when the caller holds the LiveManage capability), and `RowVersion`. That last member is a **non-nullable** `byte[]` (`:20`): the doc comment says it is read from the request's `If-Match` header (`:14`), so the optimistic-concurrency check of [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) is not opt-in on this command. There is no unconditional call path that constructs it without a token.
- **Why it's built this way**: keeping caller identity *in the command* (rather than reaching into `HttpContext` from the handler) keeps the Application layer host-agnostic and unit-testable, and makes the trust boundary explicit, since the API edge is the only place that reads claims. Carrying a capability flag rather than a role check means a stored grant of `engagement:live:manage` to another role moderates exactly as an organizer does, and the UI pages test the same capability, so the surface a user sees and the rights the API accepts cannot drift. Making the token a required member rather than an optional trailing parameter means the endpoint contract (conditional-only) and the command shape cannot drift apart.
- **Where it's used**: constructed by [`SessionQuestionsController`](#sessionquestionscontroller)'s private `ModerateAsync` (`SessionQuestionsController.cs:222-232`), which the three moderation verbs delegate to with a fixed [`ModerationAction`](#moderationaction) (`SessionQuestionsController.cs:147,171,195`). It first resolves the capability through `CanManageLiveAsync` (`:226`, a one-liner over [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights) at `:257`) and then builds the command inside the token lambda it hands to [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleConditionalCommandAsync` (`:227-230`), which pulls the token off the header with [`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute)`.RequiredToken` (`ApiControllerBase.cs:174`); handled by [`ModerateQuestionHandler`](#moderatequestionhandler).

### GetEventPollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetEventPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsQuery.cs:10` · Level 1 · record

- **What it is**: the read-side query for the organizer manage view: all of an event's polls regardless
  of status. A `sealed record` over a single positional `EventId` that also implements
  [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission)
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsQuery.cs:10`).
- **Depends on**: [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission) (the marker the
  authorization decorators read) and [EngagementPermissions](group-22-engagement-module.md#engagementpermissions)
  (the `LiveManage` capability it names); handled by [GetEventPollsHandler](#geteventpollshandler).
- **Concept**: `[Rubric §6, CQRS & Event-Driven]`: a query is side-effect-free and returns data. Unlike
  the attendee-facing read queries in this group it carries no `UserId`, because the manage view
  surfaces no per-user state (no "my vote"), and unlike
  [GetSessionManagePollsQuery](#getsessionmanagepollsquery) it carries no caller-rights fields either,
  because the rule it needs is a flat capability, which the request states about itself.
  `[Rubric §11, Security]` assesses defense in depth: the same capability is enforced at the HTTP edge
  and again in the use-case pipeline.
- **Walkthrough**: the positional `EventId` member (`GetEventPollsQuery.cs:10`) and one computed
  property, `Permission => EngagementPermissions.LiveManage` (`:16`). The pipeline's shared
  [AuthorizationGate](group-05-cqrs-pipeline.md#authorizationgate) matches `request is IRequiresPermission`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs:47`) and
  short-circuits with a `Forbidden` failure when the caller does not hold that capability (`:52`).
- **Why it's built this way**: the manage tab wants every poll (Draft, Open, Closed), so the query is
  deliberately unfiltered by status (doc comment, `:6-9`). Its authorization is applied twice: at the
  controller edge with `[HasPermission(EngagementPermissions.LiveManage)]`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:159`), and again by the authorization
  decorator through `Permission`, so every path to this request runs under the same rule (the doc
  comment on the property, `GetEventPollsQuery.cs:12-15`), not only the HTTP one. The handler itself
  stays free of rights checks.
- **Where it's used**: constructed on the `GET /api/livepolls?eventId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:158,165`) and handled by
  [GetEventPollsHandler](#geteventpollshandler), which maps to [LivePollDTO](#livepolldto).

### LivePollVoteChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/DomainEvents/LivePollVoteChanged.cs:21` · Level 2 · record

- **What it is**: the single domain event a [`LivePollVote`](#livepollvote) raises when a vote is cast, changed to another option, or soft-deleted.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), and the `LivePollVoteIdentifierType` / `LivePollIdentifierType` / `LivePollOptionIdentifierType` / `UserIdentifierType` aliases.
- **Concept introduced, the zero-id trap on `Added` events.** `[Rubric §6, CQRS & Event-Driven]` also covers whether a consumer can actually correlate an event back to its row. This entity's identity is database-generated (`[IdValueGenerated]`, see [`LivePollVote`](#livepollvote)), and the event is constructed **before** the INSERT runs and captured by value, so `VoteId` is **zero** for a brand-new vote and is never re-stamped afterwards (`LivePollVoteChanged.cs:11-17`). A reactivated vote does carry a real id, because that row already exists. The documented contract is therefore: correlate on `PollId` and `UserId`, which are both set before the event is raised, and never on `VoteId`. The same trap and the same workaround appear on [`SessionQuestionChanged`](#sessionquestionchanged) and [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged).
- **Concept introduced, BR-60 single-event pattern**: one event carrying [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) instead of a separate event type per transition (doc comment, `LivePollVoteChanged.cs:7-8`). Here the payload additionally carries the `OptionId` chosen *after* the change, so a downstream tally recomputation knows which option moved.
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with five positional members (`LivePollVoteChanged.cs:21-27`): `State` (`:22`), `VoteId` (`:23`), `PollId` (`:24`), `OptionId` (`:25`), `UserId` (`:26`).
- **Why it's built this way**: votes are high-frequency, so the event stays a thin id-only fact with no denormalized counts; consumers that need tallies recompute them through [`LivePollResultsBuilder`](#livepollresultsbuilder).
- **Where it's used**: raised inside [`LivePollVote`](#livepollvote)'s `Create` / `ChangeOption` / `Reactivate` / `Delete` (`LivePollVote.cs:67,86,109,125`); consumed by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler), which re-reads the poll with its options, rebuilds the tallies, and enqueues a `poll.results-changed` broadcast (`LivePollVoteChangedHandler.cs:38,57-61,72,80-84`).

### SessionQuestionChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/SessionQuestions/DomainEvents/SessionQuestionChanged.cs:30` · Level 2 · record

- **What it is**: the single domain event a [`SessionQuestion`](#sessionquestion) raises when it is submitted, moderated, or soft-deleted.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), [`QuestionStatus`](#questionstatus), and the `SessionQuestionIdentifierType` / `SessionIdentifierType` / `UserIdentifierType` aliases.
- **Concept reinforced, BR-60 single-event pattern** (see [`LivePollVoteChanged`](#livepollvotechanged)). `[Rubric §6, CQRS & Event-Driven]`. Unlike that vote event, this one carries a lifecycle status: [`QuestionStatus`](#questionstatus) rides along so a handler can tell a Pending question from an Approved, Dismissed, or Answered one (doc comment, `SessionQuestionChanged.cs:8-11`).
- **Concept reinforced, the zero-id trap** (see [`LivePollVoteChanged`](#livepollvotechanged)). `QuestionId` is **zero** on the `Added` path because the identity is generated by the INSERT and the event is captured while the aggregate is still new (`SessionQuestionChanged.cs:16-22`). This is exactly why `UserId` is on the event at all: it is carried rather than read back from the row precisely because `QuestionId` is unusable on that path (`:24-28`). `[Rubric §30, Compliance/Privacy/Data Governance]` is worth noting here: the same doc comment states `UserId` is **never surfaced on a DTO**, because questions display anonymously (BR-238). The event is an internal correlation channel, not a projection source.
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with five positional members (`SessionQuestionChanged.cs:30-36`): `State` (`:31`), `QuestionId` (`:32`), `SessionId` (`:33`), `UserId` (`:34`), `Status` (`:35`).
- **Why it's built this way**: identical rationale to [`LivePollVoteChanged`](#livepollvotechanged), a compact lifecycle fact instead of five per-transition event types, with the submitter id added as the only reliable correlation key on the create path.
- **Where it's used**: raised inside [`SessionQuestion`](#sessionquestion) on create, on each of the three moderation transitions, and on delete (`SessionQuestion.cs:124,149,173,205,249`); consumed by [`SessionQuestionSubmittedPointsHandler`](group-22-engagement-module.md#sessionquestionsubmittedpointshandler), which must filter to the submission case because the same event also fires for moderation and deletion (`SessionQuestionSubmittedPointsHandler.cs:55,65-68`).

### SessionQuestionUpvoteChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/SessionQuestions/DomainEvents/SessionQuestionUpvoteChanged.cs:20` · Level 2 · record

- **What it is**: the single domain event a [`SessionQuestionUpvote`](#sessionquestionupvote) raises when an upvote is cast, reactivated, or removed (soft-deleted).
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), and the `SessionQuestionUpvoteIdentifierType` / `SessionQuestionIdentifierType` / `UserIdentifierType` aliases.
- **Concept reinforced, BR-60 single-event pattern** plus the zero-id trap (both introduced at [`LivePollVoteChanged`](#livepollvotechanged)). `[Rubric §6, CQRS & Event-Driven]`. This is the thinnest of the three: an upvote has only two meaningful states, so the doc comment notes `Added` covers both cast and reactivated while `Deleted` covers un-upvoted (`SessionQuestionUpvoteChanged.cs:10`), and `UpvoteId` carries the same "zero on a brand-new row, real on a reactivation" caveat with `QuestionId` and `UserId` as the correlation keys (`:11-17`).
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with four positional members (`SessionQuestionUpvoteChanged.cs:20-25`): `State` (`:21`), `UpvoteId` (`:22`), `QuestionId` (`:23`), `UserId` (`:24`). No status field: upvotes have no lifecycle beyond active and removed.
- **Why it's built this way**: same BR-60 economy as its siblings, and because there is no status enum the [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) alone fully describes the change.
- **Where it's used**: raised inside [`SessionQuestionUpvote`](#sessionquestionupvote) on create, reactivate, and delete (`SessionQuestionUpvote.cs:60,76,91`); consumed by [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler) (`SessionQuestionUpvoteChangedHandler.cs:43`).

### LivePollAuthorization
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.Services` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs:12` · Level 3 · class (static, internal)

- **What it is**: the one shared rights check for the whole live layer. It decides whether a caller may manage (author, open, close, delete, moderate) content in a given scope.
- **Depends on**: [`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo) (the Conference-owned session snapshot it inspects), [`Result`](group-01-result-error-handling.md#result) and [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, the BR-236 rights shape as one authorization gate.** `[Rubric §11, Security]` assesses whether authorization is centralized and consistent rather than re-implemented per endpoint. Every live-layer mutation and every moderator-only read routes its rights decision through this one private rule (`CanManage`, `LivePollAuthorization.cs:55-68`), so the rule "organizers manage everything; a speaker manages only content scoped to a session they are assigned to" lives in exactly one place (doc comment, `LivePollAuthorization.cs:7-10`). The "organizer" half of that rule is expressed as a capability, not a role: the first input of every entry point is `callerCanManageLive`, documented as holding the LiveManage capability `engagement:live:manage` (`:18`, `:39`), which the API edge resolves from the caller's principal. `[Rubric §1, SOLID]`: authorization is one responsibility, not smeared across eight handlers. `[Rubric §7, Microservices Readiness]`: the speaker-assignment fact arrives as [`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo)`.SpeakerIds` from the Conference service, so this check consumes a cross-service snapshot rather than reaching into another module's tables.
- **Walkthrough**: two public-to-the-assembly entry points over one private predicate.
  - `EnsureCanManage(bool callerCanManageLive, SpeakerIdentifierType? callerSpeakerId, SessionLiveInfo? sessionInfo, string source)` (`LivePollAuthorization.cs:22-32`) is the poll gate: it returns `Result.Success()` when `CanManage` is true, otherwise `Error.Forbidden("LivePoll.NotAuthorized", ...)` carrying the caller-supplied `source` (`:26-32`).
  - `EnsureCanModerateQuestions(...)` (`:43-53`) takes the same four parameters and applies the same rule, but refuses with `Error.Forbidden("SessionQuestion.NotAuthorized", ...)` and a question-specific message (`:47-53`), so a speaker moderating questions is never told they cannot manage a poll (doc comment, `:34-42`).
  - `CanManage` (`:55-68`) is the shared rule, and order matters. A caller holding the capability short-circuits to `true` (`:60-63`). Otherwise the result is true only if a session scope is supplied **and** the caller has a speaker id **and** that id is in `sessionInfo.SpeakerIds` (`:65-67`). Passing `sessionInfo` as `null` (event-wide scope) means only capability holders pass, which is exactly the intent for event-wide polls (`:14-17`).
- **Why it's built this way**: a pure static helper keeps the rule dependency-free and trivially unit-testable, and the explicit `source` parameter threads the calling handler name into the error, which is this codebase's convention for stack-free tracing. Splitting the refusal by scope while keeping one predicate means the poll and Q&A verticals cannot drift on who is allowed, yet each surfaces an error code that names its own feature. Taking the capability as a plain `bool` keeps the claim and policy lookup at the API edge, so the Application layer never sees a principal.
- **Where it's used**: `EnsureCanManage` has eight call sites across six poll handlers: [`CreateLivePollHandler`](#createlivepollhandler) (`CreateLivePollHandler.cs:86,97`), [`OpenLivePollHandler`](#openlivepollhandler) (`OpenLivePollHandler.cs:52,62`), [`CloseLivePollHandler`](#closelivepollhandler) (`CloseLivePollHandler.cs:53`), [`DeleteLivePollHandler`](#deletelivepollhandler) (`DeleteLivePollHandler.cs:47`), [`GetPollResultsHandler`](#getpollresultshandler) (`GetPollResultsHandler.cs:75`) and [`GetSessionManagePollsHandler`](#getsessionmanagepollshandler) (`GetSessionManagePollsHandler.cs:42`). `EnsureCanModerateQuestions` has two, both in the Q&A vertical: [`GetModerationQueueHandler`](#getmoderationqueuehandler) (`GetModerationQueueHandler.cs:37`) and [`ModerateQuestionHandler`](#moderatequestionhandler) (`ModerateQuestionHandler.cs:68`). Several of those, the moderation queue, the poll results and the session manage list, are **reads** that still run the check, which is the point of centralizing it: moderator-only reads and writes cannot drift apart.

### PollManagementPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.HappeningNow` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/PollManagementPanel.razor.cs:21` · Level 4 · class (Blazor component)

- **What it is**: the presentational panel behind the [`HappeningNow`](#happeningnow) page's Manage tab: it hosts the shared create-poll form for an event-wide poll and renders the event's poll lifecycle rows (open, close, delete). It performs the lifecycle calls itself and tells the page when to reload.
- **Depends on**: injected [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice) and [`IToastService`](group-15-common-ui-framework.md#itoastservice) (`PollManagementPanel.razor.cs:23-24`); the DTO [`LivePollDTO`](#livepolldto); `Result` from `MMCA.Common.Shared.Abstractions` and the [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`; the shared `DeleteConfirmation` component from `MMCA.Common.UI.Components`; and the child component [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform), which owns the draft and the create call. It implements `IAsyncDisposable`.
- **Concept introduced, the container/presentational split in Blazor.** `[Rubric §18, UI Architecture]` (assesses component decomposition and responsibility boundaries) and `[Rubric §19, State Management]` (assesses who owns which piece of state). The class doc (`PollManagementPanel.razor.cs:11-20`) states the division precisely: the panel hosts the shared [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform) (event-wide) and performs the lifecycle poll calls, while the page owns the *lists* and reloads them through the change callbacks, and the page keeps handling the live channel events. That is the container/presentational pattern: the panel is a leaf that renders and acts, the page is the container that holds the data and decides when to refetch. Parent-owned data arrives as `[Parameter]`s and the panel never mutates them, it raises `EventCallback`s instead. `[Rubric §15, Best Practices & Code Quality]`: pulling the authoring UI out of the page leaves the page focused on load, channel, and voting, and moving the draft into one shared form means the event-wide and session-scoped authoring surfaces run the same code.
- **Concept, two-way parameter binding for a shared busy flag.** The `IsSaving` / `IsSavingChanged` pair (`PollManagementPanel.razor.cs:37,41`) is Blazor's `@bind-IsSaving` convention: the page binds its own `IsSaving` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor:162`), and the panel forwards both halves of the pair to the create form (`PollManagementPanel.razor:5`), so whether the form creates or the panel runs a lifecycle action, the *page* re-renders and every section (not just this panel) disables its actions while the action runs.
- **Walkthrough**, in teaching order:
  - **Injected services and parameters** (`PollManagementPanel.razor.cs:23-49`): `PollService` and `Toast`; then `EventId` (`:28`, `[EditorRequired]`, the event new polls are created against, forwarded to the form), `ManagePolls` (`:33`, the event's manage list in every status, owned and refreshed by the page), the `IsSaving`/`IsSavingChanged` pair (`:37,41`), and the two post-action callbacks `OnPollCreated` (`:45`, forwarded to the form, which raises it after a create) and `OnPollLifecycleChanged` (`:49`).
  - **Local state** (`PollManagementPanel.razor.cs:51-58`): a `CancellationTokenSource _cts` for disposal-safe async (`:51`), a `LifetimeToken` property (`:56`, `_cts.LifetimeToken()`) that every service call reads instead of `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException` whereas `LifetimeToken` yields a cancelled token once `DisposeAsync` has cancelled then disposed, so a handler that resumes after navigation stops through its `OperationCanceledException` path (the comment at `:53-55`), and a `_deleteConfirm` reference to the shared confirmation dialog wired at `PollManagementPanel.razor:54`. No form state lives here: the draft question and option rows, the option-count bounds (`LivePollDTO.MinOptions` / `LivePollDTO.MaxOptions`), and the create call belong to [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Components/CreateLivePollForm.razor.cs:17`), rendered at the top of the panel's markup (`PollManagementPanel.razor:5`).
  - **Lifecycle actions** (`PollManagementPanel.razor.cs:60-77`): `OpenPollAsync` and `ClosePollAsync` are one-liners passing the poll's `RowVersion` and `LifetimeToken` through to the service (the `If-Match` token, [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html), `:60-64`); `DeletePollAsync` first awaits the shared `DeleteConfirmation` dialog and returns when it does not confirm (`if (!confirmed)`, `:71`), the same confirm-first pattern the list pages use.
  - **The shared action runner** (`PollManagementPanel.razor.cs:79-103`): `RunManageActionAsync` is one place for the raise-saving, call, report-or-toast, raise-`OnPollLifecycleChanged`, lower-saving sequence, so the three lifecycle actions cannot drift in their error and busy handling. `OperationCanceledException` is swallowed as expected-during-disposal and the saving flag is always lowered in `finally`. `[Rubric §1, SOLID]`.
  - **Error surfacing** (`PollManagementPanel.razor.cs:105-111`): `ShowActionError` hands the failed result and the localized fallback to the shared `ActionErrorMessage` helper (`:111`, `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs:317`). Its doc comment (`:105-109`) states the split it applies: a refusal the API stated shows the server's own localized Problem Details message, while an unexpected fault shows the generic localized fallback ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9). `[Rubric §11, Security]`: a 500, a transport failure, or a timeout never leaks raw diagnostic text into the UI.
  - **Disposal** (`PollManagementPanel.razor.cs:114-120`): cancels and disposes the `_cts`, then suppresses finalization.
- **Why it's built this way**: the panel does the calls but not the reloads because the page is the one holding both poll lists; routing the refresh back through `OnPollCreated`/`OnPollLifecycleChanged` (`HappeningNow.razor:163-164`) keeps one owner per piece of state and avoids two components fetching the same list. Localization is deliberately *not* given its own resource file: the markup injects `IStringLocalizer<HappeningNow>` (`PollManagementPanel.razor:3`), following the [`SessionLiveModerationPanel`](#sessionlivemoderationpanel) precedent, so the Manage tab keeps one resource set (`PollManagementPanel.razor.cs:17-19`). `[Rubric §27, i18n]`.
- **Where it's used**: rendered inside the Manage tab of [`HappeningNow`](#happeningnow) (`HappeningNow.razor:155-166`), which is itself gated on the page's `_canManageLive` flag (`HappeningNow.razor:155`), the LiveManage capability rather than a role name.
- **Caveats / not-in-source**: the panel has no `@page` directive and no route, it is a child component only. Its rendered layout, the MudBlazor controls, and the localization keys live in the paired `PollManagementPanel.razor` markup file, not in the code-behind; the create form's own layout lives in `CreateLivePollForm.razor`.

### SessionLivePollPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLivePollPanel.razor.cs:18` · Level 4 · class

- **What it is**: the presentational child component that renders a session's open polls with their live tallies and casts the attendee's vote. It is the "polls" third of the container/presentational split of the [SessionLive](#sessionlive) page.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) (the vote call), [LivePollResultsDTO](#livepollresultsdto) (the per-poll tally model), [LivePollStatus](#livepollstatus) (the can-vote test in the markup), [IToastService](group-15-common-ui-framework.md#itoastservice) (error toasts), [IHapticFeedbackService](group-26-device-capability-layer.md#ihapticfeedbackservice) (native tactile confirmation), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`. The markup renders the shared `LivePollCard` component from the HappeningNow page folder.
- **Concept introduced**: **container/presentational split with parent-owned state.** The page ([SessionLive](#sessionlive)) is the container: it owns the poll list, the channel subscription, and the shared saving flag. This panel is presentational: it receives `Polls` as an `[EditorRequired]` `[Parameter]` (`SessionLivePollPanel.razor.cs:27`) and never loads them itself. The only state it mutates is an in-place patch of the passed-in list after a vote, so the container sees the fresh tally without a reload. `[Rubric §19, State Management]` assesses where state lives and who owns it: ownership stays with the page, the panel only renders and emits. `[Rubric §18, UI Architecture]` (component decomposition) is embodied by splitting one large live page into three focused panels that each own their own actions.
- **Walkthrough**: three injected services, `PollService`, `Toast`, `Haptics` (`SessionLivePollPanel.razor.cs:20-22`). `Polls` is the `[EditorRequired]` `List<LivePollResultsDTO>` parameter (`:27`); `IsSaving`/`IsSavingChanged` (`:31`, `:35`) are the page-wide saving flag flowing in and back out so every section disables together. `LifetimeToken` (`:42`) wraps `_cts.LifetimeToken()` because reading `Token` off a disposed source throws `ObjectDisposedException`: disposal cancels before it disposes, so a handler that resumes after navigation gets a cancelled token and exits through its `OperationCanceledException` path. `VoteAsync(pollId, optionId)` (`:44`) fires `Haptics.Click()` first (a no-op off native heads, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), `:47`), raises the saving flag through the callback (`:49`), calls `PollService.CastVoteAsync` with `LifetimeToken` (`:52`), and on success finds the poll by `PollId` and replaces it in the container-owned list in place (`:59-63`). `OperationCanceledException` from disposal is swallowed (`:65`), and the flag is always lowered in the `finally` (`:71`). `ShowActionError` (`:81-82`) is the shared failure surface: it hands the result and the localized fallback to the `ActionErrorMessage` helper, and its doc comment states the split (`:75-80`): an unexpected fault (a 500, a transport failure, a timeout) shows the generic localized fallback, while a refusal the API stated shows the server's own localized Problem Details message ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9 carve-out). `DisposeAsync` (`:85`) cancels and disposes the component's `CancellationTokenSource`. The markup loops the polls into `LivePollCard`, enabling the vote only while `poll.Status == LivePollStatus.Open` (`SessionLivePollPanel.razor:12-17`) and rendering an info alert when the list is empty (`:8`).
- **Why it's built this way**: patching the returned tally into the shared list (rather than reloading) keeps the panel cheap and avoids a redundant round-trip, since the cast already returned the new counts. The saving flag is lifted to the page so a vote here also disables the Q&A submit and the moderation buttons, preventing overlapping mutations. `[Rubric §27, i18n]`: every user-visible string is a resource key resolved through the `IStringLocalizer<SessionLive>` the markup injects, so all three panels share one resource file.
- **Where it's used**: instantiated by [SessionLive](#sessionlive)'s markup as the open-polls section (`SessionLive.razor:50`), which passes `_polls` and two-way-binds the shared saving flag.
- **Caveats / not-in-source**: the tally bars and vote buttons are rendered by `LivePollCard`, invoked from the sibling `SessionLivePollPanel.razor` file, not from this code-behind.

### SessionLiveModerationPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveModerationPanel.razor.cs:22` · Level 7 · class

- **What it is**: the presentational child component for the moderation section, rendered for LiveManage capability holders and speaker-claim holders: the question moderation queue (approve, dismiss, mark answered), the shared create-poll form scoped to this session, and the poll lifecycle rows (open, close, delete). It performs the moderation and lifecycle calls; the page reloads the affected lists through three separate change callbacks.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) and [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (the moderation and poll calls), the models [SessionQuestionDTO](#sessionquestiondto) and [LivePollDTO](#livepolldto), the enum [LivePollStatus](#livepollstatus), the child component [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) (the create-poll draft and call), [IToastService](group-15-common-ui-framework.md#itoastservice), the shared `DeleteConfirmation` dialog, and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`.
- **Concept introduced**: **conditional writes from a moderation UI.** Every state transition this panel issues carries the `RowVersion` of the row the moderator was actually looking at, which travels as the request's `If-Match` header ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), so two moderators racing approve against dismiss surface as a conflict instead of one silently overwriting the other. `QuestionRowVersion` (`SessionLiveModerationPanel.razor.cs:88`) and `PollRowVersion` (`:93`) look the token up from the list the row came from (the comment above the first, `:85-87`, points at the refusal below), and `RunConditionalModerationActionAsync` (`:128`) refuses outright when no token is held, toasting the generic failure rather than sending an unconditional write (`:133-137`). The remark at `:123-127` names the case: an item that arrived through a SignalR payload carries no token, and reloading the queue is what supplies one. `[Rubric §9, API & Contract Design]` assesses precondition semantics on the wire: the client states the version it read, and the server decides. `[Rubric §11, Security]` assesses defense in depth: the panel renders actions, but the server enforces the real per-session rights (BR-236, stated in the class doc at `:12-21`); the page-side `_canModerate` gate is an affordance, not the trust boundary. `[Rubric §24, Forms/Validation/UX Safety]` covers the delete action, a destructive step that asks for confirmation first (`:182`); the create-poll guard rails (option count held between `LivePollDTO.MinOptions` and `LivePollDTO.MaxOptions`, a question plus at least the minimum number of non-empty options before calling the service) now live in the shared [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Components/CreateLivePollForm.razor.cs:53-66`, `:82`).
- **Walkthrough**: injected `PollService`, `QuestionService`, `Toast` (`SessionLiveModerationPanel.razor.cs:24-26`). Parameters: `SessionId` (`:31`), `EventId` (`:36`, the event new polls are created against), the `[EditorRequired]` `ModerationQueue` and `ManagePolls` lists (`:41`, `:46`), the shared `IsSaving`/`IsSavingChanged` (`:50`, `:54`), and the three reload callbacks `OnModerationChanged`, `OnPollCreated`, `OnPollLifecycleChanged` (`:58`, `:62`, `:66`; the last is raised after a poll opens, closes or is deleted). `LifetimeToken` (`:73`) wraps `_cts.LifetimeToken()` so every call below passes a token that is cancelled, never disposed-and-throwing, after navigation. The `_deleteConfirm` reference to the `DeleteConfirmation` dialog (`:75`) is bound from the razor markup. There is no form state in this class: the markup renders [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) with `EventId`, `SessionId`, the saving pair and `OnPollCreated` (`SessionLiveModerationPanel.razor:58`), so a poll created here is scoped to the session and the page's manage reload runs through the same callback. `GetManagePollRows()` (`:82-83`), a method the markup calls for both the empty check and the row loop (`SessionLiveModerationPanel.razor:61`, `:68`), projects the manage list into id, question, and status tuples for the lifecycle rows; because the session-scoped manage endpoint serves every moderator this panel renders for, there is no client-side fallback list (`:77-81`). The three question transitions, `ApproveQuestionAsync` (`:96`), `DismissQuestionAsync` (`:102`), and `MarkQuestionAnsweredAsync` (`:108`), all pass their looked-up token into `RunConditionalModerationActionAsync` (`:128`), which delegates to `RunModerationActionAsync` (`:142`): raise the saving flag, call, toast the success key, invoke `OnModerationChanged`, swallow the disposal cancellation, always lower the flag. `OpenPollAsync` (`:167`) and `ClosePollAsync` (`:173`) mirror the question path through `RunConditionalPollActionAsync` (`:198`) and `RunPollActionAsync` (`:213`), which invokes `OnPollLifecycleChanged` so the page reloads both poll lists (`:226`). `DeletePollAsync` (`:179`) is the one poll action that is not conditional on a row version: it awaits `_deleteConfirm.ShowAsync(question)` (`:182`), which yields a plain `bool` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor:24`), returns silently when that is `false` (`:183`), then runs `PollService.DeleteAsync` through `RunPollActionAsync` with the `Snackbar.Deleted` key (`:188`), the same confirm-first pattern as the organizer's manage panel. `ShowActionError` (`:244-245`) hands the result to the shared `ActionErrorMessage` helper, the same refusal-versus-fault split as the sibling panels. `DisposeAsync` (`:248`) cancels and disposes the token source.
- **Why it's built this way**: routing every transition through a conditional-write wrapper means the concurrency contract cannot be forgotten on a new action: the only way to call a transition is to hand it a token. Splitting the change notification into three callbacks lets the container reload only the lists an action touched, which is why an approve does not refetch the poll tallies. The moderation queue and the manage rows are parameters rather than panel-owned state, so the page remains the single owner and the SignalR handler and the panel actions converge on the same reload paths. Hosting the shared create form instead of a private copy means the session and event-wide authoring surfaces cannot drift on the option bounds.
- **Where it's used**: instantiated by [SessionLive](#sessionlive) as the moderation section, guarded by the page's `_canModerate` flag inside the branch rendered only for a session eligible for the live layer (`SessionLive.razor:59-69`).
- **Caveats / not-in-source**: the moderation-queue cards, the lifecycle rows with their delete button (`SessionLiveModerationPanel.razor:96`), and the `DeleteConfirmation` dialog (`:109`) are laid out in `SessionLiveModerationPanel.razor`; the create form's field lengths bind to `LivePollDTO.QuestionMaxLength` and `LivePollOptionDTO.TextMaxLength` in `CreateLivePollForm.razor:9,16`. The class doc (`SessionLiveModerationPanel.razor.cs:12-21`) states the split as the code has it: the draft poll's state lives in [CreateLivePollForm](group-22-engagement-module.md#createlivepollform), and this panel performs only the moderation and poll lifecycle calls.

### SessionLiveQuestionPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveQuestionPanel.razor.cs:19` · Level 7 · class

- **What it is**: the presentational child component for the attendee Q&A surface: the submit box with dictation, the approved questions sorted by upvotes, the caller's own not-yet-approved questions, and the upvote toggle. It is the "questions" third of the [SessionLive](#sessionlive) split.
- **Depends on**: [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (submit and upvote calls), [SessionQuestionDTO](#sessionquestiondto) and [QuestionStatus](#questionstatus) (the question model and its states), [SubmitQuestionRequest](#submitquestionrequest) (the submit payload), [ISpeechToTextService](group-26-device-capability-layer.md#ispeechtotextservice) (dictation), [IToastService](group-15-common-ui-framework.md#itoastservice), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`.
- **Concept introduced**: **linked-token dictation as a toggle.** Voice input ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), the dictation comment at `SessionLiveQuestionPanel.razor.cs:71-72`) uses a second `CancellationTokenSource` linked to the component's own lifetime token (`SessionLiveQuestionPanel.razor.cs:89`, built on the `LifetimeToken` wrapper at `:52`), so the same button both starts a dictation and cancels one already in flight (`:76-86`), and component disposal tears down the in-flight listen along with everything else (`:191`). This is the first place in the live layer where a device-capability service is toggled inline in a form. `[Rubric §24, Forms/Validation/UX Safety]` assesses input UX and guard rails: the submit path warns on empty text before making any call (`:113-117`) and trims on send (`:122`), and the markup caps the box at `SessionQuestionDTO.TextMaxLength`, 500 characters (`SessionLiveQuestionPanel.razor:9`). `[Rubric §21, Accessibility]`: the dictation button carries both an `aria-label` and a `title` that flip with the dictation state (`SessionLiveQuestionPanel.razor:21-22`), and the upvote button is labelled the same way (`:50`). `[Rubric §19, State Management]` applies again: the panel patches the container-owned `Questions` list in place after an upvote, so the page stays the single owner.
- **Walkthrough**: injected `QuestionService`, `Toast`, `SpeechToText` (`SessionLiveQuestionPanel.razor.cs:21-23`). Parameters: `SessionId` and the `[EditorRequired]` `Questions` list (`:28`, `:33`), the shared `IsSaving`/`IsSavingChanged` (`:37`, `:41`), and the `OnQuestionSubmitted` reload callback (`:45`). Two projection methods drive the markup, called from its empty check and its two loops (`SessionLiveQuestionPanel.razor:28`, `:35`, `:59`): `GetApprovedQuestions()` (`:57`) filters to `QuestionStatus.Approved` ordered by `UpvoteCount` descending then `CreatedOn`, and `GetMyModeratedQuestions()` (`:65`) surfaces the caller's own not-yet-approved questions via `IsMine`, oldest first, rendered with a status chip. `ToggleDictationAsync` (`:76`) cancels an in-flight dictation when one is running, otherwise creates the linked source (`:89`), awaits `SpeechToText.ListenAsync` under the current UI culture (`:92-95`), and appends the recognized text to whatever is already in the box (`:96-101`), always clearing the dictation state in the `finally` (`:103-108`). `SubmitQuestionAsync` (`:111`) validates, raises the saving flag, builds a [SubmitQuestionRequest](#submitquestionrequest) with the trimmed text (`:122`), submits under `LifetimeToken` (`:123`), clears the box, toasts success (`:130-131`), and invokes `OnQuestionSubmitted` so the page reloads its lists (`:133`). `ToggleUpvoteAsync` (`:145`) calls remove-or-add based on `MyUpvote`, both under `LifetimeToken` (`:150-152`), then patches the returned count and the flipped marker into the list in place with a `with` expression (`:161-165`), which `GetApprovedQuestions()` re-sorts on the next render (the comment at `:160`). `ShowActionError` (`:183-184`) hands the result and the localized fallback to the shared `ActionErrorMessage` helper, the same refusal-versus-fault split the sibling panels use. `DisposeAsync` (`:187`) cancels and disposes the page token source and disposes any dictation source.
- **Why it's built this way**: patching the upvote count locally rather than reloading keeps the sort responsive under rapid toggling, and the channel's `question.upvote-changed` broadcast reconciles every other client. Lifting the saving flag to the page disables the poll and moderation sections during a submit, so a moderator cannot act on a half-submitted question.
- **Where it's used**: instantiated by [SessionLive](#sessionlive) as the Q&A section (`SessionLive.razor:53-56`, rendered only for a session eligible for the live layer), which passes `_questions`, the session id, and the reload callback.
- **Caveats / not-in-source**: the submit box, the dictation button (rendered only when `SpeechToText.IsSupported`, `SessionLiveQuestionPanel.razor:17`), and the question cards live in `SessionLiveQuestionPanel.razor`.

### PresenterView
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/PresenterView.razor.cs:21` · Level 8 · class

- **What it is**: the chrome-less, large-type projector page for a session's live layer: the session title, the open polls as big result bars, and the top approved questions by upvotes. It takes no input; it is meant to be thrown on the room screen and left to refresh itself from the live channel.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) and [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (the data loads), [ISessionLookupService](group-22-engagement-module.md#isessionlookupservice) plus [SessionInfo](group-22-engagement-module.md#sessioninfo) (the single-session label), [SessionStatuses](group-17-conference-domain.md#sessionstatuses) (the live-layer eligibility check), [NotificationHubService](group-15-common-ui-framework.md#notificationhubservice) (the SignalR channel subscription), the channel key and event constants [LivePollChannel](#livepollchannel) and [SessionQuestionChannel](#sessionquestionchannel), the patch helper [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch), the join-once handle [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription), the supersede guard [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard), the models [LivePollResultsDTO](#livepollresultsdto) and [SessionQuestionDTO](#sessionquestiondto), [QuestionStatus](#questionstatus), [IToastService](group-15-common-ui-framework.md#itoastservice), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `IsNotFound`.
- **Concept introduced**: **patch-on-broadcast versus reload-on-broadcast for a hot channel.** The projector is typically the most-connected client during a live poll, so reloading on every broadcast multiplies backend reads at exactly the wrong moment. `HandleChannelEventAsync` (`PresenterView.razor.cs:173`) therefore patches the two high-frequency tally events in place from the broadcast payload, which already carries the fresh counts (BR-229/BR-238), and only falls back to a full reload for structural events. The patch runs inside `InvokeAsync` (`:185-194`) because the SignalR callback arrives off the renderer's dispatcher, where the render tree enumerates the same lists (L215). `[Rubric §12, Performance & Scalability]` assesses how a design behaves under load: the patch path is a deliberate fan-out mitigation. `[Rubric §23, Front-End Performance]` covers client render and network cost: replacing one list element and calling `StateHasChanged` is far cheaper than a full refetch and rebind. `[Rubric §13, Observability & Operability]` is under-used here: a patch that cannot be applied degrades silently into a reload with no counter or log.
- **Walkthrough**: `TopQuestionCount = 5` (`PresenterView.razor.cs:23`); five injected services (`:25-29`); the `Id` route parameter (`:33`). State is `_loadedId` (`:38`, the route id last loaded), the `LatestLoadGuard` `_load` (`:44`) with its `_sessionToken` (`:45`), `IsLoading` (`:47`), `_loadError` and `_session` (`:49-50`), the `_isLiveUnavailable` flag (`:55`, its BR-49 rationale at `:52-54`), `_polls` and `_questions` (`:56-57`), and the join-once `LiveChannelSubscription` `_channel` (`:59`). `GetTopQuestions()` (`:62`), a method the markup calls for its empty check and its loop (`PresenterView.razor:70`, `:77`), projects the approved questions by upvotes, then age, capped at `TopQuestionCount`. Blazor reuses a routed instance when only the `Id` changes (a presenter deep link to another session), so the load is per route id: `OnParametersSetAsync` (`:70`) short-circuits during the SSR prerender pass via `RendererInfo.IsInteractive` (`:74`) so the loads do not run twice per visit, skips when `Id == _loadedId` (`:80`), and otherwise records the id and calls `LoadSessionAsync` (`:86`). That method begins the guard (`:92`), which supersedes and cancels the previous session's work, clears the session, error, live-unavailable flag, lists and loading flag so a navigation never shows the previous session (`:96-101`), and leaves the previous channel (`:107`). It then point-reads the session with `SessionLookup.GetByIdAsync` under the new token (`:111`), treating a not-found result as the view's own "not found" alert and anything else as a load failure (`:117`). A session that [SessionStatuses](group-17-conference-domain.md#sessionstatuses)`.IsEligible` rejects (declined, cancelled or otherwise ineligible, BR-49) has no live layer: the server refuses every poll and question read for it with `Session.StatusIneligible`, so the view sets `_isLiveUnavailable` and returns before making any of those calls (`:127-131`), the same rule [SessionLive](#sessionlive) applies. Otherwise it calls `LoadAsync` (`:133`). Its `finally` clears `IsLoading` only when `_load.IsCurrent(generation)` (`:145`), leaving the flag to the load that replaced a superseded one. `OnAfterRenderAsync` (`:152`) is deliberately not `firstRender`-gated: the first render fires at the first `await` of the session load while `_session` is still null, so a `firstRender`-only join never attached (BR-229/BR-238). Instead `_channel.IsJoined` is the already-joined guard, and an ineligible session is skipped as well, so it never joins its channel (`:159`). The join runs on the first render after the session load completes: `_channel.JoinAsync` on `LivePollChannel.ForSession(Id)` with `HandleChannelEventAsync` as the event callback and `() => InvokeAsync(ReloadAsync)` as the reconnect callback, so a restored hub connection re-reads what was missed while it was down, once per connection (`:166-170`). `HandleChannelEventAsync` (`:173`) matches `LivePollChannel.PollResultsChanged` to `LiveBroadcastPatch.TryApplyPollResults(..., preserveMyVote: false)` (`:188`) and `SessionQuestionChannel.QuestionUpvoteChanged` to `TryApplyUpvoteCount` (`:189`), both on the dispatcher, re-rendering on a successful patch; every other event, and any payload that could not be applied, falls through to `ReloadAsync` (`:202`). `ReloadAsync` (`:210`) is the view's one background reload, shared by a structural event, a patch that could not be applied, and a restored connection: it runs `LoadAsync`, toasts a transient failure rather than crashing the projector (`:218`), re-renders on success (`:222`), and swallows the disposal cancellation. `LoadAsync` (`:230`) refetches the open session polls and the questions under the session token (`:233`, `:240`), checking cancellation after each so a superseded read never assigns, and returning a failed [Result](group-01-result-error-handling.md#result) on either refusal. `FormatSessionTime` (`:252`) renders the start-end range under the current culture. `DisposeAsync` (`:258`) disposes the guard (cancelling in-flight work, `:260`) and the channel handle, which leaves the channel (`:261`).
- **Why it's built this way**: the projector shows no per-user data, so it passes `preserveMyVote: false` and takes the broadcast tally wholesale, unlike the attendee page, which must carry its own vote marker across the patch ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) is the transport this rests on). The SSR-prerender skip and the point read (rather than fetching the whole session catalog to label one row) are the same load-shedding instincts applied to first paint.
- **Where it's used**: a routed page at `/conference/sessions/{Id:int}/present` under `PresenterLayout` and `[Authorize]` (`PresenterView.razor:1-3`), reached from the Present button that [SessionLive](#sessionlive) renders for moderators.
- **Caveats / not-in-source**: the route template, the layout choice, the live-unavailable alert shown in place of the polls and questions for an ineligible session (`PresenterView.razor:30-34`), and the big result bars (percentages computed inline at `PresenterView.razor:50`) live in `PresenterView.razor`, not in this code-behind.

### SessionLive
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.Loading.cs:8` · Level 8 · class

- **What it is**: the routed session Live page and the container for the whole per-session live experience: the session's open polls with live tallies, the attendee Q&A surface, and a moderation panel rendered for LiveManage capability holders and speaker-claim holders. It owns the lists, the channel subscription, and the shared saving flag, and renders the three sections through presentational child panels. The class is split over three partial files: the main code-behind (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs:30`), the first load of a known session (`SessionLive.Loading.cs:8`), and the reload callbacks (`SessionLive.Reloads.cs:6`).
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice), [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice), [ISessionLookupService](group-22-engagement-module.md#isessionlookupservice) plus [SessionInfo](group-22-engagement-module.md#sessioninfo), [NotificationHubService](group-15-common-ui-framework.md#notificationhubservice), [IToastService](group-15-common-ui-framework.md#itoastservice); the join-once handle [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription), the supersede guard [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard), and the patch helper [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch); the child panels [SessionLivePollPanel](#sessionlivepollpanel), [SessionLiveQuestionPanel](#sessionlivequestionpanel), [SessionLiveModerationPanel](#sessionlivemoderationpanel); the channel constants [LivePollChannel](#livepollchannel) and [SessionQuestionChannel](#sessionquestionchannel); the models [LivePollResultsDTO](#livepollresultsdto), [SessionQuestionDTO](#sessionquestiondto), [LivePollDTO](#livepolldto); [EngagementPermissions](group-22-engagement-module.md#engagementpermissions), [ClaimNames](group-24-identity-module.md#claimnames) and [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths); [SessionStatuses](group-17-conference-domain.md#sessionstatuses) (the live-layer eligibility check); plus `AuthenticationState` and MudBlazor's `BreadcrumbItem`.
- **Concept introduced**: **container-owns-state, panels-own-actions, with post-action reload callbacks.** Each presentational panel performs its own service call and then invokes an `EventCallback`, so the page (the single owner of every list) reloads exactly what the action affected: `ReloadManagePollsAsync` (`SessionLive.Reloads.cs:11`), `ReloadQuestionListsAsync` (`:13`), `ReloadModerationListsAsync` (`:18`), `ReloadPollListsAsync` (`:21`), kept in a partial file of their own. All four are one-liners over the same `RefreshAsync` body, and two of them widen the reload when `_canModerate` is set. `[Rubric §19, State Management]` is embodied cleanly: one source of truth per list, and a narrow patch-or-reload contract between page and panels. A second state-management idea sits beside it: the page is a routed instance that Blazor reuses when only `Id` changes, so it loads per route id and supersedes the previous session's work with a `LatestLoadGuard` (`SessionLive.razor.cs:53`). `[Rubric §11, Security]`: the page computes `_canModerate` from the LiveManage capability claim (`HasPermissionClaim(EngagementPermissions.LiveManage)`) or the presence of a [ClaimNames](group-24-identity-module.md#claimnames)`.SpeakerId` claim (`:134-135`), but the code is explicit that this is a UI affordance only. The server is the authority on per-session rights (BR-236), and a speaker whose claim does not match this session gets a refusal on the moderation-queue read, at which point the page sets `_canModerate = false` and degrades to the attendee view (`:331-337`). Only a `Forbidden` or not-found answer counts as that rights verdict (`:331`); a transient failure (timeout, 5xx, transport) keeps the panel and the Present button, toasts the generic failure, and leaves the next channel event or panel action as the retry (`:339-342`). A third idea is **overlap the reads, apply them in order**: `LoadLiveDataAsync` (`SessionLive.Loading.cs:15`) starts the poll, question and (for a moderator) moderation-queue reads together, then applies the results one at a time under the gates a sequential load would use. `[Rubric §23, Front-End Performance]` assesses how quickly a page becomes useful; here the independent reads overlap instead of queueing, without changing which state the page ends up showing when one of them fails.
- **Walkthrough**: five injected services (`SessionLive.razor.cs:32-36`), the cascading `AuthState` (`:38-39`), and the `Id` route parameter (`:43`). State: `_loadedId` (`:47`, the route id last loaded), the `LatestLoadGuard` `_load` (`:53`) with its `_sessionToken` (`:54`; the guard's token is cancelled by the next route change and by disposal, so a late-resuming load stops through its `OperationCanceledException` path instead of writing the previous session's lists), breadcrumbs (`:56`), `IsLoading`/`IsSaving` (`:58-59`), `_loadError` and `_canModerate` (`:61-62`), the `_isLiveUnavailable` flag (`:67`, its BR-49 rationale at `:64-66`), `_session`, `_polls`, `_questions`, `_moderationQueue`, `_managePolls` (`:68-72`), and the [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription) field (`:74`). `OnInitialized` (`:76`) builds the breadcrumb trail synchronously. `OnParametersSetAsync` (`:84`) returns early during the SSR prerender pass (`:89`), skips when `Id == _loadedId` (`:96`), and otherwise calls `LoadSessionAsync` (`:102`). That method begins the guard (`:108`), resets the session, error, moderation flag, live-unavailable flag and every list so a navigation never shows (or hands the panels) the previous session's title, lists or rights (`:114-122`), leaves the previous channel (`:128`), computes `_canModerate` (`:134-135`), and point-reads the session under the new token (`:140`, with a not-found result rendering the page's own info alert rather than an error, `:146`). A session that [SessionStatuses](group-17-conference-domain.md#sessionstatuses)`.IsEligible` rejects (declined, cancelled or otherwise ineligible, BR-49) has no live layer: the server refuses every poll and question read for it with `Session.StatusIneligible`, so the page sets `_isLiveUnavailable` and returns before any poll, question or moderation read (`:156-160`). Otherwise it awaits `LoadLiveDataAsync` (`:162`), in the partial `SessionLive.Loading.cs`. That method starts the open-poll and question reads, plus the moderation-queue read when `_canModerate` is set (`SessionLive.Loading.cs:24-26`), awaits all of them before applying any (`SessionLive.Loading.cs:29-31`), then applies the polls and, only if those succeeded, the questions (`SessionLive.Loading.cs:33-37`). A failure of either sets `_loadError` and returns (`SessionLive.Loading.cs:39-43`), so the moderation data is settled only once both loaded (`SessionLive.Loading.cs:45-48`). The manage-poll read is deliberately not started early, because the moderation queue's answer decides whether it runs at all (`SessionLive.Loading.cs:22-23`). `ApplyList<T>` (`SessionLive.Loading.cs:61`) is the shared apply step: it throws if the token was cancelled, so a superseded read never writes its list (`SessionLive.Loading.cs:66`), turns a refusal into a failed `Result` (`SessionLive.Loading.cs:67-70`), and otherwise assigns the list (`SessionLive.Loading.cs:72`). Back in `LoadSessionAsync`, `IsLoading` is cleared in the `finally` only when `_load.IsCurrent(generation)` (`SessionLive.razor.cs:171`), so a superseded load leaves the flag to its replacement. `OnAfterRenderAsync` (`:178`) uses the same not-`firstRender`-gated join as the projector view, with `_channel.IsJoined` as the already-joined guard and an ineligible session skipped, so it never joins its channel (`:186`); a route change resets `_session` and leaves the old channel, so the first render after the new session loads joins `LivePollChannel.ForSession(Id)` with `HandleChannelEventAsync` as the event callback and `() => InvokeAsync(ResyncAfterReconnectAsync)` as the reconnect callback (`:193-197`). `HandleChannelEventAsync` (`:200`) tries the tally fast path first (`:207`), then routes structural events: any `poll.` prefix reloads the poll lists (`:212`), `SessionQuestionChannel.QuestionPendingCountChanged` reloads only the moderation queue and only for moderators (`:218-226`), and any `question.` prefix reloads the question lists (`:228`). `TryHandleTallyEventAsync` (`:238`) returns `false` for a non-tally event so the caller continues to the structural routing (`:243`), and `true` once the event was handled. It patches inside `InvokeAsync` on the renderer's dispatcher, since hub callbacks run off it (L215, `:247-256`), passing `preserveMyVote: true` so the attendee's own vote marker survives the patch (`:250`), and when the payload cannot be applied it falls back to the targeted reload of just that list (`:258-261`). The comment at `:202-206` records the concrete reason for the patch path: reload-on-broadcast turned V voters times C viewers into V*C authenticated refetches per hot poll, colliding with the per-user rate limiter under burst voting. `RefreshAsync(params Func<Task<Result>>[])` (`:274`) is the page's one reload: it runs the named loads in order, stops at the first failure with a generic toast (`:282`), re-renders on success, and swallows the disposal cancellation. `LoadListAsync<T>` (`:305`) is the one list load behind those reloads, parameterized by the fetch and the field assignment; it captures the session token (`:309`), calls the fetch with it, and hands the result to the same `ApplyList` the first load uses (`:310`), which is what makes `LoadPollsAsync`, `LoadQuestionsAsync`, and `LoadModerationQueueAsync` one-liners (`:313`, `:316`, `:319`). `LoadModerationDataAsync` (`:327`) takes the already-applied queue result rather than fetching it: it settles the moderator view from that result and then, unless the server refused the rights, loads the manage list (`:345`). `LoadManagePollsAsync` (`:355`) calls the session-scoped `GetSessionManagePollsAsync` (`:358`), which carries the BR-236 rights rather than the LiveManage capability alone, so a speaker moderating their own session gets the real list (every status, each row carrying its concurrency token) with the server doing the filtering; it is best-effort, so a refusal simply yields no rows and never fails a reload chain (`:361-362`). `DisposeAsync` (`:371`) disposes the guard, cancelling the in-flight session load (`:375`), and disposes the channel handle, which leaves the channel (`:377`). The partial `SessionLive.Reloads.cs` holds the four post-action reloads named above and `ResyncAfterReconnectAsync` (`SessionLive.Reloads.cs:31`): SignalR delivers nothing while the hub connection is down, so on reconnect every list the viewer sees is re-read in one `RefreshAsync` chain (polls, manage polls, questions and moderation queue for a moderator; polls and questions otherwise, `:32-34`), which stops at the first failure and reports one toast rather than one per list.
- **Why it's built this way**: the container/presentational split keeps one page from ballooning while preserving a single owner for each list and for the saving flag. The tally patch path is a measured response to a real rate-limit collision, not a premature optimization: the code comments name the failure mode. Overlapping the first reads is safe because none of them reads what another writes, and applying them in a fixed order keeps the outcome the same as a one-after-another load whichever read fails (`SessionLive.Loading.cs:17-23`); `SessionLiveConcurrentLoadTests` pins both halves (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveConcurrentLoadTests.cs:81,109,129`). Pushing the manage-poll read to a session-scoped endpoint removes a client-side session filter and a capability-only refusal that a speaker moderator would otherwise have had to work around. Testing the LiveManage capability rather than the Organizer role name keeps the moderation affordance aligned with what the API's capability check accepts. `[Rubric §18, UI Architecture]`: three panels plus one container is the decomposition; `[Rubric §9, API & Contract Design]` shows up in the read shapes, where each list has its own endpoint scoped to what the caller is allowed to see rather than one over-broad read filtered on the client.
- **Where it's used**: a routed `[Authorize]` page at `/conference/sessions/{Id:int}/live` (`SessionLive.razor:1-2`), reached from the Happening Now surface via [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths); it renders the Present button to [PresenterView](#presenterview) for moderators of an eligible session (`SessionLive.razor:32-39`), shows a live-unavailable alert in place of the panels for an ineligible one (`:42-46`), and otherwise instantiates the three panels at `:50`, `:53`, and `:61`.
- **Caveats / not-in-source**: the route template, breadcrumbs, loading, error and live-unavailable states, and the three panel instantiations with their parameter wiring live in `SessionLive.razor`; the first load of the live lists lives in the partial `SessionLive.Loading.cs`; the reload callbacks and the reconnect resync live in the partial `SessionLive.Reloads.cs`.

### LivePollResultsBuilder
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.Services` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs:14` · Level 9 · class (sealed)

- **What it is**: the shared read-side service that computes poll result tallies: per-option active-vote counts, the total, the caller's own vote when there is a caller, the poll's concurrency token, and a `TalliedAtTicks` monotonic marker. It computes one poll or a whole set with the same code path.
- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (for the read repository), [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) (async materialization without an EF dependency in the Application layer), `TimeProvider` (stamps the tally marker, `:13`), [`LivePoll`](#livepoll) / [`LivePollVote`](#livepollvote), and the result DTOs [`LivePollResultsDTO`](#livepollresultsdto) / [`LivePollOptionResultDTO`](#livepolloptionresultdto).
- **Concept introduced, computing tallies with a grouped SQL COUNT instead of materializing votes.** `[Rubric §12, Performance & Scalability]` assesses whether hot read paths avoid loading whole tables. The comment at `LivePollResultsBuilder.cs:67-68` (the grouped count itself is `:68-73`) states the intent: tallies come from a `GroupBy(new { LivePollId, OptionId }).Select(Count())` that returns one row per (poll, option) rather than one row per vote, on a path that runs on every vote, every results read, and every open-polls listing. Centralizing this in one builder means all three surfaces compute results identically (`:8-11`).
- **Concept introduced, batching a per-item query into a set-wide one.** `[Rubric §12, Performance & Scalability]` again, on round trips rather than row counts. `BuildManyAsync` takes the whole poll set and issues a **fixed** number of queries: one grouped `COUNT` over every poll (`:68-73`) and, only when a caller is present, one read of that caller's votes across the same set (`:82-86`). The doc comment states the bound: a session with a dozen open polls costs at most two round trips rather than two per poll (`:34-39`). Single-poll callers are not a separate code path; `BuildAsync` simply wraps its argument in a one-element list and takes `results[0]` (`:30-31`), so there is only one implementation to keep correct.
- **Concept introduced, making the parts add up to the whole.** `[Rubric §9, API & Contract Design]` covers whether a payload is internally consistent. The projection keeps only the options a poll still presents (`.Where(o => !o.IsDeleted)`, `:107`), so votes cast on an option that was later removed are excluded from the breakdown, and `TotalVotes` is summed from that same projected list rather than counted independently (`:124`). A client computing percentages from the parts therefore always reconciles with the total. Both comments say so in place (`:103-105`, `:122-123`).
- **Concept introduced, a monotonic marker so unordered broadcasts can be discarded.** `[Rubric §9, API & Contract Design]` again, on whether a payload lets a consumer reason about ordering. Broadcasts are computed at dispatch and enqueued unordered, so a client can receive an older tally after a newer one. `BuildManyAsync` therefore stamps `timeProvider.GetUtcNow().UtcTicks` as `talliedAtTicks` **before** it reads (`:60-64`, L206), and every assembled [`LivePollResultsDTO`](#livepollresultsdto) carries it as `TalliedAtTicks` (`:130`). Stamping first means a later stamp always describes a read that started later and so saw at least every commit the earlier read saw; a client ignores a tally older than the one it applied. One stamp is shared by the whole poll set of a call.
- **Walkthrough**: a primary constructor takes [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) and a `TimeProvider` (`:13`); the class has three members.
  - `BuildAsync(poll, userId?, cancellationToken)` (`:23-32`): null-checks the poll (`:28`), delegates to `BuildManyAsync([poll], ...)` (`:30`), and returns the single element (`:31`).
  - `BuildManyAsync(polls, userId?, cancellationToken)` (`:45-95`): null-checks (`:50`), returns an empty list for an empty input before touching the database (`:52-55`), takes a no-tracking read repository for [`LivePollVote`](#livepollvote) (`:57`) and the distinct poll ids (`:58`), then stamps `talliedAtTicks` (`:64`). It runs the grouped count over `voteRepo.TableNoTracking` filtered by `pollIds.Contains(v.LivePollId)` (`:68-73`) and folds the rows into a dictionary keyed by the `(LivePollId, OptionId)` tuple (`:75`). The caller's own votes are a **separate** set-wide read issued only when `userId` is non-null: broadcast payloads pass `null` and skip it entirely (BR-229, `:77-92`). Finally it maps every poll through `Assemble` in the order supplied, passing the shared stamp (`:94`).
  - `Assemble(poll, countsByPollOption, myVoteByPoll, talliedAtTicks)` (`:97-132`), a private static: filters to non-deleted options, orders by `Sort`, and projects each into a [`LivePollOptionResultDTO`](#livepolloptionresultdto) whose `VoteCount` comes from the dictionary via `GetValueOrDefault`, so an option with zero votes still appears (`:106-115`). It then assembles the [`LivePollResultsDTO`](#livepollresultsdto) (`:117-131`) with poll id, question, status, the summed `TotalVotes` (`:124`), the options, `MyVoteOptionId` (`:126`, null when no caller or no vote), `RowVersion` (`:129`) and `TalliedAtTicks` (`:130`). The `RowVersion` line is deliberate: the concurrency token travels with the results so a surface fed only by results holds the token it puts in the `If-Match` header of an open or close (`:127-128`).
- **Why it's built this way**: the grouped count keeps the tally cost proportional to option count rather than vote count, and the set-wide shape keeps the round-trip count constant rather than proportional to the number of polls on screen. Skipping the "my vote" read for broadcast payloads (which have no single caller) avoids a pointless query on the fan-out path.
- **Where it's used**: registered as scoped in the module's DI (`DependencyInjection.cs:79`) and injected into [`CastVoteHandler`](#castvotehandler) (`CastVoteHandler.cs:24`, called at `:91`), [`GetPollResultsHandler`](#getpollresultshandler) (`GetPollResultsHandler.cs:27`), and [`GetOpenPollsHandler`](#getopenpollshandler) (`GetOpenPollsHandler.cs:24`, the one caller of `BuildManyAsync` at `:47`), and resolved out of a fresh scope by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) for the results broadcast (`LivePollVoteChangedHandler.cs:55,73`).
- **Caveats / not-in-source**: `Options` must already be loaded on every passed [`LivePoll`](#livepoll) (via an explicit include of `nameof(LivePoll.Options)`, as [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) does at `LivePollVoteChangedHandler.cs:60`). `Assemble` reads `poll.Options` directly and does not load it; the XML docs say so at `:16-17` and `:39`.

### HappeningNow
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.HappeningNow` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.Loading.cs:9` · Level 10 · class (Blazor page)

- **What it is**: the conference-day home page at `/happening-now`. It shows now-and-next sessions, the event's open live polls with live tallies, and (for callers holding the LiveManage capability) a poll-manage tab, and it joins the event's live channel while the event is live so poll events refresh the tallies without polling. The class is split over three partial files: the main code-behind (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor.cs:26`), the first load of a known event (`HappeningNow.Loading.cs:9`), and the post-action reload callbacks (`HappeningNow.Reloads.cs:6`).
- **Depends on**: injected [`ILiveEventUIService`](group-22-engagement-module.md#iliveeventuiservice), [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice), [`INowNextService`](group-22-engagement-module.md#inownextservice), [`NotificationState`](group-15-common-ui-framework.md#notificationstate), [`NotificationHubService`](group-15-common-ui-framework.md#notificationhubservice), [`IToastService`](group-15-common-ui-framework.md#itoastservice), [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice), and the BCL `TimeProvider` (`HappeningNow.razor.cs:28-35`); the DTOs [`LiveEventContext`](group-22-engagement-module.md#liveeventcontext), [`LivePollResultsDTO`](#livepollresultsdto), [`LivePollDTO`](#livepolldto), and [`NowNextSessionInfo`](group-22-engagement-module.md#nownextsessioninfo), plus the [`NowNextSnapshot`](group-22-engagement-module.md#nownextsnapshot) the now-next read returns; the [`LivePollChannel`](#livepollchannel) key and event vocabulary; the UI helpers [`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription), [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer), and [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch); the capability constant [`EngagementPermissions`](group-22-engagement-module.md#engagementpermissions)`.LiveManage`; the [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`; and the child component [`PollManagementPanel`](#pollmanagementpanel). It implements `IAsyncDisposable`.
- **Concept introduced, the live Blazor surface: prerender-safe load, then interactive channel join.** `[Rubric §18, UI Architecture]` (assesses component lifecycle and separation of load from live wiring), `[Rubric §19, State Management]`, and `[Rubric §23, Front-End Performance]`. The page splits its lifecycle in two. `OnInitializedAsync` (`HappeningNow.razor.cs:71-86`) starts the data load by returning `LoadAsync()` (`:85`), the same method the error state's Retry action calls (`HappeningNow.razor:22`): it reads the manage flag from the cascading `AuthenticationState` via `HasPermissionClaim(EngagementPermissions.LiveManage)` (`HappeningNow.razor.cs:104`; the comment at `:102-103` records why it is the capability and not the Organizer role name: a stored grant to another role shows the same management surface the API then accepts), fetches the current [`LiveEventContext`](group-22-engagement-module.md#liveeventcontext) and returns early if there is none, then hands the event to `LoadEventDataAsync` (`:114`), which starts the sessions, open-poll and (only for capability holders) manage-list reads together and applies them in that order (`HappeningNow.Loading.cs:18-53`). The live wiring waits for `OnAfterRenderAsync` (`HappeningNow.razor.cs:129-152`). Note what that method is **not**: it is not `firstRender`-gated, and the comment at `:131-134` explains why. First render fires at the first `await` inside `OnInitializedAsync`, while `_liveEvent` is still null, so a `firstRender`-only join would never attach (BR-229). Instead the join happens on the first render *after* the load, using the subscription's own `IsJoined` as the already-joined guard and `RendererInfo.IsInteractive` to keep the prerender pass and the bUnit suite from dialling the hub. It also refuses to join unless the event is live right now, reading the clock through the injected `TimeProvider` rather than the static system clock (`_liveEvent.IsLiveAt(TimeProvider.GetUtcNow().UtcDateTime)`, `:140`), so a test can pin "now" inside or outside the live window. A page opened before the window does not stay dark: a [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer) armed during the load fires at the window start and re-renders, and that render performs the join (see **Loads and refresh** below). `[Rubric §28, Front-End Testing]`: the shape of this method is driven by what the component test can exercise, and the comment at `:83-84` records the related trade-off, unlike the sibling Live and Presenter pages this page keeps its loads on the prerender pass and accepts the double fetch, because adding the guard needs a hub-service test extension point (deferred).
- **Walkthrough**, in teaching order:
  - **Injected state and fields** (`HappeningNow.razor.cs:28-69`): the eight injected services (the last is `TimeProvider`, `:35`), the cascading `AuthState`, a `CancellationTokenSource _cts` for disposal-safe async plus a `LifetimeToken` property (`:45`, `_cts.LifetimeToken()`) that every load and the vote call read instead of `_cts.Token`, since it returns a cancelled token rather than throwing `ObjectDisposedException` once the page is disposed (the comment at `:42-44`), the breadcrumb list, the `IsLoading`/`IsSaving` flags, `_loadError`, `_canManageLive` (`:53`), the loaded `_liveEvent`, the two poll lists (`_polls` for open polls with tallies, `_managePolls` for every status), the now and next session lists, a [`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription) `_channel` (`:60`) that encapsulates join and leave, and the now-and-next refresh state: a static `NowNextRefreshInterval` of 60 seconds (`:64`), chosen to match the server's 60-second NowNext output cache (the comment at `:62-63`), the `ITimer? _nowNextTimer` (`:65`), a `_disposed` flag (`:66`), and a [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer) `_windowTimer` (`:69`), armed when the page opens before the live window so the refresh and the join start then (the comment at `:68`).
  - **Load** (`HappeningNow.razor.cs:71-127`): `OnInitializedAsync` sets breadcrumbs and subscribes to [`NotificationState`](group-15-common-ui-framework.md#notificationstate)`.OnChange` (`:81`) so the header announcements badge stays in sync with the shared unread count, then hands off to `LoadAsync` (`:92`), which resets `IsLoading` and `_loadError` so it can double as the Retry action (`:94-95`), reads the LiveManage capability, and fetches the current event. `GetCurrentEventAsync` returns the event together with an `eventsFailed` flag (`:107`), so when there is no event the page tells a failed events read (the localized load error) apart from a genuine "no event" (no error, `:110`). For a known event it awaits `LoadEventDataAsync` (`:114`), and any failure that returns becomes a single localized `_loadError` (`:116`). `OperationCanceledException` is swallowed as expected-during-disposal (`:119-122`), and `IsLoading` is always cleared in `finally` (`:123-126`). `LoadEventDataAsync` (`HappeningNow.Loading.cs:18`) **overlaps the reads but applies them in order**: the now-and-next read, the open polls and, for a manager, the manage list all start before the first is awaited (`HappeningNow.Loading.cs:27-29`), which is safe because none reads what another writes. The sessions are applied first (`HappeningNow.Loading.cs:31`), and their success arms the window-start timer (`_windowTimer.ArmUntil(TimeProvider, liveEvent.LiveWindowStartUtc, ...)`, `HappeningNow.Loading.cs:34`) and the now-and-next refresh timer (`HappeningNow.Loading.cs:35`). The two poll reads are then awaited whatever the sessions answered (`HappeningNow.Loading.cs:39-40`), but the polls are applied only once the sessions loaded and the manage list only once the polls did (`HappeningNow.Loading.cs:42-50`), so the first failure in that order is the one returned and the page shows what a one-after-another load would have shown (the comment at `HappeningNow.Loading.cs:20-24`).
  - **Channel join** (`HappeningNow.razor.cs:129-152`): joins [`LivePollChannel.ForEvent`](#livepollchannel) for the loaded event id and registers `HandleChannelEventAsync` as the handler, plus a reconnect callback, `() => InvokeAsync(ReloadPollsAsync)` (`:151`), so a restored hub connection re-reads the polls missed while it was down, once per connection (the comment at `:145-146`). `OnAfterRenderAsync` is a non-`async` method returning `Task` (`HappeningNow.razor.cs:129`): the guard paths return `Task.CompletedTask` (`:137`, `:142`) and the join path returns the `JoinAsync` task directly (`:147-151`).
  - **Channel handling** (`HappeningNow.razor.cs:157-183`): this is the performance heart. For a `LivePollChannel.PollResultsChanged` event (`:164`) it calls [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch)`.TryApplyPollResults(_polls, payloadJson, preserveMyVote: true)` (`:169`) to patch the matching poll's tallies **in place** from the broadcast payload, keeping this circuit's own vote marker. The callback arrives on a SignalR thread, so the patch and the `StateHasChanged` run inside `InvokeAsync` on the renderer's dispatcher (`:167-174`), where the render tree enumerates the same list (L215, the comment at `:162-163`); a `patched` flag set inside it decides whether to return (`:176-179`). Everything else (structural events such as opened and closed) falls through to `ReloadPollsAsync` (`:182`). The comment at `:159-161` records why reload-on-broadcast was abandoned: one hot poll turned V votes times C viewers into V*C authenticated refetches under burst voting. `[Rubric §12, Performance & Scalability]`.
  - **Loads and refresh** (`HappeningNow.razor.cs:185-323`): `LoadSessionsAsync` (`:191`) calls the public now-next endpoint through [`INowNextService`](group-22-engagement-module.md#inownextservice), and the doc comment (`:185-190`) pins the division of labour, the server owns the eligibility filter, the event-local wall clock, and the "next = the batch sharing the earliest future start" rule, so the page only renders what comes back. It shares its apply step, `ApplySessions` (`:197`), with the first load. There a genuine failure returns before the lists are touched, so a failed background read keeps the lists already on screen (`:199-204`); a not-found answer (an unpublished or deleted event) is normalized to success so the page shows an empty state rather than a load failure (`:209-211`). `ArmNowNextRefresh` (`:219-229`) creates, once per page and only while the event is live by the injected `TimeProvider`, a periodic timer through `TimeProvider.CreateTimer` (`:227`) that fires `ReloadSessionsAsync` on the renderer's dispatcher every `NowNextRefreshInterval`, so a session that starts or ends while the page is open moves between the lists without a manual reload; because the timer comes from `TimeProvider`, a test can advance it. `OnLiveWindowOpenedAsync` (`:233-241`) is the window-start timer's callback: if the page is not disposed and the event is live by `TimeProvider`, it arms that refresh, re-reads now-and-next, and calls `StateHasChanged`, and that render is what joins the channel through `OnAfterRenderAsync`; a tick after the window has closed does nothing (the comment at `:231-232`). `ReloadSessionsAsync` (`:247-265`) is silent on failure (the next tick is the retry) and re-renders only on success. The single manual Refresh control (`HappeningNow.razor:135`) is bound to `RefreshAsync` (`HappeningNow.razor.cs:268-272`), which refreshes both sessions and polls. `LoadPollsAsync` (`:274-275`) and `LoadManagePollsAsync` (`:287-288`) each await their service call and pass the result to `ApplyPolls` (`:277-285`) or `ApplyManagePolls` (`:290-298`), the same two apply steps the first load uses: each copies the value into its list only when `result.TryGetValue(out var polls)` succeeds, and returns the original `Result` so the caller can stop on it. `ReloadPollsAsync` (`:300-323`) is the background poll-refresh path, also the reconnect resync: a failure toasts and returns rather than crashing the page, because the manual refresh button and the next channel event are the retry paths (`:311-312`). `[Rubric §29, Resilience]`.
  - **Voting** (`HappeningNow.razor.cs:325-354`): `VoteAsync` fires a haptic click, a no-op off native heads ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html), `:327-328`), casts the vote through [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice), and on success replaces the matching entry in `_polls` with the returned [`LivePollResultsDTO`](#livepollresultsdto) (`:340-344`), so the voter sees their own result immediately without waiting for the broadcast.
  - **Post-action reload callbacks** (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.Reloads.cs:11-32`): `ReloadManagePollsAsync` and `ReloadPollListsAsync` live in a separate partial-class file and are the two handlers bound to [`PollManagementPanel`](#pollmanagementpanel)'s change callbacks (`HappeningNow.razor:163-164`). The comment at `HappeningNow.Reloads.cs:8-10` states the contract: the panel performs its own poll call, then the page (which owns the lists) reloads what the action affected, and reports a failed reload here while still inside the panel's `try` block, so a cancellation during disposal stays expected.
  - **Error surfacing and formatting** (`HappeningNow.razor.cs:356-365`): `ShowActionError` (`:361-362`) hands the failed result and the localized fallback to the shared `ActionErrorMessage` helper, which applies the same split as the panel (a stated refusal shows the server's localized Problem Details, an unexpected fault shows the generic fallback, [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9, per the doc comment at `:356-360`), plus `FormatSessionTime`, which formats the event-local start and end with `CultureInfo.CurrentCulture` (`:364-365`). `[Rubric §27, i18n]`: a displayed time formats with the *current* culture, unlike a channel key, which formats invariant.
  - **Disposal** (`HappeningNow.razor.cs:368-386`): sets `_disposed` first (`:370`) so a pending timer tick or arm call becomes a no-op, unsubscribes from `NotificationState.OnChange` (`:371`), disposes the now-and-next timer if one was armed (`:373-376`) and the window-start timer (`:378`), cancels and disposes the `_cts`, and disposes the channel subscription (which leaves the SignalR group, `:383`).
- **Why it's built this way**: patch-in-place from the self-contained [`LivePollResultsDTO`](#livepollresultsdto) broadcast (rather than a refetch on every event) is what keeps a hot poll from stampeding the API under burst voting, and gating the channel join on `RendererInfo.IsInteractive` plus a live-window check means a prerender pass or an already-ended event never opens a SignalR connection, and overlapping the first reads shortens the wait for the page without changing which failure it reports ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)). Gating the Manage tab on the LiveManage capability rather than the Organizer role keeps the UI affordance aligned with what the poll endpoints actually accept. Announcements are deliberately not duplicated on this page: they live in the shared notification inbox and are reached from the header link with a live unread badge (`HappeningNow.razor.cs:18-25`), so there is one inbox, not two.
- **Where it's used**: routed as the conference-day landing page, `@page "/happening-now"` with `[Authorize]` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor:1-2`). It renders [`PollManagementPanel`](#pollmanagementpanel) in its capability-gated Manage tab (`HappeningNow.razor:155-166`) and links out to the per-session live surface [`SessionLive`](#sessionlive) from every now-and-next row; [`PresenterView`](#presenterview) is the speaker-facing sibling.
- **Caveats / not-in-source**: the `.razor` markup owns the tab layout, the poll cards, the empty and error states, and the localization keys, so the rendered structure is not determinable from `HappeningNow.razor.cs` alone. The class doc (`HappeningNow.razor.cs:18-25`) describes the manage tab as shown to holders of the LiveManage capability (Organizer by default, or a stored grant), which matches the `_canManageLive` gate in code.

### ModerateQuestionHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Moderate` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:23` · Level 10 · class (sealed partial)

- **What it is**: the command handler that applies a moderation transition to a [`SessionQuestion`](#sessionquestion) (BR-234), enforcing the BR-236 rights, then best-effort enqueues the matching live-channel event (BR-238) for the off-request-path drain worker (BR-229, `ModerateQuestionHandler.cs:100-102`).
- **Depends on**: [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) (base), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice) (the Conference gRPC boundary for session info), [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue) (`ModerateQuestionHandler.cs:26`), [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem), [`BestEffort`](group-03-querying-specifications.md#besteffort), [`LivePollAuthorization`](#livepollauthorization), the [`SessionQuestionChannel`](#sessionquestionchannel) event names, [`LivePollChannel`](#livepollchannel) for the channel key, the channel payload records ([`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), [`SessionQuestionDismissedPayload`](#sessionquestiondismissedpayload), [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload)), plus `System.Text.Json` and `ILogger`.
- **Concept reinforced, the load-mutate-save template method** (introduced with [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) in Group 05). `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`. This handler writes **no** `HandleAsync` of its own. It declares `: MutateEntityHandlerBase<ModerateQuestionCommand, SessionQuestion, SessionQuestionIdentifierType>(unitOfWork)` (`:28`) and fills in four hooks. The base owns the shared sequence in `MutateCoreAsync` (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:285`): resolve the repository and load the tracked aggregate, fail `NotFound` when it is gone (`:289`), stamp the caller's token (`:298-300`), run the mutation, `SaveChangesAsync` (`:322`), then `LogMutated` (`:324`) and `OnMutatedAsync` (`:325`). Reading this handler means reading only what is *different* about moderating a question.
- **Concept introduced, the best-effort side channel that can never fail the command (BR-238).** `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §7, Microservices Readiness]`: a downstream service being unreachable must not fail the local write. The broadcast runs from the post-commit `OnMutatedAsync` hook, so the mutation is already durably saved, and the work runs inside [`BestEffort`](group-03-querying-specifications.md#besteffort)`.ExecuteAsync` (`:146`) rather than a hand-rolled `try/catch`. Read the guard precisely: its delegate is now synchronous (`_ => { ...; return Task.CompletedTask; }`, `:146-163`) and does only JSON serialization and `void` `Enqueue` calls, so there is no database read left inside it. The Pending-queue follow-up is a bare signal, not a count (`:150-160`, the comment at `:152-153`): moderators who receive it reload their queue. `[Rubric §13, Observability & Operability]`: using the shared helper means a broadcast that has quietly stopped working increments `besteffort.dispatch.failed` on a meter, tagged with the low-cardinality operation constant `"session-question-moderation-broadcast"` (`:31`), instead of only producing a log line (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:18-23`). The caller's `CancellationToken` is deliberately **not** passed (`:97`, rationale `:108-111`), so the helper's token parameter falls back to its default (`BestEffort.cs:45-49`) and the broadcast outlives an abandoned request instead of turning a saved moderation into a cancelled one.
- **Walkthrough**
  - The primary constructor injects the unit of work, the Conference validation service, the publish queue, and a logger (`:23-27`); `BroadcastOperation` is the metric-tag constant (`:31`).
  - `_wasPending` (`:38`) is the one piece of instance state: a value captured during the mutation and read back in the post-commit hook. The doc comment justifies it (`:33-37`): a command handler is resolved per DI scope and handles exactly one command, so instance state cannot leak between requests.
  - `EntityId` (`:41`) tells the base which aggregate to load: `command.QuestionId`.
  - `RowVersion` (`:48`) returns `command.RowVersion`, which is what turns on the base's concurrency stamping. The comment above it (`:43-45`) states the effect: two moderators racing approve against dismiss surface as **412 Precondition Failed** rather than the second decision silently applying ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  - `MutateAsync` (`:51-86`) is the interesting override, and it is `async` for a reason: for a caller who does **not** hold the LiveManage capability (`!command.CallerCanManageLive`, `:59`) it fetches the session's live info across the Conference boundary through [`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice) (`:58-66`), failing with the upstream errors when the lookup fails (`:62-63`). A capability holder skips the lookup entirely and `sessionInfo` stays `null` (`:58`); the comment tagged L228 states why (`:56-57`): the lookup only decides a speaker's rights, so an organizer can still settle a question on a deleted or ineligible session. It then runs [`LivePollAuthorization.EnsureCanModerateQuestions`](#livepollauthorization) with `command.CallerCanManageLive` (`:68-71`), the question-moderation variant of `EnsureCanManage` (same capability-or-assigned-speaker rule, refused with the question-specific `SessionQuestion.NotAuthorized` code, `LivePollAuthorization.cs:43-53`); the shared rule returns true for a capability holder before it ever looks at the session info (`LivePollAuthorization.cs:60-63`), which is what makes the `null` safe. The aggregate is already loaded and its token already stamped at this point. A rights failure short-circuits before any state change. It then captures `_wasPending` **before** the transition (`:73`) and dispatches the action through a `switch` expression to the domain methods `Approve()` / `Dismiss()` / `MarkAnswered()` (`:75-85`); an unknown action becomes an `Error.Invariant` failure rather than a silent no-op (`:80-84`).
  - `LogMutated` (`:89-90`) emits the source-generated moderation log (declared at `:166-167`), and `OnMutatedAsync` (`:93-97`) forwards the question, the action, and the captured `_wasPending` to the private `EnqueueModeratedAsync`.
  - `EnqueueModeratedAsync` (`:114-164`): resolves the session channel key with `LivePollChannel.ForSession` (`:119`), then builds the `(eventName, payload)` pair per action (`:126-144`). Every arm serializes only the question and session ids; the Approve arm builds `SessionQuestionApprovedPayload(question.Id, question.SessionId)` (`:131`), so no question text rides the channel. This `switch` is built **outside** the best-effort guard on purpose (`:121-125`): its discard arm throws `ArgumentOutOfRangeException` (`:143`) because an unknown action is a programming error that must fault loudly, not a transient publish failure to be swallowed.
  - Inside the guard (`:146-163`) it enqueues the work item (`:148`), and when a *Pending* question left the queue on Approve or Dismiss it enqueues a [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload) built from the session id alone (`:154-159`), so moderators' clients reload the queue ([`SessionLive`](#sessionlive) does exactly that on `QuestionPendingCountChanged`). The delegate then returns `Task.CompletedTask` (`:162`).
- **Why it's built this way**: the base commits before the hook runs, and the swallow-and-count guard wraps the follow-up enqueue, giving the live layer at-most-once broadcast semantics layered over a durably committed write, which is the correct trade for ephemeral UI signals that must never block a moderation. Sending ids and a bare queue signal rather than content or a fresh count keeps the post-commit path free of reads and keeps question text off a channel every session viewer joins. Queueing rather than awaiting the publish also keeps a hung Notification peer off the moderator's request path ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) for the channel transport).
- **Where it's used**: registered for [`ModerateQuestionCommand`](#moderatequestioncommand) and invoked by [`SessionQuestionsController`](#sessionquestionscontroller)'s approve, dismiss, and mark-answered verbs, all three routed through one private `ModerateAsync` (`SessionQuestionsController.cs:147,171,195,222-232`).
- **Caveats / not-in-source**: the `switch` discard arm at `:143` is unreachable in practice, since `MutateAsync` already applied a known action before the post-commit hook runs (the comment at `:124-125` says as much). The source comments now describe the code as it runs: the class doc (`:20-21`) names an id-only event for all three actions plus a bare pending-count signal, the method doc (`:102-104`) says the Pending-queue follow-up reads nothing, so the best-effort guard covers only the enqueues, and the comment at `:121-122` says only ids ride the channel and every page reloads what it may see through its own scoped read.

### GetEventPollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetEventPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsHandler.cs:14` · Level 10 · class

- **What it is**: the read handler backing the organizer Manage tab. It returns every poll of an event
  (Draft, Open, and Closed) with its options, newest first
  (`MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsHandler.cs:14`).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) and
  [LivePollDTOMapper](#livepolldtomapper) (`:14-16`); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetEventPollsQuery, Result<IReadOnlyList<LivePollDTO>>>` (`:16`) over
  [LivePoll](#livepoll) and [LivePollDTO](#livepolldto).
- **Concept**: `[Rubric §6, CQRS & Event-Driven]`: a query handler returns data and never mutates.
  `[Rubric §1, SOLID]`: the DTO projection is delegated to the injected Mapperly mapper rather than
  hand-written inline, so the handler is only about fetching
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Walkthrough**: `HandleAsync` (`:19-21`) resolves the poll repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityQuerier<LivePoll, LivePollIdentifierType>` (`:23`), and calls
  `GetAllAsync([nameof(LivePoll.Options)], where: p => p.EventId == query.EventId, asTracking: false,
  ...)` (`:24-28`), eager-loading the options and reading no-tracking because this is a read path
  (`[Rubric §12, Performance]`). It then orders newest-first and maps in one collection expression:
  `[.. polls.OrderByDescending(p => p.Id).Select(dtoMapper.MapToDTO)]` (`:30`), and wraps the list in
  `Result.Success` (`:32`).
- **Why it's built this way**: `OrderByDescending(p => p.Id)` gives newest-first cheaply on the identity
  key without an extra timestamp column. The doc comment is honest about scale (`:10-13`): there is no
  paging, because the observed conference volume does not need it, a deliberate simplification rather
  than an oversight.
- **Where it's used**: dispatched by the `GET /api/livepolls?eventId=` action, which is gated by
  `[HasPermission(EngagementPermissions.LiveManage)]`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:158-159,165`). Its per-session
  counterpart is [GetSessionManagePollsHandler](#getsessionmanagepollshandler).

### LivePollInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollInvariants.cs:10` · Level 6 · class (static)

- **What it is**: the invariant helper for [`LivePoll`](#livepoll) and [`LivePollOption`](#livepolloption). It re-exports the poll's field-length and option-count constants into the domain and owns the `Result`-returning checks that guard them (BR-220).
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (every check delegates to it), [`LivePollDTO`](#livepolldto) / [`LivePollOptionDTO`](#livepolloptiondto) (where the numbers actually live), [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, the constant declared once on the contract and re-exported into the domain.** `[Rubric §9, API & Contract Design]` and `[Rubric §15, Best Practices & Code Quality]`. The four `public const int` members here are not literals: each is defined as the matching constant on the shared DTO, `QuestionMaxLength = LivePollDTO.QuestionMaxLength` (`LivePollInvariants.cs:13`), `OptionTextMaxLength = LivePollOptionDTO.TextMaxLength` (`:16`), `MinOptions = LivePollDTO.MinOptions` (`:19`), and `MaxOptions = LivePollDTO.MaxOptions` (`:22`). The numbers themselves are 200, 100, 2, and 10, declared on the `Shared` DTOs (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs:16,22,28` and `.../LivePollOptionDTO.cs:14`). That direction matters: `Shared` is the assembly the UI and the API contract both reference, so the organizer's poll-builder form, the validator, and the domain guard cannot disagree about the limit. Because they are `const`, the re-export costs nothing at runtime.
- **Concept reinforced, the shared invariant class** (introduced in [Group 02](group-02-domain-building-blocks.md#commoninvariants)). `[Rubric §4, DDD]`: the guards are owned by the domain, not by a controller filter.
- **Walkthrough**: five static check methods, each a one-expression delegation to [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) with a stable error code, a message, a `source`, and a `target` for tracing.
  - `EnsureEventIdIsValid` (`:24-25`) calls `CommonInvariants.EnsureIdIsNotDefault` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs:64`) with the code `"LivePoll.EventId.Invalid"`.
  - `EnsureQuestionIsValid` (`:27-35`) calls `CommonInvariants.EnsureStringLengthIsWithin` (`CommonInvariants.cs:288`) with the range `1` to `QuestionMaxLength` and the code `"LivePoll.Question.Invalid"`. The message interpolates the constant (`:33`), so it can never disagree with the number it enforces.
  - `EnsureOptionTextIsValid` (`:37-45`) does the same per option against `OptionTextMaxLength`, code `"LivePoll.Option.Invalid"`.
  - `EnsureOptionCountIsValid` (`:47-55`) calls `CommonInvariants.EnsureCountIsWithin` (`CommonInvariants.cs:405`) with `MinOptions` to `MaxOptions`, code `"LivePoll.Options.CountInvalid"`.
  - `EnsureOptionTextsAreUnique` (`:57-64`) calls `CommonInvariants.EnsureValuesAreUnique` (`CommonInvariants.cs:443`) passing `StringComparer.OrdinalIgnoreCase` (`:60`), code `"LivePoll.Options.Duplicate"`, so "Yes" and "yes" cannot both be options on the same poll.
- **Why it's built this way**: pushing the comparison logic down into [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) means this file contains only *policy* (which rule, which limit, which code) and no *mechanism*, which is why every method fits on one expression. Keeping the class separate from the entity also lets EF configuration and validators reference `LivePollInvariants.QuestionMaxLength` without depending on the [`LivePoll`](#livepoll) type itself.
- **Where it's used**: combined through `Result.Combine` inside [`LivePoll.Create`](#livepoll) (`LivePoll.cs:71-75`) and singly inside [`LivePollOption.Create`](#livepolloption) (`LivePollOption.cs:45`).

### LivePollVoteInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollVoteInvariants.cs:9` · Level 6 · class (static)

- **What it is**: the invariant helper for [`LivePollVote`](#livepollvote): three id-presence checks.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants), [`Result`](group-01-result-error-handling.md#result).
- **Concept reinforced, the shared invariant class** (see [`LivePollInvariants`](#livepollinvariants)). `[Rubric §4, DDD]`. This is the compact sibling: a vote has no free-text fields and no counts, so it declares no constants and all three methods just delegate to `CommonInvariants.EnsureIdIsNotDefault` with a vote-specific error code.
- **Walkthrough**: three one-expression static methods returning [`Result`](group-01-result-error-handling.md#result): `EnsurePollIdIsValid` (`LivePollVoteInvariants.cs:11-12`, code `"LivePollVote.PollId.Invalid"`), `EnsureOptionIdIsValid` (`:14-15`, code `"LivePollVote.OptionId.Invalid"`), and `EnsureUserIdIsValid` (`:17-18`, code `"LivePollVote.UserId.Invalid"`). Each rejects a default (zero or empty) identifier and passes `nameof(...)` as the error target.
- **Why it's built this way**: even a trivial guard is expressed as a named invariant so the factory reads as a `Result.Combine` of intent rather than a stack of `if`s, and every id-presence failure produces a consistent, traceable error code.
- **Where it's used**: combined inside [`LivePollVote.Create`](#livepollvote) (`LivePollVote.cs:53-56`); `EnsureOptionIdIsValid` is also called on its own by `ChangeOption` and `Reactivate` (`LivePollVote.cs:80,100`).

### SessionQuestionInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs:10` · Level 6 · class (static)

- **What it is**: the static rule holder for the [`SessionQuestion`](#sessionquestion) aggregate: four
  validation checks its factory runs, plus the two numeric limits the Q&A layer treats as single sources
  of truth (BR-231).
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (the reusable
  lower-layer guard toolbox), [`Result`](group-01-result-error-handling.md#result) /
  [`Error`](group-01-result-error-handling.md#error) from `MMCA.Common.Shared.Abstractions`,
  [`SessionQuestionDTO`](#sessionquestiondto) (for the length constant), and the module identifier
  aliases `SessionIdentifierType` / `EventIdentifierType` / `UserIdentifierType`.
- **Concept reinforced, the invariants class as the aggregate's rule sheet.** The idiom is taught in
  [Group 02](group-02-domain-building-blocks.md#commoninvariants): domain rules live in a dedicated
  static class returning [`Result`](group-01-result-error-handling.md#result), never as ad-hoc `if`
  blocks inside the entity, so the factory reads as a checklist and each rule is independently testable.
  What this class adds is two `public const` limits, and the first of them shows a deliberate
  layering choice. `TextMaxLength` (`SessionQuestionInvariants.cs:13`) does **not** declare the number:
  it reads [`SessionQuestionDTO.TextMaxLength`](#sessionquestiondto)
  (`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs:18`, the literal `500`), because
  Shared is the lowest layer every consumer can reach and the Blazor input caps itself from there
  (`MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveQuestionPanel.razor:9`) without taking a
  reference on Domain. The doc comment at `:12` and the DTO's own comment
  (`SessionQuestionDTO.cs:12-17`) state that contract in both directions.
  `MaxOpenQuestionsPerUserPerSession = 10` (`:22`) is an anti-spam cap on how many Pending-or-Approved
  questions one user may hold per session; its comment (`:15-21`) explains both the motive (an event
  whose moderation default auto-approves would otherwise let one attendee flood the session, and
  dismissed questions deliberately do not count) and how the cap is now enforced: the submit handler
  counts and inserts inside a cross-replica claim on `(session, user)`, so a parallel burst from one
  account is refused outright rather than left for moderation to drain after the fact. `[Rubric §4,
  DDD]` assesses whether business rules are expressed in the domain's own vocabulary rather than
  scattered at the edges; both constants and all four checks live beside the aggregate they guard.
  `[Rubric §15, Best Practices & Code Quality]` assesses single-source-of-truth for repeated values: the literal `500`
  exists in exactly one file, and the cap is a named constant rather than a magic number in a handler.
- **Walkthrough**
  - `TextMaxLength` (`:13`) and `MaxOpenQuestionsPerUserPerSession` (`:22`): the two shared constants,
    consumed by domain, persistence, validation, the submit use case, and the UI alike (see *Where it's
    used*).
  - `EnsureSessionIdIsValid` (`:24`), `EnsureEventIdIsValid` (`:27`), and `EnsureUserIdIsValid`
    (`:30`): all three delegate to
    [`CommonInvariants.EnsureIdIsNotDefault`](group-02-domain-building-blocks.md#commoninvariants),
    failing with a stable code (`SessionQuestion.SessionId.Invalid` /
    `SessionQuestion.EventId.Invalid` / `SessionQuestion.UserId.Invalid`) when the identifier is still
    its type default. The event id is denormalized from the session, and it is validated like the
    other two: a question cannot be created against a default event.
  - `EnsureTextIsValid` (`:33-41`): also a delegation, to
    [`CommonInvariants.EnsureStringLengthIsWithin`](group-02-domain-building-blocks.md#commoninvariants)
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs:288`), passing a minimum
    of `1` and `TextMaxLength` as the maximum (`:36-37`) under the code `SessionQuestion.Text.Invalid`.
    The message is templated from the same constant (`:39`), so tightening the number rewords the error
    automatically. Null and whitespace fail through the shared guard rather than through a local check.
- **Why it's built this way**: stable machine-readable `code`s plus one shared constant mean the API
  layer, the FluentValidation validator, the EF configuration, and the Blazor input all agree on one
  rule without duplicating a literal. Every method takes a `source` argument (callers pass
  `nameof(Create)`), which threads the origin of the failure into the
  [`Error`](group-01-result-error-handling.md#error) for diagnostics.
- **Where it's used**: the four checks are combined inside [`SessionQuestion.Create`](#sessionquestion)
  (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs:99-103`). `TextMaxLength` is reused by
  `SessionQuestionConfiguration` for the column length
  ([group 22](group-22-engagement-module.md#sessionquestionconfiguration),
  `MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/SessionQuestions/SessionQuestionConfiguration.cs:32`)
  and by [`SubmitQuestionCommandValidator`](#submitquestioncommandvalidator)'s `MaximumLength` rule and
  message
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommandValidator.cs:22-23`).
  `MaxOpenQuestionsPerUserPerSession` is enforced by [`SubmitQuestionHandler`](#submitquestionhandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:171,128`),
  not by the entity: the cap is a cross-row rule that needs a query, so it cannot live in a factory that
  only sees one instance.

### SessionQuestionUpvoteInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvoteInvariants.cs:9` · Level 6 · class (static)

- **What it is**: the sibling invariants class for [`SessionQuestionUpvote`](#sessionquestionupvote):
  the two identifier checks its factory needs.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants),
  [`Result`](group-01-result-error-handling.md#result), and the `SessionQuestionIdentifierType` /
  `UserIdentifierType` aliases.
- **Concept reinforced**: nothing new. This is the compact twin of
  [`SessionQuestionInvariants`](#sessionquestioninvariants), with no length constant because an upvote
  has no free-text field, only two foreign keys. `[Rubric §1, SOLID]` assesses whether a unit has one
  reason to change: even a two-line rule set gets its own type, so the aggregate factory stays a flat
  `Result.Combine` of named intents.
- **Walkthrough**
  - `EnsureQuestionIdIsValid` (`:11-12`): `EnsureIdIsNotDefault` on the upvoted question, code
    `SessionQuestionUpvote.QuestionId.Invalid`.
  - `EnsureUserIdIsValid` (`:14-15`): the same guard on the upvoting user, code
    `SessionQuestionUpvote.UserId.Invalid`.
- **Why it's built this way**: see [`SessionQuestionInvariants`](#sessionquestioninvariants); one guard
  unit per aggregate keeps each factory readable and each rule unit-testable in isolation.
- **Where it's used**: combined by [`SessionQuestionUpvote.Create`](#sessionquestionupvote)
  (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvote.cs:47-49`).

### LivePollVote
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollVote.cs:19` · Level 7 · class (sealed aggregate root)

- **What it is**: the aggregate root for one user's vote on a live poll. Deliberately a **separate** aggregate from [`LivePoll`](#livepoll), not a child of it.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) (base), [`LivePollVoteChanged`](#livepollvotechanged), [`LivePollVoteInvariants`](#livepollvoteinvariants), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, splitting a high-frequency child into its own aggregate for write scalability.** `[Rubric §12, Performance & Scalability]` (which assesses contention and change-tracker load) and `[Rubric §4, DDD]` (aggregate boundaries chosen for consistency, not convenience). The doc comment states the reasoning explicitly (`LivePollVote.cs:9-17`): votes are high-frequency attendee writes, so folding them into the [`LivePoll`](#livepoll) aggregate would bloat the change tracker and make every vote contend on the poll row. Instead each vote is its own root, and "one active vote per (poll, user)" is enforced by a **filtered unique index** at the database (BR-225), not by loading sibling votes into memory. `[Rubric §8, Data Architecture]`: the reactivation-over-reinsert pattern below is what keeps that filtered index from tripping over soft-deleted duplicates ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) for the soft-delete model).
- **Walkthrough**
  - Marked `[IdValueGenerated]` (`:18`), so the database assigns the identity; the factory sets `Id = default` and lets SQL Server fill it in.
  - Three FK properties with private setters: `LivePollId` (`:22`), `OptionId` (`:25`), `UserId` (`:28`), plus the EF parameterless constructor (`:31`) and a private field constructor (`:33-38`).
  - `Create(livePollId, optionId, userId)` (`:48`): combines the three [`LivePollVoteInvariants`](#livepollvoteinvariants) id checks (`:53-56`), constructs the vote with `Id = default` (`:60-63`), and raises [`LivePollVoteChanged`](#livepollvotechanged) with `DomainEntityState.Added` (`:67`). The comment immediately above that line (`:65-66`) is the source of the zero-id contract described at [`LivePollVoteChanged`](#livepollvotechanged).
  - `ChangeOption(optionId)` (`:78`): the re-vote path while a poll is open (BR-225). It validates the new option (`:80`), reassigns `OptionId` (`:84`), and raises the event with `DomainEntityState.Updated` (`:86`). Note there is no lifecycle guard here: whether the poll is still open is checked by [`LivePoll.CanAcceptVote`](#livepoll) before this is called.
  - `Reactivate(optionId)` (`:98`): the BR-135 pattern. It validates the option (`:100`), calls the base `Undelete()` (`:104`), and only on success reassigns the option and raises `Added` (`:106-110`), so a user who un-votes and then re-votes reuses the same soft-deleted row instead of inserting a new one that would collide with the filtered unique index.
  - `Delete()` (`:120`): overrides the base soft-delete, calls `base.Delete()` first (`:122`), and raises [`LivePollVoteChanged`](#livepollvotechanged) with `DomainEntityState.Deleted` only when that succeeded (`:124-125`). The row stays; `IsDeleted` flips.
- **Why it's built this way**: separating the write-hot vote from the read-hot poll is the central scalability decision of the poll subsystem. Combined with the filtered unique index and reactivation, a poll can absorb a burst of conference-day votes without serializing them on one row.
- **Where it's used**: created, re-pointed, and reactivated by [`CastVoteHandler`](#castvotehandler) (`CastVoteHandler.cs:110,116,120`); tallied on the read side by [`LivePollResultsBuilder`](#livepollresultsbuilder) through a grouped `COUNT`.

### SessionQuestion
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs:20` · Level 7 · class (sealed aggregate root)

- **What it is**: the aggregate root for an attendee-submitted, moderated session question in the
  conference-day live layer. It carries the text, a moderation status, an answered flag, and a snapshot
  of the event's live-window end so upvote timing can be checked without a cross-service call.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (identity, soft-delete, audit fields, `RowVersion`, the domain-event list),
  [`SessionQuestionInvariants`](#sessionquestioninvariants), [`QuestionStatus`](#questionstatus),
  [`SessionQuestionChanged`](#sessionquestionchanged),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), and
  [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error).
  Externals: the BCL `DateTime` only (the caller supplies `nowUtc` from an injected `TimeProvider`).
- **Concept introduced, the snapshotted cross-service fact.** `[Rubric §7, Microservices Readiness]`
  assesses whether a boundary avoids chatty synchronous dependence on a peer. Engagement and Conference
  are separate services with separate databases
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), so the event's
  live-window end is fetched once from Conference at submission time and stored on the row as
  `LiveWindowEndUtc` (`:47-52`); every later upvote-timing decision is then a local field read instead of
  a gRPC round trip (BR-237, the same trick [`LivePoll`](#livepoll) plays at `Open`). That covers the
  live-window half of an upvote check only: the published-scope half (L105) still asks Conference,
  through the Engagement live-scope gate, which memoizes the answer per scope (class comment `:14-16`,
  property comment `:50`). The class also
  shows the **single-event-plus-state** convention (BR-60): instead of `QuestionApproved` /
  `QuestionDismissed` / `QuestionDeleted` event types, one
  [`SessionQuestionChanged`](#sessionquestionchanged) carries a
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) discriminator (`:16-17`).
  `[Rubric §4, DDD]` assesses invariant enforcement and explicit transitions inside the model: every
  mutator here is a guarded method returning [`Result`](group-01-result-error-handling.md#result), and
  an illegal transition fails rather than throws. `[Rubric §6, CQRS and Event-Driven]` applies because
  each state change announces itself as a domain event for downstream handlers.
- **Walkthrough**
  - `ErasedText` (`:27`): the public `"[deleted]"` placeholder written over `Text` when the asking
    account is erased. It is non-empty and well under the length cap, so an erased row still satisfies
    the BR-231 invariant and the required, length-capped column (doc comment, `:22-26`).
  - Properties (`:30-58`), all with `private set` (except the computed `IsTextErased`) so state changes
    only through the methods below:
    `SessionId` (`:30`), `EventId` (`:33`, denormalized from the session at submission), `UserId`
    (`:36`, never copied onto a DTO because questions display anonymously, BR-238), `Text` (`:39`),
    `Status` (`:42`), `IsAnswered` (`:45`), and `LiveWindowEndUtc` (`:52`). `IsTextErased` (`:58`) is a
    computed flag, an ordinal comparison of `Text` against `ErasedText`, that lets a redelivered
    erasure recognise there is nothing left to write.
  - Constructors (`:61-77`): a private parameterless one for EF materialization that initializes `Text`
    to empty (`:61`), and a private all-args one the factory uses (`:63-77`).
  - `Create` (`:91-97`): combines the four [`SessionQuestionInvariants`](#sessionquestioninvariants)
    checks (`:99-103`), so every id, the denormalized `eventId` included, must be provided (doc comment
    `:82`). It then separately rejects any `initialStatus` other than `Pending` or `Approved`
    with code `SessionQuestion.InvalidInitialStatus` (`:107-114`), because a question must start at the
    event's moderation default (BR-233). It constructs with `Id = default` (`:116-119`; the
    [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute) at `:19`
    marks the key database-generated) and raises
    [`SessionQuestionChanged`](#sessionquestionchanged) with `Added` (`:124-125`). The comment at
    `:121-123` is the load-bearing detail: the id is still `0` at this point, so the event carries the
    session and the asker **by value** and consumers correlate on those rather than reading a row back
    by an id that does not exist yet. Every raise in this class passes the same five values
    (state, `Id`, `SessionId`, `UserId`, `Status`).
  - `Approve` (`:136`) and `Dismiss` (`:160`): the moderation transitions (BR-234). Each rejects the
    no-op case (approving an already-approved question at `:138-145`, dismissing an already-dismissed one
    at `:162-169`) with an `Error.Invariant` coded `SessionQuestion.InvalidTransition`, sets `Status`,
    and raises `Updated`. Note there is no one-way door: a dismissed question can be approved again.
  - `MarkAnswered` (`:183`): valid only while `Approved` (code `SessionQuestion.NotApproved`, `:185-192`)
    and only once (code `SessionQuestion.AlreadyAnswered`, `:194-201`); sets `IsAnswered` (`:203`) and
    raises `Updated` (`:205`).
  - `CanAcceptUpvote` (`:216`): the guard the upvote use case calls before writing. It fails when the
    question is not `Approved` (`:218-225`) or when `nowUtc >= LiveWindowEndUtc`
    (`SessionQuestion.OutsideLiveWindow`, `:227-234`), enforcing the live window purely from the
    snapshot, with no call into Conference.
  - `Delete` (`:244`): overrides the base soft-delete and, on success, raises
    [`SessionQuestionChanged`](#sessionquestionchanged) with `Deleted` (`:248-249`).
  - `EraseText` (`:264`): irreversibly overwrites `Text` with `ErasedText` because the asking account was
    erased (GDPR right-to-be-forgotten; PRIVACY.md section 11). It is deliberately separate from `Delete`:
    hiding a question and erasing the text it carried are two different promises, and only the second is
    irreversible. The row survives (anonymize-in-place, ADR-005). It raises no domain event and is
    idempotent, since a redelivered erasure rewrites the same placeholder (doc comment, `:254-263`).
- **Why it's built this way**: snapshotting the window end rather than calling Conference per upvote
  trades a small staleness window for removing a synchronous peer dependency from the conference-day hot
  path ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) for the
  database-per-service split,
  [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) for the gRPC boundary this
  avoids). The single-event-plus-state shape (BR-60) keeps the event catalog small and lets one handler
  branch on [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate).
- **Where it's used**: created by [`SubmitQuestionHandler`](#submitquestionhandler), transitioned by
  [`ModerateQuestionHandler`](#moderatequestionhandler), read by
  [`GetSessionQuestionsHandler`](#getsessionquestionshandler) /
  [`GetModerationQueueHandler`](#getmoderationqueuehandler) and projected by
  [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder); re-read for the fresh count by
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler); text-erased by
  [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler); mapped to SQL Server by
  `SessionQuestionConfiguration`
  ([group 22](group-22-engagement-module.md#sessionquestionconfiguration)).

### SessionQuestionUpvote
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvote.cs:19` · Level 7 · class (sealed aggregate root)

- **What it is**: a standalone aggregate root recording one user's upvote on one
  [`SessionQuestion`](#sessionquestion). Deliberately not modeled as a child of the question.
- **Depends on**:
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype),
  [`SessionQuestionUpvoteInvariants`](#sessionquestionupvoteinvariants),
  [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate),
  [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), and
  [`Result`](group-01-result-error-handling.md#result).
- **Concept reinforced, splitting a high-frequency satellite into its own aggregate.** The same decision
  [`LivePollVote`](#livepollvote) makes, stated again in the class comment (`:9-17`): upvotes are
  frequent attendee writes, and pulling every upvote into the question aggregate would bloat the change
  tracker and make each upvote contend on the question row, so an upvote is its own root with no
  navigation back. `[Rubric §4, DDD]` assesses aggregate boundaries chosen for consistency needs rather
  than convenience. `[Rubric §8, Data Architecture]` assesses where uniqueness and concurrency are
  enforced: "one active upvote per (question, user)" (BR-235) is a **filtered unique index** over
  non-deleted rows in `SessionQuestionUpvoteConfiguration`
  ([group 22](group-22-engagement-module.md#sessionquestionupvoteconfiguration)), not an in-memory
  sibling scan, and toggling an upvote off then on is soft-delete followed by `Reactivate` so those rows
  never accumulate duplicates (the BR-135 reactivation pattern).
- **Walkthrough**
  - Properties (`:22`, `:25`): `SessionQuestionId` and `UserId`, both `private set` scalar foreign keys,
    with no navigation to the question, which is what keeps the two aggregates independent.
  - Constructors (`:28`, `:30-34`): private parameterless for EF, private two-arg for the factory.
  - `Create` (`:43-45`): combines the two
    [`SessionQuestionUpvoteInvariants`](#sessionquestionupvoteinvariants) checks (`:47-49`), constructs
    with `Id = default` (`:53-56`), and raises
    [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged) with `Added` (`:60`). As on the
    question, the comment at `:58-59` records that the id is still `0`, so consumers correlate on the
    question and the voter, never on the upvote's own id.
  - `Reactivate` (`:71`): calls the inherited `Undelete()` (`:73`) and, on success, raises `Added` again
    (`:75-76`), so a re-upvote looks exactly like a fresh upvote to every downstream consumer, including
    the broadcast handler.
  - `Delete` (`:86`): overrides the base soft-delete (an un-upvote) and raises `Deleted` (`:90-91`).
- **Why it's built this way**: separating the upvote root and driving on/off through soft-delete plus
  reactivation is what lets the filtered unique index be a durable one-active-per-user guarantee while
  keeping the write traffic off the question row.
- **Where it's used**: written by [`ToggleUpvoteHandler`](#toggleupvotehandler); counted with a grouped
  SQL `COUNT` by [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder) and with a plain `COUNT` by
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler).

### LivePoll
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:17` · Level 8 · class (sealed aggregate root)

- **What it is**: the aggregate root for a live poll: a question with 2 to 10 authored options and a strict `Draft -> Open -> Closed` lifecycle, scoped either to a whole event or to a single session.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype), [`LivePollOption`](#livepolloption) (its child), [`LivePollInvariants`](#livepollinvariants), [`LivePollStatus`](#livepollstatus), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), the `[Navigation]` marker ([`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute)), [`Result`](group-01-result-error-handling.md#result) and [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, a lifecycle state machine with a snapshotted cross-service fact.** `[Rubric §4, DDD]` (a root that guards its own transitions) and `[Rubric §7, Microservices Readiness]` (avoiding a synchronous cross-service call on the hot vote path). The lifecycle is enforced as explicit guarded transitions, and `Open` snapshots the event's live-window end onto the poll (`LiveWindowEndUtc`, `LivePoll.cs:31-36`) so the live-window half of every later vote check is a local field read (BR-223/BR-224, doc comment `:8-15`). The published-scope half (L105) still asks Conference, through the Engagement live-scope gate, which memoizes the answer per scope for a short window (`:12-13`, and the property comment at `:33-34`). The lifecycle raises **no** domain event: the open and close broadcasts are enqueued by their handlers rather than announced by the aggregate (`:14`). `[Rubric §8, Data Architecture]`: the child options are held in an encapsulated `List<T>` exposed only as a read-only view.
- **Walkthrough**
  - `[IdValueGenerated]` (`:16`); the properties `EventId` (`:20`), `SessionId?` (`:23`, null means event-wide, BR-230), `Question` (`:26`), `Status` (`:29`), and `LiveWindowEndUtc?` (`:36`) all have private setters. Options live in a private `List<LivePollOption> _options` (`:38`) exposed as `[Navigation(IsCollection = true)] IReadOnlyCollection<LivePollOption> Options => _options.AsReadOnly()` (`:41-42`). There is no setter hook for the collection: it is loaded by EF Core includes of `nameof(LivePoll.Options)` (for example `GetEventPollsHandler.cs:25`, `CastVoteHandler.cs:145`), with field access pinned at `LivePollConfiguration.cs:49-50`.
  - `Create(eventId, sessionId, question, optionTexts)` (`:63`): null-checks the texts (`:69`), combines four [`LivePollInvariants`](#livepollinvariants) checks, event id, question, option count, and option uniqueness (`:71-75`), constructs the poll with `Id = default` and `Status = Draft` (private constructor at `:47-53`, object initializer at `:79-82`), then builds each [`LivePollOption`](#livepolloption) in display order using the loop index as `Sort`, unwrapping each result with `TryGetValue(out var option)` and short-circuiting on the first option failure (`:84-91`), and returns the poll (`:93`) without raising any event. Per-option **text** validation is not in the combined list: it happens inside [`LivePollOption.Create`](#livepolloption).
  - `Open(nowUtc, liveWindowStartUtc, liveWindowEndUtc)` (`:104`): rejects any non-`Draft` poll with `"LivePoll.InvalidTransition"` (`:106-113`) and any attempt outside the live window with `"LivePoll.OutsideLiveWindow"` (`:115-122`; note the end bound is exclusive, `nowUtc >= liveWindowEndUtc` fails), then flips `Status` to `Open` and snapshots `LiveWindowEndUtc` (`:124-125`).
  - `Close()` (`:134`): `Open` only, and no reopen path exists (`:136-143`); flips to `Closed` (`:145`).
  - `CanAcceptVote(nowUtc, optionId)` (`:158`): the guard the vote handler calls. It requires `Open` status (`:160-167`), requires `nowUtc` to be strictly before a snapshotted window end that is actually set (`:169-176`), and requires the option to exist, be non-deleted, and belong to this poll (`_options.Exists(...)`, `:178-185`). Each failure returns its own [`Error`](group-01-result-error-handling.md#error) code. This runs entirely against in-memory state, with no cross-service call.
  - `Delete()` (`:195`): refuses to delete an `Open` poll (BR-228, `"LivePoll.DeleteWhileOpen"`, `:197-204`), then cascade soft-deletes through the base helper and returns that result directly, `Result.Combine(DeleteChildren<LivePollOption, LivePollOptionIdentifierType>(_options), base.Delete())` (`:208-210`). The comment above it explains the ordering: children first, root last, so `Result.Combine` aggregates every child failure with the root's own and a failing option cannot leave a half-applied delete behind (`:206-207`). `DeleteChildren` is the shared base method at `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs:274`.
- **Why it's built this way**: snapshotting the live-window end at `Open` trades a small amount of staleness for removing the live-window half of a synchronous Conference call from every single vote ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) describes the gRPC boundary this sidesteps), and the explicit transition guards make an invalid lifecycle move impossible regardless of which handler calls in. Refusing to delete an open poll rather than silently closing it means a delete can never end a running vote behind the audience's back.
- **Where it's used**: created, opened, closed, and deleted by [`CreateLivePollHandler`](#createlivepollhandler), [`OpenLivePollHandler`](#openlivepollhandler), and [`CloseLivePollHandler`](#closelivepollhandler) behind [`LivePollsController`](#livepollscontroller); its options loaded by EF Core includes of `nameof(LivePoll.Options)` in the read and vote handlers (for example `GetEventPollsHandler.cs:25`); tallied by [`LivePollResultsBuilder`](#livepollresultsbuilder).

### LivePollOption
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollOption.cs:13` · Level 8 · class (sealed child entity)

- **What it is**: a single answer option belonging to a [`LivePoll`](#livepoll): display text plus a sort order, authored with the poll and immutable afterwards.
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) (note: a plain auditable **child**, not an aggregate root), [`LivePollInvariants`](#livepollinvariants), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), the `[Navigation]` marker ([`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute)), [`Result`](group-01-result-error-handling.md#result).
- **Concept reinforced, the child entity inside an aggregate boundary.** `[Rubric §4, DDD]`. Unlike [`LivePollVote`](#livepollvote), an option is a genuine child of the poll: it derives from [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype), so it has **no** domain-event list of its own, and it is only ever created and soft-deleted through its parent [`LivePoll`](#livepoll), whose own transitions are what the live layer reacts to; that is the practical meaning of "inside the boundary".
- **Walkthrough**: `[IdValueGenerated]` (`:12`); `Text` (`:16`) and `Sort` (`:19`) have private setters. The back-reference `[Navigation] public LivePoll? LivePoll { get; private set; }` (`:22-23`) is **not** publicly settable and the class has no explicit writer for it at all: only EF Core populates it when it materializes the relationship. The FK `LivePollId` (`:26`) is get-only and is written by EF Core. The EF parameterless constructor seeds `Text` to `string.Empty` to satisfy nullability (`:29`), and a private field constructor takes the two real values (`:31-35`). The only factory, `Create(text, sort)` (`:43`), validates through [`LivePollInvariants.EnsureOptionTextIsValid`](#livepollinvariants) (`:45`) and constructs the option with `Id = default` (`:49-52`). There is no mutation method for `Text` or `Sort`: immutability is enforced by omission, and the doc comment says to re-author the Draft poll instead (`:8-10`).
- **Why it's built this way**: modeling the option as an immutable child keeps the poll's consistency boundary simple. Tally math only ever gains new options through re-authoring, so an existing option's meaning can never change under a live vote count. Leaving the back-reference with a private setter and no write method means nothing outside EF Core can re-parent an option.
- **Where it's used**: built inside [`LivePoll.Create`](#livepoll) (`LivePoll.cs:86`) and cascade-deleted by [`LivePoll.Delete`](#livepoll) (`LivePoll.cs:209`); loaded as a collection by EF Core includes of `nameof(LivePoll.Options)` (for example `GetEventPollsHandler.cs:25`), with its `LivePollId` relationship configured from the child side (`LivePollOptionConfiguration.cs:23`); read by [`LivePollResultsBuilder`](#livepollresultsbuilder) to label and order each tally.

### SessionQuestionUpvoteChangedHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.DomainEventHandlers` · `MMCA.ADC.Engagement.Application/SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs:39` · Level 8 · class (sealed)

- **What it is**: the domain-event handler that broadcasts a question's fresh upvote count whenever an
  upvote is cast or withdrawn (the `question.upvote-changed` channel event, BR-238).
- **Depends on**:
  [`IDomainEventHandler<in TDomainEvent>`](group-04-events-outbox.md#idomaineventhandlerin-tdomainevent)
  (implemented for [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged)),
  [`BestEffort`](group-03-querying-specifications.md#besteffort) (the framework's swallow-and-count
  helper), [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue) and
  [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (resolved per event from a fresh scope),
  [`SessionQuestion`](#sessionquestion) / [`SessionQuestionUpvote`](#sessionquestionupvote),
  [`LivePollChannel`](#livepollchannel) and [`SessionQuestionChannel`](#sessionquestionchannel) for the
  channel key and event name, and
  [`SessionQuestionUpvoteChangedPayload`](#sessionquestionupvotechangedpayload). Externals:
  `IServiceScopeFactory`, `ILogger`, `System.Text.Json`.
- **Concept introduced, moving a broadcast from the command handler onto the domain event.** The class
  comment (`:18-24`) states both defects this fixed, and they are worth internalizing because they
  generalize to any side effect attached to a write. First, the publish used to be awaited inline on the
  request path, so a slow or hung Notification peer added its latency to every single upvote. Second,
  and worse, it ran *before* the command's transaction committed, so a later rollback left clients told
  about an upvote that never persisted. Domain-event dispatch inside a transactional command is deferred
  until after the commit succeeds and dropped on rollback, so relocating the publish here makes it
  post-commit by construction. `[Rubric §29, Resilience and Business Continuity]` assesses whether a
  dependency outage can corrupt or block the primary write; here it can do neither, since the enqueue is
  off the request path and the whole body runs inside
  [`BestEffort.ExecuteAsync`](group-03-querying-specifications.md#besteffort). `[Rubric §6, CQRS and
  Event-Driven]` assesses using domain events as the extension point for downstream reactions.
- **Concept introduced, a swallowed failure that is still *counted*.** `[Rubric §13, Observability and
  Operability]` assesses whether an operator can tell that something stopped working. A hand-rolled
  `catch { log; }` produces a Warning line in a log nobody reads; this handler instead hands its whole
  body to [`BestEffort.ExecuteAsync`](group-03-querying-specifications.md#besteffort)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:45`), which does three things
  a local catch does not. It emits exactly one Warning naming the operation
  (`BestEffort.cs:83-86`), it increments the `besteffort.dispatch.failed` counter on the
  `MMCA.Common.BestEffort` meter tagged by `operation` (`BestEffort.cs:109-117`), so a broadcast path
  that has quietly died shows up on a dashboard, and it rethrows an `OperationCanceledException` caused
  by the caller's own token instead of recording it as a failure (`BestEffort.cs:59-64`), so a host
  shutdown still unwinds promptly. The operation name is a `private const`
  (`SessionQuestionUpvoteChangedHandler.cs:46`, `"session-question-upvote-broadcast"`) precisely because
  it becomes a low-cardinality metric tag. The class comment states this at `:25-30`.
- **Walkthrough**
  - The primary constructor (`:39-43`) takes `IServiceScopeFactory`,
    [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue), a
    `TimeProvider` (stamps the count's monotonic marker, L206), and an
    `ILogger`. The handler is a singleton per the framework convention (`:31-33`), which is exactly why
    it must open its own scope to reach scoped services.
  - `HandleAsync` (`:49`): null-guards the event (`:51`), then **returns** the task produced by
    `BestEffort.ExecuteAsync(BroadcastOperation, logger, ..., cancellationToken)` (`:53`, closing at
    `:94`). Everything below runs inside that lambda, under the `broadcastToken` the helper hands it.
  - Scope (`:55-56`): `scopeFactory.CreateAsyncScope()` and
    [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) resolved from it.
  - Question re-read (`:58-63`): a no-tracking `GetByIdAsync` with `includes: []`. A `null` result means
    the question was removed between the upvote committing and this dispatch, and the handler simply
    returns (`:65-69`): nothing meaningful is left to broadcast.
  - Monotonic marker (`:71-75`): before any count is read, `timeProvider.GetUtcNow().UtcTicks` is
    captured as `talliedAtTicks` (L206). Broadcasts are computed at dispatch and enqueued unordered, so a
    client ignores a count older than the one it applied; stamping first means a later stamp always
    describes a read that saw at least every commit the earlier read saw.
  - Count (`:76-79`): `CountAsync` over [`SessionQuestionUpvote`](#sessionquestionupvote) filtered to
    this question. The count is computed in SQL, and the global soft-delete query filter means withdrawn
    upvotes are excluded automatically rather than by an explicit `IsDeleted` predicate.
  - Payload and enqueue (`:81-93`): serializes a
    [`SessionQuestionUpvoteChangedPayload`](#sessionquestionupvotechangedpayload) of
    `(questionId, sessionId, upvoteCount, talliedAtTicks)` with `JsonSerializerOptions.Web`, then `Enqueue`s a
    [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) addressed
    to `LivePollChannel.ForSession(question.SessionId)` with the event name
    `SessionQuestionChannel.QuestionUpvoteChanged`. The comment at `:81` is the privacy rule: the
    payload carries the count only, never who voted (BR-238). The work item also carries a coalescing
    key, `LiveChannelPublishWorkItem.QuestionUpvoteKey(question.Id)`, and the same `talliedAtTicks`
    marker (`:92-93`): a newer count supersedes this one, so an upvote burst coalesces to one pending
    broadcast per question in the queue, latest by the marker winning (comment `:86-87`).
- **Why it's built this way**: this is the at-most-once ephemeral broadcast layered over a durably
  committed write that
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) prescribes. The queue keeps
  the gRPC publish off the request path, the domain-event timing keeps it post-commit, and
  [`BestEffort`](group-03-querying-specifications.md#besteffort) keeps it best-effort *and* measurable;
  the authoritative upvote count is always re-readable from the API, so a dropped broadcast degrades
  freshness, never correctness.
- **Where it's used**: not called directly. It is discovered by convention-based scanning
  (`ScanModuleApplicationServices<ClassReference>()`,
  `MMCA.ADC.Engagement.Application/DependencyInjection.cs:94`) and invoked by the framework's
  domain-event dispatcher whenever [`ToggleUpvoteHandler`](#toggleupvotehandler) commits a
  [`SessionQuestionUpvote`](#sessionquestionupvote) change, which that handler's comment points at
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs:117-118`).
  The work item it enqueues is drained by the hosted processor behind
  [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue)
  (`MMCA.ADC.Engagement.Application/DependencyInjection.cs:55-56`).

### UserDeletedSessionQuestionsHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.IntegrationEventHandlers` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs:34` · Level 8 · class (public sealed partial)

- **What it is**: the erasure handler for the Q&A half of the live layer. When Identity deletes an account, this erases the text of that user's [`SessionQuestion`](#sessionquestion) rows (user-authored text), soft-deletes the questions that are still active, and soft-deletes their [`SessionQuestionUpvote`](#sessionquestionupvote) rows in the Engagement database (class doc, `UserDeletedSessionQuestionsHandler.cs:10-15`).
- **Depends on**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent) closed over Identity's [`UserDeleted`](group-24-identity-module.md#userdeleted) integration event (`:33`, imported from `MMCA.ADC.Identity.Shared.Users.IntegrationEvents` at `:4`), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (`:46`), [`ErasedUser`](group-22-engagement-module.md#eraseduser) (the erased-account record written by `RecordErasureAsync`, `:96-116`), [`SessionQuestion`](#sessionquestion)'s `EraseText()`, `IsTextErased` and `ErasedText` (`SessionQuestion.cs:260`, `:54`, `:24`) and the two aggregates' `Delete()` overrides ([`SessionQuestion`](#sessionquestion) at `SessionQuestion.cs:240`, [`SessionQuestionUpvote`](#sessionquestionupvote) at `SessionQuestionUpvote.cs:86`). Externals: `IServiceScopeFactory`, `ILogger<T>` and the source-generated `[LoggerMessage]` (`:142-143`, which is why the class is `partial`).
- **Concept, cross-database erasure by event.** `[Rubric §30, Compliance, Privacy & Data Governance]`. Under database-per-service ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) the Identity-side erasure cannot reach rows keyed by the erased user id in the Engagement database, so the deletion arrives as an event and the owning service carries it out (`:11-13`). No free text the attendee wrote survives: the text is overwritten before the soft delete (`:13-15`). The base class opens one DI scope per delivery and lets any exception propagate after one error log line, which is what makes delivery at-least-once and retryable (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:27-33`, `:45-63`). The Engagement host registers a single `UserDeleted` consumer that runs every erasure handler for the type, this one included (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:200-203`, `:224`).
- **Walkthrough**
  - `HandleScopedAsync(integrationEvent, services, cancellationToken)` (`:40-82`) is the override; the base has opened the scope and passes its provider. The body takes the user id (`:45`) and resolves the scoped unit of work (`:46`).
  - Two tracked reads (`asTracking: true`), one per table. The question read (`:48-54`) matches `UserId == userId && (!IsDeleted || Text != SessionQuestion.ErasedText)` and passes `ignoreQueryFilters: true` (`:50-53`): a question already soft-deleted by a moderator or a session deletion still carries text, so it must not be skipped, while a question both deleted and already erased is not matched again. The upvote read (`:56-60`) is unchanged in spirit, `UserId == userId && !IsDeleted` (`:58`), under the normal filter.
  - Questions are processed by `questions.Count(EraseQuestion)` (`:62`). The private static `EraseQuestion` (`:124-140`) calls `EraseText()` when `IsTextErased` is false (`:128-132`), then soft-deletes through `Delete()` only when the row is not already deleted (`:134-137`), and returns true if either write happened. Both changes commit in the caller's single save.
  - Upvotes keep the per-row loop, counting only successful `Delete()` calls (`:64-71`); a failed `Delete()` result is skipped without a log.
  - Erasure record (`:73`, L207): `RecordErasureAsync` (`:96-116`) checks `ExistsAsync` on [`ErasedUser`](group-22-engagement-module.md#eraseduser) by `UserId` with `ignoreQueryFilters: true` (`:103`) and returns false if one exists. Otherwise it calls `ErasedUser.Create(userId, integrationEvent.DeletedOn)` (`:108`), unwraps it with `TryGetValue(out var erasedUser)`, returning false on a failed result (`:109-112`), and adds the unwrapped record (`:114`), returning true. The record lets the Engagement write handlers refuse what the erased account's still-valid access token sends afterwards: a question, vote, upvote, bookmark, badge, check-in, sponsor visit, leaderboard opt-in, points award or ticket link (XML doc, `:85-91`). It is written in the same commit as the question and upvote erasure, and a concurrent duplicate fails the unique index and is retried into the already-recorded state.
  - When both counts are zero and no new record was added (`!recorded`) the method returns without saving (`:75-78`); otherwise one `SaveChangesAsync` covers both tables and the record (`:80`) and `LogErased` records the erased-question and deleted-upvote counts at `Information` (`:81`, `:142-143`).
- **Why it's built this way**: idempotence is a requirement, because at-least-once delivery makes redelivery normal (`:22-26`). The question predicate matches only rows that are still active or still carry their text, so a second delivery finds nothing and writes nothing, and `IsTextErased` guards the overwrite inside the row loop. Exceptions are deliberately not caught (`:24-25`), so a failed erasure propagates and is retried rather than acked away. `[Rubric §29, Resilience & Business Continuity]`. Going through each aggregate's own `Delete()` rather than a bulk update keeps the soft-delete and its domain event ([`SessionQuestionChanged`](#sessionquestionchanged) / [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged) with `Deleted`) on the same path as a user-initiated delete; `EraseText()` is separate because erasing text is irreversible and hiding a row is not.
- **Where it's used**: registered by the Application convention scan (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:94`) and driven by the `UserDeleted` consumer at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:200`. Sibling erasure handler in this group: [`UserDeletedVotesHandler`](#userdeletedvoteshandler); others in the module: [`UserDeletedBadgeHandler`](group-22-engagement-module.md#userdeletedbadgehandler), [`UserDeletedBookmarksHandler`](group-22-engagement-module.md#userdeletedbookmarkshandler), [`UserDeletedPointsHandler`](group-22-engagement-module.md#userdeletedpointshandler). Covered by `UserDeletedSessionQuestionsHandlerTests` ([group 28](group-29-testing-infrastructure.md#per-project-test-rollup), `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.Application.Tests/SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandlerTests.cs`).
- **Caveats / not-in-source**: the question row survives, soft-deleted with its text replaced by `[deleted]`; upvote rows are soft-deleted only. `EraseText()` raises no `SessionQuestionChanged` event, so only the `Delete()` step publishes one. Upvotes other users cast on the erased user's questions are not touched by this handler; they remain attached to a now-deleted question.

### UserDeletedVotesHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.IntegrationEventHandlers` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandler.cs:21` · Level 8 · class (public sealed partial)

- **What it is**: the erasure handler for the poll half of the live layer. When Identity deletes an account, this soft-deletes that user's [`LivePollVote`](#livepollvote) rows in the Engagement database (class doc, `UserDeletedVotesHandler.cs:10-12`).
- **Depends on**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent) closed over [`UserDeleted`](group-24-identity-module.md#userdeleted) (`:24`, imported at `:4`), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (`:33`) and the vote repository it obtains (`:34`), and [`LivePollVote`](#livepollvote)'s `Delete()` override (`LivePollVote.cs:120`). Externals: `IServiceScopeFactory`, `ILogger<T>` and the source-generated `[LoggerMessage]` (`:60-61`).
- **Concept reinforced, cross-database erasure by event** (see [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler)). `[Rubric §30, Compliance, Privacy & Data Governance]`. This is the single-table twin: a vote carries no free text, but it is still keyed by the erased user id in a database the Identity-side erasure cannot reach (`:11-12`).
- **Walkthrough**
  - `HandleScopedAsync` (`:27-58`): takes the user id (`:32`), resolves the unit of work and the `LivePollVote` repository (`:33-34`).
  - One tracked read (`:36-40`) filtered to `vote.UserId == userId && !vote.IsDeleted` (`:38`).
  - The loop (`:43-49`) calls `vote.Delete()` per row and counts only the successes.
  - Zero deletions return without saving (`:51-54`); otherwise one save (`:56`) and an `Information` log of the count (`:57`, `:60-61`).
- **Why it's built this way**: same contract as its sibling: active-rows-only makes redelivery a no-op (`:14-15`), and exceptions propagate so a failed erasure is retried (`:15-16`). `[Rubric §29, Resilience & Business Continuity]`. Soft-deleting through `LivePollVote.Delete()` raises [`LivePollVoteChanged`](#livepollvotechanged) with `Deleted`, the same event an un-vote raises, and leaves the row in place under the filtered unique index described at [`LivePollVote`](#livepollvote).
- **Where it's used**: registered by the Application convention scan (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:94`) and driven by the `UserDeleted` consumer at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:200` (the "poll-vote" erasure handler named at `:194`). Covered by `UserDeletedVotesHandlerTests` ([group 28](group-29-testing-infrastructure.md#per-project-test-rollup), `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.Application.Tests/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandlerTests.cs`).

### SessionQuestionViewBuilder
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.Services` · `MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs:12` · Level 8 · class (sealed)

- **What it is**: the shared read-side service that projects a set of
  [`SessionQuestion`](#sessionquestion) entities into [`SessionQuestionDTO`](#sessionquestiondto) views,
  computing each question's active upvote count and the calling user's own upvote and authorship flags.
- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (for the read
  repository), [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) (async
  materialization of a raw `IQueryable` without an EF dependency in the Application layer),
  [`SessionQuestionUpvote`](#sessionquestionupvote), and
  [`SessionQuestionDTO`](#sessionquestiondto). Externals: LINQ and BCL collections.
- **Concept introduced, computing tallies with a grouped SQL COUNT in a shared builder.**
  `[Rubric §12, Performance and Scalability]` assesses whether hot read paths avoid materializing whole
  tables. The comment at `:36-38` is the record of why this shape exists: counts come from a
  `GroupBy(SessionQuestionId).Select(Count())` that returns **one row per question instead of one row
  per upvote**, so a hot plenum session never re-materializes its entire upvote set per read, and the
  shape mirrors [`LivePollResultsBuilder`](#livepollresultsbuilder) on the poll side.
  `[Rubric §1, SOLID]` applies to the sharing: submit, list, and moderation all need the same
  per-question counts and per-caller flags, so the projection lives in one reusable unit rather than
  being re-derived (and re-optimized) in three handlers.
- **Walkthrough**
  - The primary constructor (`:12`) takes [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork)
    and [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor).
  - `BuildAsync(questions, callerUserId, cancellationToken)` (`:21-24`): null-guards the input (`:26`)
    and short-circuits to an empty list when there is nothing to project (`:28-31`), which keeps the
    empty-session case free of any query.
  - Grouped count (`:33-46`): collects the question ids (`:33`), takes a read repository for
    [`SessionQuestionUpvote`](#sessionquestionupvote) (`:34`), and runs the grouped projection over
    `TableNoTracking` through `queryableExecutor.ToListAsync` (`:39-44`). Soft-deleted (withdrawn)
    upvotes are excluded by the global query filter, so "active" needs no explicit predicate. The result
    folds into a `countsByQuestion` dictionary (`:46`).
  - The caller's own upvotes (`:50-58`): a **separate, narrower** query issued only when `callerUserId`
    is non-null, using `GetProjectedAsync` to fetch just `SessionQuestionId` for rows owned by that user
    (`:53-56`) into a `HashSet` (`:57`). The moderation view passes `null` and skips the query entirely
    (comment at `:48-49`), because `MyUpvote` and `IsMine` are not meaningful there.
  - Projection (`:60-73`): maps each question in its original order to a
    [`SessionQuestionDTO`](#sessionquestiondto), taking `UpvoteCount` from the dictionary via
    `GetValueOrDefault` (`:68`), `MyUpvote` from the set (`:69`), `IsMine` from the caller comparison
    (`:70`), and carrying `RowVersion` through for the
    [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) round trip (`:72`).
    `UserId` is never copied onto the DTO: questions display anonymously (BR-238), and this single
    projection is the one place that rule has to hold.
- **Why it's built this way**: centralizing the projection guarantees every surface computes views
  identically, with the same number of queries, and honors the anonymity rule in exactly one place;
  splitting the "my upvotes" read out of the grouped count keeps the fan-out and moderation paths from
  paying for data they will not use.
- **Where it's used**: registered scoped at
  `MMCA.ADC.Engagement.Application/DependencyInjection.cs:82` and injected into
  [`SubmitQuestionHandler`](#submitquestionhandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:37`),
  [`GetSessionQuestionsHandler`](#getsessionquestionshandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsHandler.cs:32`),
  and [`GetModerationQueueHandler`](#getmoderationqueuehandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueHandler.cs:23`),
  the last being the `callerUserId is null` path.

### LivePollDTOMapper
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.DTOs` · `MMCA.ADC.Engagement.Application/LivePolls/DTOs/LivePollDTOMapper.cs:13` · Level 9 · class (sealed partial)

- **What it is**: the Mapperly-generated mapper that turns a [`LivePoll`](#livepoll) entity, including
  its options, into a [`LivePollDTO`](#livepolldto) for read responses.
- **Depends on**:
  [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype)
  (the framework mapper contract it satisfies, `:14`), [`LivePoll`](#livepoll),
  [`LivePollDTO`](#livepolldto), and the `Riok.Mapperly.Abstractions` source generator (`[Mapper]`,
  `:12`).
- **Concept reinforced, compile-time DTO mapping
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).** Taught with the other
  `…DTOMapper` types: the `[Mapper]` attribute on a `partial` class makes Mapperly emit the
  property-copy code at build time, so there is no runtime reflection, no hand-written assignments to
  drift, and a missing member is a build error rather than a silently null field. `[Rubric §9, API and
  Contract Design]` assesses whether the wire contract is decoupled from the domain model; mapping the
  aggregate to a dedicated record ([`LivePollDTO`](#livepolldto), which also carries the
  [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) `RowVersion` token) is
  that decoupling. `[Rubric §15, Best Practices]` applies because generated mapping is allocation-light
  and analyzer-clean under this repo's warnings-as-errors setting.
- **Walkthrough**
  - `MapToDTO(LivePoll entity)` (`:17`): declared `partial` with no body; Mapperly generates the
    entity-to-DTO copy, including the nested [`LivePollOption`](#livepolloption) collection, from the
    two shapes.
  - `MapToDTOs(IReadOnlyCollection<LivePoll>)` (`:20-24`): the hand-written collection overload,
    null-guarded with `ArgumentNullException.ThrowIfNull` (`:22`) and projecting each entity through
    `MapToDTO` into a collection-expression result (`:23`).
- **Why it's built this way**: implementing the framework's mapper interface with generated code keeps
  the poll read path fast and drift-free, which is exactly the trade
  [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) records against
  reflection-based mapping.
- **Where it's used**: resolved by the generic entity-query-service wiring and by the poll read handlers
  such as [`GetEventPollsHandler`](#geteventpollshandler) and
  [`GetSessionManagePollsHandler`](#getsessionmanagepollshandler). Registration is convention-based:
  `ScanModuleApplicationServices<ClassReference>()` picks up every mapper in the assembly
  (`MMCA.ADC.Engagement.Application/DependencyInjection.cs:94`).

### LivePollsController
> MMCA.ADC.Engagement.API · `MMCA.ADC.Engagement.API.Controllers` · `MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs:41` · Level 10 · class (sealed)

- **What it is**: the REST controller for the live poll lifecycle: create, open, close, and delete a
  poll, plus the organizer and session-moderation manage lists. Casting a vote and reading tallies live
  on the sibling [`LivePollVotingController`](../../../MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs)
  instead.
- **Depends on**: six handlers injected through
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  and [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  (including [`DeleteLivePollCommand`](#deletelivepollcommand) for delete, served by
  [`DeleteLivePollHandler`](#deletelivepollhandler)),
  [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) for claims,
  [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase) for the `HandleFailure`
  Result-to-HTTP bridge and the `HandleConditionalCommandAsync` conditional-write helper,
  [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights) (the shared caller-facts helper,
  which reads [`ClaimNames`](group-24-identity-module.md#claimnames)`.SpeakerId` and evaluates the
  `LiveManage` permission policy), ASP.NET Core's `IAuthorizationService` (handed to that helper),
  [`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute),
  [`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute),
  [`IdempotentAttribute`](group-12-api-hosting-mapping.md#idempotentattribute),
  [`EngagementPermissions`](group-22-engagement-module.md#engagementpermissions), and
  [`EngagementFeatures`](group-22-engagement-module.md#engagementfeatures). Externals: ASP.NET Core MVC,
  `Asp.Versioning`, and `Microsoft.FeatureManagement.Mvc` (`[FeatureGate]`).
- **Concept introduced, three stacked authorization tiers on one controller.** `[Rubric §11, Security]`
  assesses where the trust boundary sits and whether identity is derived from a trusted source.
  `[Rubric §9, API and Contract Design]` assesses whether controllers stay thin transport adapters over
  the handler pipeline. The class attributes (`:39-40`) set two of the tiers:
  `[FeatureGate(EngagementFeatures.LivePolls)]` makes the entire surface dark when the flag is off, and
  a bare `[Authorize]` requires a token at all. The third tier is per-endpoint: only the event-wide manage
  list (`:159`) carries `[HasPermission(EngagementPermissions.LiveManage)]`, while the finer "this
  speaker owns this session" rule (BR-236) is evaluated *inside* the handlers via
  [`LivePollAuthorization`](#livepollauthorization), because it needs data the transport layer does not
  have. The delete carries no permission attribute: its doc comment (`:134-138`) says rights are
  enforced in the handler, so a session's assigned speaker can discard their own session's draft or
  closed poll. The session moderation list at `:183` is the same shape: its doc comment (`:172-178`)
  states that it is **deliberately not** behind `LiveManage`, so a session's assigned speakers get the
  real list from the handler's BR-236 check instead of an organizer-only 403 they would have to work
  around. Complementing all three, caller identity is bound from the token and never from the request
  (`:195-199`). The "may manage the whole live layer" flag the controller hands every handler is the
  `LiveManage` capability ([ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)),
  not the Organizer role: `CanManageLiveAsync()` asks `IAuthorizationService` for the same `perm:` policy
  a `[HasPermission]` endpoint uses, so role grants, stored grants and permission claims all count, and a
  role granted `engagement:live:manage` manages polls exactly like an Organizer
  (`MMCA.ADC.Engagement.API/Authorization/LiveCallerRights.cs:14-18`, `:37-44`).
- **Concept introduced, conditional writes over the `If-Match` header
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).** The lifecycle verbs
  carry no body at all. `[SupportsIfMatch]` (`:87`, `:117`) makes the precondition **mandatory**: the
  action filter reads the caller's entity tag from `If-Match`, answers a request that states none with
  `428 Precondition Required` before the action ever runs, answers an undecodable tag with `400`, and
  rewrites a concurrency conflict from the handler into `412 Precondition Failed`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs:58`,
  `:128`, `:161`, `:167`, `:179`). The actions do not read the token themselves: each first awaits
  `CanManageLiveAsync()` (`:97`, `:127`) and then returns a call to
  `ApiControllerBase.HandleConditionalCommandAsync` (`:98`, `:128`), which
  pulls the already-validated token with `SupportsIfMatchAttribute.RequiredToken(HttpContext)`, hands
  it to the command-building lambda (`:100`, `:130`), dispatches the command, and answers `204` or the
  failure (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:164`,
  `:163`, `:198-212`). Alongside it, `[Idempotent]`
  ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)) marks the three writes
  where replaying a retried request is what the caller meant (`:58`, `:86`, `:116`), which on a
  conference-day mobile network is not a theoretical concern. The `ProducesResponseType` lists on those
  actions (`:59-61`, `:88-92`, `:118-122`) state the action's own answers; the `412` and `428` entries
  are not written by hand, because `SupportsIfMatchAttribute` is also an action model convention that
  appends both as Problem Details response types to every action it marks
  (`SupportsIfMatchAttribute.cs:69-70`, `:96-110`).
- **Walkthrough**
  - The primary constructor (`:41-49`) injects four command handlers, two query handlers,
    `IAuthorizationService` (`:48`), and
    [`ICurrentUserService`](group-08-auth.md#icurrentuserservice). Every action follows the same three
    steps: build a message, await the handler, map the
    [`Result`](group-01-result-error-handling.md#result) to HTTP.
  - `CreateAsync` (`:62`): builds [`CreateLivePollCommand`](#createlivepollcommand) from the body plus
    `GetCallerSpeakerId()` / `await CanManageLiveAsync()` (`:66`), branches on `!result.TryGetValue(out var poll)`
    (`:69`) so the success arm reads the created DTO without a null-forgiving `Value!`, and returns
    `201 Created` with a relative location built under `CultureInfo.InvariantCulture` (`:71`).
  - `OpenAsync` (`:93`) and `CloseAsync` (`:123`): the lifecycle verbs, returning `204 No Content`.
    Each awaits `CanManageLiveAsync()` into a local (`:97`, `:127`) before the token lambda runs, then
    returns `HandleConditionalCommandAsync` (`:98`, `:128`) whose lambda
    receives the decoded row version as `token` and builds
    [`OpenLivePollCommand`](#openlivepollcommand) / [`CloseLivePollCommand`](#closelivepollcommand)
    from the id, the speaker id, that manage flag, and the token (`:100`, `:130`).
  - `DeleteAsync` (`:144`): ungated at the transport layer (the `[HttpDelete]` at `:139` is followed by
    only `ProducesResponseType` attributes, including `403`), dispatching
    [`DeleteLivePollCommand`](#deletelivepollcommand) built from the id plus the two caller-derived
    values (`:148-150`); the BR-236 rights check and the BR-228 "close an open poll before deleting it"
    rule are applied by [`DeleteLivePollHandler`](#deletelivepollhandler) and
    [`LivePoll.Delete`](#livepoll).
  - `GetEventPollsAsync` (`:161`): the organizer manage list, the one endpoint gated by
    `[HasPermission(LiveManage)]` (`:159`), with `[FromQuery, Required] EventIdentifierType eventId`
    (`:162`).
  - `GetSessionManagePollsAsync` (`:183`): the session moderation panel, ungated at the transport layer,
    passing `sessionId` plus the two caller-derived values into
    [`GetSessionManagePollsQuery`](#getsessionmanagepollsquery) (`:187`).
  - The two caller helpers are the load-bearing security detail, and both are one-line delegations to
    [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights), shared by the live-layer
    controllers: `GetCallerSpeakerId()` (`:196`) reads the `ClaimNames.SpeakerId` claim and maps a
    default value to `null` (`LiveCallerRights.cs:26-31`), and `CanManageLiveAsync()` (`:199`)
    authorizes the caller against `PermissionPolicy.NameFor(EngagementPermissions.LiveManage)`
    (`LiveCallerRights.cs:37-44`), a capability check rather than an `IsInRole(Organizer)` test.
- **Why it's built this way**: a declarative capability gate keeps the organizer-only event list
  locked without any code, while delegating the data-scoped speaker decision to a shared handler check
  avoids duplicating BR-236 at the transport layer and keeps the same rule in force for any future
  transport. Pushing the concurrency token into a header rather than a request body means the lifecycle
  verbs need no body type at all and the missing-precondition case is answered by the filter instead of
  by every handler; routing both verbs through the base-class helper means no action can read the token
  and forget to answer `204`. The `[FeatureGate]` lets the whole live-poll surface ship dark and be enabled per
  environment. Splitting the vote-and-tally reads onto `LivePollVotingController` keeps this controller
  to the lifecycle and manage-list shape, one concern per class.
- **Where it's used**: mounted by the Engagement service host and reached by the Blazor and MAUI clients
  through the YARP Gateway
  ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).

### SessionQuestionsController
> MMCA.ADC.Engagement.API · `MMCA.ADC.Engagement.API.Controllers` · `MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs:40` · Level 10 · class (sealed)

- **What it is**: the REST controller for the conference-day session Q&A layer: submit a question, read
  the attendee and moderation views, run the three moderation transitions, and set or withdraw an
  upvote.
- **Depends on**: five handlers via
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  / [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult),
  [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) (through the
  [`CurrentUserServiceExtensions`](group-06-validation.md#currentuserserviceextensions) caller guard),
  [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase),
  [`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute),
  [`IdempotentAttribute`](group-12-api-hosting-mapping.md#idempotentattribute),
  [`RefuseMachineClientsAttribute`](group-08-auth.md#refusemachineclientsattribute),
  [`ModerationAction`](#moderationaction),
  [`SubmitQuestionRequest`](#submitquestionrequest),
  [`EngagementFeatures`](group-22-engagement-module.md#engagementfeatures),
  [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights), and ASP.NET Core's
  `IAuthorizationService`.
- **Concept reinforced, identity bound at the edge, rights enforced in the handler.** The same shape as
  [`LivePollsController`](#livepollscontroller), with one instructive difference: this controller has
  **no** `[HasPermission]` endpoint at all. Its class attributes (`:34-39`) apply
  `[FeatureGate(EngagementFeatures.SessionQA)]` (`:37`), a bare `[Authorize]` (`:38`), and
  `[RefuseMachineClients]` (`:39`), which answers `403` to any token issued to a machine client
  ([ADR-140](https://ivanball.github.io/docs/adr/140-machine-clients-oauth-client-credentials.html)) on
  every action, because submitting, upvoting, and moderating are things a person does
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs:34`).
  Every moderation decision (BR-236) is made inside the handler from the `speaker_id` claim and the
  caller's `LiveManage` capability, because "may this speaker moderate this session" is a data
  question. That is why the
  moderation-queue action documents both `403` and `404` (`:110-111`): the handler, not the pipeline,
  decides which one applies. `[Rubric §11, Security]` and `[Rubric §9, API and Contract Design]` both
  apply for the reasons given under [`LivePollsController`](#livepollscontroller).
- **Walkthrough**
  - The primary constructor (`:40-47`) injects three command handlers, two query handlers,
    `IAuthorizationService` (`:46`), and
    [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) (`:47`).
  - **The caller guard.** The three per-user actions open with the same two lines:
    `currentUserService.RequireUserId("SessionQuestions.Forbidden")` and a
    `!caller.TryGetValue(out var userId)` branch that returns `HandleFailure(caller.Errors)`
    (`:64-68`, `:89-93`, `:239-243`). `RequireUserId` is the framework extension member
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/CurrentUserServiceExtensions.cs:35`)
    that returns the user id as a success, or one `Error` carrying the module's code with the default
    `ErrorType.Forbidden` (`CurrentUserServiceExtensions.cs:38`, `:43-45`), so the controller states
    only its module code and the unwrapped `userId` flows straight into the command or query.
  - `SubmitAsync` (`:60`): `[Idempotent]` (`:56`) so a timed-out submit replayed with the same
    `Idempotency-Key` does not post the question twice. It binds the token subject through the caller
    guard (`:64-68`), builds [`SubmitQuestionCommand`](#submitquestioncommand) (`:70`), branches on
    `!result.TryGetValue(out var question)` (`:73`), and returns `201 Created` at
    `/sessionquestions/{id}` with the unwrapped DTO as the body (`:75`).
  - `GetSessionQuestionsAsync` (`:85`): the attendee view, which its doc comment (`:79-80`) states as
    the most upvoted approved questions, capped server-side, plus the caller's own submissions outside
    that slice; the cap and the ordering live in
    [`GetSessionQuestionsHandler`](#getsessionquestionshandler), not here. The action is keyed on
    `[FromQuery, Required] sessionId` (`:86`) and the guarded caller id, both passed into
    [`GetSessionQuestionsQuery`](#getsessionquestionsquery) (`:96`).
  - `GetModerationQueueAsync` (`:112`): the all-statuses moderator view; it passes
    `GetCallerSpeakerId()` and `await CanManageLiveAsync()` into
    [`GetModerationQueueQuery`](#getmoderationqueuequery) (`:117`) so the rights check happens in the
    handler.
  - `ApproveAsync` (`:144`), `DismissAsync` (`:168`), `MarkAnsweredAsync` (`:192`): three
    expression-bodied verbs that differ only by their [`ModerationAction`](#moderationaction) and all
    funnel into the private `ModerateAsync` (`:222`). That helper awaits `CanManageLiveAsync()` into a
    local (`:227`), then awaits and returns
    `ApiControllerBase.HandleConditionalCommandAsync` (`:228`), whose lambda builds
    [`ModerateQuestionCommand`](#moderatequestioncommand) from the speaker id, that manage flag, and the
    decoded `If-Match` token (`:230`);
    the base class reads the token, dispatches, and answers `204 No Content`
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:164`). Each verb
    carries no body and the same `[Idempotent]` + `[SupportsIfMatch]` pair as the poll lifecycle verbs
    (`:137-138`, `:161-162`, `:185-186`); the `412` and `428` response types are appended by the
    attribute itself rather than declared on the action.
  - `UpvoteAsync` (`:207`) and `RemoveUpvoteAsync` (`:217`): the POST/DELETE pair on `{id}/upvotes`,
    both delegating to the private `ToggleUpvoteAsync` (`:234`) with `upvote: true|false`. Only the POST
    is marked `[Idempotent]` (`:203`), and its comment (`:197-201`) explains why that is safe: the route
    **sets** the upvote rather than toggling it, so a replay is the same assertion, while the DELETE is
    the separate withdraw path. The helper binds the caller id through the caller guard (`:239-243`),
    dispatches [`ToggleUpvoteCommand`](#toggleupvotecommand) (`:246`), and returns the fresh count as
    `200 OK` (`:251`), so the clicking client updates immediately without waiting for the broadcast.
  - `GetCallerSpeakerId()` (`:255`) and `CanManageLiveAsync()` (`:258`): the same one-line delegations
    to [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights) as the poll controller's
    helpers, so the speaker id comes from the token only and the manage flag is the `LiveManage`
    capability evaluated through `IAuthorizationService`, not an `IsInRole(Organizer)` test.
- **Why it's built this way**: keeping the controller a pure transport adapter means the moderation rule
  is written once, in the handler, and cannot be bypassed by a second caller path; returning the fresh
  upvote count synchronously gives the acting user immediate feedback while the
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) broadcast fans the same
  number out to everyone else.
- **Where it's used**: mounted by the Engagement service host; reached through the Gateway
  ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).

### LivePollVoteChangedHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.DomainEventHandlers` · `MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:38` · Level 10 · class (sealed)

- **What it is**: the poll-side twin of
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler): it broadcasts fresh
  poll tallies whenever a vote is cast, changed, or withdrawn (the `poll.results-changed` channel event,
  BR-229 / [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
- **Depends on**:
  [`IDomainEventHandler<in TDomainEvent>`](group-04-events-outbox.md#idomaineventhandlerin-tdomainevent)
  (implemented for [`LivePollVoteChanged`](#livepollvotechanged)),
  [`BestEffort`](group-03-querying-specifications.md#besteffort),
  [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue) /
  [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork),
  [`LivePollResultsBuilder`](#livepollresultsbuilder), [`LivePoll`](#livepoll), and
  [`LivePollChannel`](#livepollchannel). Externals: `IServiceScopeFactory`, `ILogger`,
  `System.Text.Json`.
- **Concept reinforced**: the post-commit, off-request-path, best-effort broadcast is taught under
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler); the comment here
  (`:18-24`) records the same rollback defect on the vote path, where the command handler enqueued while
  its transaction was still open, and `:25-30` records the same move to
  [`BestEffort`](group-03-querying-specifications.md#besteffort) with its own operation name
  (`:44`, `"livepoll-results-broadcast"`). Two details are specific to polls. The tally is not a single
  `COUNT` but a full [`LivePollResultsDTO`](#livepollresultsdto) built by
  [`LivePollResultsBuilder`](#livepollresultsbuilder), and the channel key is *conditional*, because a
  poll may be session-scoped or event-wide. `[Rubric §29, Resilience and Business Continuity]` and
  `[Rubric §13, Observability and Operability]` apply for the same reasons as the sibling handler.
- **Walkthrough**
  - The primary constructor (`:38-41`) mirrors the sibling's, and the class is likewise a singleton that
    opens its own scope (`:31-33`).
  - `HandleAsync` (`:47`): null-guards the event (`:49`), then returns
    `BestEffort.ExecuteAsync(BroadcastOperation, logger, …, cancellationToken)` (`:51`, closing at
    `:87`); the lambda opens an async scope and resolves both
    [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) and
    [`LivePollResultsBuilder`](#livepollresultsbuilder) from it (`:53-55`).
  - Poll re-read (`:57-62`): a no-tracking `GetByIdAsync` that explicitly passes
    `includes: [nameof(LivePoll.Options)]` (`:60`), because the results builder reads `poll.Options` and
    does not load them itself. A `null` poll means it was removed between the vote committing and this
    dispatch, and the handler returns (`:64-69`).
  - Tally (`:73`): `resultsBuilder.BuildAsync(poll, userId: null, broadcastToken)`. Passing `null` is
    deliberate and documented at `:71-72`: a broadcast has no single caller, so `MyVoteOptionId` stays
    null and the builder skips its per-user point read entirely. No per-user data ever rides the channel
    (BR-229 / [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
  - Channel key (`:75-77`): `poll.SessionId is { } sessionId ? LivePollChannel.ForSession(sessionId) :
    LivePollChannel.ForEvent(poll.EventId)`, the one place the event-wide versus session-scoped
    distinction (BR-230) turns into a transport address.
  - Enqueue (`:81-86`): a
    [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) with that
    key, the `LivePollChannel.PollResultsChanged` event name
    (`MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs:20`), the serialized results, and two
    coalescing arguments: `LiveChannelPublishWorkItem.PollTallyKey(poll.Id)` as the `CoalesceKey`
    (`:85`; the key is `poll:{pollId}:results`,
    `MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs:29-30`) and
    `results.TalliedAtTicks` as the `CoalesceOrder` (`:86`; the record's parameters are at
    `ILiveChannelPublishQueue.cs:19-24`). The comment at `:79-80` states the intent: a newer tally
    supersedes this one, so a vote burst coalesces to one pending broadcast per poll, the item with the
    latest `TalliedAtTicks` winning.
- **Why it's built this way**: recomputing the tally here rather than shipping a delta means every
  subscriber receives the same authoritative snapshot regardless of how many votes raced, and enqueuing
  after commit means no client ever sees a tally that a rollback erased
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)). Because each tally is a
  full snapshot, an older pending one is worthless once a newer one exists, which is what lets the queue
  hold one slot per poll key and replace the pending item instead of queueing behind it
  (`MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs:11-20`): a burst of votes costs one
  publish per drain pass rather than one per vote, and a tally flood cannot push structural broadcasts
  such as `poll.opened` out of the bounded channel. Tallies are computed at dispatch and enqueued in no
  fixed order, so the slot keeps the highest `CoalesceOrder` (`LiveChannelPublishQueue.cs:22-26`) and
  the client separately ignores a payload older than the one it already applied.
- **Where it's used**: discovered by convention-based scanning
  (`MMCA.ADC.Engagement.Application/DependencyInjection.cs:94`) and invoked by the domain-event
  dispatcher after [`CastVoteHandler`](#castvotehandler) commits; its comment at
  `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs:84-85` points back
  here to explain why the handler itself no longer publishes.


---
[⬅ ADC Engagement Module (Session Bookmarks)](group-22-engagement-module.md)  •  [Index](00-index.md)  •  [ADC Identity Module (Users, Profiles, GDPR Export/Erasure) ➡](group-24-identity-module.md)
