# 23. ADC Engagement Live Layer (Real-Time Polls & Session Q&A)

**What this chapter covers.** This is the conference-day layer of the Engagement bounded context:
the features that only matter while an event is actually happening in the room. There are two of
them, and they share one shape. **Live polls**, [`LivePoll`](#livepoll)
(`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`), let an organizer or a session's speaker
open a multiple-choice question for the audience, collect votes in real time, and project a running
tally. **Session Q&A**, [`SessionQuestion`](#sessionquestion)
(`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs`), lets attendees submit
questions to a live session, upvote each other's, and lets a moderator approve, dismiss, or
mark-answered from a queue. Three Blazor surfaces read them: the event-wide
[`HappeningNow`](#happeningnow) board
(`MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor.cs`), the routed per-session
[`SessionLive`](#sessionlive) page (`.../Pages/SessionLive/SessionLive.razor.cs`), and the
speaker-facing [`PresenterView`](#presenterview) (`.../Pages/SessionLive/PresenterView.razor.cs`).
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
as a **cache-invalidation hint over fetchable state**, never as the only copy of that state: if a client connects
late and misses an event, its next fetch still shows the truth. That single design rule explains
most of the code you will read here.

## The two aggregates and their invariants

Both aggregates are sealed
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
subclasses that follow the framework's factory-plus-[`Result`](group-01-result-error-handling.md#result)
discipline (primer §2). `LivePoll` holds an `EventId`, an optional `SessionId` (null for an
event-wide poll, BR-230), a question, its authored
[`LivePollOption`](#livepolloption) children, and a strict lifecycle `Status`
([`LivePollStatus`](#livepollstatus)): Draft to Open to Closed, no reopen (BR-221). Its `Create` factory combines four checks
from [`LivePollInvariants`](#livepollinvariants) (`.../LivePolls/LivePollInvariants.cs`), and
`Open` / `Close` / `Delete` each guard their transition: an open poll cannot be deleted (BR-228), and a delete soft-deletes the options first and the root last,
combining every child failure with the root's own into one result, so a failing option fails the whole
delete and the handler saves nothing. `SessionQuestion` holds a `SessionId`, a denormalized
`EventId` (copied from the session at submission and validated like every other id), the submitter's `UserId` (never exposed on a DTO, BR-238), the text, a [`QuestionStatus`](#questionstatus)
(`Pending`/`Approved`/`Dismissed`), and an `IsAnswered` flag; `Approve`,
`Dismiss`, and `MarkAnswered` are the moderation transitions (BR-234), each
rejecting the no-op repeat, and `Create` refuses any initial status other than Pending or Approved.

The size limits themselves are worth a look, because they are declared **once, in the lowest layer
every consumer can reach**. `LivePollInvariants.QuestionMaxLength` is an alias for
[`LivePollDTO`](#livepolldto)`.QuestionMaxLength`, and the number, 200,
lives on the Shared DTO (`MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs`) alongside
`MinOptions` = 2 and `MaxOptions` = 10; option text caps at 100 on
[`LivePollOptionDTO`](#livepolloptiondto) (`.../LivePolls/LivePollOptionDTO.cs`), and question
text at 500 on [`SessionQuestionDTO`](#sessionquestiondto)
(`.../SessionQuestions/SessionQuestionDTO.cs`, aliased by
[`SessionQuestionInvariants`](#sessionquestioninvariants) at
`.../SessionQuestions/SessionQuestionInvariants.cs`). The domain enforces the rule, the UI caps
its input, and EF sizes the column
(`MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/LivePolls/LivePollConfiguration.cs`)
from the same constant, so the three can never drift apart. Option-text uniqueness is compared
case-insensitively.

The one design idea worth internalizing early is the **live-window snapshot**. When a poll is opened
(`LivePoll.Open`, stamping `LiveWindowEndUtc`) or a question is
submitted (`SessionQuestion.Create`, taking the window end as a parameter), the
event's live-window end is copied *onto* the aggregate. From then on the aggregate answers the window half of "is this
vote still allowed?" (`CanAcceptVote`) or "is this upvote still allowed?" (`CanAcceptUpvote`) against
its own snapshotted field, with **no cross-service call for the window check** (BR-224/BR-237). The other
half, whether the event is published, still asks Conference, but through
[`LiveScopeGate`](group-22-engagement-module.md#livescopegate), which reuses one answer per scope for 15
seconds ([`LiveScopeMemo`](group-22-engagement-module.md#livescopememo)). That matters because votes and
upvotes are the high-frequency operations; paying a gRPC hop on each one would not scale. The two aggregates part
ways on domain events. The poll lifecycle raises **none**: the open and close broadcasts are
enqueued by their command handlers instead. The question, like the bookmark
aggregate, uses a **single** domain event carrying a
[`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) discriminator,
[`SessionQuestionChanged`](#sessionquestionchanged) (BR-60),
rather than separate per-transition events. It is a durable
[`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent) captured by the outbox
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)), because this host has a
handler for it: [`SessionQuestionSubmittedPointsHandler`](group-22-engagement-module.md#sessionquestionsubmittedpointshandler)
awards points for a submitted question.

A vote and an upvote are themselves small aggregates, [`LivePollVote`](#livepollvote) and
[`SessionQuestionUpvote`](#sessionquestionupvote), each with a "one active row per (poll/question,
user)" rule enforced by a filtered unique index
(`.../EntityConfiguration/LivePolls/LivePollVoteConfiguration.cs`) and the same
reactivate-instead-of-reinsert dance (BR-225/BR-135) the bookmark module uses:
[`CastVoteHandler`](#castvotehandler) reads active and soft-deleted rows in one call, then updates a
live vote, revives a deleted one, or inserts a new one
(`MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs`). Only the
account-erasure handler deletes a vote, so the revive branch is a safeguard there. [`ToggleUpvoteHandler`](#toggleupvotehandler) does
the same for upvotes, where removing one soft-deletes the row and upvoting again revives it, so a user who
changes their mind never piles up dead rows. It additionally refuses to let an author upvote their own
question, a rule BR-235 also states although the handler's own comments say no BR does
(`.../SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs`). The unique index is
also what settles a race between two *first* votes (or upvotes) from the same user: the loser's
insert fails on save, and both handlers recognize that through
[`IUniqueConstraintViolationDetector`](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector)
and treat it as success rather than a 409, because the caller has voted either way and the fresh
read that follows shows the state the winning request produced (M146). The update-shaped races get the same treatment through
`IConcurrencyConflictDetector`: a quick re-vote that loses the row's concurrency check (L205), two re-upvotes reactivating the same soft-deleted row, and two
concurrent un-upvotes of one active row all answer as the idempotent success the operation promises. Before any of that, all three attendee writes (vote, upvote,
question) refuse an account Identity has already erased whose access token is still valid, through
the shared [`ErasedUserGuard`](group-22-engagement-module.md#eraseduserguard) (L207), and then admit only a verified participant
(a linked ticket or a confirmed email) through the live-scope gate; removing an upvote skips that
second check. Both tables are indexed for the way they are actually read: the
vote table carries a second `(LivePollId, OptionId)` index for the grouped tally.

## The write path, and where the realtime broadcast actually happens

Each operation is a vertical slice under `Application/{LivePolls|SessionQuestions}/UseCases/{Op}/`.
Opening a poll, closing a poll and moderating a question do not hand-roll their load-mutate-save sequence
at all: they derive from the framework's
[`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
and fill in five template hooks, `EntityId`, `RowVersion`, `MutateAsync`, and the post-save `LogMutated`
and `OnMutatedAsync` ([`OpenLivePollHandler`](#openlivepollhandler)
(`.../UseCases/Open/OpenLivePollHandler.cs`),
[`CloseLivePollHandler`](#closelivepollhandler) (`.../UseCases/Close/CloseLivePollHandler.cs`), and
[`ModerateQuestionHandler`](#moderatequestionhandler)
(`.../UseCases/Moderate/ModerateQuestionHandler.cs`)). That base is
also where the ADR-035 concurrency token is applied: each handler's `RowVersion` override hands back
the token the caller stated, so a transition decided against a stale view fails the save. The poll delete, [`DeleteLivePollCommand`](#deletelivepollcommand)
(`.../UseCases/Delete/DeleteLivePollCommand.cs`), rides the same base through
[`DeleteLivePollHandler`](#deletelivepollhandler) (`.../UseCases/Delete/DeleteLivePollHandler.cs`)
but carries no concurrency token and broadcasts nothing; its one extra hook is worth knowing. The
aggregate's `Delete` cascades the soft-delete only over the children actually loaded, so the handler
overrides `Includes` to load `Options`; loading nothing would leave
option rows active under a soft-deleted poll. Its `MutateAsync` applies the shared [`LivePollAuthorization`](#livepollauthorization)
speaker-or-organizer check before calling `poll.Delete()`, which is what lets a speaker discard a draft prepared for
their own session from the moderation panel
(`.../Pages/SessionLive/SessionLiveModerationPanel.razor.cs`). What
differs between slices, and what is worth studying, is how the **ephemeral broadcast** leaves the
process. There are three shapes in the code, and the differences are deliberate.

The **hot paths raise a domain event and broadcast from the handler for it.** Casting a vote
and toggling an upvote publish nothing
themselves. The vote and upvote aggregates raise [`LivePollVoteChanged`](#livepollvotechanged) and
[`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged), and the matching domain-event
handlers, [`LivePollVoteChangedHandler`](#livepollvotechangedhandler)
(`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`) and
[`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler)
(`.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`), rebuild the
fresh tally and hand a
[`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) to
[`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue). Both
in-code rationales are worth reading: a domain event is dispatched only after the save (and, inside a
transactional command, only after the commit, with a rollback dropping it), so clients are never told about
a vote that never persisted, and the request never awaits a gRPC publish, so a hung Notification
peer cannot add its latency to every upvote. Both handlers are singletons that open their own DI
scope, and neither
hand-rolls a catch: the whole body runs inside
[`BestEffort`](group-03-querying-specifications.md#besteffort)`.ExecuteAsync`, the framework
helper that turns a failed side effect into exactly one Warning plus one increment of
`besteffort.dispatch.failed` while still rethrowing the caller's own cancellation. A broadcast path
that has quietly stopped working is therefore countable, not just loggable.

The two poll-lifecycle handlers show the same queue used **directly** from `OnMutatedAsync`:
`CloseLivePollHandler.EnqueueClosed` picks the session or event channel key, serializes a
[`LivePollClosedPayload`](#livepollclosedpayload), and calls `Enqueue` with no guard at all, because the
queue never reports a refusal to its caller (`.../Live/ILiveChannelPublishQueue.cs`); the only log the handler itself writes is the
Information "live poll closed" line from its `LogMutated` hook. `OpenLivePollHandler`
is identical in shape. The two question command handlers keep a best-effort wrapper
around their enqueue block: [`SubmitQuestionHandler`](#submitquestionhandler)
and `ModerateQuestionHandler` resolve the session channel key, serialize a small payload
record to JSON, and enqueue, and when the Pending queue changes they enqueue a bare
queue-changed signal with no count read at all. Both
route through `BestEffort.ExecuteAsync`, so a broadcast path that stopped working lands on the
`besteffort.dispatch.failed` counter, and both deliberately withhold the caller's cancellation token,
so an abandoned request cannot turn a saved question into a cancelled broadcast. One detail in
`ModerateQuestionHandler` is worth copying: the action-to-payload switch is built *outside* the guard so an unknown moderation action faults loudly as an
`ArgumentOutOfRangeException` instead of being swallowed as a missed broadcast (in practice `MutateAsync` has
already refused an unknown action).
[`CreateLivePollHandler`](#createlivepollhandler) broadcasts nothing at all and takes no queue in its
constructor (`.../UseCases/Create/CreateLivePollHandler.cs`): a poll is created as Draft and
there is nothing for an audience to see yet. Channel keys and event names come from the two contract classes shared
by publisher and subscriber, [`LivePollChannel`](#livepollchannel) (`ForEvent` gives `event:1`, `ForSession` gives `session:123`, both delegating to Common's
[`NotificationScopeKey`](group-10-notifications.md#notificationscopekey), `MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs`) and
[`SessionQuestionChannel`](#sessionquestionchannel), which holds event names only; questions reuse the session key, so a session's
polls and questions ride one channel
(`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionChannel.cs`).

Two rules govern what is allowed on the channel. First, **broadcasts never carry per-user data**
(BR-229): the results broadcast is built with `userId: null` so `MyVoteOptionId` stays null, and the upvote broadcast carries only the fresh count
(payload record at
`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionUpvoteChangedPayload.cs`). Second, **question text never
rides the channel** (BR-238): even the approved payload
([`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload)) names only the question and
its session, because every page that shows questions reloads its list on that event
(`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionApprovedPayload.cs`). When a
pending question is submitted, or a moderator approves or dismisses one, the channel carries a
`question.pending-count-changed` event whose payload is a bare signal with only the session id, no
count, and moderators reload their queue on it
([`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload), `.../SessionQuestions/SessionQuestionPendingCountChangedPayload.cs`). Both tally payloads
also carry a monotonic `TalliedAtTicks` marker, the UTC ticks stamped just *before* the counts were
read (L206): broadcasts are computed at dispatch and enqueued
unordered, so a stale tally can arrive after a fresher one, and a client keeps the highest marker it
has applied and ignores a payload carrying a lower one
(`MMCA.ADC.Engagement.Shared/LivePolls/LivePollResultsDTO.cs`).

Server-side guards round out the write path. The two hot paths cannot rely on a rowversion conflict,
because a vote only touches the `LivePollVote` row and never the poll row, so they add an explicit
TOCTOU re-check instead: the handler re-reads the aggregate immediately before saving and documents
the accepted millisecond residue. Only the upvote-*on* path re-checks; clearing an upvote is
deliberately still allowed after a dismissal or after the window closes. And question submission carries a spam cap: a user may hold at most
ten open (non-dismissed) questions per session, so an
auto-approving event default cannot be used to flood the channel. Because the count and the insert
are not one atomic statement, the handler counts, decides, inserts, and saves inside a cross-replica
claim on (session, user) taken through Common's
[`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock). The claim is taken *after* the Conference live-window lookup, so no lock is ever held
across a cross-service call, and released before the post-commit broadcast; it lives 30
seconds as a crash backstop, a submit waits at most 2 seconds for it, and a submit
that cannot get the claim receives the same cap failure as one the count refused, so contention
never surfaces as a 500. The handler states its one honest limit: a host
with no Redis configured falls back to the in-process lock, where exclusion is per replica again.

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
In ADC the Engagement service does **not** map the hub (the Notification service
does), so Engagement's composition root replaces the registration with a **gRPC adapter**,
[`LiveChannelPublisherGrpcAdapter`](group-10-notifications.md#livechannelpublishergrpcadapter), that
forwards the pre-serialized JSON payload to the Notification service's
[`LiveChannelGrpcService`](group-10-notifications.md#livechannelgrpcservice) ingress, which then does
the real group send. The host states that as one `.Register(...)` step in its application-pipeline
builder (`MMCA.ADC.Engagement.Service/Program.cs`), and the extension
behind that line does a `Replace`, not a `TryAdd`, so the adapter beats the framework's Null default
(`MMCA.ADC.Notification.Contracts/DependencyInjection.cs`). This
is exactly the "a host that does not map the hub can replace the registration with its own
transport" extension point ADR-039 anticipates, and it rides the
[ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed-endpoint gRPC
profile (Notification serves its gRPC services on a dedicated `Http2`-only endpoint alongside its
WebSocket endpoint). Because the payload is an opaque string at every hop, no serializer dependency
crosses the wire.

The queue between the handlers and that adapter is the part to understand before you trust the
latency story. `LiveChannelPublishQueue` is a bounded `System.Threading.Channels` channel of capacity
1024 with `FullMode = DropOldest` and `SingleReader = true`
(`MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs`). Tallies are coalesced before they reach
it: a poll's results or a question's upvote count takes one slot per key until the drain publishes it, and a
newer tally replaces the pending one, so a burst of votes on one poll does not fill the queue or push out the
structural broadcasts. If the queue still fills because the drain is stuck, the oldest item goes, and every
discard is counted and logged as a Warning through the channel's `itemDropped` callback, because `TryWrite` under `DropOldest` can never report the drop itself. The
single reader is
[`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor)
(`MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`), a `BackgroundService`
that resolves the scoped publisher per item and wraps each publish in `BestEffort` keyed
by the event name, so a peer that stops accepting broadcasts is visible on the same meter;
a shutdown cancels the publish in flight, then drains what is left within a 5-second budget and logs a Warning
if it abandons anything. The drain reads this replica's queue in FIFO order, but **no delivery order is
promised**: handlers enqueue after their own commits in no fixed order and every replica has its own queue,
which is why the tally payloads carry the marker described above.

On the browser side, [`NotificationHubService`](group-15-common-ui-framework.md#notificationhubservice)
(Common, [Group 15](group-15-common-ui-framework.md)) owns the one connection and exposes
`JoinChannelAsync` / `LeaveChannelAsync` / a **multicast** `OnChannelEvent` subscription, and it
re-joins every tracked channel on reconnect (SignalR group membership does not survive an automatic
reconnect). None of the three pages talks to it directly: each holds a
[`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription) helper that owns
the join, the multicast handle, the already-joined flag, and the teardown as one disposable unit. The join is deliberately **not** `firstRender`-gated:
the first render fires at the first `await` of the load while the session (or live event) is still
null, so a `firstRender`-only join never attached; the subscription's `IsJoined` doubles as the
already-joined guard, and the `RendererInfo.IsInteractive` check keeps a component test that renders
non-interactively from dialing the hub (Blazor never runs `OnAfterRenderAsync` during prerendering). On the two session pages a
route change resets the session and leaves the old channel, so the first render after the new
session loads joins the new one. Each page also
hands the subscription a reconnect callback, so a restored hub connection re-reads what the page
missed while it was down, once per connection: `SessionLive` re-syncs through
`ResyncAfterReconnectAsync`, `HappeningNow` reloads its polls, and `PresenterView` reloads its view. `SessionLive` and `PresenterView`
also skip their data loads entirely on the prerender pass, since the interactive instance re-runs
`OnParametersSetAsync` and nothing here is cache-served for a logged-in user; `HappeningNow` knowingly does not,
and says why in a NOTE in its `OnInitializedAsync`.

## The read path and how the UI reacts

Reads do not go through the generic entity-query machinery; the live views need shaped projections.
[`LivePollResultsBuilder`](#livepollresultsbuilder)
(`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs`) computes tallies
for a *whole set* of polls in a fixed number of round trips: one grouped `COUNT` pushed into SQL over
every poll in the set plus, only when a caller is present, one set-wide read of that
caller's own votes, which broadcast payloads skip entirely by passing `userId: null`. A session
with a dozen open polls therefore costs at most two round trips, not two per poll. Votes cast on an option later removed are excluded so the
per-option numbers still add up to the total, and the poll's concurrency
token travels back on the results DTO so a surface fed only by tallies can still issue an open or
close, next to the `TalliedAtTicks` marker described above. [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder)
(`.../SessionQuestions/Services/SessionQuestionViewBuilder.cs`) is its mirror for questions, adding per-caller `MyUpvote`/`IsMine` flags. Those two feed the query handlers
behind `GET /livepolls/open`, `/livepolls/{id}/results`, `/sessionquestions`, and
`/sessionquestions/moderation` (the two poll reads are served by the attendee-facing
[`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller)). [`GetOpenPollsHandler`](#getopenpollshandler) requires an explicit
event or session scope (`.../GetOpenPolls/GetOpenPollsHandler.cs`), excludes session-scoped
polls from the event-wide list (BR-230), and then makes one batched build call for the whole
listing. After the scope check and before it reads any poll it applies the **published-scope gate** (L105): unless the
scope belongs to a published event it answers an empty list, so the read never confirms that an unpublished
scope exists. A Conference outage is a different answer: the gate's 503, which the client may retry, rather than
an empty list that would read as "no open polls".
The attendee question read applies the same gate, and so do casting a vote, the
upvote-on path, question submission, creating a poll and the single-poll results read. Both question reads are
bounded server-side so a flooded session cannot produce an unbounded payload, and the attendee read
is the more interesting of the two: [`GetSessionQuestionsHandler`](#getsessionquestionshandler)
spends **two separate budgets**, 200 approved questions ranked by upvote count *in the database*
before the cap applies (a correlated `COUNT` subquery over the upvote table, since question and
upvote are separate aggregates with no navigation between them, `.../GetSessionQuestions/GetSessionQuestionsHandler.cs`) plus 25 of the caller's own
questions that the ranked slice did not return, whatever their status, taken newest first, because one shared budget filled by
oldest id would let a flood of low-value questions push both the most upvoted question and the caller's
own newest submission out of the payload. The moderation read
caps at 200 with Pending first, then the newest Approved, then the newest Dismissed
(`.../GetModerationQueue/GetModerationQueueHandler.cs`).
The poll's `Options` children need no navigation populator: every read that needs them names
`Options` as an EF include on its repository call. The EF configurations
([`LivePollConfiguration`](group-22-engagement-module.md#livepollconfiguration) and siblings) keep the Conference references as
scalar FK columns under database-per-service
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html), `.../EntityConfiguration/LivePolls/LivePollConfiguration.cs`) and index the conference-day hot filter
`(SessionId, Status)`, and the `LivePoll` to `LivePollDTO` mapping is a compile-time Mapperly mapper,
[`LivePollDTOMapper`](#livepolldtomapper)
([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html), `.../LivePolls/DTOs/LivePollDTOMapper.cs`).

When a channel event arrives, the page decides between **patch-in-place** and **reload**, and this is
the chapter's key performance lesson. The two high-frequency tally events (`poll.results-changed`,
`question.upvote-changed`) already carry the fresh counts in their payload, so the page patches its
in-memory model through the shared
[`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch) helper and calls
`StateHasChanged` with **no HTTP refetch**, running the patch inside
`InvokeAsync` because the hub callback arrives on a SignalR thread while the render tree enumerates
the same list (L215), preserving this
circuit's own vote marker across the patch because the broadcast strips per-user data
(`preserveMyVote: true`), and falling back to a reload when the payload cannot be
applied. A comment in `SessionLive.HandleChannelEventAsync` records why: reloading on every broadcast turns V voters times
C viewers into V times C authenticated refetches per hot poll, which collides with the per-user rate limiter
under burst voting. `PresenterView` calls the same
helper with `preserveMyVote: false`, because the projector surface has no vote of its own to keep. Structural events (opened, closed, approved, answered, dismissed,
pending-count-changed) are rarer and *do* trigger a reload: `SessionLive` reloads only
the affected lists, `HappeningNow` its open polls, and `PresenterView` its whole view. In `SessionLive` every reload path funnels through one `RefreshAsync` that names
the lists it wants, stops at the first failure, and degrades a failed background refresh to a generic error toast rather than crashing the page. `SessionLive` itself is the container that owns the
lists, the channel subscription, and the shared saving flag, while the three sections render through
the presentational [`SessionLivePollPanel`](#sessionlivepollpanel),
[`SessionLiveQuestionPanel`](#sessionlivequestionpanel), and
[`SessionLiveModerationPanel`](#sessionlivemoderationpanel) children.
The single session it renders is a point read through
[`ISessionLookupService`](group-22-engagement-module.md#isessionlookupservice) rather than a full catalog fetch, and so does `PresenterView`. Whether the layer is even
active is decided by [`LiveEventService`](group-22-engagement-module.md#liveeventservice)
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventService.cs`): it reads the published events
through a per-scope 60-second memo, picks the live, else next, else most recently ended
one through [`CurrentEventSelector`](group-17-conference-domain.md#currenteventselector), and
computes its live window with the same math the backend enforces. A failed read returns
[`LiveEventLookup.Failed`](group-22-engagement-module.md#liveeventlookup) rather than throwing, so the ambient live layer simply stays dormant while a page can still show a load error
instead of "no published event"; `HappeningNow`
joins the event channel only while `IsLiveAt` is true
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LiveEventContext.cs`), and a page opened before the window
arms a timer that joins when the window opens. The
cross-module [`ISessionLiveUIService`](#isessionliveuiservice) /
[`SessionLiveUIService`](group-22-engagement-module.md#sessionliveuiservice) contract is what lets a Conference session page light
up its "Live" button when Engagement is deployed
(`MMCA.ADC.Engagement.UI/Services/SessionLive/SessionLiveUIService.cs`).

## Authorization, feature gating, and the cross-service dependency on Conference

The three controllers, [`LivePollsController`](#livepollscontroller)
(`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`, authoring and lifecycle), its
attendee-facing sibling `LivePollVotingController` (split out to stay under the constructor-dependency
ceiling with the same route prefix, feature gate and `[Authorize]` posture), and
[`SessionQuestionsController`](#sessionquestionscontroller)
(`.../Controllers/SessionQuestionsController.cs`), sit behind
[`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase) and are gated two ways: a
plain `[Authorize]` (no anonymous participation) and a `[FeatureGate]` per feature
([`EngagementFeatures`](group-22-engagement-module.md#engagementfeatures) `LivePolls` / `SessionQA`)
that makes the whole surface vanish when toggled off. The two attendee-facing
controllers add a third gate,
[`[RefuseMachineClients]`](group-08-auth.md#refusemachineclientsattribute), which answers a machine
client (ADR-140) with 403 before any action runs: voting, asking, and upvoting need a person,
whatever role stands behind the token (`MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs`). The authoring controller does
not carry it. The finer authoring/moderation rights (BR-236) are enforced **in
the handlers**, not by a permission attribute, through the shared
[`LivePollAuthorization`](#livepollauthorization) check
(`.../LivePolls/Services/LivePollAuthorization.cs`, with `EnsureCanManage` and the
question-specific `EnsureCanModerateQuestions`): a caller holding the LiveManage capability
(`engagement:live:manage`) manages everything, and a speaker manages only content scoped
to a session they are assigned to (matched against the
[`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo)`.SpeakerIds` list from
Conference). A session Conference refuses has no such list, so when a caller creates a session poll or
reads a session's manage list or moderation queue, only a holder of the capability learns why it was refused. Only the organizer's event-wide manage list additionally carries
`[HasPermission(EngagementPermissions.LiveManage)]`
([`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute), [ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)), and its query states the
same permission through [`IRequiresPermission`](group-05-cqrs-pipeline.md#irequirespermission); the delete endpoint and the per-session manage list deliberately do
not, so a session's assigned speakers reach the handler rule instead of an organizer-only 403. Crucially, the caller's identity (user id, `speaker_id` claim,
and the LiveManage capability) is always bound from the token via
[`ICurrentUserService`](group-08-auth.md#icurrentuserservice) and the authorization service, never
from the request body. Two Common API behaviors show up on these routes as well: every mutating POST is marked [`[Idempotent]`](group-12-api-hosting-mapping.md#idempotentattribute)
([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)) so a conference-day
retry over flaky wifi replays the first response instead of creating a second poll, question, or vote, and the five lifecycle POSTs add
[`[SupportsIfMatch]`](group-12-api-hosting-mapping.md#supportsifmatchattribute), which makes the
conditional write **mandatory**: each action hands a command builder to the base class helper
`HandleConditionalCommandAsync`, which reads the token with
`SupportsIfMatchAttribute.RequiredToken(HttpContext)`
(`MMCA.Common.API/Controllers/ApiControllerBase.cs`), a request with no `If-Match` header answers 428 Precondition
Required and never reaches the handler, and a stale token answers 412 Precondition Failed. Casting a vote,
upvoting and submitting a question carry no such token, because none of them updates an aggregate row the
caller has to have seen first.

This makes the live layer **dependent on Conference**, the same modular-monolith boundary Group 22
demonstrated ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) /
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). Engagement
calls Conference's
[`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice) to fetch
the live window, the session's assigned speakers, the published flag, and the event's moderation
default ([`QuestionModerationDefault`](group-17-conference-domain.md#questionmoderationdefault), consumed by `SubmitQuestionHandler`). The attendee paths and poll creation read it through
`LiveScopeGate`; the open, close, delete and moderation paths and the per-session manage list call it directly. It resolves in-process when
co-hosted and over gRPC when extracted (`MMCA.ADC.Engagement.Service/Program.cs`). On
the client side the Conference session page reaches back through the Engagement UI's
`ISessionLiveUIService` implementation for the Live route. The
[`EngagementModule`](group-22-engagement-module.md#engagementmodule) declares the dependency, and
the submit handler copies the session's `EventId` from that lookup onto the new question, where
`SessionQuestion.Create` requires it like every other id. The UI clients ([`LivePollUIService`](group-22-engagement-module.md#livepolluiservice),
[`SessionQuestionUIService`](group-22-engagement-module.md#sessionquestionuiservice)) extend Common's
[`AuthenticatedServiceBase`](group-15-common-ui-framework.md#authenticatedservicebase) and go back
through the Gateway's public REST routes, not a back channel
(`MMCA.ADC.Engagement.UI/Services/SessionLive/LivePollUIService.cs`).

The layer also listens to Identity, in one direction only: account erasure. Votes, questions, and
upvotes are keyed by the user id and live in the Engagement database, which the Identity-side
deletion cannot reach, so two handlers for Identity's
[`UserDeleted`](group-24-identity-module.md#userdeleted) integration event finish the job.
[`UserDeletedVotesHandler`](#userdeletedvoteshandler)
(`MMCA.ADC.Engagement.Application/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandler.cs`)
soft-deletes the user's active live-poll votes, and
[`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler)
(`.../SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs`) treats the
user-authored text more strictly: it overwrites each question's text with `SessionQuestion.ErasedText`
before soft-deleting the row, reads the questions with the soft-delete filter off so a question a
moderator already removed is erased too, and soft-deletes the user's active upvotes. In the same commit it writes the `ErasedUser` record that the L207 guard on the write
handlers checks, so a write the erased account's still-valid token sends afterwards is refused. Both
derive from Common's
[`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent),
which opens a DI scope per event. They are idempotent because broker delivery is
at-least-once: each read matches only rows still left to erase (for questions, a row that is still
active or still carries its text) and the erasure record is added only once, so a redelivery finds
nothing and returns without a save, and
neither catches an exception, so a failed erasure is retried rather than acknowledged away (the rationale is in each type's summary). A successful pass logs one Information line with the
counts.

**Rubric lenses this chapter exercises.** `[Rubric §4, DDD]` (two aggregates with lifecycle state
machines, invariant guards, the live-window snapshot, and the single-event-with-state design);
`[Rubric §6, CQRS & Event-Driven]` (command/query slices over a shared mutate-entity base, durable
domain events through the outbox, the *separate* ephemeral channel broadcast that two of those
domain events trigger, and the idempotent `UserDeleted` integration-event handlers); `[Rubric §7, Microservices Readiness]` (the `ILiveChannelPublisher` port with
a SignalR implementation, a Null default, and a gRPC forwarding adapter swapped in by `Replace`, plus
the Conference validation boundary); `[Rubric §8, Data Architecture]` (filtered unique indexes behind
the create-or-reactivate rule, the `(SessionId, Status)` conference-day index, and cross-context
references kept as scalar FK columns); `[Rubric §12, Performance & Scalability]` (per-vote window checks
against a snapshot with no cross-service hop, a memoized published-scope answer, set-wide grouped-`COUNT` tallies instead of
two queries per poll, database-side ranking before a cap, a bounded drop-oldest publish queue with coalesced tallies off the
request path, and patch-in-place tally updates that avoid the V-times-C refetch storm against the
rate limiter); `[Rubric §11, Security]` (authentication plus feature gates plus handler-enforced
speaker-scoped rights plus `HasPermission`, machine clients refused on the attendee surfaces, identity from token, anonymous question display, the
claim-guarded open-question spam cap, question text kept off the channel, BR-238, the published-scope gate on the
reads, erasure of a deleted account's votes, question text, and upvotes, and refusal of the writes its
still-valid token sends afterwards); `[Rubric §9, API & Contract
Design]` (feature-gated, versioned REST endpoints returning Problem Details, idempotent mutations,
and a mandatory `If-Match` on every lifecycle transition); `[Rubric §18/§19, UI Architecture / State
Management]` (three live surfaces over one hub connection with multicast channel events, a reusable subscription
helper, a container page with presentational panels, patch-vs-reload event handling, re-join on
reconnect, prerender-skipped loads); `[Rubric §29, Resilience]` (post-commit best-effort broadcasts
that never fail the command, a drain that swallows every publish failure, and a UI that treats
channel events as hints over fetchable state, degrading to dormant on failure); and `[Rubric §13,
Observability]` (every failed broadcast counted on `besteffort.dispatch.failed` and every broadcast
discarded under backpressure logged with a running total). Each is taught in full at the relevant
per-type section below.

### CastVoteCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommand.cs` · Level 0 · record

- **What it is**: the CQRS command an attendee sends to cast (or change) a vote on an open poll. A
  `sealed record` carrying three values: `PollId`, `OptionId`, and the voting `UserId`.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute) and three
  identifier-type aliases (`LivePollIdentifierType`, `LivePollOptionIdentifierType`,
  `UserIdentifierType`). The attribute states in code why the command needs no permission: an
  attendee votes as themselves. It is dispatched to
  [CastVoteHandler](#castvotehandler) through the CQRS pipeline.
- **Concept introduced, the token-bound caller identity.** `[Rubric §11, Security]` (assesses whether
  identity and authorization derive from a trusted source rather than from client-supplied data). The
  doc comment is emphatic: `UserId` is bound from the caller's token at the
  API edge, never from the request body. That is literally what the controller does: the vote action
  reads the authenticated subject and passes it positionally, while the request body contributes only
  the chosen option
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`). Every live-layer message that carries a
  caller id or a caller right is filled the same way, so a client cannot vote as (or moderate on behalf of)
  someone else by forging a field. `[Rubric §6, CQRS & Event-Driven]`: this is a command (it mutates
  state and answers with a [Result](group-01-result-error-handling.md#result)); the read-side
  counterparts in this group are the `...Query` records.
- **Walkthrough**: three positional members. `PollId` and `OptionId`
  name the vote target; `UserId` is the token-bound voter. There is no method here, a command
  is a pure data message; the behavior lives in its handler and its validator. Note what the record
  does *not* carry: no `RowVersion`, because a vote writes a `LivePollVote` row and never touches the
  poll row, so there is no poll-level precondition to state (see
  [CastVoteHandler](#castvotehandler)).
- **Why it's built this way**: a `record` gives value equality and immutability for free, and keeping
  the message a flat DTO is the vertical-slice convention (command, validator, and handler co-located
  under one `UseCases/CastVote/` folder, `[Rubric §5, Vertical Slice]`).
- **Where it's used**: constructed at the Engagement REST edge
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`, on the
  `POST /livepolls/{id}/votes` action, which is `[Idempotent]`, so a retry with the same
  `Idempotency-Key` replays the first response) and handled by [CastVoteHandler](#castvotehandler); shape-validated
  first by [CastVoteCommandValidator](#castvotecommandvalidator).

### CloseLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Close` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollCommand.cs` · Level 0 · record

- **What it is**: the command that closes an open poll (BR-221, no reopen). A `sealed record` carrying
  the target `PollId`, the two caller-rights fields, and the caller's concurrency token.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by [CloseLivePollHandler](#closelivepollhandler).
- **Concept introduced, the caller-rights pair plus a stated precondition.** This record and its
  sibling [OpenLivePollCommand](#openlivepollcommand) share a byte-identical shape:
  `(LivePollIdentifierType PollId, SpeakerIdentifierType? CallerSpeakerId, bool CallerCanManageLive,
  byte[] RowVersion)`. `CallerCanManageLive` says whether the caller
  holds the `LiveManage` capability (`engagement:live:manage`), which the Organizer role holds by
  default, so the flag names a capability rather than a role; `CallerSpeakerId?` is the caller's `speaker_id` claim when present. Both are token-bound exactly like
  [CastVoteCommand](#castvotecommand)'s `UserId`. The doc
  comment states the BR-236 rule they feed: event-wide polls require an
  organizer (in code, a holder of that capability), session polls also allow the session's assigned speakers.
  `[Rubric §11, Security]`: the authorization *inputs* are declared on the command and the *decision*
  is made centrally by [LivePollAuthorization](#livepollauthorization) inside the handler, not
  scattered per controller. The fourth member, `RowVersion`, is the caller's last-observed
  optimistic-concurrency token, documented as read from the request's `If-Match` header
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  `[Rubric §9, API & Contract Design]`: making the precondition an explicit field of the message means
  the handler never has to reach into HTTP to learn it.
- **Walkthrough**: four positional members; no methods.
- **Why it's built this way**: passing the caller's *facts* (capability flag, speaker id) rather than the
  caller's *decision* keeps the authorization rule in one testable place, so open and close cannot
  drift apart. Carrying `RowVersion` on the command is what lets the shared write workflow stamp it
  without any handler-specific plumbing (see
  [MutateEntityHandlerCore<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlercoretcommand-tentity-tidentifiertype)).
- **Where it's used**: built by the close action inside the token lambda it hands to
  `HandleConditionalCommandAsync`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`), with the capability flag read
  once through `CanManageLiveAsync()`, on an endpoint marked `[Idempotent]`
  and `[SupportsIfMatch]` so a missing `If-Match` header answers 428 and a stale token
  answers 412; handled by [CloseLivePollHandler](#closelivepollhandler).

### DeleteLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Delete` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Delete/DeleteLivePollCommand.cs` · Level 0 · record

- **What it is**: the command that soft-deletes a poll that is not open (BR-228). A `sealed record` carrying
  the target `PollId` and the two caller-rights fields, with no concurrency token.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by [DeleteLivePollHandler](#deletelivepollhandler).
- **Concept introduced, the caller-rights pair on a delete.** `[Rubric §11, Security]`. The shape is the
  open/close pair minus `RowVersion`: `(LivePollIdentifierType PollId, SpeakerIdentifierType?
  CallerSpeakerId, bool CallerCanManageLive)`, where `CallerCanManageLive` is the
  `LiveManage` capability flag (`engagement:live:manage`, which the Organizer role holds by default). The doc comment states the BR-236 rule these feed: event-wide polls
  require that capability, session polls also allow the session's assigned speakers, so a speaker can
  discard a draft prepared ahead of their session. Like
  [CloseLivePollCommand](#closelivepollcommand), the record carries the caller's *facts* and the
  *decision* is made centrally by [LivePollAuthorization](#livepollauthorization) inside the handler.
  The identity fields are bound from the token at the API edge, never from the request body.
- **Walkthrough**: three positional members; no methods.
- **Why it's built this way**: the poll has its own delete command because a bare id has
  no room for the caller's rights, and carrying them is what lets the handler enforce
  BR-236 before the aggregate's own refusal of an open poll runs.
- **Where it's used**: built by `LivePollsController.DeleteAsync`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`) from `GetCallerSpeakerId()` and
  `CanManageLiveAsync()`, and handled by
  [DeleteLivePollHandler](#deletelivepollhandler).

### GetOpenPollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetOpenPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsQuery.cs` · Level 0 · record

- **What it is**: the attendee-facing query for open polls with tallies and the caller's own vote. A
  `sealed record` carrying two nullable scopes and a `UserId`.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by [GetOpenPollsHandler](#getopenpollshandler).
- **Concept introduced, the exactly-one-scope query.** The doc comment
  states the contract: exactly one scope applies. With `SessionId` set it returns that session's open
  polls, otherwise the event-wide open polls of `EventId`, with session-scoped polls excluded. Both are
  nullable (`EventId?`, `SessionId?`) so one message type serves both the event-wide
  board and the per-session live page. `UserId` is the token-bound caller, so each returned
  poll can surface that user's own vote. `[Rubric §9, API & Contract Design]`: one flexible read
  contract rather than two near-duplicate endpoints.
- **Walkthrough**: three positional members; the "which scope wins" decision is enforced by
  [GetOpenPollsHandler](#getopenpollshandler), not by the type.
- **Why it's built this way**: collapsing the two scopes into one nullable pair keeps every live
  surface calling a single handler; the handler, not the record, rejects the "neither scope" case, so
  the message stays a plain data carrier.
- **Where it's used**: constructed on the `GET /livepolls/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`) and handled by
  [GetOpenPollsHandler](#getopenpollshandler), which returns
  [LivePollResultsDTO](#livepollresultsdto) tallies.

### GetPollResultsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetPollResults` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsQuery.cs` · Level 0 · record

- **What it is**: the query for one poll's result tallies, with the caller's own vote, scoped to what
  that caller is allowed to see. A four-field `sealed record` over `PollId`, `UserId`, and the
  caller-rights pair.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by [GetPollResultsHandler](#getpollresultshandler).
- **Concept introduced, a read that scopes itself to the caller.** `[Rubric §11, Security]`. An
  attendee may read a poll only once it reached Open or Closed on a published event or session, while
  the BR-236 rights holders (holders of the `LiveManage` capability, which the Organizer role has by
  default, and a session's assigned speakers) keep the any-status view. The query therefore carries
  the caller-rights pair, `CallerSpeakerId?` and `CallerCanManageLive`, the same shape as
  [GetSessionManagePollsQuery](#getsessionmanagepollsquery). Both are bound from the token at the API
  edge, never from the request, exactly like [CastVoteCommand](#castvotecommand)'s `UserId`.
  `[Rubric §12, Performance & Scalability]`: the doc comment says the UI uses this query to refresh
  one card when a `poll.results-changed` channel event arrives. The pages do not work that way: they
  patch the card from the broadcast payload through
  [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch) and, when the payload cannot
  be applied, reload the open polls. The UI client has a `GetResultsAsync` method for this endpoint,
  but no page calls it.
- **Walkthrough**: four positional members, `PollId`, `UserId`, `CallerSpeakerId?`, and
  `CallerCanManageLive`, one per line.
- **Why it's built this way**: reading one poll by id is cheaper than
  re-listing every open poll, and the answer includes *this* caller's vote, which the shared broadcast
  deliberately omits. Carrying the caller's rights on the message (rather than deciding visibility at
  the controller edge) is what lets [GetPollResultsHandler](#getpollresultshandler) apply the same
  BR-236 rule the write paths already apply, in one place.
- **Where it's used**: constructed on the `GET /livepolls/{id}/results` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`), with the capability flag
  read through `CanManageLiveAsync()`, and handled by
  [GetPollResultsHandler](#getpollresultshandler).

### GetSessionManagePollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetSessionManagePolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsQuery.cs` · Level 0 · record

- **What it is**: the query behind the per-session moderation panel: all of one session's polls
  regardless of status. A `sealed record` over `SessionId` plus the caller-rights pair.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by
  [GetSessionManagePollsHandler](#getsessionmanagepollshandler).
- **Concept introduced, the authorization-gated read.** This is the read-side twin of the caller-rights
  shape [CloseLivePollCommand](#closelivepollcommand) introduces: it carries `CallerSpeakerId?`
  and `CallerCanManageLive` (the `LiveManage` capability flag the Organizer role holds by default) so the *handler* can apply BR-236 to a query. The doc comment spells
  out why: organizers see everything, and a speaker
  sees the polls of a session they are assigned to. `[Rubric §11, Security]`. The query carries its own
  caller facts because the rule is not a plain permission. In the CQRS pipeline
  ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)) the
  [AuthorizationQueryDecorator<TQuery, TResult>](group-05-cqrs-pipeline.md#authorizationquerydecoratortquery-tresult)
  can check a fixed permission, but it cannot know whether this speaker is assigned to this session,
  so the handler decides. Contrast [GetEventPollsQuery](#geteventpollsquery): its endpoint is gated by
  `[HasPermission(EngagementPermissions.LiveManage)]`, the query states the same permission through
  [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission), and it needs no caller fields.
- **Walkthrough**: three positional members, `SessionId` first, then the caller-rights pair. No methods.
- **Why it's built this way**: the controller's own doc comment is the rationale
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`): the `manage` endpoint is
  deliberately *not* behind the organizer-only `LiveManage` permission, because a role-based gate would
  answer a session's assigned speaker with a 403 they then have to work around. Moving the decision
  into the handler (where the Conference module's assigned-speaker list is reachable) makes the rule
  expressible.
- **Where it's used**: constructed on the `GET /livepolls/manage?sessionId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`) and handled by
  [GetSessionManagePollsHandler](#getsessionmanagepollshandler).

### OpenLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Open` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollCommand.cs` · Level 0 · record

- **What it is**: the command that opens a Draft poll for voting (BR-221/BR-223). A `sealed record`
  structurally identical to [CloseLivePollCommand](#closelivepollcommand): `PollId`, the caller-rights
  pair, and `RowVersion`.
- **Depends on**: [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute); handled by [OpenLivePollHandler](#openlivepollhandler).
- **Concept**: same caller-rights pair and same `If-Match` precondition as
  [CloseLivePollCommand](#closelivepollcommand) (see there for the BR-236 rule and ADR-035; the parameter docs are the same). What differs between open and close is
  the *handler's* behavior, not the message shape: open must additionally fetch and snapshot the live
  window.
- **Walkthrough**: four positional members, `PollId`, `CallerSpeakerId?`,
  `CallerCanManageLive` (the LiveManage capability flag, `engagement:live:manage`, which
  Organizer holds by default), `RowVersion`; no methods.
- **Why it's built this way**: keeping open and close as separate one-purpose commands (rather than a
  single "SetStatus" command) makes each transition's rights and side effects explicit and
  independently testable, which is the vertical-slice convention (`[Rubric §5, Vertical Slice]`).
- **Where it's used**: built by the open action in
  `MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`, inside the factory lambda that
  `HandleConditionalCommandAsync` feeds the required `If-Match` token, with the
  capability evaluated once beforehand, on an endpoint marked `[Idempotent]` and
  `[SupportsIfMatch]`; handled by [OpenLivePollHandler](#openlivepollhandler).

### CastVoteCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommandValidator.cs` · Level 1 · class

- **What it is**: the FluentValidation validator that shape-checks a
  [CastVoteCommand](#castvotecommand) before the handler runs. A `sealed class :
  AbstractValidator<CastVoteCommand>`.
- **Depends on**: `FluentValidation.AbstractValidator<T>` (NuGet, see
  [primer §3](00-primer.md#3-the-external-stack-bcl--nuget-external-level-0)) and the command it
  validates.
- **Concept introduced, structural validation in the pipeline.** `[Rubric §24, Forms, Validation & UX
  Safety]` (assesses whether input is validated before mutation, with actionable, coded errors). Per
  [ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html) the CQRS chain wraps
  a command handler with
  [ValidatingCommandDecorator<TCommand, TResult>](group-05-cqrs-pipeline.md#validatingcommanddecoratortcommand-tresult),
  which runs the registered validators before the handler, so a malformed command
  never reaches the domain. Each rule pairs a human message with a stable error code
  (`WithErrorCode`), which the localization edge keys on. This is *shape* validation only: the business
  rules (poll open, inside the live window, option belongs to the poll) live in the domain, on
  `LivePoll.CanAcceptVote` (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`), not here.
  `[Rubric §15, Best Practices & Code Quality]`: that split is what keeps a validator from slowly becoming a second,
  divergent copy of the invariants.
- **Walkthrough**: the parameterless constructor declares three
  `RuleFor(...).NotEqual(default(...))` chains, one per command field, each with a message and a code:
  `PollId` (code `LivePollVote.PollId.Required`), `OptionId` (code
  `LivePollVote.OptionId.Required`), and `UserId` (code `LivePollVote.UserId.Required`).
  `NotEqual(default(...))` is the idiomatic check for the identifier-type aliases, which are value
  types, so "missing" means "zero" rather than "null".
- **Why it's built this way**: FluentValidation validators are discovered by assembly scanning and run
  by the pipeline decorator, so "is the input well-formed" stays out of the handler (`[Rubric §5,
  Vertical Slice]` and `[Rubric §6, CQRS & Event-Driven Design]`). Note that the lifecycle commands in this unit
  ship *no* validator: [OpenLivePollCommand](#openlivepollcommand),
  [CloseLivePollCommand](#closelivepollcommand) and
  [DeleteLivePollCommand](#deletelivepollcommand) have nothing to shape-check beyond an id the route
  already bound, and their real guards are the domain transition plus the BR-236 rights check.
- **Where it's used**: resolved and run by the CQRS validating decorator ahead of
  [CastVoteHandler](#castvotehandler).

### CastVoteHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.CastVote` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs` · Level 10 · class

- **What it is**: the command handler that records (or changes) a vote on an open poll and answers with
  the fresh tallies. It broadcasts nothing itself: the `poll.results-changed` push is raised as a
  domain event and enqueued post-commit by
  [LivePollVoteChangedHandler](#livepollvotechangedhandler).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's one published-scope
  gate and verified-participant check), [LivePollResultsBuilder](#livepollresultsbuilder),
  the BCL `TimeProvider`,
  [IUniqueConstraintViolationDetector](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector),
  [IConcurrencyConflictDetector](group-07-persistence-ef-core.md#iconcurrencyconflictdetector),
  the static [ErasedUserGuard](group-22-engagement-module.md#eraseduserguard) called at the top of
  `HandleAsync`, and `ILogger<T>` (primary constructor); it implements
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  as `ICommandHandler<CastVoteCommand, Result<LivePollResultsDTO>>`, and it works over
  [LivePoll](#livepoll), [LivePollVote](#livepollvote), and
  [LivePollResultsDTO](#livepollresultsdto). Note two things that are *absent*: there is no live-channel
  dependency at all (neither publisher port nor
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue)), and unlike its
  lifecycle siblings this handler does **not** derive from
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype),
  because the aggregate it writes (the vote) is not the aggregate the command names (the poll).
- **Concept introduced, the one-active-vote soft-delete dance (BR-225/BR-135).** `[Rubric §8, Data
  Architecture]` (assesses how soft-delete coexists with uniqueness without duplicate rows). A user may
  vote and then change the vote; the invariant is at most one active vote per
  (poll, user), backed by a filtered unique index. The handler realizes that with a three-way branch
  in the private `ApplyVoteAsync`:
  - Load *all* rows for (poll, user) through the repository's
    `FindIncludingDeletedAsync`, whose contract returns a named tuple of `(Active,
    SoftDeleted)` collections
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`), so
    the soft-deleted row is visible without a caller having to remember an `ignoreQueryFilters` flag.
    The two heads are taken, and the load is tracked (`asTracking: true`) because
    the branch below mutates them.
  - If an active vote exists, `activeVote.ChangeOption(command.OptionId)` updates the row in
    place.
  - Else if a soft-deleted vote exists, `deletedVote.Reactivate(command.OptionId)` un-deletes
    and re-points it, rather than inserting a second row beside the dead one. No user action retracts
    a vote: the only code that soft-deletes one is the account-erasure handler
    [UserDeletedVotesHandler](#userdeletedvoteshandler), so this branch is a safeguard.
  - Else `LivePollVote.Create(...)` builds a fresh vote, `createResult.TryGetValue(out var vote)`
    unwraps it, and `AddAsync(vote, ...)` stages it.

  Every branch propagates its [Result](group-01-result-error-handling.md#result) failure rather than
  throwing, and a success carries a `bool` that is `true` only when a
  brand-new row was inserted, the one case a concurrent request can collide with on the
  unique index. The bookmark feature (BR-135) uses the
  same pattern.
- **Concept introduced, the concurrent first vote.** `[Rubric §29, Resilience & Business Continuity]`.
  Two requests from the same user can both see "no row" and both insert. The loser's
  `SaveChangesAsync` then fails on the filtered unique index, and the handler catches exactly
  that case with an exception filter: `applied.Value` (a fresh insert) and
  `uniqueConstraintViolationDetector.IsUniqueConstraintViolation(exception)`. It does not turn
  that into a 409: the caller has voted either way, so it logs at Debug level through
  `LogConcurrentFirstVote` and falls through to read fresh tallies that
  show the winning request's state. Any other exception still propagates.
- **Concept introduced, the concurrent re-vote (L205).** `[Rubric §29, Resilience & Business Continuity]`.
  The unique-index catch covers only a fresh insert. A re-vote (`ChangeOption`) or a reactivation updates
  a *tracked* row, so two overlapping requests by the same user (a quick A-B-C switch, a client retry)
  make one save lose the row's concurrency check. A second exception filter,
  `!applied.Value && concurrencyConflictDetector.IsConcurrencyConflict(exception)`, absorbs it
  as the same idempotent success: the caller has voted either way, it logs at Debug through
  `LogConcurrentReVote`, and the results are read fresh. The two filters
  are mutually exclusive on `applied.Value`, so each exception class is swallowed only for the write
  shape that can produce it.
- **Concept introduced, the erased-account guard (L207).** `[Rubric §11, Security]`. An erased account's
  still-valid token must not leave a vote under its id, so the first statement of `HandleAsync` calls `ErasedUserGuard.EnsureNotErasedAsync` and short-circuits with its failure before any
  poll is loaded.
- **Concept introduced, the verified-participant rule (S-ADC-identity-02).** `[Rubric §11, Security]`.
  Right after the erased-account guard, `liveScopeGate.EnsureVerifiedParticipantAsync(command.UserId,
  ...)` admits only an account with a linked ticket or a confirmed email.
  The gate's contract
  (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`) is to succeed for such an account (or
  when the rule is switched off) and otherwise fail with the forbidden
  `Engagement.VerifiedParticipantRequired` error, which this handler returns unchanged. The gate
  applies it to the live layer's writes only (a vote, an upvote, a question); reads never ask.
- **Concept introduced, the published-scope gate (L105).** `[Rubric §11, Security]`. The poll is loaded
  through `LoadPublishedPollAsync`, which returns a `Result<LivePoll>` rather than a
  nullable poll. A poll that does not exist and a poll whose scope is unpublished both fail with the
  same NotFound from `PollNotFound()`, so a poll on an
  unpublished event or session is indistinguishable from a poll that never existed. Whether the scope is published is not decided here: the handler asks
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) through
  `liveScopeGate.IsPublishedAsync(poll.EventId, poll.SessionId, ...)`, the same gate the
  other six published-scope sites of the live layer use, which reads the
  session's owning event for a session scope and the event otherwise, and memoizes Conference's answer
  per scope for 15 seconds
  ([LiveScopeMemo](group-22-engagement-module.md#livescopememo)).
- **Concept introduced, an unreadable published state is retryable, not NotFound.** `[Rubric §29,
  Resilience & Business Continuity]`. The gate gives one documented answer per case: a scope Conference refuses (NotFound or Invariant) reads as unpublished,
  so this handler answers NotFound; a Conference outage is the gate's `Unavailable()` error, a 503 the
  client may retry, never a 500 and never "does not exist", and never memoized (code
  `Engagement.LiveScopeUnavailable`); the caller's own cancellation
  propagates as a cancellation. `LoadPublishedPollAsync` returns a failed gate answer's errors
  unchanged, so a vote during a Conference outage is retryable instead
  of being told the poll does not exist. The NotFound answer for an
  unpublished scope is the rule [GetPollResultsHandler](#getpollresultshandler) applies, and the
  sibling listing [GetOpenPollsHandler](#getopenpollshandler) applies it too; both propagate the
  gate's 503 the same way (`GetPollResultsHandler` tests it with `LiveScopeGate.IsUnavailable`).
- **Concept introduced, the TOCTOU re-check.** `[Rubric §29, Resilience & Business Continuity]`. Between
  the eligibility check and the save, a concurrent close can commit. A rowversion conflict cannot catch
  that race, and the handler's own doc comment explains exactly why: casting a vote only
  inserts or updates a `LivePollVote` row and never touches the poll row, so the poll's concurrency
  token is never part of this unit of work. Instead `RecheckPollAcceptsVoteAsync` re-reads
  the poll fresh immediately before saving and re-runs `CanAcceptVote`. The
  comment is honest that a millisecond window remains and is accepted, since such a vote is
  indistinguishable from one cast just before the close.
- **Concept reinforced, broadcast privacy (BR-229), enforced one layer out.** `[Rubric §11, Security]`
  and `[Rubric §12, Performance]`. The command returns the caller's full tally *including* their own
  vote, while the fan-out payload must not leak one user's choice to every subscriber. Neither
  concern is settled here: the vote aggregate raises
  [LivePollVoteChanged](#livepollvotechanged), and
  [LivePollVoteChangedHandler](#livepollvotechangedhandler) rebuilds the tally with `userId: null` so
  `MyVoteOptionId` stays null
  (`MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`)
  before enqueueing.
  The domain event is dispatched only after the save, so
  the broadcast never describes a vote that did not persist (the command is not `ITransactional`, so
  that save is the commit). Each attendee page then patches its card from the payload and keeps its own
  vote marker (`preserveMyVote: true` in
  [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch)).
- **Walkthrough**: the erased-user guard; the verified-participant check; resolve the poll repository and load the published poll with its `Options`,
  no-tracking, through `LoadPublishedPollAsync`; unwrap it with
  `published.TryGetValue(out var poll)` and return its errors (NotFound or the gate's retryable 503)
  on failure; the domain gate
  `poll.CanAcceptVote(timeProvider.GetUtcNow().UtcDateTime, command.OptionId)`, which enforces
  open plus inside the snapshotted window plus option-belongs-to-poll
  (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`), with a short-circuit on failure; the three-way vote branch via `ApplyVoteAsync`; the TOCTOU re-check; `SaveChangesAsync` inside the concurrent-vote `try`/`catch`; a
  source-generated `LoggerMessage` at Information level,
  `[Rubric §13, Observability]`; then rebuild the caller's tallies through
  [LivePollResultsBuilder.BuildAsync](#livepollresultsbuilder) and return them.
- **Why it's built this way**: including soft-deleted rows in the lookup is what lets the
  handler reuse a dead row. The unique index would not catch the omission, because its filter covers
  active rows only: a plain insert would succeed and leave the dead row beside the new one. Moving the broadcast
  to the domain-event handler keeps a shared push from carrying anyone's individual vote *and* keeps it
  from ever describing a vote that never committed
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
- **Where it's used**: dispatched by the attendee vote endpoint
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`); shape-checked first by
  [CastVoteCommandValidator](#castvotecommandvalidator).

### CloseLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Close` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollHandler.cs` · Level 10 · class

- **What it is**: the command handler for the Open to Closed transition (BR-221). It authorizes the
  caller, drives the domain transition, and after the commit enqueues a `poll.closed` channel event
  best-effort for the off-request-path drain worker.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the
  Conference gRPC boundary),
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue), and
  `ILogger<T>`; it derives from
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  closed over `(CloseLivePollCommand, LivePoll, LivePollIdentifierType)`. It also uses
  [LivePollAuthorization](#livepollauthorization), [LivePoll](#livepoll),
  [LivePollChannel](#livepollchannel),
  [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem), and the BCL
  `System.Text.Json`.
- **Concept introduced, the write handler as a set of template-method hooks.** `[Rubric §2, Design
  Patterns]` and `[Rubric §15, Best Practices & Code Quality]`. This handler writes no `HandleAsync` at all. The base
  class owns the whole load-mutate-save workflow
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`) and
  the subclass fills in only what is specific to closing a poll:
  1. **`EntityId`** tells the base which key to load. The base resolves
     the repository and issues a by-id load using its `Includes` and `AsTracking` defaults (empty and `true`); a missing aggregate becomes
     `Error.NotFound` without a line of handler code.
  2. **`RowVersion`** hands the base `command.RowVersion`, and the base
     stamps it as the entity's original token before it calls `MutateAsync`, then touches the
     root's concurrency token just before the save, so a close decided
     against a stale view fails the save. The intent is spelled out both in the base and in the handler's own comment: 412 Precondition
     Failed instead of silent last-write-wins
     ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  3. **`MutateAsync`** is the only place the domain rule lives, and it
     is async precisely so a cross-service rights lookup fits inside it.
  4. **`LogMutated`** fires the module's own
     `[LoggerMessage]` partial after a successful save, `[Rubric §13, Observability &
     Operability]`. The template names the conference event `{ConferenceEventId}`, not `{EventId}`:
     Microsoft.Extensions.Logging stamps every entry with its own `EventId`, which overwrites a template
     property of that name, so the domain id would never reach the log store. The shared rule
     `LogTemplatesAvoidReservedPropertyNames` states that reason and fails the architecture tests
     on a reserved name
     (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs`),
     run through [NamingConventionTestsBase](group-29-testing-infrastructure.md#namingconventiontestsbase).
  5. **`OnMutatedAsync`** is the base's post-save hook for follow-up work such as enqueuing a broadcast; here it calls `EnqueueClosed`. The base's remarks
     explain when "post-save" also means "post-commit": only for a command that is not `ITransactional`, and [CloseLivePollCommand](#closelivepollcommand) does not implement it, so the save
     is the commit.

  The base runs them in exactly that order and skips both post-save hooks when the mutation failed or called `MutationContext.SkipSave`, and its `HandleAsync` flattens the workflow's
  `Result<LivePoll>` down to the bare `Result` this verb-style command answers with.
- **Concept, the cross-module rights lookup (L228).** `[Rubric §7, Microservices Readiness]`. Inside
  `MutateAsync` the handler starts from `SessionLiveInfo? sessionInfo = null` and fetches the
  session's live info only when the caller lacks the `LiveManage` capability and the poll is
  session-scoped (`!command.CallerCanManageLive && poll.SessionId is { } sessionId`). That call goes to
  Conference over the typed gRPC client `GetSessionLiveInfoAsync`, and its failure propagates
  verbatim. The comment states why the lookup is skipped for an organizer: it only
  decides a speaker's rights, and an organizer manages every poll without it, so a poll whose session
  was deleted or turned ineligible can still be closed. A single call to
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) then decides with whatever
  `sessionInfo` holds, passing `command.CallerCanManageLive` as the capability flag, and
  short-circuits on refusal: for an event-wide poll it is still `null`, so only a caller
  holding `LiveManage` (the Organizer role by default) passes
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs`). Engagement never reaches into Conference's tables,
  it asks across the boundary
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). Only after rights are
  settled does it return `poll.Close()`, which enforces "only an Open poll can close" and sets
  the status to `Closed` (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`). It raises no
  domain event, so the channel push below is the only broadcast this transition makes.
- **The best-effort guarantee (BR-229).** `[Rubric §29, Resilience & Business Continuity]`. There is no
  `try`/`catch` around the enqueue, and that is a property of the port rather than an oversight:
  `Enqueue` returns `void` and never rejects, so there is no failure for the handler to branch on. The doc comment on `EnqueueClosed` states the contract: the request never awaits the gRPC publish, so a
  hung Notification peer cannot stall the close, and under backpressure the queue discards the oldest
  pending broadcast and logs that. The live push is a transient convenience (SignalR fan-out,
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), not the source of truth:
  if Notification is momentarily unreachable, the close already committed and clients recover on their
  next fetch.
- **Walkthrough of `EnqueueClosed`**: build the channel key,
  `LivePollChannel.ForSession(sessionId)` for a session poll or `.ForEvent(poll.EventId)` for an
  event-wide one (the helpers at
  `MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs`); serialize a
  `LivePollClosedPayload(poll.Id, poll.EventId)` with `JsonSerializerOptions.Web`; hand a
  `LiveChannelPublishWorkItem` carrying that key, the `LivePollChannel.PollClosed` event name
  (`"poll.closed"`), and the payload to
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue).
- **Why it's built this way**: separating the durable state change (the poll's status, committed by the
  base's save) from the transient UI push (queued in process, forwarded to the hub by
  the [LiveChannelPublishProcessor](group-22-engagement-module.md#livechannelpublishprocessor) drain)
  keeps correctness *and* request latency independent of the real-time layer's availability
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html),
  [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)). Deriving from the shared
  base means the ADR-035 stamping, the NotFound mapping, and the "log and post-process only after a
  real save" ordering are decided once for the whole codebase, not re-typed per handler.
- **Where it's used**: dispatched by the `POST /livepolls/{id}/close` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`); a member of the
  poll-lifecycle family with [OpenLivePollHandler](#openlivepollhandler).

### GetOpenPollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetOpenPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetOpenPolls/GetOpenPollsHandler.cs` · Level 10 · class

- **What it is**: the read handler returning the open polls for a scope, with live tallies and the
  caller's own vote.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate), and
  [LivePollResultsBuilder](#livepollresultsbuilder); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetOpenPollsQuery, Result<IReadOnlyList<LivePollResultsDTO>>>` over
  [LivePoll](#livepoll), [LivePollStatus](#livepollstatus), and
  [LivePollResultsDTO](#livepollresultsdto).
- **Concept, in-handler scope validation.** `[Rubric §24, Forms, Validation & UX Safety]`. The query pipeline
  has a [ValidatingQueryDecorator<TQuery, TResult>](group-05-cqrs-pipeline.md#validatingquerydecoratortquery-tresult),
  but no validator exists for [GetOpenPollsQuery](#getopenpollsquery), so this handler opens by
  rejecting the "neither scope" case itself:
  if both `SessionId` and `EventId` are null it returns
  `Error.Validation(code: "LivePoll.Scope.Required", ...)`, a coded failure the API edge can
  map and localize like any other. It then picks the query shape by scope: session scope filters
  `p.SessionId == sessionId && p.Status == LivePollStatus.Open`, event scope filters
  `p.EventId == query.EventId && p.SessionId == null && p.Status == LivePollStatus.Open`.
  That `p.SessionId == null` clause is what BR-230's "session-scoped polls are excluded from the
  event-wide feed" means in code.
- **Concept, the published-scope gate (L105).** `[Rubric §11, Security]`. Before any poll is read, the
  handler asks [LiveScopeGate](group-22-engagement-module.md#livescopegate) whether the scope belongs
  to a published event, through
  `liveScopeGate.IsPublishedAsync(query.EventId.GetValueOrDefault(), query.SessionId, ...)`; the gate reads the session's owning event when `SessionId` is set, otherwise the event
  itself, and a scope Conference refuses reads as unpublished
  (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`). An unpublished scope answers an
  empty success list rather than an error, so the listing never confirms that an
  unpublished scope exists. A failed gate answer is different: a Conference
  outage propagates the gate's 503 rather than an empty list that would read as "no open
  polls". It is the same gate
  [GetPollResultsHandler](#getpollresultshandler) and
  [SubmitQuestionHandler](#submitquestionhandler) use, and the one
  [CastVoteHandler](#castvotehandler) applies before a vote.
- **Concept, the batched tally.** `[Rubric §12, Performance & Scalability]`. The whole listing's tallies
  are computed in a single call to
  [LivePollResultsBuilder.BuildManyAsync](#livepollresultsbuilder), not in a per-poll loop.
  The comment states the budget: three database queries total for the listing, the poll read plus the
  builder's two set-wide reads, never two per poll. Inside the builder those two reads are one grouped
  `COUNT` over every poll in the set
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs`) and, only when
  a caller is present, one read of that caller's votes across the same set. This is
  the handler where an N+1 would hurt most: it backs the page the whole room refreshes.
- **Walkthrough**: scope guard; published-scope gate,
  returning the gate's failure or an empty list for an unpublished scope;
  resolve the repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityQuerier<LivePoll, LivePollIdentifierType>`; scope-selected `GetAllAsync`
  eager-loading `Options` no-tracking; order by id and hand the whole set to
  `BuildManyAsync` with the caller's `UserId`; return the results.
- **Why it's built this way**: reusing [LivePollResultsBuilder](#livepollresultsbuilder) means the
  event-wide board, the session live page, and the post-vote response all compute tallies with the same code as the broadcast,
  so a pushed tally and a pulled one are counted by the same rules (`[Rubric §1, SOLID]`).
- **Where it's used**: dispatched by the `GET /livepolls/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`), which feeds the open-poll list of
  all three live pages ([HappeningNow](#happeningnow), [SessionLive](#sessionlive) and
  [PresenterView](#presenterview)).

### GetPollResultsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetPollResults` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs` · Level 10 · class

- **What it is**: the read handler returning one poll's live tallies with the caller's own vote, scoped
  to what that caller is allowed to see.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's one published-scope
  gate over Conference), and [LivePollResultsBuilder](#livepollresultsbuilder); it
  implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetPollResultsQuery, Result<LivePollResultsDTO>>` over
  [LivePoll](#livepoll), [LivePollResultsDTO](#livepollresultsdto), and
  [LivePollAuthorization](#livepollauthorization).
- **Concept**: the single-poll read. `[Rubric §12, Performance]`: it reads exactly one card rather than
  the whole open-poll list. No page calls it on a `poll.results-changed` push: the pages patch from
  the payload (see [GetPollResultsQuery](#getpollresultsquery)).
- **Concept introduced, the BR-236 visibility gate (SEC-ADC-27), converted to NOT FOUND.** `[Rubric
  §11, Security]`. The class doc comment states the scope: an attendee reads a poll that reached Open or Closed on a
  published event or session; holders of the `LiveManage` capability
  (the Organizer role by default) and a session's assigned speakers keep the any-status view including Draft. The published flag is the Conference module's
  fact, so `EnsureVisibleAsync` reads it through
  [LiveScopeGate](group-22-engagement-module.md#livescopegate): a session poll
  calls `liveScopeGate.GetSessionAsync` (whose facts also carry the assigned speakers the BR-236
  fallback needs), an event-wide poll calls `liveScopeGate.GetEventAsync`.
  Only the outage short-circuits: each branch tests `LiveScopeGate.IsUnavailable(...)` and returns the
  gate's 503 errors. A scope Conference refuses (NotFound or Invariant) is not
  an outage, so it reads as unpublished, with a `null` session info for the fallback, and only the rights fallback can still show that poll. `IsAudienceReadable` is
  the readable test (published and `Open` or `Closed`); a poll that fails it falls back to
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) through `EnsureManageRights`, passing `query.CallerCanManageLive` as the capability flag. The doc comment is
  explicit about why a denial maps to the same `NotFoundError()` as a missing poll: poll ids are sequential, so a distinct forbidden answer would turn this endpoint into an
  existence oracle over every unopened draft of the conference.
- **Walkthrough**: `ArgumentNullException.ThrowIfNull(query)`; resolve
  the repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityReader<LivePoll, LivePollIdentifierType>`;
  load the poll with `Options`, no-tracking; NotFound guard via `NotFoundError()`;
  the visibility gate, `EnsureVisibleAsync(poll, query, ...)`, whose failure short-circuits the
  same way; delegate the tally to
  [LivePollResultsBuilder.BuildAsync(poll, query.UserId, ...)](#livepollresultsbuilder) and
  return it. It applies no status filter beyond the gate, so
  the results of a Closed poll stay readable.
- **Why it's built this way**: the compact "load one, gate it, build the tally, return" shape shares its tally code
  ([LivePollResultsBuilder](#livepollresultsbuilder)) with [CastVoteHandler](#castvotehandler), and
  passing `query.UserId` (rather than `null`,
  as the broadcast path does) is exactly what makes this the *personalized* view of numbers the shared
  push deliberately depersonalizes. Reusing `LivePollAuthorization.EnsureCanManage` for the rights
  fallback rather than a second copy of BR-236 is what keeps the read and write paths from drifting
  apart.
- **Where it's used**: dispatched by the `GET /livepolls/{id}/results` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollVotingController.cs`).

### GetSessionManagePollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetSessionManagePolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetSessionManagePolls/GetSessionManagePollsHandler.cs` · Level 10 · class

- **What it is**: the read handler for the per-session moderation panel. It returns all of one session's
  polls (Draft, Open, and Closed) with their options, newest first, after enforcing the BR-236 rights
  rule itself.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice), and
  [LivePollDTOMapper](#livepolldtomapper); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetSessionManagePollsQuery, Result<IReadOnlyList<LivePollDTO>>>` and uses
  [LivePollAuthorization](#livepollauthorization), the static
  [LiveScopeGate](group-22-engagement-module.md#livescopegate)`.IsRefusal`, [LivePoll](#livepoll), and
  [LivePollDTO](#livepolldto).
- **Concept introduced, authorization on the read path.** `[Rubric §11, Security]` and `[Rubric §7,
  Microservices Readiness]`. This handler enforces its own rights
  rule, and its comment says why it has to reach across a module boundary to do it: the
  assigned-speaker list is the Conference module's fact. Unlike
  [CloseLivePollHandler](#closelivepollhandler) and
  [DeleteLivePollHandler](#deletelivepollhandler), it makes that lookup for every caller, a
  `LiveManage` holder included. The sequence is: `GetSessionLiveInfoAsync(query.SessionId, ...)`,
  whose failure goes back to any caller when it is not Conference's own refusal (an outage), then
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization) with the caller's capability flag
  (`query.CallerCanManageLive`), speaker claim, and the fetched session info,
  short-circuiting when the rights are missing, and last Conference's refusal of the session, passed on
  as given. A refused session has no speaker list, so only a `LiveManage` holder learns why it was
  refused; anyone else learns only that they are not authorized. The rule itself is small and shared: a caller holding the
  `LiveManage` capability (the Organizer role by default) passes unconditionally, a speaker passes when
  the session's `SpeakerIds` contains their claim, everyone else gets `Error.Forbidden` with the code
  `LivePoll.NotAuthorized`
  (`MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs`, decided by
  `CanManage`).
- **Concept, the read repository.** Once past the gate the handler asks for
  `GetReadRepository<LivePoll, LivePollIdentifierType>()`, as its
  sibling [GetEventPollsHandler](#geteventpollshandler) does. `[Rubric §8, Data Architecture]`: a query
  that holds only a read repository cannot write.
- **Walkthrough**: `ArgumentNullException.ThrowIfNull(query)`; the lookup and rights sequence above; `GetAllAsync([nameof(LivePoll.Options)], where: p => p.SessionId == query.SessionId,
  asTracking: false, ...)`; then the same ordering and projection as the event-wide list,
  `[.. polls.OrderByDescending(p => p.Id).Select(dtoMapper.MapToDTO)]`, with the comment
  spelling out that the match is intentional so both moderation surfaces agree.
- **Why it's built this way**: the class doc comment states the design decision plainly.
  Rights here follow BR-236 rather than the organizer-only `LiveManage` capability the event-wide manage
  list carries, so a speaker moderating their own session gets the real list instead of a 403 they have
  to work around. That is a case where a coarse role-based gate at the controller edge could not express
  the rule, and the handler is the only layer that can reach both the caller's claims (on the query)
  and the Conference-owned speaker assignment.
- **Where it's used**: dispatched by the `GET /livepolls/manage?sessionId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`), which deliberately carries no
  `[HasPermission]` attribute.

### DeleteLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Delete` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Delete/DeleteLivePollHandler.cs` · Level 10 · class (sealed)

- **What it is**: the poll delete use case: a mutate handler that enforces the BR-236 authoring rights,
  then runs the aggregate's own `Delete()`, loading the option collection the cascade has to see.
- **Depends on**:
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  (base, closed over [DeleteLivePollCommand](#deletelivepollcommand), [LivePoll](#livepoll) and `LivePollIdentifierType`), [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (forwarded to
  the base) and
  [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the
  cross-module read of a session's assigned speakers), and
  [LivePollAuthorization](#livepollauthorization) for the rights decision.
- **Concept introduced, rights check before the aggregate rule.** `[Rubric §11, Security]` assesses
  that authorization is enforced in the use case, not left to the endpoint. The base owns the workflow
  (load by id with `Includes`, return NotFound when missing, call `MutateAsync`, save on success; the
  same shared write workflow [CloseLivePollHandler](#closelivepollhandler) uses, see
  `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`).
  This handler supplies three members: `Includes`, `EntityId` and `MutateAsync`. `[Rubric §8, Data Architecture]` assesses whether a soft-delete leaves the store
  consistent, and the class comment names the failure mode `Includes` avoids:
  [LivePoll.Delete](#livepoll) cascades soft-delete to its owned options
  (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`), but only over the children **actually
  loaded**, so an unloaded collection would leave the option rows active under a soft-deleted poll.
  The comment adds that the results builder and exports could still reach those rows. Neither does: the
  builder reads options only through a loaded poll, and the soft-delete filter hides a deleted poll,
  while the user export reads votes and never options.
- **Walkthrough**
  - `Includes`: `[nameof(LivePoll.Options)]`, so the aggregate arrives with its options
    materialized.
  - `EntityId`: returns `command.PollId`, the key the base loads by.
  - `MutateAsync`: `sessionInfo` starts `null`. Only for a caller without the
    `LiveManage` capability on a session poll
    (`!command.CallerCanManageLive && poll.SessionId is { } sessionId`) does it
    read the session's live info through `GetSessionLiveInfoAsync`, returning the lookup's
    failure unchanged if that fails. The comment there gives the reason: the
    lookup only decides a speaker's rights, so an organizer can still delete a poll whose session was
    deleted or turned ineligible. An event-wide poll, or a caller holding `LiveManage`, passes `null`.
    It then calls `LivePollAuthorization.EnsureCanManage(command.CallerCanManageLive, command.CallerSpeakerId,
    sessionInfo, nameof(DeleteLivePollHandler))` and returns either that refusal or
    `poll.Delete()`.
  - No domain event is raised, by the handler or by [LivePoll.Delete](#livepoll), and nothing is
    broadcast. The BR-228 "close an open poll before deleting it" refusal lives in the aggregate's
    `Delete`
    (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`).
- **Why it's built this way**: the rights rule is shared with open and close through
  [LivePollAuthorization](#livepollauthorization), so one method decides a speaker's reach for every verb, while
  the delete rules that are *domain* rules stay on the aggregate. Subclassing the mutate base keeps the
  load-refuse-save workflow identical to the module's other lifecycle verbs.
- **Where it's used**: dispatched by
  [LivePollsController.DeleteAsync](#livepollscontroller)
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`), an endpoint with no
  `[HasPermission]` attribute because rights are the BR-236 rule this handler enforces, as
  `ICommandHandler<DeleteLivePollCommand, Result>`.

### OpenLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Open` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollHandler.cs` · Level 10 · class

- **What it is**: the command handler for the Draft to Open transition. It authorizes the caller,
  fetches the live window from Conference and snapshots it onto the poll, and after the commit enqueues
  `poll.opened` best-effort.
- **Depends on**: the same set as [CloseLivePollHandler](#closelivepollhandler), including
  [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue), plus a BCL
  `TimeProvider` for the current instant; it derives from the same
  [MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype)
  closed over `(OpenLivePollCommand, LivePoll, LivePollIdentifierType)`.
- **Concept introduced, snapshotting a cross-service window to avoid per-vote chatter.** `[Rubric §12,
  Performance & Scalability]` and `[Rubric §7, Microservices Readiness]`. This handler overrides the
  same four hooks as [CloseLivePollHandler](#closelivepollhandler) (`EntityId`, `RowVersion`, `LogMutated`, `OnMutatedAsync`), with one added responsibility inside
  `MutateAsync`: before opening, it resolves the live window. For a session poll it reuses the
  `SessionLiveInfo` it already fetched for authorization (unwrapped by a `TryGetValue` guard), reading `LiveWindowStartUtc` and `LiveWindowEndUtc` off it; for an event-wide
  poll it authorizes first and then makes a different gRPC call, `GetEventLiveInfoAsync(poll.EventId, ...)`, unwrapping it the same way and reading the window off that. It then
  returns `poll.Open(timeProvider.GetUtcNow().UtcDateTime, windowStartUtc, windowEndUtc)`. Inside
  the domain, `Open` refuses a poll that is not Draft or an instant outside the window, then stores the
  live-window end on the poll (`MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`), so that
  afterwards `CanAcceptVote` checks every vote against the window locally. The published-scope half of
  the vote check still asks Conference, through
  [LiveScopeGate](group-22-engagement-module.md#livescopegate), which reuses an answer for 15 seconds
  per scope. That is the performance point: the highest-frequency operation in the layer does not pay
  one Conference call per vote.
- **Walkthrough**: the base runs load, NotFound guard, and ADR-035 rowversion stamping before `MutateAsync` runs, fed by `EntityId` and
  `RowVersion`. `MutateAsync` declares the two window
  locals, branches on `poll.SessionId`, and in each arm authorizes through
  [LivePollAuthorization.EnsureCanManage](#livepollauthorization), passing `command.CallerCanManageLive`
  and `command.CallerSpeakerId` (the event arm passes `sessionInfo: null`, so only the LiveManage capability can pass) before it reads the window. The session arm
  makes its Conference lookup for every caller, because the window comes from it. The method ends with the domain call, whose
  failure the base turns into the handler's failure without saving. After the commit the base calls `LogMutated` (the
  `[LoggerMessage]` partial, whose template uses `{ConferenceEventId}` for the reason given
  in [CloseLivePollHandler](#closelivepollhandler)) and then `OnMutatedAsync`, which calls
  `EnqueueOpened`: same channel-key choice as the close path, but the payload
  is a `LivePollOpenedPayload(poll.Id, poll.EventId, poll.Question)`, carrying the question so
  [LiveEventListener](group-22-engagement-module.md#liveeventlistener) can name the new poll in its
  toast without a fetch. That listener joins only the event channel, so a session poll raises no toast;
  the live pages reload their open polls instead. The payload is published under the
  `LivePollChannel.PollOpened` event name (`"poll.opened"`). As with the close path there is no
  swallow-and-log guard, because the enqueue never rejects.
- **Why it's built this way**: snapshotting the window end at Open is business rule BR-223. It keeps the window check
  on the hot vote path local, at the accepted cost that a window changed after the open is not reflected
  on an already-open poll.
- **Caveats**: the session arm reuses the `SessionLiveInfo` fetched for the rights check and the event
  arm issues a separate `GetEventLiveInfoAsync`, so either kind of open costs one gRPC call. The two
  sources give the same window: Conference computes both from the owning event's dates and time zone
  (`EventLiveValidationService.ComputeLiveWindowUtc`).
- **Where it's used**: dispatched by the `POST /livepolls/{id}/open` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`); paired with
  [CloseLivePollHandler](#closelivepollhandler).

### GetModerationQueueQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetModerationQueue` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueQuery.cs` · Level 0 · record

- **What it is**: the read message behind the moderator's Q&A queue for one session. It asks for a session's questions in **every** status (BR-236) and carries the caller's rights alongside the target, as a `sealed record` with three positional members.
- **Depends on**: the identifier aliases `SessionIdentifierType` and `SpeakerIdentifierType?`, the per-module `global using` aliases introduced in the [primer](00-primer.md#2-architectural-styles-this-codebase-commits-to). The record carries [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute), whose reason states that the handler decides the rights. It is answered by [GetModerationQueueHandler](#getmoderationqueuehandler) through the read side of the CQRS pipeline ([IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)).
- **Concept introduced**: **carrying the caller's authorization facts on the message instead of resolving them in the handler.** The two extra members are not filters, they are the inputs to a rights check: `CallerSpeakerId` is the caller's `speaker_id` claim when present, and `CallerCanManageLive` says whether the caller holds the LiveManage capability (`engagement:live:manage`), which Organizer holds by default. Both are bound at the API edge: the controller evaluates the capability through `LiveCallerRights.CanManageLiveAsync`, the same `perm:` policy a `[HasPermission]` endpoint uses, so role grants, stored grants and permission claims all count (`MMCA.ADC.Engagement.API/Authorization/LiveCallerRights.cs`). The handler therefore never reaches for ambient `HttpContext` state. `[Rubric §11, Security]` assesses whether identity is derived from a trustworthy source; both rights inputs come from the authenticated principal in [SessionQuestionsController](#sessionquestionscontroller) rather than from the request body, so a client cannot self-declare the manage right. `[Rubric §14, Testability]` assesses how easily a unit can be exercised; because the rights inputs are message fields, a unit test sets each one as a plain constructor argument with no auth stack to stand up (every branch also needs a stubbed Conference lookup, which the handler reads before the rights check).
- **Walkthrough**: `SessionId` selects the session; `CallerSpeakerId` is the nullable speaker claim; `CallerCanManageLive` is the capability flag. Positional record members are `init`-only, so the query is immutable once built.
- **Why it's built this way**: the moderation view is a different projection of the same table than the attendee view, with a different audience, so it gets its own message rather than a `bool includeAll` flag on [GetSessionQuestionsQuery](#getsessionquestionsquery). Two messages keep each read's authorization contract explicit.
- **Where it's used**: constructed in [SessionQuestionsController](#sessionquestionscontroller) on the `GET /SessionQuestions/moderation` route (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs`) and dispatched to [GetModerationQueueHandler](#getmoderationqueuehandler).

### GetSessionQuestionsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetSessionQuestions` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsQuery.cs` · Level 0 · record

- **What it is**: the read message for the attendee view of a session's Q&A. It asks for one session's questions from the calling user's perspective, as a `sealed record` with two positional members.
- **Depends on**: the aliases `SessionIdentifierType` and `UserIdentifierType`, and [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute), which the record carries because any signed-in attendee may read. It is answered by [GetSessionQuestionsHandler](#getsessionquestionshandler).
- **Concept introduced**: the **caller-scoped read**. The same session yields a different result set per caller: the handler returns the Approved questions plus *the caller's own* submissions the ranked Approved slice did not return (Pending, Dismissed, or an Approved one ranked below the cap), so authors can track their submissions. The XML summary is careful about provenance: that visibility split is a contract of this read rather than a numbered business rule, because BR-238 covers anonymity only. Carrying `UserId` in the message rather than reading ambient context inside the handler keeps the read pure and testable. `[Rubric §6, CQRS and Event-Driven]` assesses whether reads and writes are cleanly separated; this record is a read message with no mutation surface and no handler-side state. `[Rubric §11, Security]` assesses data scoping; `UserId` is not a client-supplied field: the controller takes it from `currentUserService.RequireUserId(...)` and refuses a caller with no user id as forbidden before building the query (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs`), so a user cannot request another user's private submissions.
- **Walkthrough**: `SessionId` selects the session; `UserId` scopes both the caller's own rows and the `MyUpvote`/`IsMine` flags. Both members are `init`-only.
- **Why it's built this way**: a per-caller read cannot be output-cached the way the anonymous Conference reads are, so it is modeled as a plain live query; two fields are the minimum needed to express "this session, as seen by this user."
- **Where it's used**: constructed in [SessionQuestionsController](#sessionquestionscontroller) on the `GET /SessionQuestions` route (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs`) and dispatched to [GetSessionQuestionsHandler](#getsessionquestionshandler) behind the session live Q&A panel and the [PresenterView](#presenterview) projector page.

### SubmitQuestionCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommand.cs` · Level 0 · record

- **What it is**: the write message for asking a question in a live session (BR-231/BR-233). A `sealed record` with three positional members.
- **Depends on**: the aliases `SessionIdentifierType` and `UserIdentifierType` plus a `string Text` payload, and [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute), which the record carries. Consumed by [SubmitQuestionCommandValidator](#submitquestioncommandvalidator) and [SubmitQuestionHandler](#submitquestionhandler).
- **Concept introduced**: the first Q&A **command message**, and with it the trust boundary the XML summary states outright: `UserId` is bound from the caller's token at the API edge, **never** from the request body. The controller builds the command from the authenticated principal (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs`), so a client cannot post as another author. `[Rubric §11, Security]` assesses trust boundaries around identity; the author id is deliberately kept off the client-controlled surface. `[Rubric §6, CQRS and Event-Driven]` assesses read/write separation; this is a mutation message that flows through the command decorator pipeline (see [group-05](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)). It does not carry [ITransactional](group-05-cqrs-pipeline.md#itransactional), so the transactional decorator passes it through and the handler's own save is the unit of work.
- **Walkthrough**: `SessionId` is the target session; `Text` is the question body, documented as 1 to 500 characters per BR-231 but enforced by the validator and the domain, not by the record; `UserId` is the token-bound author.
- **Why it's built this way**: length and presence rules live in a FluentValidation validator so the message stays a plain data carrier and the rules run in the pipeline's validating stage, before the handler makes a cross-service lookup or touches the database.
- **Where it's used**: validated by [SubmitQuestionCommandValidator](#submitquestioncommandvalidator), handled by [SubmitQuestionHandler](#submitquestionhandler), dispatched from the `POST /SessionQuestions` route of [SessionQuestionsController](#sessionquestionscontroller).

### ToggleUpvoteCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteCommand.cs` · Level 0 · record

- **What it is**: the write message that sets or clears the caller's upvote on a session question (BR-235/BR-237). A `sealed record` with three positional members.
- **Depends on**: `SessionQuestionIdentifierType` (the question being voted on), `UserIdentifierType`, a `bool Upvote` intent flag, and [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute), which the record carries. Consumed by [ToggleUpvoteCommandValidator](#toggleupvotecommandvalidator) and [ToggleUpvoteHandler](#toggleupvotehandler).
- **Concept introduced**: the **explicit desired-state toggle**. Instead of separate "add upvote" and "remove upvote" commands, one command carries a `bool` naming the state the caller wants to end up in, and the summary makes the idempotency contract explicit: "Toggling to a state the caller is already in is a no-op success". That shape lets a flaky mobile client retry safely, since the second identical tap changes nothing and still returns success (the no-op branches of `ApplyUpvoteAsync` and `RemoveUpvote` in the handler are where the contract is honored). As with the other write messages, `UserId` is token-bound, never from the body. `[Rubric §9, API and Contract Design]` assesses whether a contract is safe to call twice; the desired-state design makes the operation naturally idempotent without a request id. `[Rubric §11, Security]` again: the voter identity is not client-supplied.
- **Walkthrough**: `QuestionId` targets the question; `UserId` is the token-bound voter; `Upvote` is `true` to upvote and `false` to remove.
- **Why it's built this way**: one command serves both upvote routes, so the two verbs share one validator and one handler, and it pushes the "already in that state" branch into the handler where the [SessionQuestionUpvote](#sessionquestionupvote) soft-delete and reactivate dance already lives.
- **Where it's used**: validated by [ToggleUpvoteCommandValidator](#toggleupvotecommandvalidator), handled by [ToggleUpvoteHandler](#toggleupvotehandler), dispatched from the `POST /SessionQuestions/{id}/upvotes` (set) and `DELETE /SessionQuestions/{id}/upvotes` (withdraw) routes of [SessionQuestionsController](#sessionquestionscontroller) (`MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs`), both of which build the command in `ToggleUpvoteAsync`.

### ToggleUpvoteCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteCommandValidator.cs` · Level 1 · class

- **What it is**: the FluentValidation rule set for [ToggleUpvoteCommand](#toggleupvotecommand), run before the handler by the validating decorator. A `sealed class` extending `AbstractValidator<ToggleUpvoteCommand>`.
- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet) and the identifier aliases the rules compare against. It is discovered by assembly scanning and invoked by the validating stage of the command pipeline (see [group-06](group-06-validation.md) and [group-05](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)).
- **Concept introduced**: the two-part message convention the live-layer validators follow. Each rule attaches both a human `WithMessage` and a machine `WithErrorCode`, and the codes are namespaced by feature: `SessionQuestionUpvote.QuestionId.Required` and `SessionQuestionUpvote.UserId.Required`. A client can key on the stable code instead of the prose; the validator's own tests assert only which property failed. `[Rubric §24, Forms/Validation/UX Safety]` assesses whether input is rejected structurally and legibly; the paired message and code do both. `[Rubric §6, CQRS and Event-Driven]` assesses pipeline discipline; validation is a decorator concern here, not hand-rolled inside the handler.
- **Walkthrough**: the constructor declares exactly two rules. `QuestionId` must not equal `default(SessionQuestionIdentifierType)` and `UserId` must not equal `default(UserIdentifierType)`. Both are structural presence guards. The behavioral rules (an author cannot upvote their own question, the question must be Approved, the live window must still be open) deliberately live in [ToggleUpvoteHandler](#toggleupvotehandler) and on the [SessionQuestion](#sessionquestion) aggregate, because they need loaded state a validator does not have.
- **Why it's built this way**: cheap stateless guards run first so a malformed command never reaches a repository; anything that needs the persisted question is left to the handler.
- **Where it's used**: resolved and executed by the validating command decorator for [ToggleUpvoteCommand](#toggleupvotecommand).

### SubmitQuestionCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommandValidator.cs` · Level 7 · class

- **What it is**: the FluentValidation rule set for [SubmitQuestionCommand](#submitquestioncommand) (BR-231). A `sealed class` extending `AbstractValidator<SubmitQuestionCommand>`.
- **Depends on**: FluentValidation's `AbstractValidator<T>` (NuGet) and, notably, the domain type [SessionQuestionInvariants](#sessionquestioninvariants) from `MMCA.ADC.Engagement.Domain.SessionQuestions`.
- **Concept introduced**: **one number, one home.** The text-length rule does not hardcode 500. It reads `SessionQuestionInvariants.TextMaxLength` both for the `MaximumLength(...)` call and for the interpolated message, and that constant is itself an alias of `SessionQuestionDTO.TextMaxLength` (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs`), where the literal `500` is declared once in the Shared layer that the UI, the application validator, and the domain factory can all reach (`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs`). Application-layer validation and the domain's `SessionQuestionInvariants.EnsureTextIsValid` therefore enforce the same bound from one constant. `[Rubric §4, DDD]` assesses whether rules belong to the domain; the rule is the domain invariant, its number is declared on the Shared DTO, and the validator only references it. `[Rubric §15, Best Practices & Code Quality]` assesses duplication of business constants; the chain from DTO to invariant to validator means changing the cap is a one-line edit.
- **Walkthrough**: three rules in the constructor. `SessionId` must not be `default`, code `SessionQuestion.SessionId.Required`. `Text` must be `NotEmpty` (code `SessionQuestion.Text.Required`) and within `SessionQuestionInvariants.TextMaxLength` (code `SessionQuestion.Text.Invalid`), with the "1-N characters" message built from the same constant. `UserId` must not be `default`, code `SessionQuestion.UserId.Required`.
- **Why it's built this way**: the presence checks fail fast, before [SubmitQuestionHandler](#submitquestionhandler) spends a cross-service gRPC call resolving the session; reading the max length from the domain constant keeps the validator honest if the business limit moves.
- **Where it's used**: executed by the validating command decorator ahead of [SubmitQuestionHandler](#submitquestionhandler).

### ToggleUpvoteHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.ToggleUpvote` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/ToggleUpvote/ToggleUpvoteHandler.cs` · Level 9 · class

- **What it is**: the command handler that applies an upvote toggle, enforces the Q&A upvote rules, and returns the fresh active-upvote count. It broadcasts nothing itself: the `question.upvote-changed` push (count only, BR-238) is raised as a domain event by the aggregate and enqueued post-commit by [SessionQuestionUpvoteChangedHandler](#sessionquestionupvotechangedhandler). A `sealed partial class` implementing [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) as `ICommandHandler<ToggleUpvoteCommand, Result<int>>`.
- **Depends on**: six primary-constructor parameters: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) for repositories, [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the Engagement-side gate over the Conference cross-module lookup) for the verified-participant rule and the published-scope gate, `TimeProvider` (BCL) for a testable clock, [IUniqueConstraintViolationDetector](group-07-persistence-ef-core.md#iuniqueconstraintviolationdetector) to recognize a lost unique-index race, [IConcurrencyConflictDetector](group-07-persistence-ef-core.md#iconcurrencyconflictdetector) to recognize a lost row-version race, and `ILogger<ToggleUpvoteHandler>`. Note what is absent: no live-channel dependency at all, neither [ILiveChannelPublisher](group-10-notifications.md#ilivechannelpublisher) nor the [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue) that its sibling [SubmitQuestionHandler](#submitquestionhandler) takes. It works with the [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) aggregates and returns [Error](group-01-result-error-handling.md#error) failures through [Result](group-01-result-error-handling.md#result).
- **Concept introduced**: the **soft-delete and reactivate toggle behind a filtered unique index**, called the BR-135 dance in the summary. A user may hold at most one *active* upvote per question (BR-235). Un-upvoting soft-deletes the row instead of hard-deleting it, and a later re-upvote reactivates that same row rather than inserting a second one, which the filtered index would accept and which would leave one more dead row per toggle. That is why the load uses the repository's resurrection read, `FindIncludingDeletedAsync`, which returns the matching rows already partitioned into active and soft-deleted in one round trip (contract at `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`). `[Rubric §8, Data Architecture]` assesses soft-delete discipline and uniqueness; reactivation plus the filtered index keep at most one live vote without churning keys (see [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)). `[Rubric §12, Performance and Scalability]` assesses hot-path write cost; upvotes never touch the question row, so a popular question does not serialize its voters behind one rowversion.
- **Walkthrough**: first run the caller checks through the private helper `EnsureCallerMayWriteAsync` and return its failure. The helper calls [ErasedUserGuard](group-22-engagement-module.md#eraseduserguard)`.EnsureNotErasedAsync(...)`, so an erased account's still-valid token cannot leave an upvote under its id (L207), and for an upvote-on only it then applies the verified-participant rule through `LiveScopeGate.EnsureVerifiedParticipantAsync` (S-ADC-identity-02), which refuses an account with neither a linked ticket nor a confirmed email with the forbidden `Engagement.VerifiedParticipantRequired` error (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`); removing an upvote stays open to every caller that is not erased. Then load the question untracked by id and fail with `Error.NotFound` when missing. Refuse an upvote on the caller's own question by comparing `question.UserId` with the caller, returning `Error.Invariant` code `SessionQuestionUpvote.OwnQuestion` (the check runs before the branch on intent, so a removal on an own question is refused too); this is a rule BR-235 states, although the class summary and the inline comment both say no business rule does. Take the upvote repository and run the resurrection read for `(question, user)` **with tracking** so a reactivation actually saves, then pick the first of each partition. Branch on intent: `ApplyUpvoteAsync` for `Upvote == true`, `RemoveUpvote` otherwise, propagating any failure. `ApplyUpvoteAsync` returns a no-op success when an active row already exists, otherwise checks BR-237 through the aggregate's `question.CanAcceptUpvote(nowUtc)` (which rejects a non-Approved question or one past its snapshotted `LiveWindowEndUtc`, `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs`). It then applies the published-scope gate (L105) that mirrors [SubmitQuestionHandler](#submitquestionhandler): `liveScopeGate.IsPublishedAsync(default, question.SessionId, ...)` answers a session scope by its owning event and reads a scope Conference refuses as unpublished. A gate failure is only ever the outage, the retryable 503 with code `Engagement.LiveScopeUnavailable`, and is propagated; an unpublished session answers `Error.NotFound`, like a question that does not exist. The two answers are close but not identical: the error's target is `QuestionId` here and `SessionQuestion` for a missing row, and Problem Details carries the target. The own-question and BR-237 checks also run before the gate, so a question that fails one of them gets that refusal even when its session is unpublished. Finally it either `Reactivate()`s the soft-deleted row or creates a new one through `SessionQuestionUpvote.Create(...)`, unwraps it with `TryGetValue` (propagating a factory failure), and adds it. `RemoveUpvote` soft-deletes the active row via `Delete()` or no-ops; like the eligibility re-check and the verified-participant rule, the published gate sits only on the upvote-on path, so withdrawing stays allowed. Only when something actually changed does the handler save through `SaveUpvoteAsync` and log, and the upvote-on path first re-checks eligibility; removing an upvote deliberately skips the re-check so a voter can still withdraw after a dismissal or after the window closes, because BR-237 restricts upvoting only. `SaveUpvoteAsync` wraps `SaveChangesAsync` and classifies the save into three shapes: a first insert (upvote on, no active and no soft-deleted row), a reactivation (upvote on, no active row, a soft-deleted row exists), and a removal (upvote off, an active row exists). Each shape has its own `catch ... when` filter that absorbs only its own lost race and logs it at Debug: a first insert absorbs a unique-constraint violation; a reactivation absorbs either a concurrency conflict or a unique-constraint violation through the helper `IsLostReactivationRace`; a removal absorbs a concurrency conflict. Finally the handler recomputes the count with `CountAsync` filtered on `SessionQuestionId` alone, relying on the global soft-delete query filter to exclude withdrawn votes, and returns `Result.Success(upvoteCount)`.
- **Why it's built this way**: three same-user concurrency cases are absorbed, each only in its own shape. A concurrent first upvote by the same user (two taps, two requests) can lose the filtered unique index to the other request; a concurrent re-upvote after a removal can lose the concurrency check on the soft-deleted row both requests reactivated (or the unique index); and two concurrent un-upvotes both soft-delete the one active row, so the second save fails the row's concurrency check. The doc comment explains why none of these is a 409: the caller's intent is satisfied either way (upvoted, or the idempotent no-op the toggle promises under BR-235), and the count read that follows reports the state the winning request produced. Each filter is gated on the shape, so any other save failure still throws. The fourth case is the moderator race: `RecheckQuestionAcceptsUpvoteAsync` exists because of a race a rowversion cannot catch, and the doc comment says so precisely: the upvote only inserts or updates a `SessionQuestionUpvote` row and never touches the question row, so the question's concurrency token is never part of this unit of work. A moderator's dismissal committing between the first eligibility check and the save would otherwise slip through, so the handler re-reads the question fresh immediately before saving. A millisecond residue remains and is explicitly accepted: such an upvote is indistinguishable from one cast just before the dismissal. This handler does not publish, for two reasons an inline comment records: publishing here would await a gRPC call on the request path, and it could announce an upvote that a later rollback discards. Only the first applies to the command as it stands: [ToggleUpvoteCommand](#toggleupvotecommand) is not [ITransactional](group-05-cqrs-pipeline.md#itransactional), so the handler's own save is the commit and nothing rolls it back afterwards. `TimeProvider` injection makes the live-window check deterministic under test. See [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) for the live-channel transport the downstream event uses.
- **Where it's used**: dispatched by [SessionQuestionsController](#sessionquestionscontroller) when an attendee taps upvote; the returned `int` updates the caller's own UI immediately, while the post-commit [SessionQuestionUpvoteChanged](#sessionquestionupvotechanged) domain event carries the count-only broadcast to everyone else.
- **Caveats / not-in-source**: the filtered unique index that allows one active upvote per user and question is declared in [SessionQuestionUpvoteConfiguration](group-22-engagement-module.md#sessionquestionupvoteconfiguration), not in this handler.

### GetModerationQueueHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetModerationQueue` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueHandler.cs` · Level 9 · class

- **What it is**: the query handler behind the moderation queue. It returns a session's questions in every status, Pending first, to callers holding the LiveManage capability (Organizer by default) and to the session's assigned speakers (BR-236). A `sealed class` implementing [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) as `IQueryHandler<GetModerationQueueQuery, Result<IReadOnlyList<SessionQuestionDTO>>>`.
- **Depends on**: four primary-constructor parameters: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) (the abstraction that keeps the EF Core `ToListAsync` extension out of the Application layer), [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) (the Conference cross-module contract), and [SessionQuestionViewBuilder](#sessionquestionviewbuilder). It also uses the module-internal [LivePollAuthorization](#livepollauthorization) helper and the static [LiveScopeGate](group-22-engagement-module.md#livescopegate)`.IsRefusal`, and projects to [SessionQuestionDTO](#sessionquestiondto).
- **Concept introduced**: **authorization that depends on data another service owns.** Engagement cannot answer "is this caller a speaker on this session" by itself: the speaker assignment lives in Conference. So the handler first fetches [SessionLiveInfo](group-17-conference-domain.md#sessionliveinfo) over the cross-module contract and then hands the caller's rights (`query.CallerCanManageLive` and `query.CallerSpeakerId`) plus that remote fact to `LivePollAuthorization.EnsureCanModerateQuestions`, which applies the same private `CanManage` rule as the poll path (a caller holding the LiveManage capability passes outright, otherwise the caller's speaker id must appear in `sessionInfo.SpeakerIds`; see `MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs`) but fails with `Error.Forbidden` code `SessionQuestion.NotAuthorized` and a question-specific message, so a speaker is not told they cannot manage a poll. Sharing the `CanManage` rule with the live-poll use cases means one BR-236 rule, one implementation. `[Rubric §7, Microservices Readiness]` assesses whether modules respect ownership across a process boundary; the speaker list is fetched, never joined (see [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). `[Rubric §11, Security]` assesses authorization placement; the check runs in the application layer before any data is read, so a forbidden caller never sees a row.
- **Walkthrough**: fetch the session's live facts, and return a failure that is not Conference's own refusal (an outage) to any caller. Run the rights check and short-circuit on failure. Then return Conference's refusal, which is how the Conference-owned session eligibility rules apply: a refused session has no speaker list, so only a LiveManage holder gets that far and learns the reason, and anyone else learns only that they are not authorized. Take the question repository and compose an untracked query filtered to the session, ordered by `Status` ascending then `Id` **descending**, capped at `MaxReturnedQuestions`; the cap is a public `const int` of 200, a server-side bound so a flooded session cannot return an unbounded payload. Descending id is deliberate, as the inline comment explains: the cap keeps every Pending row first, then the newest Approved rows (the ones just auto-approved under BR-233), then the newest Dismissed rows if room remains, because capping oldest-first would hide exactly the questions a moderator most needs to act on. Build DTOs through the shared view builder with `callerUserId: null`, because `MyUpvote` and `IsMine` are not meaningful in a moderation view, and the builder skips the caller-scoped upvote query entirely when the caller is null (`MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs`). Re-sort the DTOs by `Status` then `Id` ascending so the queue reads Pending, Approved, Dismissed in [QuestionStatus](#questionstatus) declaration order, oldest first within each status, and return them.
- **Why it's built this way**: the ordering rides the enum's numeric values rather than a hand-written comparator, so the enum's member values are load-bearing (`MMCA.ADC.Engagement.Shared/SessionQuestions/QuestionStatus.cs`). The re-sort after building is what restores oldest first within each status, since the read is newest first within a status and the builder preserves input order rather than imposing one.
- **Where it's used**: dispatched from `GET /SessionQuestions/moderation` in [SessionQuestionsController](#sessionquestionscontroller) for [GetModerationQueueQuery](#getmoderationqueuequery); the moderator UI turns the result into the approve, dismiss, and answered actions handled by [ModerateQuestionHandler](#moderatequestionhandler).
- **Caveats / not-in-source**: the query orders and caps in the database but does not paginate; a session with more than 200 questions silently returns 200 rows chosen by status and then newest id, so the rows dropped first are the oldest Dismissed ones, then the oldest Approved ones.

### GetSessionQuestionsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.GetSessionQuestions` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsHandler.cs` · Level 9 · class

- **What it is**: the query handler for the attendee view of a session's questions: the most upvoted Approved questions (at most 200), followed by the caller's newest other questions (at most 25) that the ranked slice did not return (any status, so a fresh approved one is not lost). A `sealed class` implementing [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) as `IQueryHandler<GetSessionQuestionsQuery, Result<IReadOnlyList<SessionQuestionDTO>>>`.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the Engagement-side gate over the Conference cross-module lookup, used for the published-scope gate), [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor), and [SessionQuestionViewBuilder](#sessionquestionviewbuilder). It reads the [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) tables, and returns [SessionQuestionDTO](#sessionquestiondto) rows, filtering on [QuestionStatus](#questionstatus).
- **Concept introduced**: **two separate server-side budgets instead of one shared cap**, and **ranking in the database before the cap applies**. Both are defended in the class summary. The read returns at most `MaxReturnedQuestions` Approved questions (a `const int` of 200) plus at most `MaxReturnedOwnQuestions` of the caller's own questions beyond the ranked slice (a `const int` of 25). A single shared budget filled by oldest id would let a flood of low-value questions push both the most upvoted question and the caller's own newest submission out of the payload. The ranking is a correlated `COUNT` subquery over the upvote table rather than a navigation, because [SessionQuestion](#sessionquestion) and [SessionQuestionUpvote](#sessionquestionupvote) are deliberately separate aggregates with no navigation between them; the comment notes the subquery seeks the `SessionQuestionId` index and that the global soft-delete filter keeps withdrawn upvotes out of the count without an explicit predicate. `[Rubric §12, Performance and Scalability]` assesses whether a hot read stays bounded and pushes work to the database; ordering and capping both happen in SQL, so a plenum session cannot materialize an unbounded set. `[Rubric §11, Security]` assesses data scoping; other users' Pending and Dismissed rows are excluded by the predicates themselves (the ranked read takes Approved only, the own read takes only `query.UserId` rows), and a session whose event is not published lists nothing at all.
- **Walkthrough**: first apply the published-scope gate (L105), the rule [SubmitQuestionHandler](#submitquestionhandler) also enforces: call `liveScopeGate.IsPublishedAsync(default, query.SessionId, ...)`, which judges a session scope by its owning event and reads a session Conference refuses (unknown or ineligible) as unpublished (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`). A gate failure is only ever the outage, so it is returned as is; an unpublished answer returns an empty success list. Then take read repositories for questions and for upvotes. Capture `upvotes = upvoteRepo.TableNoTracking` and compose the Approved read: filter by session and `QuestionStatus.Approved`, order by the correlated upvote count descending with `Id` as the tiebreak, take 200. Capture the ranked ids (`rankedIds`) and compose the caller's own read separately: same session, `UserId == query.UserId`, `!rankedIds.Contains(q.Id)`, newest first by descending `Id`, take 25. Excluding the ranked ids rather than the Approved status is load-bearing and the comment says why: an approved question of the caller's that ranks outside the capped slice (a fresh auto-approved one has no upvotes and the highest id, so it ranks last) would otherwise vanish from both reads, while the exclusion (a `NOT IN` over at most 200 ids) still keeps an approved question from coming back twice. Flip the caller's slice back to ascending id because the panel renders a user's own submissions oldest first. Build the DTOs for both slices in one call, passing the caller id so `MyUpvote` and `IsMine` resolve. Compose the final list with a collection expression: the leading `approved.Count` DTOs re-sorted by `UpvoteCount` then `Id`, then the caller's own slice unchanged. Return `Result.Success(ordered)`.
- **Why it's built this way**: the gate answers an unpublished or unknown session with an empty list rather than an error, so the read never confirms the session exists, while a Conference outage answers the gate's retryable 503 (code `Engagement.LiveScopeUnavailable`) rather than an empty list that would look like a quiet session. The re-sort is not redundant with the database order. The view builder computes the counts it returns, and re-sorting on those computed values keeps the returned order tie-stable against the counts in the same response (the live panel and the presenter view sort again on their own, by count and then `CreatedOn`). Splitting the two reads is also what lets each carry its own `ORDER BY`: one by popularity, one by recency, which a single ordered read cannot give.
- **Where it's used**: dispatched from `GET /SessionQuestions` in [SessionQuestionsController](#sessionquestionscontroller) for [GetSessionQuestionsQuery](#getsessionquestionsquery), behind the session live Q&A panel and the [PresenterView](#presenterview) projector page. The [SessionQuestionChannel](#sessionquestionchannel) events keep both current: an upvote event patches the count in place, and the other question events make the page read a list again (except that [SessionLive](#sessionlive) ignores the pending-count signal for a viewer who cannot moderate).

### SubmitQuestionHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Submit` · `MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs` · Level 9 · class

- **What it is**: the command handler that creates a question against a live session under a cross-replica claim, honoring the event's moderation default, then enqueues the live broadcast best-effort. A `sealed partial class` implementing [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult) as `ICommandHandler<SubmitQuestionCommand, Result<SessionQuestionDTO>>`.
- **Depends on**: seven primary-constructor parameters: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork); [LiveScopeGate](group-22-engagement-module.md#livescopegate), the Engagement-side gate over the Conference cross-module lookup that also carries the verified-participant rule; [IDistributedLock](group-05-cqrs-pipeline.md#idistributedlock), the per-(session, user) submit claim; [SessionQuestionViewBuilder](#sessionquestionviewbuilder); [ILiveChannelPublishQueue](group-22-engagement-module.md#ilivechannelpublishqueue), the in-process queue a hosted drain later forwards to the publisher, deliberately not the publisher itself; `TimeProvider` (BCL); and `ILogger<SubmitQuestionHandler>`. It creates [SessionQuestion](#sessionquestion) aggregates, reads [QuestionModerationDefault](group-17-conference-domain.md#questionmoderationdefault) and [QuestionStatus](#questionstatus), routes through [BestEffort](group-03-querying-specifications.md#besteffort), and serializes either a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) or a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) into a [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem).
- **Concept introduced**: the **cross-service validation boundary in front of a write**, the **signal-only broadcast** on the live channel, and a **cross-replica claim closing a soft cap's race window**. Engagement owns neither sessions nor events, so it calls `LiveScopeGate.GetSessionAsync(...)` to learn the published flag, the live window, and the event's `QuestionModerationDefault`; the gate wraps `IEventLiveValidationService.GetSessionLiveInfoAsync` and remembers non-outage answers per replica for 15 seconds through [LiveScopeMemo](group-22-engagement-module.md#livescopememo) (`MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`), and the Conference side of that lookup enforces the eligibility rules BR-49 and BR-91. On the broadcast side, no question text and no count rides the channel: an auto-approved question sends a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) carrying only the question and session ids, a pending one a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) carrying only the session id, and every receiving page reloads its own list on the signal, so unmoderated content is never fanned out (BR-238). The per-user open-question count and the insert are not one atomic statement, so on their own a burst of concurrent submits from one account could each observe a count under the cap and all commit, and under an auto-approving event default each would then be shown to the session's audience and signalled on the session channel; `CreateUnderClaimAsync` closes that window by taking an `IDistributedLock` claim on `(sessionId, userId)` before counting and inserting, and releasing it before the post-commit broadcast so the broadcast still follows the commit (BR-229). `[Rubric §7, Microservices Readiness]` assesses ownership across a boundary; Conference facts arrive as a remote query rather than a join (see [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html)). `[Rubric §13, Observability and Operability]` assesses whether silent failures are visible; the broadcast runs through the shared [BestEffort](group-03-querying-specifications.md#besteffort) helper, so a failure becomes one Warning plus a `besteffort.dispatch.failed` counter increment tagged with the operation name (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`) instead of only a log line.
- **Walkthrough**: first call [ErasedUserGuard](group-22-engagement-module.md#eraseduserguard)`.EnsureNotErasedAsync(...)` and return its failure for an erased account, so a still-valid token cannot leave free text under an erased id (L207). Then apply the verified-participant rule through `liveScopeGate.EnsureVerifiedParticipantAsync(...)`, because only a verified participant (a linked ticket or a confirmed email) asks and a question also awards points (S-ADC-identity-02); a refusal is the forbidden `Engagement.VerifiedParticipantRequired` error. Then fetch the session's live facts through `liveScopeGate.GetSessionAsync(...)` and return the gate's outage failure as is when `LiveScopeGate.IsUnavailable` says Conference could not answer, the retryable 503 with code `Engagement.LiveScopeUnavailable`. Any other failure (Conference refused the session) and an unpublished event both answer `Error.NotFound`, the `TryGetValue` guard unwrapping the live info in the same step, so a submit never confirms that an unpublished session exists. Snapshot `nowUtc` from `timeProvider` and reject a submission outside the half-open window `[LiveWindowStartUtc, LiveWindowEndUtc)` with code `SessionQuestion.OutsideLiveWindow`. Run the spam cap and the creation itself inside one claim via `CreateUnderClaimAsync`, unwrapping the created question with `TryGetValue` or propagating its failure. That method works in this order: acquire the claim keyed by `ClaimKey(sessionId, userId)` with `ClaimTimeToLive` 30 seconds and `ClaimWait` 2 seconds; if the claim is not granted within the wait, fail with `SessionQuestion.OpenQuestionLimitReached` through the shared `OpenQuestionLimitReached()` factory, the same code a count at the cap returns, so a contention answer never surfaces as a different error shape. Inside the claim, count the caller's non-Dismissed questions for this session and reject at `SessionQuestionInvariants.MaxOpenQuestionsPerUserPerSession`, which is 10 (constant at `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs`). Derive the initial status from the event's moderation default, `Approved` when `QuestionModerationDefault.Approved` and `Pending` otherwise (BR-233). Create the aggregate through `SessionQuestion.Create(...)`, passing the session, `sessionInfo.EventId`, the author, the text, the initial status, and the snapshotted `LiveWindowEndUtc`, returning the factory's failure unchanged when `TryGetValue` finds none; snapshotting the window end onto the row is BR-237 and is what later lets [ToggleUpvoteHandler](#toggleupvotehandler) check the window without another remote call. Add and save inside the claim, then return the created question; the claim is released when the `await using` handle disposes at the end of `CreateUnderClaimAsync`. Back in `HandleAsync`, log through the source-generated message, enqueue the broadcast, then build and return the DTO for the author's own view. `EnqueueSubmittedAsync` wraps everything in `BestEffort.ExecuteAsync` with the low-cardinality operation name `session-question-submit-broadcast`, derives the channel key from `LivePollChannel.ForSession(...)` so questions and polls share one session channel, and branches: Approved serializes a [SessionQuestionApprovedPayload](#sessionquestionapprovedpayload) of the question id and session id onto `SessionQuestionChannel.QuestionApproved`, a signal on which every page reloads its list; Pending serializes a [SessionQuestionPendingCountChangedPayload](#sessionquestionpendingcountchangedpayload) of the session id alone onto `SessionQuestionChannel.QuestionPendingCountChanged`, a bare signal on which moderators reload their queue, so no count is read. Both call `liveChannelPublishQueue.Enqueue(...)` with a [LiveChannelPublishWorkItem](group-22-engagement-module.md#livechannelpublishworkitem) rather than awaiting a publish, and the delegate completes synchronously.
- **Why it's built this way**: reading the moderation default from Conference at submit time keeps the auto-approve policy owned by the event instead of duplicated in Engagement. The claim is taken AFTER the gRPC live-window lookup, so no lock is ever held across a cross-service call (stated in the doc comment on `CreateUnderClaimAsync`). It is a documented, honest partial fix, not a full guarantee: a host with no Redis configured falls back to the in-process `IDistributedLock` implementation, where exclusion is only per replica again, strictly better than an unguarded count but not a database constraint; a per-(user, session) counter row updated in the same transaction is named as the follow-up that would close it for every deployment, and it needs a migration. `ClaimTimeToLive` (30 seconds) is sized comfortably above the guarded section (one count, one insert, one save) so a replica killed mid-submit cannot lock a user out for longer than that; `ClaimWait` (2 seconds) is sized so a human double-tap queues instead of being refused, while a burst that cannot get in within the wait is treated as the abuse the cap exists to refuse and gets the cap failure. Enqueueing rather than awaiting the gRPC publish keeps a hung Notification peer off the submit's latency path (the off-request-path drain the doc comment tags BR-229), which is the queueing model [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) describes. Because neither branch reads anything (each payload carries ids only, BR-238), the best-effort guard covers only the serialization and the enqueue, which must never fail a question that has already committed. Two details in the `BestEffort` call are deliberate and documented: the caller's cancellation token is **not** passed, because the question is already committed and the broadcast must outlive an abandoned request rather than turn a saved question into a cancelled one; and the cost of using the generic helper is that the warning does not carry the question id, which sits one log line above in `LogQuestionSubmitted`.
- **Where it's used**: dispatched from `POST /SessionQuestions` in [SessionQuestionsController](#sessionquestionscontroller) for [SubmitQuestionCommand](#submitquestioncommand); the question panel does not read the returned [SessionQuestionDTO](#sessionquestiondto), it reloads the author's lists after a successful submit, while the queued channel event makes the other connected pages reload their own (on [SessionLive](#sessionlive), every viewer for an approved question, moderators only for a pending one; [PresenterView](#presenterview) reloads on both).
- **Caveats / not-in-source**: the eligibility rules behind `GetSessionLiveInfoAsync` (BR-49 and BR-91) are implemented in Conference's [EventLiveValidationService](group-18-conference-application.md#eventlivevalidationservice), not here; the drain that turns a queued work item into an actual channel push is [LiveChannelPublishProcessor](group-22-engagement-module.md#livechannelpublishprocessor), not this handler; and the per-replica limit of the in-process `IDistributedLock` fallback (no Redis configured) is a documented tradeoff, not a bug.

### CastVoteRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/CastVoteRequest.cs` · Level 0 · record

- **What it is**: the request body for casting (or changing) a vote on an open live poll. It carries exactly one field, the chosen option.
- **Depends on**: the `LivePollOptionIdentifierType` alias (`= int`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`); no first-party types.
- **Concept, identity-from-token, not from body.** `[Rubric §11, Security]` (assesses that a caller cannot act as another principal). The most important thing about this DTO is what it deliberately *omits*: there is no `UserId`. The doc comment states the rule: the voting user is taken from the caller's token server-side (the controller resolves it before it builds the command), so a request can never cast a vote on behalf of another user. This is the same "bind identity from [`ICurrentUserService`](group-08-auth.md#icurrentuserservice), never from the request" convention the whole live layer follows (see the overview). `[Rubric §9, API & Contract Design]` (small, intention-revealing contracts): the request models only the one decision the client actually owns.
- **Walkthrough**: a single member, `required LivePollOptionIdentifierType OptionId { get; init; }`. `required` forces the client to supply it; `init` makes it immutable once bound. The doc note records the server-side invariant that `OptionId` must belong to the poll (BR-226), checked by [`LivePoll`](#livepoll)`.CanAcceptVote` when the handler runs, not here.
- **Why it's built this way**: keeping the request to one field means the vote endpoint cannot be spoofed with a foreign user id and cannot smuggle option text; the option is referenced by id so the poll's authored options are the only valid targets.
- **Where it's used**: the body of the cast-vote endpoint on [`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller), mapped into the command handled by [`CastVoteHandler`](#castvotehandler).

### CreateLivePollRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/CreateLivePollRequest.cs` · Level 0 · record

- **What it is**: the request body for authoring a new live poll, which is always created in the `Draft` state (BR-221/BR-222).
- **Depends on**: the `EventIdentifierType` and `SessionIdentifierType` aliases (both `= int`, defined in the Conference module and linked solution-wide, `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Shared/MMCA.ADC.Conference.GlobalUsings.IdentifierType.cs`); BCL `IReadOnlyList<string>`.
- **Concept, request DTO carrying only client-owned authoring data.** `[Rubric §9, API & Contract Design]` (assesses request contracts that mirror the business operation and defer validation). Every field maps to a decision the poll author actually makes: which event, an optional session scope, the question, and the answer option texts. The field-level constraints are documented as business rules but are *not* enforced by the record itself, they are checked downstream by the FluentValidation validator and by [`LivePollInvariants`](#livepollinvariants) inside `LivePoll.Create`, so an invalid request fails with Problem Details rather than being unconstructable at the DTO level.
- **Walkthrough**: four members.
  - `required EventIdentifierType EventId`: the owning event, which must be published (BR-222).
  - `SessionIdentifierType? SessionId`: optional session scope; `null` means an event-wide poll, and a value scopes the poll to that session (BR-230).
  - `required string Question`: the poll question (1 to 200 characters, BR-220).
  - `required IReadOnlyList<string> Options`: the answer texts in display order (2 to 10 options, each 1 to 100 characters, unique, BR-220).
- **Why it's built this way**: options arrive as a plain string list (not pre-built option DTOs) because the client owns neither option ids nor sort order: [`LivePoll`](#livepoll) assigns each [`LivePollOption`](#livepolloption) its sort order from the list position, and the database generates the ids. Modelling the request as raw texts keeps the client from inventing ids.
- **Where it's used**: the body of the create endpoint on [`LivePollsController`](#livepollscontroller), mapped into the command handled by [`CreateLivePollHandler`](#createlivepollhandler).

### LivePollChannel
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs` · Level 1 · class (static)

- **What it is**: the shared contract for the live-poll push channel, the event-name string constants that ride the SignalR channel plus the helpers that build a channel key from an event or session id. It is the one vocabulary both the publisher (Engagement handlers) and the subscriber (the Blazor UI) agree on.
- **Depends on**: MMCA.Common's `NotificationScopeKey` (namespace `MMCA.Common.Shared.Notifications`); it references the payload records [`LivePollOpenedPayload`](#livepollopenedpayload), [`LivePollClosedPayload`](#livepollclosedpayload), and [`LivePollResultsDTO`](#livepollresultsdto) in its doc comments as the shapes each event carries.
- **Concept introduced, the channel-key + event-name contract.** `[Rubric §7, Microservices Readiness]` (assesses shared contracts that let independently deployed parts agree without shared code paths) and `[Rubric §6, CQRS & Event-Driven]` (assesses a well-named event vocabulary). The ephemeral push mechanism itself is taught in this chapter's overview and framed by [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html); this class is where the *names* live. A publisher calls `ILiveChannelPublisher.PublishAsync(channelKey, eventName, payloadJson)` and a subscriber matches on the same `eventName`, so if the two ends disagree on a string the event is not handled as intended and nothing reports it: [`LiveEventListener`](group-22-engagement-module.md#liveeventlistener) shows no toast, and a tally event a page does not recognize costs a reload instead of a patch. Putting the strings in one shared type keeps the two ends in step. `[Rubric §15, Best Practices & Code Quality]`: rename an event once, here, and both ends change in source (the constants are compiled in, so an installed mobile build keeps the old name until it is updated). `[Rubric §27, i18n]`: the key builders delegate to `NotificationScopeKey`, which formats with `CultureInfo.InvariantCulture`, so the key does not depend on the server's locale. For these ids that states intent rather than fixing a fault: .NET writes a positive integer with the same ASCII digits under every culture.
- **Walkthrough**
  - Three event-name constants, all `public const string`: `PollOpened = "poll.opened"`, `PollClosed = "poll.closed"`, and `PollResultsChanged = "poll.results-changed"`. Each doc comment names the payload record it carries and, for `PollResultsChanged`, records the rule that its [`LivePollResultsDTO`](#livepollresultsdto) payload has `MyVoteOptionId` null (no per-user data on a broadcast).
  - `ForEvent(EventIdentifierType eventId)`: returns the event-wide key `event:{id}` by delegating to MMCA.Common's `NotificationScopeKey.ForEvent`, which formats it with `string.Create(CultureInfo.InvariantCulture, ...)` (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs`).
  - `ForSession(SessionIdentifierType sessionId)`: returns the session-scoped key `session:{id}` the same way, through `NotificationScopeKey.ForSession`.
- **Why it's built this way**: the keys deliberately match MMCA.Common's default `PushNotificationSettings.ChannelKeyPattern` (`^(event|session):[0-9]+\z`, quoted in the class doc comment), so the framework hub accepts the key format without ADC-specific configuration (see [`PushNotificationSettings`](group-14-module-system-composition.md#pushnotificationsettings)). Whether a caller may join a given key is a separate check, made by ADC's [`LiveChannelJoinAuthorizer`](group-10-notifications.md#livechanneljoinauthorizer). A `static` class of `const` strings has no state and no DI cost, so any layer, transport edge, or the browser client can reference it freely.
- **Where it's used**: the open and close command handlers and [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) resolve a key with `ForEvent`/`ForSession` and enqueue a work item carrying it under these event names; the session-question handlers reuse `ForSession`. The hosted drain ([`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor)) is what calls `ILiveChannelPublisher`, off the request path. The Blazor live surfaces join the same key and switch on the same names to decide patch-in-place versus reload.

### LivePollClosedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollClosedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`LivePollChannel.PollClosed`](#livepollchannel) channel event, a minimal record naming the poll that closed and the event it belongs to.
- **Depends on**: the `LivePollIdentifierType` and `EventIdentifierType` aliases; no first-party types.
- **Concept, ephemeral broadcast payload carrying only a hint.** `[Rubric §6, CQRS & Event-Driven]` (assesses events that carry just enough context to act on). A close is a structural event, so the payload holds no tally, just the two ids that say what closed; the live pages reload their poll lists on the event name alone. This is the "channel event as a cache-invalidation hint over fetchable state" rule ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)): the payload is a nudge, and the fresh closed state comes from the next fetch.
- **Walkthrough**: a positional `sealed record` with two members, `LivePollIdentifierType PollId` and `EventIdentifierType EventId`. Positional records give compiler-generated construction, equality, and JSON round-trip for free.
- **Why it's built this way**: a close needs no per-user framing and no counts, so the payload is the smallest thing that identifies the poll. `sealed` keeps the wire shape closed to subclassing.
- **Where it's used**: serialized to JSON and enqueued by [`CloseLivePollHandler`](#closelivepollhandler). [`HappeningNow`](#happeningnow), [`SessionLive`](#sessionlive) and [`PresenterView`](#presenterview) react to the event by reloading their lists; none of them reads the payload.

### LivePollOpenedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOpenedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`LivePollChannel.PollOpened`](#livepollchannel) channel event. Like its closed sibling it is a small positional record, but it additionally carries the question text for an immediate preview.
- **Depends on**: the `LivePollIdentifierType` and `EventIdentifierType` aliases; no first-party types.
- **Concept, universally-visible-only broadcast data.** `[Rubric §11, Security]` (assesses that broadcasts leak no privileged or per-user data). The doc comment states the constraint directly: the payload carries only universally visible data, because every subscriber of the channel receives the same payload. The question is safe to broadcast because an open poll is public to everyone in the room; there is nothing per-user here to strip.
- **Walkthrough**: a positional `sealed record` with three members, `LivePollIdentifierType PollId`, `EventIdentifierType EventId`, and `string Question`. The question rides along (unlike the close payload) so a client can show it in a snackbar or preview without a follow-up fetch, per the member doc.
- **Why it's built this way**: an open is worth surfacing instantly ("a new poll just went live"), so the one universally visible field that makes the notification useful, the question, travels with the event, while everything per-user (the caller's own vote) is deliberately absent.
- **Where it's used**: serialized and enqueued by [`OpenLivePollHandler`](#openlivepollhandler). [`LiveEventListener`](group-22-engagement-module.md#liveeventlistener) reads the question from it for its toast and screen-reader announcement, for event-wide polls only, because it joins the event channel and no session channel; the live pages reload their poll lists on the event without reading the payload.

### LivePollOptionDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOptionDTO.cs` · Level 0 · record

- **What it is**: the read-side representation of a single answer option of a live poll: its id, display text, and sort order.
- **Depends on**: the `LivePollOptionIdentifierType` alias; no first-party types.
- **Concept, the read DTO (the query-side counterpart of the domain entity).** `[Rubric §9, API & Contract Design]` (assesses stable read contracts distinct from the domain model). This is the wire shape of a [`LivePollOption`](#livepolloption), it exposes only what a client renders and hides domain internals like the poll back-reference or audit fields. `required`/`init` give it immutability once mapped.
- **Walkthrough**: one constant and three members. `TextMaxLength = 100` is the BR-220 option text cap, declared here because Shared is the lowest layer every consumer reaches; `LivePollInvariants.OptionTextMaxLength` and the UI's [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform) read it. The members are `required LivePollOptionIdentifierType Id`, `required string Text`, and `int Sort` for display order. `Sort` is a plain (non-`required`) value, defaulting to 0.
- **Why it's built this way**: options are authored data (they carry no live tally), so this DTO stays purely descriptive; the running counts live in the separate [`LivePollOptionResultDTO`](#livepolloptionresultdto). Splitting "what the option is" from "how many votes it has" keeps the authoring view and the results view independent.
- **Where it's used**: nested in [`LivePollDTO.Options`](#livepolldto); produced by the [`LivePollDTOMapper`](#livepolldtomapper) from a poll whose `Options` the read handler loads as an include (for example `[nameof(LivePoll.Options)]` in `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsHandler.cs`).

### LivePollOptionResultDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollOptionResultDTO.cs` · Level 0 · record

- **What it is**: the per-option vote tally that sits inside a [`LivePollResultsDTO`](#livepollresultsdto): the option, its text, and its active vote count.
- **Depends on**: the `LivePollOptionIdentifierType` alias; no first-party types.
- **Concept, the results projection.** `[Rubric §6, CQRS & Event-Driven]` (assesses shaped read models for a specific view). Where [`LivePollOptionDTO`](#livepolloptiondto) describes the option, this record describes the *outcome*: it repeats the id and text (so a results card can render standalone) and adds `VoteCount`. It is a computed projection, not a stored row.
- **Walkthrough**: three members, `required LivePollOptionIdentifierType OptionId`, `required string Text`, and `int VoteCount`, the number of *active* votes (soft-deleted votes are excluded).
- **Why it's built this way**: carrying the text inline means the `poll.results-changed` broadcast payload is self-contained: a client redraws the whole bar chart from the results payload alone, without fetching the option list.
- **Where it's used**: the `Options` collection of [`LivePollResultsDTO`](#livepollresultsdto); computed by the [`LivePollResultsBuilder`](#livepollresultsbuilder).

### LivePollStatus
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollStatus.cs` · Level 0 · enum

- **What it is**: the lifecycle status of a [`LivePoll`](#livepoll): `Draft`, `Open`, or `Closed`.
- **Depends on**: nothing first-party.
- **Concept, the lifecycle enum as ubiquitous language.** `[Rubric §4, DDD]` (assesses a model that mirrors the business, including named state). The doc comment pins the state machine: transitions are strictly `Draft` to `Open` to `Closed`, with **no reopen** (BR-221). The enum is only the vocabulary; the transition guards live on the [`LivePoll`](#livepoll) aggregate's `Open`/`Close` methods, which is where an illegal move is actually rejected. Because this enum crosses the wire on [`LivePollDTO`](#livepolldto) and [`LivePollResultsDTO`](#livepollresultsdto), it is also a small `[Rubric §9, API & Contract Design]` contract.
- **Walkthrough**: three explicitly numbered members, `Draft = 0`, `Open = 1`, `Closed = 2`. The member docs record the behavior tied to each: `Draft` and `Closed` reject votes, `Open` accepts them only while inside the event's live window (BR-224), and `Closed` is set by an organizer or, for a session poll, by one of the session's assigned speakers (BR-236). The member doc says results stay visible: the results endpoint still answers for a closed poll, but the open-polls read the live pages list from returns Open polls only, so the card leaves the page.
- **Why it's built this way**: explicit numeric values make the enum stable across JSON serialization (reordering the members will not silently change the wire meaning), and `Draft = 0` makes the default value the safe, non-visible state.
- **Where it's used**: the `Status` field of [`LivePollDTO`](#livepolldto) and [`LivePollResultsDTO`](#livepollresultsdto); set and guarded by the [`LivePoll`](#livepoll) aggregate.

### LivePollDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs` · Level 1 · record

- **What it is**: the read-side representation of a whole live poll, including its answer options. It is what the authoring and management views render.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both implemented, from `MMCA.Common.Shared.DTOs`), [`LivePollStatus`](#livepollstatus), [`LivePollOptionDTO`](#livepolloptiondto), and the `LivePollIdentifierType`/`EventIdentifierType`/`SessionIdentifierType` aliases.
- **Concept, the identified DTO.** `[Rubric §9, API & Contract Design]` (assesses read contracts with a stable identity). By implementing [`IBaseDTO<LivePollIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) (the DTO counterpart of the entity's identity contract) the record satisfies the framework's generic mapper contract, which [`LivePollDTOMapper`](#livepolldtomapper) implements. Unlike the results DTO, this shape is descriptive (the authored poll) rather than computed (the tally).
- **Walkthrough**: three constants and eight properties. The record also implements [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware). The BR-220 limits live here because Shared is the lowest layer every consumer reaches: `QuestionMaxLength = 200`, `MinOptions = 2` and `MaxOptions = 10`, read by `LivePollInvariants` and by the UI's [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform). Properties: `required LivePollIdentifierType Id` (the `IBaseDTO` key); `required EventIdentifierType EventId`; `SessionIdentifierType? SessionId` (null for an event-wide poll); `required string Question`; `LivePollStatus Status`; `DateTime CreatedOn`; `IReadOnlyCollection<LivePollOptionDTO> Options`, defaulted to an empty collection `[]` so the property is never null; and `byte[] RowVersion` (defaulted to `[]`), the optimistic-concurrency token (ADR-035) the client echoes in `If-Match` on an open or close transition so a stale decision surfaces as 412 Precondition Failed.
- **Why it's built this way**: `Options` defaults to `[]` so a DTO built without its children is still safe to render; the poll read handlers load the children explicitly by naming `nameof(LivePoll.Options)` as an include on the read repository (`GetEventPollsHandler.cs`), and the EF mapping reads the encapsulated collection through its backing field (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/LivePolls/LivePollConfiguration.cs`). Mapping from the [`LivePoll`](#livepoll) entity is a compile-time Mapperly mapper ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Where it's used**: returned by the create endpoint and the two manage-list endpoints on [`LivePollsController`](#livepollscontroller); produced by [`LivePollDTOMapper`](#livepolldtomapper) from polls the read handlers load with `Options` included, and from the poll [`CreateLivePollHandler`](#createlivepollhandler) has just saved.

### LivePollResultsDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollResultsDTO.cs` · Level 1 · record

- **What it is**: the live tally for a poll, the question, status, total and per-option vote counts, and (for the requesting user only) which option they voted for. It does double duty as both a query response and the `poll.results-changed` broadcast payload.
- **Depends on**: [`LivePollStatus`](#livepollstatus), [`LivePollOptionResultDTO`](#livepolloptionresultdto), and the `LivePollIdentifierType`/`LivePollOptionIdentifierType` aliases; no external NuGet types.
- **Concept, one shape, two audiences, one security rule.** `[Rubric §11, Security]` (assesses that per-user data never leaks to a broadcast) and `[Rubric §12, Performance & Scalability]` (assesses reusing a self-contained payload to avoid refetches). The doc comment records the dual role: when this DTO is returned to one caller it includes their `MyVoteOptionId`; when it is broadcast on the channel that field is `null`, because broadcast payloads must never contain per-user data: every subscriber of the channel receives the same payload. The null is produced by the broadcasting handler, not by this record: [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) builds the tally with `userId: null` (its comment ties the rule to BR-229/[ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), so [`LivePollResultsBuilder`](#livepollresultsbuilder) skips the caller-vote read and leaves `MyVoteOptionId` null. The contract is documented here so both ends honor it. Because the payload is self-contained (question, status, all counts), a client that already lists the poll can patch its tally in place from the broadcast alone, no follow-up fetch (an unknown poll falls back to a reload), which is the overview's patch-in-place performance win.
- **Walkthrough**: eight members. `required LivePollIdentifierType PollId`; `required string Question` (repeated so a card can render from results alone); `LivePollStatus Status`; `int TotalVotes` (the sum of the active votes on the options listed); `IReadOnlyCollection<LivePollOptionResultDTO> Options` (defaulted to `[]`); the nullable `LivePollOptionIdentifierType? MyVoteOptionId`, which is null when the caller has not voted or when the DTO is a broadcast payload; `byte[] RowVersion` (the poll's optimistic-concurrency token per ADR-035, so a moderator surface that only received results still holds the token for the `If-Match` header of an open or close; it describes the poll row, not the caller, so it is safe on the broadcast); and `long TalliedAtTicks`, the monotonic marker of the tally, the UTC ticks of the moment the counts were read, stamped just before the read. Broadcasts are computed at dispatch and enqueued unordered, so a stale tally can arrive after a fresher one; a client keeps the highest marker it has applied per poll and ignores a payload carrying a lower one. Zero means unstamped.
- **Why it's built this way**: making `MyVoteOptionId` nullable lets the exact same type serve both the personalized query response and the anonymized broadcast, so there is only one results shape to build and one to consume; the difference is a single nulled field rather than a second DTO. `TalliedAtTicks` exists because the self-contained payload is patched in place: without an ordering marker, an out-of-order broadcast would overwrite a fresher tally with a stale one. Repeating `Question` and each option's `Text` inline is what makes the payload enough to redraw a card.
- **Where it's used**: returned by the open-polls, results and cast-vote endpoints on [`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller) and enqueued (with `MyVoteOptionId` null) as the [`LivePollChannel.PollResultsChanged`](#livepollchannel) payload by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler); computed by [`LivePollResultsBuilder`](#livepollresultsbuilder).

### ISessionLiveUIService
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/ISessionLiveUIService.cs` · Level 0 · interface

- **What it is**: the cross-module UI extension point the Conference session-detail page uses to link to a session's Live page (session polls plus Q&A) while depending only on Engagement's `Shared` project, never on its UI.
- **Depends on**: the `SessionIdentifierType` alias (`= int`, defined in the Conference module and linked solution-wide); no first-party types in its own surface.
- **Concept introduced, the optional cross-module UI service.** `[Rubric §7, Microservices Readiness]` (assesses whether one module can render a link into another without a hard reference) and `[Rubric §18, UI Architecture]` (assesses feature-flagged composition of module UIs). The rule is stated in the doc comment: when the Engagement module is enabled its UI registers an implementation and the Conference session-detail page's Live button lights up (the page also shows it only to a signed-in user while the session's event is live); when Engagement is disabled the service is absent and the button simply does not render. Of the Engagement projects, `Conference.UI` references only `Engagement.Shared`, where this contract lives. The project reference between the two UIs runs the other way, from `Engagement.UI` to `Conference.UI`, so an optional service is what lets Conference link forward without a cycle. The doc comment names the [`ISessionBookmarkUIService`](group-22-engagement-module.md#isessionbookmarkuiservice) precedent, the same optional-service idiom Engagement already uses for the bookmark button. `[Rubric §1, SOLID]`: a single-method boundary means a consumer depends only on "give me the Live path", not on how Engagement routes.
- **Walkthrough**: one method, `string GetSessionLivePath(SessionIdentifierType sessionId)`, which builds the route path of the session's Live page from a session id. It returns a plain route string, so the Conference page can render an anchor without knowing Engagement's route table.
- **Why it's built this way**: routing a link into another module's page through an optional service (rather than a shared route constant) keeps the modular monolith honest. The button markup is Conference's, the route and the page behind it are Engagement's, and Conference learns whether the live layer is present only from whether the service resolves.
- **Where it's used**: resolved by the Conference public session-detail page, which holds it as a nullable property and fills it in `OnInitialized` with `ServiceProvider.GetService<ISessionLiveUIService>()` (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.UI/Pages/Public/Sessions/PublicSessionDetail.razor.cs`). The implementation is [`SessionLiveUIService`](group-22-engagement-module.md#sessionliveuiservice), registered by the Engagement UI's DI module (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/DependencyInjection.cs`), and it just delegates to `EngagementRoutePaths.SessionLive` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/SessionLiveUIService.cs`).
- **Caveats / not-in-source**: the interface doc comment says the Conference UI "injects this interface as NULLABLE", but the consumer does not use `[Inject]`. The comment on the page's `SessionLive` property records why: Blazor's `[Inject]` has no optional mode (an unregistered service throws at render), so the page resolves it through `IServiceProvider.GetService` instead. The effect is what the doc describes; the mechanism is `GetService`, not a nullable inject.

### ModerationAction
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/ModerationAction.cs` · Level 0 · enum

- **What it is**: the moderation action a moderator applies to a session question (BR-234): approve, dismiss, or mark answered. Each value maps to exactly one domain transition on [`SessionQuestion`](#sessionquestion).
- **Depends on**: nothing first-party.
- **Concept, the action enum as an intent contract.** `[Rubric §9, API & Contract Design]` (assesses a small, closed vocabulary) and `[Rubric §4, DDD]` (assesses naming that mirrors the business). This enum is the command-side counterpart to [`QuestionStatus`](#questionstatus): where `QuestionStatus` names *where the question is*, `ModerationAction` names *what the moderator asks for*. [`ModerateQuestionHandler`](#moderatequestionhandler) maps the action to a transition and the [`SessionQuestion`](#sessionquestion) aggregate decides whether that transition is legal; the enum only carries the intent.
- **Walkthrough**: three explicitly numbered members. `Approve = 0`, valid from Pending or Dismissed; `Dismiss = 1`, valid from Pending or Approved; `MarkAnswered = 2`, which marks an approved question answered once. The member docs pin the allowed source states for each.
- **Why it's built this way**: a single action enum lets one command and one handler carry every moderator move, with the shared rights check, concurrency token and broadcast written once. The HTTP surface still has one endpoint per transition, so the enum never crosses the wire.
- **Where it's used**: chosen by the `approve`, `dismiss` and `answered` actions of [`SessionQuestionsController`](#sessionquestionscontroller), carried on [`ModerateQuestionCommand`](#moderatequestioncommand), and mapped by [`ModerateQuestionHandler`](#moderatequestionhandler) to the matching transition method on [`SessionQuestion`](#sessionquestion).

### QuestionStatus
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/QuestionStatus.cs` · Level 0 · enum

- **What it is**: the moderation status of a [`SessionQuestion`](#sessionquestion): `Pending`, `Approved`, or `Dismissed`. It is the small state vocabulary the whole Q&A feature is built around.
- **Depends on**: nothing first-party.
- **Concept, the moderation state machine as ubiquitous language.** `[Rubric §4, DDD]` (assesses a model that names its states) and `[Rubric §11, Security]` (assesses visibility rules encoded in the model). The doc comments pin both the starting state and the visibility rule per state: a new question starts at the event's moderation default, Pending or Approved (BR-233); a Pending question is visible only to its author and moderators; an Approved one is visible to all attendees and open to upvotes; a Dismissed one is hidden from other attendees while its author still sees it, and a re-approve brings it back (BR-234). The enum is only the vocabulary; the legal transitions are guarded on the [`SessionQuestion`](#sessionquestion) aggregate and requested via [`ModerationAction`](#moderationaction).
- **Walkthrough**: three explicitly numbered members, `Pending = 0`, `Approved = 1`, `Dismissed = 2`. `Pending = 0` makes the default value the safe, non-public state.
- **Why it's built this way**: explicit values keep the enum stable across the wire (it rides on [`SessionQuestionDTO`](#sessionquestiondto)), and stating the visibility rule beside each value gives every reader one definition to follow. The enum enforces none of it: each query and page applies its own status filter.
- **Where it's used**: the `Status` field of [`SessionQuestionDTO`](#sessionquestiondto); set and guarded by the [`SessionQuestion`](#sessionquestion) aggregate; read by the moderation and read paths and by the live Q&A surfaces.

### SessionQuestionAnsweredPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionAnsweredPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionAnswered` channel event, a minimal record naming the question that was marked answered and the session it belongs to.
- **Depends on**: the `SessionQuestionIdentifierType` alias (`= int`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/MMCA.ADC.Engagement.GlobalUsings.IdentifierType.cs`) and the Conference-owned `SessionIdentifierType` alias; no first-party types.
- **Concept, the ephemeral broadcast payload as a reload hint.** `[Rubric §6, CQRS & Event-Driven]` (assesses events that carry just enough to act on). Marking-answered is a structural change, so the payload holds no question body, only the two ids that say which question changed; the live pages reload their question lists on the event name alone. This is the same "channel event as a cache-invalidation hint over fetchable state" rule the poll payloads follow (see [`LivePollClosedPayload`](#livepollclosedpayload) and [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)): the push is a nudge, the fresh state comes from the next fetch.
- **Walkthrough**: a positional `sealed record` with two members, `SessionQuestionIdentifierType QuestionId` and `SessionIdentifierType SessionId`. The positional form gives compiler-generated construction, equality, and JSON round-trip for free.
- **Why it's built this way**: an answered mark needs no per-user framing and no content, so the payload is the smallest thing that identifies the question; `sealed` closes the wire shape to subclassing.
- **Where it's used**: serialized to JSON and enqueued under [`SessionQuestionChannel.QuestionAnswered`](#sessionquestionchannel) by [`ModerateQuestionHandler`](#moderatequestionhandler) on a mark-answered; [`SessionLive`](#sessionlive) and [`PresenterView`](#presenterview) reload on the event.

### SessionQuestionApprovedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionApprovedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionApproved` channel event: which question became approved, and nothing else. It has the same id-only shape as its answered and dismissed siblings.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; no first-party types.
- **Concept, the id-only reload hint, even for the public moment.** `[Rubric §11, Security]` (assesses that broadcasts leak no privileged or per-user data). The doc comment states the constraint directly: every page reloads its question list on a question event, so the text is never sent, and no author identity rides the channel either (BR-238). Approval is the moment a question becomes public to the room, yet the payload still carries no content: the fresh list (with the per-caller flags only an authenticated fetch can compute, see [`SessionQuestionDTO`](#sessionquestiondto)) comes from the reload, so the push is only the nudge described under [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload).
- **Walkthrough**: a positional `sealed record` with two members, `SessionQuestionIdentifierType QuestionId`, the question that became approved, and `SessionIdentifierType SessionId`, the session it was asked in.
- **Why it's built this way**: because the subscriber reloads the list anyway, sending the text would add bytes and a second place for content to leak without saving a fetch; keeping the approved payload as small as the answered and dismissed ones makes every structural question event uniform.
- **Where it's used**: serialized and enqueued under [`SessionQuestionChannel.QuestionApproved`](#sessionquestionchannel) by [`SubmitQuestionHandler`](#submitquestionhandler) under an Approved default (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`) and by [`ModerateQuestionHandler`](#moderatequestionhandler) on an approve (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`); [`PresenterView`](#presenterview) reloads on it, and [`SessionLive`](#sessionlive) answers it by reloading its question lists (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs`).

### SessionQuestionChannel
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionChannel.cs` · Level 0 · class (static)

- **What it is**: the shared contract for the session Q&A push channel, the event-name string constants that ride the SignalR channel. It is the one vocabulary both the publisher (Engagement handlers) and the subscriber (the Blazor UI) agree on for questions, and it shares the session channel key with polls.
- **Depends on**: BCL only; it references the payload records [`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), [`SessionQuestionDismissedPayload`](#sessionquestiondismissedpayload), [`SessionQuestionUpvoteChangedPayload`](#sessionquestionupvotechangedpayload), and [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload) in its doc comments as the shape each event carries. The class doc points at [`LivePollChannel.ForSession`](#livepollchannel) as the source of the channel key.
- **Concept, the event-name contract that mirrors the poll channel.** `[Rubric §7, Microservices Readiness]` (assesses shared contracts that let independently deployed parts agree without shared code paths) and `[Rubric §6, CQRS & Event-Driven]` (assesses a well-named event vocabulary). The ephemeral push mechanism itself is taught in this chapter's overview and framed by [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html); this class is where the *names* live. A publisher pushes a `(channelKey, eventName, payloadJson)` triple and a subscriber matches on the same `eventName`, so if the two ends disagree on a string the event is not handled as intended and nothing reports it (see [`LivePollChannel`](#livepollchannel)). The doc comment records that channel keys come from the existing [`LivePollChannel.ForSession`](#livepollchannel) helper, so questions and polls ride **one** session channel rather than two, and pins the security rule: broadcast payloads carry only universally visible data (BR-238), question ids and upvote counts, never question text, while pending question content never rides the channel because moderators get a bare queue-changed signal instead. `[Rubric §11, Security]`: encoding "ids and counts, never text" into the channel's contract is what keeps every question body, moderated or not, off the wire.
- **Walkthrough**: five `public const string` event names. `QuestionApproved = "question.approved"`, raised when a question becomes Approved on submit under an Approved default or on moderation; `QuestionAnswered = "question.answered"`; `QuestionDismissed = "question.dismissed"`; `QuestionUpvoteChanged = "question.upvote-changed"`, raised after an upvote toggle commits; and `QuestionPendingCountChanged = "question.pending-count-changed"`, raised when the session's Pending queue changes, a bare signal (BR-238). The constant has "count" in its name although its payload carries no count (see [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload)). Each doc comment names the payload record it carries.
- **Why it's built this way**: reusing the poll channel key (rather than minting a second session channel) means an attendee on a session's Live page receives both poll and question events from one join, halving the SignalR group membership. A `static` class of `const` strings has no state and no DI cost, so any layer, transport edge, or the browser client can reference it freely; renaming an event once here changes both ends in source (`[Rubric §15, Best Practices & Code Quality]`), though an installed mobile build keeps the name it was compiled with.
- **Where it's used**: the session-question command and domain-event handlers *enqueue* under these names onto [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue), and the hosted drain [`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor) is what calls [`ILiveChannelPublisher`](group-10-notifications.md#ilivechannelpublisher) off the request path; the live Q&A surfaces join the shared session key and switch on these names. [`SessionLive`](#sessionlive) patches `QuestionUpvoteChanged` in place, reloads only the moderation queue on `QuestionPendingCountChanged` (and only when the caller can moderate), and reloads its question lists on every other `question.` event, while [`PresenterView`](#presenterview) patches the same upvote event and reloads everything it shows on any other (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs`).

### SessionQuestionDismissedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDismissedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionDismissed` channel event, structurally identical to [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), naming the dismissed question and its session.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; no first-party types.
- **Concept**: the ephemeral reload-hint payload introduced by [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload). A dismiss hides a question from other attendees (its author still sees it), so the payload carries no content, only the two ids; the reload that follows is what drops the card. `[Rubric §11, Security]`: pushing no text on a dismiss means a moderator's removal never re-broadcasts the (now hidden) question body.
- **Walkthrough**: a positional `sealed record` with two members, `SessionQuestionIdentifierType QuestionId` and `SessionIdentifierType SessionId`.
- **Why it's built this way**: a dismiss is a structural event, so the smallest id-only payload is enough to tell a client to reload; an identical shape to the answered payload keeps the channel's payload family uniform.
- **Where it's used**: enqueued under [`SessionQuestionChannel.QuestionDismissed`](#sessionquestionchannel) by [`ModerateQuestionHandler`](#moderatequestionhandler) on a dismiss; [`SessionLive`](#sessionlive) and [`PresenterView`](#presenterview) reload on the event.

### SessionQuestionPendingCountChangedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionPendingCountChangedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionPendingCountChanged` channel event, a bare signal that a session's moderation queue changed. Despite the type's name it carries no count.
- **Depends on**: the `SessionIdentifierType` alias; no first-party types.
- **Concept, the bare moderator signal.** `[Rubric §11, Security]` (assesses that unmoderated content never leaves the server). The doc comment states the rule that shapes this record: moderators reload the queue on it, so no count is computed or sent, and Pending question content never rides the channel (BR-238). The actual text stays gated behind the authenticated moderation-queue fetch. Like [`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), it is a reload hint, not data.
- **Walkthrough**: a positional `sealed record` with a single member, `SessionIdentifierType SessionId`, the session whose moderation queue changed. Note there is no `QuestionId`: the signal is about the queue, not a single question.
- **Why it's built this way**: because the moderator view reloads the queue on the signal, computing a count server-side would cost a query per change for a number the subscriber never needs; a session id alone keeps unmoderated (possibly abusive) text off the wire while still telling moderators, without polling, that work has arrived.
- **Where it's used**: enqueued under [`SessionQuestionChannel.QuestionPendingCountChanged`](#sessionquestionchannel) by [`SubmitQuestionHandler`](#submitquestionhandler) when a new question lands Pending (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`) and by [`ModerateQuestionHandler`](#moderatequestionhandler) when an approve or dismiss takes a question out of Pending (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`); [`SessionLive`](#sessionlive) reloads its moderation queue on it when the caller can moderate (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs`), which is what [`SessionLiveModerationPanel`](#sessionlivemoderationpanel) renders. [`PresenterView`](#presenterview) shows no queue but still reloads its lists on the signal.

### SessionQuestionUpvoteChangedPayload
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionUpvoteChangedPayload.cs` · Level 0 · record

- **What it is**: the broadcast payload for the [`SessionQuestionChannel`](#sessionquestionchannel) `QuestionUpvoteChanged` channel event, carrying the question, its session, and the fresh active-upvote count.
- **Depends on**: the `SessionQuestionIdentifierType` and `SessionIdentifierType` aliases; BCL `int`.
- **Concept, the counter broadcast that strips voter identity.** `[Rubric §11, Security]` (assesses that broadcasts never reveal who acted) and `[Rubric §12, Performance & Scalability]` (assesses patch-in-place over refetch). The doc comment records the rule: the payload carries only the fresh count, never who voted (BR-238). Sending the new `UpvoteCount` inline lets each subscribed circuit patch the vote number in place without a refetch, the same burst-safe patch-in-place win the poll tallies use (see the overview and [`LivePollResultsDTO`](#livepollresultsdto)); each circuit keeps its own "did *I* upvote" marker locally because that per-user bit never rides the broadcast.
- **Walkthrough**: a positional `sealed record` with four members, `SessionQuestionIdentifierType QuestionId`, `SessionIdentifierType SessionId`, `int UpvoteCount`, the fresh active-upvote count, and `long TalliedAtTicks = 0`, a monotonic marker (the UTC ticks of the moment the count was read, stamped just before the read). Broadcasts are computed at dispatch and enqueued unordered, so a stale count can arrive after a fresher one; a client keeps the highest marker it has applied per question and ignores a payload carrying a lower one. Zero means unstamped.
- **Why it's built this way**: broadcasting the count rather than the delta means one missed or repeated event does not skew the number, and the marker settles the order; omitting the voter id both protects privacy and keeps the payload tiny under burst voting.
- **Where it's used**: enqueued under [`SessionQuestionChannel.QuestionUpvoteChanged`](#sessionquestionchannel) by [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler) after an upvote toggle commits; consumed by the live Q&A surfaces through [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch) to patch the upvote count in place.

### SubmitQuestionRequest
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SubmitQuestionRequest.cs` · Level 0 · record

- **What it is**: the request body for submitting a question to a live session (BR-231/BR-233), carrying the target session and the question text.
- **Depends on**: the `SessionIdentifierType` alias; BCL `string`.
- **Concept, identity-from-token, not from body.** `[Rubric §11, Security]` (assesses that a caller cannot act as another principal) and `[Rubric §9, API & Contract Design]` (assesses request contracts that model only client-owned data). Like [`CreateLivePollRequest`](#createlivepollrequest) and the poll `CastVoteRequest`, the most important thing about this DTO is what it deliberately omits: there is no `UserId`. The doc comment states the rule: the submitting user is taken from the caller's token server-side, never from the request body (the controller reads it through [`ICurrentUserService`](group-08-auth.md#icurrentuserservice)), so a question cannot be submitted on behalf of another user. The field-length limit (1 to 500 characters, BR-231) is documented here but validated downstream, so an invalid request fails with Problem Details rather than being unconstructable at the DTO level.
- **Walkthrough**: two members, `required SessionIdentifierType SessionId { get; init; }`, the target session, which must be live-eligible (BR-49/BR-91); and `required string Text { get; init; }`, the question text. `required` forces the client to supply both; `init` makes them immutable once bound.
- **Why it's built this way**: keeping the request to the session id plus the text means the submit endpoint cannot be spoofed with a foreign user id and cannot smuggle a status: the moderation default is decided server-side from the event (BR-233), not by the client.
- **Where it's used**: the body of the submit endpoint on [`SessionQuestionsController`](#sessionquestionscontroller); mapped into [`SubmitQuestionCommand`](#submitquestioncommand) together with the caller's id, from which [`SubmitQuestionHandler`](#submitquestionhandler) creates a [`SessionQuestion`](#sessionquestion).

### SessionQuestionDTO
> MMCA.ADC.Engagement.Shared · `MMCA.ADC.Engagement.Shared.SessionQuestions` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs` · Level 1 · record

- **What it is**: the read-side representation of a session question: its text, moderation status, answered flag, upvote count, two per-caller flags (did I upvote, is this mine), and a concurrency token. It is what every Q&A list renders.
- **Depends on**: [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) and [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware) (both implemented, from `MMCA.Common.Shared.DTOs`), [`QuestionStatus`](#questionstatus), and the `SessionQuestionIdentifierType`/`SessionIdentifierType`/`EventIdentifierType` aliases.
- **Concept, the anonymized identified read DTO.** `[Rubric §9, API & Contract Design]` (assesses stable read contracts distinct from the domain model) and `[Rubric §11, Security]` (assesses deliberate omission of identity). By implementing [`IBaseDTO<TIdentifierType>`](group-12-api-hosting-mapping.md#ibasedtotidentifiertype) (the DTO counterpart of the entity identity contract) the record declares its key as `Id` like every other DTO. No generic mapper produces it: [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder) assembles it, because the count and the flags are not entity state. The doc comment records the deliberate design: the DTO carries **no** user-identity fields at all, because questions display anonymously; the caller is related to the question only through the two per-caller flags `MyUpvote` and `IsMine` (BR-238). Those flags are computed per request against the calling user, they are not stored on the entity.
- **Concept, the shared-layer constant as the single source of a number.** `[Rubric §15, Best Practices & Code Quality]`. `TextMaxLength = 500` lives on the DTO, and the doc comment explains why: `Shared` is the lowest layer every consumer can reach, so the UI caps its input from here and `SessionQuestionInvariants.TextMaxLength` reads the same constant. The 500 is written once, and the client-side cap and the server-side invariant cannot drift apart.
- **Walkthrough**: one constant plus eleven members.
  - `public const int TextMaxLength = 500`, the BR-231 text cap shared with [`SessionQuestionInvariants`](#sessionquestioninvariants).
  - `required SessionQuestionIdentifierType Id`, the `IBaseDTO` key.
  - `required SessionIdentifierType SessionId` and `required EventIdentifierType EventId`, the event id denormalized at submission so the read model needs no join back to Conference.
  - `required string Text`, the question body.
  - `QuestionStatus Status` and `bool IsAnswered`, the moderation state and the answered mark.
  - `int UpvoteCount`, the number of active upvotes.
  - `bool MyUpvote` and `bool IsMine`, the per-caller flags: whether the calling user has an active upvote, and whether the calling user authored the question.
  - `DateTime CreatedOn`, when the question was submitted.
  - `byte[] RowVersion { get; init; } = []`, the optimistic-concurrency token that satisfies [`IConcurrencyAware`](group-12-api-hosting-mapping.md#iconcurrencyaware). The doc comment pins the contract: it is always present, and the client echoes it in the `If-Match` header of a moderation transition, so two moderators racing approve-versus-dismiss surface as a 412 Precondition Failed instead of the second decision silently applying ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)). `[Rubric §8, Data Architecture]`: the lost-update guard is carried by the read contract, not bolted on at the controller.
- **Why it's built this way**: keeping author identity off the DTO entirely (rather than sending it and hoping the UI hides it) means an anonymous-by-design feature cannot leak an author through the wire; the only caller-relative facts, `MyUpvote`/`IsMine`, are booleans computed for the one requester, so no other attendee's relationship to the question is ever exposed. Denormalizing `EventId` keeps the read model self-contained for filtering.
- **Where it's used**: returned by the submit, attendee-list and moderation-queue endpoints on [`SessionQuestionsController`](#sessionquestionscontroller) (the three moderation verbs answer 204, and the upvote endpoints answer the fresh count). It is built by [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs`), which is shared by the submit, attendee-list, and moderation-queue use cases so every surface computes the counts and per-caller flags the same way; the moderation view passes a `null` caller id, where `MyUpvote`/`IsMine` are not meaningful. It is rendered by [`SessionLiveQuestionPanel`](#sessionlivequestionpanel) and [`SessionLiveModerationPanel`](#sessionlivemoderationpanel) on the [`SessionLive`](#sessionlive) page and by [`PresenterView`](#presenterview), and patched in place by [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch).

### CreateLivePollCommand

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommand.cs` · Level 1 · record

- **What it is**: the CQRS command that requests creation of a live poll (as Draft). It wraps the transport [CreateLivePollRequest](#createlivepollrequest) together with two facts about the caller: their `speaker_id` claim (if any) and whether they hold the LiveManage capability.
- **Depends on**: [CreateLivePollRequest](#createlivepollrequest) (the request body shape, `MMCA.ADC.Engagement.Shared.LivePolls`), `SpeakerIdentifierType?` (Conference alias), and [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute), which the record carries because the handler decides the rights. It is dispatched to [CreateLivePollHandler](#createlivepollhandler).
- **Concept introduced**: **identity travels beside the request, never inside it.** The doc comment states the caller fields are "bound from the token at the API edge (never from the request)". This is the standard guard against a client claiming to be a speaker or organizer by putting it in the JSON body: the controller reads the speaker id from the validated JWT and evaluates the capability through the authorization service, then stamps both onto the command (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`). The manage flag is a capability check, not a role check: `CanManageLiveAsync` asks whether the caller holds `EngagementPermissions.LiveManage` "not merely the Organizer role" ([ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)). `[Rubric §11, Security]` assesses exactly this boundary between attacker-controlled input and trusted claims; splitting `Request` from the caller fields makes the trust boundary a compile-time shape. `[Rubric §6, CQRS & Event-Driven]` applies because this is the command half of the pattern taught in [Group 05](group-05-cqrs-pipeline.md).
- **Walkthrough**: positional `sealed record (CreateLivePollRequest Request, SpeakerIdentifierType? CallerSpeakerId, bool CallerCanManageLive)`. The nullable `CallerSpeakerId` encodes "the caller is not a speaker"; `CallerCanManageLive` is the capability bypass, true when the caller holds `engagement:live:manage`, which Organizer holds by default. The doc comment records the split rule the handler enforces: event-wide polls require an organizer, session polls also allow the session's assigned speakers (BR-236 shape).
- **Why it's built this way**: keeping authorization inputs on the command (rather than re-reading the HTTP context deep in the handler) keeps the Application layer host-agnostic and unit-testable: a test constructs the command with arbitrary claims and asserts the rights outcome.
- **Where it's used**: validated by [CreateLivePollCommandValidator](#createlivepollcommandvalidator), handled by [CreateLivePollHandler](#createlivepollhandler), constructed by [LivePollsController](#livepollscontroller).

### CreateLivePollRequestValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollRequestValidator.cs` · Level 7 · class

- **What it is**: the FluentValidation validator for the [CreateLivePollRequest](#createlivepollrequest) body: it checks the event id, question text, and the option list before the handler runs (BR-220).
- **Depends on**: `AbstractValidator<CreateLivePollRequest>` (FluentValidation), [LivePollInvariants](#livepollinvariants) (the domain's shared limits), and the `EventIdentifierType` alias.
- **Concept introduced**: **input validation reusing domain constants, not magic numbers.** Every length and count bound comes from `LivePollInvariants` (`QuestionMaxLength`, `MinOptions`, `MaxOptions`, `OptionTextMaxLength`), so the edge validator and the aggregate's own `Create` guard agree by construction rather than by two copies of the same number. `[Rubric §24, Forms/Validation/UX Safety]` assesses layered validation with actionable messages; each rule carries both a human `WithMessage` and a machine `WithErrorCode` (for example `"LivePoll.Question.Required"`) so a client can branch or localize on the code. `[Rubric §14, Testability]` applies because a pure validator with no dependencies is trivially unit-tested.
- **Walkthrough**: `EventId` must not equal `default(EventIdentifierType)`. `Question` is `NotEmpty` then `MaximumLength(LivePollInvariants.QuestionMaxLength)`. `Options` is `NotNull` then constrained by a `Must` list-pattern predicate `options is { Count: >= LivePollInvariants.MinOptions and <= LivePollInvariants.MaxOptions }`, which also handles the null case in the same expression. `RuleForEach(x => x.Options)` then applies `NotEmpty` plus `MaximumLength(LivePollInvariants.OptionTextMaxLength)` to each option string. Every rule pairs a message with an error code. Uniqueness of the option texts is not checked here; `LivePoll.Create` enforces it.
- **Why it's built this way**: validating shape at the edge lets the handler assume a well-formed request and spend its logic on authorization and cross-service checks; sourcing bounds from [LivePollInvariants](#livepollinvariants) keeps edge and domain in lockstep even when a limit changes.
- **Where it's used**: invoked by [CreateLivePollCommandValidator](#createlivepollcommandvalidator) via `SetValidator`, which is how it reaches the Validating decorator of the CQRS pipeline (see [Group 05](group-05-cqrs-pipeline.md)).

### CreateLivePollCommandValidator

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollCommandValidator.cs` · Level 8 · class

- **What it is**: the validator the pipeline actually resolves for [CreateLivePollCommand](#createlivepollcommand): it asserts the command carries a non-null `Request` and delegates the request's field rules to [CreateLivePollRequestValidator](#createlivepollrequestvalidator) (BR-220).
- **Depends on**: `AbstractValidator<CreateLivePollCommand>` (FluentValidation) and [CreateLivePollRequestValidator](#createlivepollrequestvalidator).
- **Concept introduced**: **composed validators via `SetValidator`.** The command validator does not restate the body rules; it validates the wrapper concern (a `Request` must be present) and then `SetValidator(new CreateLivePollRequestValidator())` reuses the request validator for the nested shape. This is the FluentValidation composition idiom, and it is why the pipeline (which resolves a validator for the *command* type) still enforces the body rules. `[Rubric §24, Forms/Validation/UX Safety]` and `[Rubric §15, Best Practices & Code Quality]` apply: one source of truth for body rules, composed rather than duplicated.
- **Walkthrough**: the constructor is a single expression-bodied `RuleFor(x => x.Request)` chain: `NotNull` with message "Request body is required." and code `"LivePoll.Request.Required"`, then `SetValidator` delegating to the request validator. The caller-identity members of the command (`CallerSpeakerId`, `CallerCanManageLive`) carry no rules here, deliberately: they are token-derived, so there is nothing a client could get wrong, and the authorization decision belongs to [CreateLivePollHandler](#createlivepollhandler).
- **Why it's built this way**: the Validating decorator resolves validators for the command type, so something must bridge to the reusable request validator without copying its rules. The framework registers that bridge by itself ([CommandRequestValidator](group-06-validation.md#commandrequestvalidatortcommand-trequest)) only for a command that implements [ICommandWithRequest](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest), and [CreateLivePollCommand](#createlivepollcommand) does not, so the module writes the thin command validator itself.
- **Where it's used**: auto-discovered by assembly scanning and applied by the Validating decorator before [CreateLivePollHandler](#createlivepollhandler) runs.

### CreateLivePollHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.Create` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/Create/CreateLivePollHandler.cs` · Level 10 · class

- **What it is**: the command handler that creates a live poll as Draft, enforcing the poll business rules (BR-220 shape, BR-221 created as Draft, BR-222 published event, BR-236 authoring rights) before persisting a [LivePoll](#livepoll) aggregate and returning its [LivePollDTO](#livepolldto).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (repository plus save), [LiveScopeGate](group-22-engagement-module.md#livescopegate) (the live layer's published-scope gate, which wraps the Conference [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice) lookups returning [SessionLiveInfo](group-17-conference-domain.md#sessionliveinfo)/[EventLiveInfo](group-17-conference-domain.md#eventliveinfo)), [LivePoll](#livepoll) and its [LivePollAuthorization](#livepollauthorization) helper, [LivePollDTOMapper](#livepolldtomapper), [Result](group-01-result-error-handling.md#result)/[Error](group-01-result-error-handling.md#error), `ILogger<CreateLivePollHandler>`, and [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult). It is a `sealed partial class` so the source generator can emit its logger method.
- **Concept introduced**: **branching authorization across a service boundary before touching the aggregate.** The handler splits on whether the request is session-scoped (`request.SessionId is { } sessionId`) and hands each scope to a private helper that returns `Result<bool>` (is the target published). `CheckSessionScopeAsync` fetches the session through `liveScopeGate.GetSessionAsync`, calls `LivePollAuthorization.EnsureCanManage` *with* the session info so assigned speakers are allowed, then guards that the session belongs to the given event. `CheckEventScopeAsync` instead requires the manage capability by passing `sessionInfo: null` to the same helper and only then reads the event through `liveScopeGate.GetEventAsync`. Only after rights and publish state pass does `HandleAsync` call `LivePoll.Create`. `[Rubric §6, CQRS & Event-Driven]` assesses the command-handler shape; `[Rubric §7, Microservices Readiness]` applies because the session and event facts come from Conference through a service interface behind the gate rather than a database join; `[Rubric §11, Security]` applies because rights are enforced server-side from the token-derived facts carried on [CreateLivePollCommand](#createlivepollcommand).
- **Walkthrough**: the primary constructor injects the four collaborators. `HandleAsync` awaits the scope helper with `ConfigureAwait(false)` and binds `isPublished` from it with `scope.TryGetValue`, short-circuiting with the helper's errors. Every `Result` unwrap uses the `TryGetValue(out var ...)` pattern, so the success value is bound in the same statement that tests for failure and no `Value!` null-forgiving access appears anywhere in the handler. In the session helper, an unreachable Conference (`LiveScopeGate.IsUnavailable`) is reported to every caller. The rights check comes next. Conference's refusal (no such session, a service session) is passed on as given only after it: a refused session has no speaker list, so only a LiveManage holder learns the reason, and anyone else learns only that they are not authorized. A session in another event then fails with `Error.Invariant("LivePoll.SessionNotInEvent", ...)` targeting `SessionId`, and otherwise the helper returns `Result.Success(sessionInfo.IsPublished)`. The event helper returns the rights errors, the gate's errors, or `Result.Success(eventInfo.IsPublished)`. Back in `HandleAsync`, an unpublished target is rejected with `Error.Invariant("LivePoll.EventNotPublished", "Polls can only be created for a published event.", ...)`. The aggregate is built with `LivePoll.Create(request.EventId, request.SessionId, request.Question, request.Options)`, whose failure is propagated as-is while `TryGetValue` binds `poll`. On success the handler takes the typed repository `unitOfWork.GetRepository<LivePoll, LivePollIdentifierType>()`, `AddAsync`es the poll, commits with `SaveChangesAsync(cancellationToken).ConfigureAwait(false)`, emits the source-generated `LogLivePollCreated(logger, poll.Id, request.EventId)` (declared `[LoggerMessage(Level = LogLevel.Information, ...)]` with the template `"Live poll {PollId} created for Event {ConferenceEventId}"`), and returns `Result.Success(dtoMapper.MapToDTO(poll))`. Every early guard returns `Result.Failure`, carrying either the upstream errors or an `Error.Invariant` built on the spot, so no exception is used for control flow.
- **Why it's built this way**: keeping authorization and publish-state checks in the handler (not the aggregate) lets [LivePoll](#livepoll)`.Create` stay purely about poll shape, while cross-service facts come from the Conference boundary through [LiveScopeGate](group-22-engagement-module.md#livescopegate), the one published-scope gate the live layer shares. That gate memoizes Conference's answer per scope for 15 seconds and turns an unreachable Conference into a retryable 503 rather than a 500; poll creation is its one manager-facing site, so for a caller who may manage polls there it passes Conference's refusal on and names an unpublished event instead of answering NOT FOUND (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveScopeGate.cs`). Splitting the two scopes into `Result<bool>` helpers keeps `HandleAsync` a straight line. The class doc records that the same boundary "also enforces the session eligibility rules BR-49/BR-91", so Engagement does not re-implement Conference's rules. The source-generated `[LoggerMessage]` gives allocation-free structured logging (`[Rubric §13, Observability & Operability]`). Its placeholder is `{ConferenceEventId}`, not `{EventId}`, because Microsoft.Extensions.Logging stamps every entry with its own `EventId` and the Serilog provider writes it under that same name, so a template's `{EventId}` is overwritten and the domain id never reaches the log store (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Observability/ArchitectureRules.LogTemplates.cs`). The rule is a fitness function on [NamingConventionTestsBase](group-29-testing-infrastructure.md#namingconventiontestsbase) (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/NamingConventionTestsBase.cs`), which ADC runs through its own [NamingConventionTests](group-29-testing-infrastructure.md#namingconventiontests) (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/NamingConventionTests.cs`).
- **Where it's used**: dispatched for [CreateLivePollCommand](#createlivepollcommand) through the CQRS decorator pipeline; reached from the `POST /LivePolls` action on [LivePollsController](#livepollscontroller) that [LivePollUIService](group-22-engagement-module.md#livepolluiservice)'s `CreateAsync` calls.

### ModerateQuestionCommand
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Moderate` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionCommand.cs` · Level 1 · record

- **What it is**: the CQRS command that carries one moderation action (approve, dismiss, mark-answered) against a single session question, together with the caller's identity and live-management capability as resolved at the API edge, and the concurrency token the caller stated in `If-Match`.
- **Depends on**: [`ModerationAction`](#moderationaction) (the action enum, same group), the [`AuthorizationNotRequiredAttribute`](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute) it carries, and the module identifier aliases `SessionQuestionIdentifierType` (Engagement `Shared`) / `SpeakerIdentifierType` (Conference `Shared`); handled through the [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) workflow, which is itself an [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult).
- **Concept introduced, identity-from-token commands.** `[Rubric §11, Security]` assesses whether authorization inputs come from a trusted source rather than the request body. Here the command records `CallerSpeakerId` and `CallerCanManageLive`, which the controller derives from the authenticated principal (the `speaker_id` claim and a capability check), never from client-supplied JSON, so an attacker cannot claim moderation rights by editing the payload. The flag is a **capability**, not a role name: its doc comment defines it as holding the LiveManage capability, `engagement:live:manage` (the constant [`EngagementPermissions`](group-22-engagement-module.md#engagementpermissions)`.LiveManage`), which the Organizer role holds by default. The summary states the rule the pair encodes (BR-236: organizers moderate everything, a session's assigned speakers moderate their own session's questions). Because that rule is not one flat permission, the command carries `[AuthorizationNotRequired(...)]`, whose reason says that the endpoint passes the caller's speaker id and right and the handler decides. `[Rubric §6, CQRS & Event-Driven]` is the plain command-as-record shape.
- **Walkthrough**: a `sealed record` with five positional members: `QuestionId` (which question), `Action` (the [`ModerationAction`](#moderationaction) to apply), `CallerSpeakerId` (nullable `SpeakerIdentifierType?`, present only for speakers), `CallerCanManageLive` (a `bool`, true when the caller holds the LiveManage capability), and `RowVersion`. That last member is a **non-nullable** `byte[]`: the doc comment says it is read from the request's `If-Match` header, so the optimistic-concurrency check of [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) is not opt-in on this command. There is no unconditional call path that constructs it without a token.
- **Why it's built this way**: keeping caller identity *in the command* (rather than reaching into `HttpContext` from the handler) keeps the Application layer host-agnostic and unit-testable, and makes the trust boundary explicit, since the API edge is the only place that reads claims. Carrying a capability flag rather than a role check means a stored grant of `engagement:live:manage` to another role moderates exactly as an organizer does, and the UI pages test the same capability through the token's permission claim, so the surface a user sees follows the rights the API accepts. Making the token a required member rather than an optional trailing parameter means every caller of the command has to state one, which matches the endpoint's conditional-only contract.
- **Where it's used**: constructed by [`SessionQuestionsController`](#sessionquestionscontroller)'s private `ModerateAsync`, which the three moderation verbs delegate to with a fixed [`ModerationAction`](#moderationaction). It first resolves the capability through `CanManageLiveAsync` (a one-liner over [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights)) and then builds the command inside the token lambda it hands to [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase)`.HandleConditionalCommandAsync`, which pulls the token off the header with [`SupportsIfMatchAttribute`](group-12-api-hosting-mapping.md#supportsifmatchattribute)`.RequiredToken`; handled by [`ModerateQuestionHandler`](#moderatequestionhandler).

### GetEventPollsQuery

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetEventPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsQuery.cs` · Level 1 · record

- **What it is**: the read-side query for the organizer manage view: all of an event's polls regardless
  of status. A `sealed record` over a single positional `EventId` that also implements
  [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission).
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
- **Walkthrough**: the positional `EventId` member and one computed
  property, `Permission => EngagementPermissions.LiveManage`. The pipeline's shared
  [AuthorizationGate](group-05-cqrs-pipeline.md#authorizationgate) matches `request is IRequiresPermission`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/AuthorizationGate.cs`) and
  short-circuits with a `Forbidden` failure when the caller does not hold that capability.
- **Why it's built this way**: the manage tab wants every poll (Draft, Open, Closed), so the query is
  deliberately unfiltered by status (doc comment). Its authorization is applied twice: at the
  controller edge with `[HasPermission(EngagementPermissions.LiveManage)]`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`), and again by the authorization
  decorator through `Permission`, so every path to this request runs under the same rule (the doc
  comment on the property), not only the HTTP one. The handler itself
  stays free of rights checks.
- **Where it's used**: constructed on the `GET /LivePolls?eventId=` action
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`) and handled by
  [GetEventPollsHandler](#geteventpollshandler), which maps to [LivePollDTO](#livepolldto).

### LivePollVoteChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/DomainEvents/LivePollVoteChanged.cs` · Level 2 · record

- **What it is**: the single domain event a [`LivePollVote`](#livepollvote) raises when a vote is cast, changed to another option, or soft-deleted.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), and the `LivePollVoteIdentifierType` / `LivePollIdentifierType` / `LivePollOptionIdentifierType` / `UserIdentifierType` aliases.
- **Concept introduced, the zero-id trap on `Added` events.** `[Rubric §6, CQRS & Event-Driven]` also covers whether a consumer can actually correlate an event back to its row. This entity's identity is database-generated (`[IdValueGenerated]`, see [`LivePollVote`](#livepollvote)), and the event is constructed **before** the INSERT runs and captured by value, so `VoteId` is **zero** for a brand-new vote and is never re-stamped afterwards. A reactivated vote does carry a real id, because that row already exists. The documented contract is therefore: correlate on `PollId` and `UserId`, which are both set before the event is raised, and never on `VoteId`. The same trap and the same workaround appear on [`SessionQuestionChanged`](#sessionquestionchanged) and [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged).
- **Concept introduced, BR-60 single-event pattern**: one event carrying [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) instead of a separate event type per transition (doc comment). Here the payload additionally carries the `OptionId` chosen *after* the change. The one consumer does not read it: it recomputes the whole tally from `PollId`.
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with five positional members: `State`, `VoteId`, `PollId`, `OptionId`, `UserId`.
- **Why it's built this way**: votes are high-frequency, so the event stays a thin id-only fact with no denormalized counts; consumers that need tallies recompute them through [`LivePollResultsBuilder`](#livepollresultsbuilder).
- **Where it's used**: raised inside [`LivePollVote`](#livepollvote)'s `Create` / `ChangeOption` / `Reactivate` / `Delete`; consumed by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler), which re-reads the poll with its options, rebuilds the tallies, and enqueues a `poll.results-changed` broadcast.

### SessionQuestionChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/SessionQuestions/DomainEvents/SessionQuestionChanged.cs` · Level 2 · record

- **What it is**: the single domain event a [`SessionQuestion`](#sessionquestion) raises when it is submitted, moderated, or soft-deleted.
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), [`QuestionStatus`](#questionstatus), and the `SessionQuestionIdentifierType` / `SessionIdentifierType` / `UserIdentifierType` aliases.
- **Concept reinforced, BR-60 single-event pattern** (see [`LivePollVoteChanged`](#livepollvotechanged)). `[Rubric §6, CQRS & Event-Driven]`. Unlike that vote event, this one carries a lifecycle status: [`QuestionStatus`](#questionstatus) rides along so a handler can tell a Pending question from an Approved or Dismissed one. Answered is not a status: marking a question answered sets `IsAnswered` and leaves the status Approved, so the event alone does not identify that transition.
- **Concept reinforced, the zero-id trap** (see [`LivePollVoteChanged`](#livepollvotechanged)). `QuestionId` is **zero** on the `Added` path because the identity is generated by the INSERT and the event is captured while the aggregate is still new. This is exactly why `UserId` is on the event at all: it is carried rather than read back from the row precisely because `QuestionId` is unusable on that path. `[Rubric §30, Compliance/Privacy/Data Governance]` is worth noting here: the same doc comment states `UserId` is **never surfaced on a DTO**, because questions display anonymously (BR-238). The event is an internal correlation channel, not a projection source.
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with five positional members: `State`, `QuestionId`, `SessionId`, `UserId`, `Status`.
- **Why it's built this way**: identical rationale to [`LivePollVoteChanged`](#livepollvotechanged), a compact lifecycle fact instead of five per-transition event types, with the submitter id added so a handler on the create path has the asker and the session without needing the row id.
- **Where it's used**: raised inside [`SessionQuestion`](#sessionquestion) on create, on each of the three moderation transitions, and on delete; consumed by [`SessionQuestionSubmittedPointsHandler`](group-22-engagement-module.md#sessionquestionsubmittedpointshandler), which must filter to the submission case because the same event also fires for moderation and deletion.

### SessionQuestionUpvoteChanged
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions.DomainEvents` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/SessionQuestions/DomainEvents/SessionQuestionUpvoteChanged.cs` · Level 2 · record

- **What it is**: the single domain event a [`SessionQuestionUpvote`](#sessionquestionupvote) raises when an upvote is cast, reactivated, or removed (soft-deleted).
- **Depends on**: [`BaseDomainEvent`](group-04-events-outbox.md#basedomainevent), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), and the `SessionQuestionUpvoteIdentifierType` / `SessionQuestionIdentifierType` / `UserIdentifierType` aliases.
- **Concept reinforced, BR-60 single-event pattern** plus the zero-id trap (both introduced at [`LivePollVoteChanged`](#livepollvotechanged)). `[Rubric §6, CQRS & Event-Driven]`. This is the thinnest of the three: an upvote has only two meaningful states, so the doc comment notes `Added` covers both cast and reactivated while `Deleted` covers un-upvoted, and `UpvoteId` carries the same "zero on a brand-new row, real on a reactivation" caveat with `QuestionId` and `UserId` as the correlation keys.
- **Walkthrough**: a `sealed record class : BaseDomainEvent` with four positional members: `State`, `UpvoteId`, `QuestionId`, `UserId`. No status field: upvotes have no lifecycle beyond active and removed.
- **Why it's built this way**: same BR-60 economy as its siblings, and because there is no status enum the [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) alone fully describes the change.
- **Where it's used**: raised inside [`SessionQuestionUpvote`](#sessionquestionupvote) on create, reactivate, and delete; consumed by [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler).

### LivePollAuthorization
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.Services` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollAuthorization.cs` · Level 3 · class (static, internal)

- **What it is**: the one shared rights check for authoring and moderation in the live layer. It decides whether a caller may manage (author, open, close, delete, moderate) content in a given scope.
- **Depends on**: [`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo) (the Conference-owned session snapshot it inspects), [`Result`](group-01-result-error-handling.md#result) and [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, the BR-236 rights shape as one authorization gate.** `[Rubric §11, Security]` assesses whether authorization is centralized and consistent rather than re-implemented per endpoint. Every authoring, lifecycle and moderation write, and every session-scoped moderator read, routes its rights decision through this one private rule (`CanManage`), so the rule "organizers manage everything; a speaker manages only content scoped to a session they are assigned to" lives in exactly one place. Attendee writes (a vote, a question, an upvote) do not use it, and the event-wide manage list ([GetEventPollsQuery](#geteventpollsquery)) declares the flat capability instead. The "organizer" half of that rule is expressed as a capability, not a role: the first input of every entry point is `callerCanManageLive`, documented as holding the LiveManage capability `engagement:live:manage`, which the API edge resolves from the caller's principal. `[Rubric §1, SOLID]`: authorization is one responsibility, not smeared across eight handlers. `[Rubric §7, Microservices Readiness]`: the speaker-assignment fact arrives as [`SessionLiveInfo`](group-17-conference-domain.md#sessionliveinfo)`.SpeakerIds` from the Conference service, so this check consumes a cross-service snapshot rather than reaching into another module's tables.
- **Walkthrough**: two public-to-the-assembly entry points over one private predicate.
  - `EnsureCanManage(bool callerCanManageLive, SpeakerIdentifierType? callerSpeakerId, SessionLiveInfo? sessionInfo, string source)` is the poll gate: it returns `Result.Success()` when `CanManage` is true, otherwise `Error.Forbidden("LivePoll.NotAuthorized", ...)` carrying the caller-supplied `source`.
  - `EnsureCanModerateQuestions(...)` takes the same four parameters and applies the same rule, but refuses with `Error.Forbidden("SessionQuestion.NotAuthorized", ...)` and a question-specific message, so a speaker moderating questions is never told they cannot manage a poll (doc comment).
  - `CanManage` is the shared rule. A caller holding the capability short-circuits to `true`. Otherwise the result is true only if a session scope is supplied **and** the caller has a speaker id **and** that id is in `sessionInfo.SpeakerIds`. Passing `sessionInfo` as `null` (event-wide scope) means only capability holders pass, which is exactly the intent for event-wide polls.
- **Why it's built this way**: a pure static helper keeps the rule dependency-free and trivially unit-testable, and the explicit `source` parameter threads the calling handler name into the error, which is this codebase's convention for stack-free tracing. Splitting the refusal by scope while keeping one predicate means the poll and Q&A verticals cannot drift on who is allowed, yet each surfaces an error code that names its own feature. Taking the capability as a plain `bool` keeps the claim and policy lookup at the API edge, so the rule never sees a principal.
- **Where it's used**: `EnsureCanManage` has eight call sites across six poll handlers: [`CreateLivePollHandler`](#createlivepollhandler), [`OpenLivePollHandler`](#openlivepollhandler), [`CloseLivePollHandler`](#closelivepollhandler), [`DeleteLivePollHandler`](#deletelivepollhandler), [`GetPollResultsHandler`](#getpollresultshandler) and [`GetSessionManagePollsHandler`](#getsessionmanagepollshandler). `EnsureCanModerateQuestions` has two, both in the Q&A vertical: [`GetModerationQueueHandler`](#getmoderationqueuehandler) and [`ModerateQuestionHandler`](#moderatequestionhandler). Three of those, the moderation queue, the poll results and the session manage list, are **reads**, which is the point of centralizing the rule: moderator-only reads and writes cannot drift apart. The poll results handler runs it only as a fallback, for a poll the audience may not read, and turns a refusal into not-found so that a draft cannot be told apart from a poll that does not exist (the exception is a Conference outage, when any existing poll answers 503 and a missing one still answers not-found).

### PollManagementPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.HappeningNow` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/PollManagementPanel.razor.cs` · Level 4 · class (Blazor component)

- **What it is**: the presentational panel behind the [`HappeningNow`](#happeningnow) page's Manage tab: it hosts the shared create-poll form for an event-wide poll and renders the event's poll lifecycle rows (open, close, delete). It performs the lifecycle calls itself and tells the page when to reload.
- **Depends on**: injected [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice) and [`IToastService`](group-15-common-ui-framework.md#itoastservice); the DTO [`LivePollDTO`](#livepolldto); `Result` from `MMCA.Common.Shared.Abstractions` and the [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`; the shared `DeleteConfirmation` component from `MMCA.Common.UI.Components.Forms`; and the child component [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform), which owns the draft and the create call. It implements `IAsyncDisposable`.
- **Concept introduced, the container/presentational split in Blazor.** `[Rubric §18, UI Architecture]` (assesses component decomposition and responsibility boundaries) and `[Rubric §19, State Management]` (assesses who owns which piece of state). The class doc states the division precisely: the panel hosts the shared [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform) (event-wide) and performs the lifecycle poll calls, while the page owns the *lists* and reloads them through the change callbacks, and the page keeps handling the live channel events. That is the container/presentational pattern: the panel renders and acts, the page is the container that holds the data and decides when to refetch. Parent-owned data arrives as `[Parameter]`s and the panel never mutates them, it raises `EventCallback`s instead. `[Rubric §15, Best Practices & Code Quality]`: pulling the authoring UI out of the page leaves the page focused on load, channel, and voting, and moving the draft into one shared form means the event-wide and session-scoped authoring surfaces run the same code.
- **Concept, two-way parameter binding for a shared busy flag.** The `IsSaving` / `IsSavingChanged` pair is Blazor's `@bind-IsSaving` convention: the page binds its own `IsSaving` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor`), and the panel forwards both halves of the pair to the create form (`PollManagementPanel.razor`), so whether the form creates or the panel runs a lifecycle action, the *page* re-renders, and the vote buttons in the polls tab disable together with this panel's own buttons while the action runs.
- **Walkthrough**, in teaching order:
  - **Injected services and parameters**: `PollService` and `Toast`, then `EventId` (`[EditorRequired]`, the event new polls are created against, forwarded to the form), `ManagePolls` (the event's manage list in every status, owned and refreshed by the page), the `IsSaving`/`IsSavingChanged` pair, and the two post-action callbacks `OnPollCreated` (forwarded to the form, which raises it after a create) and `OnPollLifecycleChanged`.
  - **Local state**: a `CancellationTokenSource _cts` for disposal-safe async, a `LifetimeToken` property (`_cts.LifetimeToken()`) that every service call reads instead of `_cts.Token`, because reading `Token` off a disposed source throws `ObjectDisposedException` whereas `LifetimeToken` yields a cancelled token once `DisposeAsync` has cancelled then disposed, so a handler that resumes after navigation stops through its `OperationCanceledException` path, and a `_deleteConfirm` reference to the shared confirmation dialog, bound in `PollManagementPanel.razor`. No form state lives here: the draft question and option rows, the option-count bounds (`LivePollDTO.MinOptions` / `LivePollDTO.MaxOptions`), and the create call belong to [`CreateLivePollForm`](group-22-engagement-module.md#createlivepollform) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Components/CreateLivePollForm.razor.cs`), rendered at the top of the panel's markup (`PollManagementPanel.razor`).
  - **Lifecycle actions**: `OpenPollAsync` and `ClosePollAsync` are one-liners passing the poll's `RowVersion` and `LifetimeToken` through to the service (the `If-Match` token, [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)); `DeletePollAsync` first awaits the shared `DeleteConfirmation` dialog and returns when it does not confirm (`if (!confirmed)`), the same confirm-first pattern the list pages use.
  - **The shared action runner**: `RunManageActionAsync` is one place for the raise-saving, call, report-or-toast, raise-`OnPollLifecycleChanged`, lower-saving sequence, so the three lifecycle actions cannot drift in their error and busy handling. `OperationCanceledException` is swallowed as expected-during-disposal and the saving flag is always lowered in `finally`. `[Rubric §1, SOLID]`.
  - **Error surfacing**: `ShowActionError` hands the failed result and the localized fallback to the shared `ActionErrorMessage` helper (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/ResultUiExtensions.cs`). Its doc comment states the split it applies: a refusal the API stated shows the server's own localized Problem Details message, while an unexpected fault shows the generic localized fallback ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9). `[Rubric §11, Security]`: a 500, a transport failure, or a timeout never leaks raw diagnostic text into the UI.
  - **Disposal**: cancels and disposes the `_cts`, then suppresses finalization.
- **Why it's built this way**: the panel does the calls but not the reloads because the page is the one holding both poll lists; routing the refresh back through `OnPollCreated`/`OnPollLifecycleChanged` (`HappeningNow.razor`) keeps one owner per piece of state and avoids two components fetching the same list. Localization is deliberately *not* given its own resource file: the markup injects `IStringLocalizer<HappeningNow>` (`PollManagementPanel.razor`), following the [`SessionLiveModerationPanel`](#sessionlivemoderationpanel) precedent, so the Manage tab keeps one resource set. `[Rubric §27, i18n]`.
- **Where it's used**: rendered inside the Manage tab of [`HappeningNow`](#happeningnow) (`HappeningNow.razor`), which the page renders only when `_canManageLive` is set (the LiveManage capability rather than a role name) and the manage read did not answer not-found. While that read is in the failed state, the tab shows the error with a Retry in place of the panel.
- **Caveats / not-in-source**: the panel has no `@page` directive and no route, it is a child component only. Its rendered layout, the MudBlazor controls, and the label keys live in the paired `PollManagementPanel.razor` markup file; the code-behind holds only the toast keys (`Snackbar.*`); the create form's own layout lives in `CreateLivePollForm.razor`.

### SessionLivePollPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLivePollPanel.razor.cs` · Level 4 · class

- **What it is**: the presentational child component that renders a session's open polls with their live tallies and casts the attendee's vote. It is the "polls" third of the container/presentational split of the [SessionLive](#sessionlive) page.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) (the vote call), [LivePollResultsDTO](#livepollresultsdto) (the per-poll tally model), [LivePollStatus](#livepollstatus) (the can-vote test in the markup), [IToastService](group-15-common-ui-framework.md#itoastservice) (error toasts), [IHapticFeedbackService](group-26-device-capability-layer.md#ihapticfeedbackservice) (native tactile confirmation), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`. The markup renders the shared `LivePollCard` component from the HappeningNow page folder.
- **Concept introduced**: **container/presentational split with parent-owned state.** The page ([SessionLive](#sessionlive)) is the container: it owns the poll list, the channel subscription, and the shared saving flag. This panel is presentational: it receives `Polls` as an `[EditorRequired]` `[Parameter]` and never loads them itself. The only state it mutates is an in-place patch of the passed-in list after a vote, so the container sees the fresh tally without a reload. `[Rubric §19, State Management]` assesses where state lives and who owns it: ownership stays with the page, the panel only renders and emits. `[Rubric §18, UI Architecture]` (component decomposition) is embodied by splitting one large live page into three focused panels that each own their own actions.
- **Walkthrough**: three injected services, `PollService`, `Toast`, `Haptics`. `Polls` is the `[EditorRequired]` `List<LivePollResultsDTO>` parameter; `IsSaving`/`IsSavingChanged` are the page-wide saving flag flowing in and back out so every section disables together. `LifetimeToken` wraps `_cts.LifetimeToken()` because reading `Token` off a disposed source throws `ObjectDisposedException`: disposal cancels before it disposes, so a handler that resumes after navigation gets a cancelled token and exits through its `OperationCanceledException` path. `VoteAsync(pollId, optionId)` fires `Haptics.Click()` first (a no-op off native heads, [ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), raises the saving flag through the callback, calls `PollService.CastVoteAsync` with `LifetimeToken`, and on success finds the poll by `PollId` and replaces it in the container-owned list in place. `OperationCanceledException` from disposal is swallowed, and the flag is always lowered in the `finally`. `ShowActionError` is the shared failure surface: it hands the result and the localized fallback to the `ActionErrorMessage` helper, and its doc comment states the split: an unexpected fault (a 500, a transport failure, a timeout) shows the generic localized fallback, while a refusal the API stated shows the server's own localized Problem Details message ([ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9 carve-out). `DisposeAsync` cancels and disposes the component's `CancellationTokenSource`. The markup loops the polls into `LivePollCard`, enabling the vote only while `poll.Status == LivePollStatus.Open` (`SessionLivePollPanel.razor`) and rendering an info alert when the list is empty.
- **Why it's built this way**: patching the returned tally into the shared list (rather than reloading) keeps the panel cheap and avoids a redundant round-trip, since the cast already returned the new counts. The saving flag is lifted to the page so a vote here also disables the Q&A submit and the moderation buttons, preventing overlapping mutations. `[Rubric §27, i18n]`: the panel's own strings are resource keys resolved through the `IStringLocalizer<SessionLive>` the markup injects, so all three panels share the page's resource set; `LivePollCard` has its own.
- **Where it's used**: instantiated by [SessionLive](#sessionlive)'s markup as the open-polls section (`SessionLive.razor`), which passes `_polls` and two-way-binds the shared saving flag.
- **Caveats / not-in-source**: the tally bars and vote buttons are rendered by `LivePollCard`, invoked from the sibling `SessionLivePollPanel.razor` file, not from this code-behind.

### SessionLiveModerationPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveModerationPanel.razor.cs` · Level 7 · class

- **What it is**: the presentational child component for the moderation section, rendered for LiveManage capability holders and speaker-claim holders: the question moderation queue (approve, dismiss, mark answered), the shared create-poll form scoped to this session, and the poll lifecycle rows (open, close, delete). It performs the moderation and lifecycle calls; the page reloads the affected lists through three separate change callbacks.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) and [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (the moderation and poll calls), the models [SessionQuestionDTO](#sessionquestiondto) and [LivePollDTO](#livepolldto), the enums [LivePollStatus](#livepollstatus) and [QuestionStatus](#questionstatus) (which buttons a row shows), the child component [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) (the create-poll draft and call), [IToastService](group-15-common-ui-framework.md#itoastservice), the shared `DeleteConfirmation` dialog, and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`.
- **Concept introduced**: **conditional writes from a moderation UI.** Every state transition this panel issues carries the `RowVersion` of the row the moderator was actually looking at, which travels as the request's `If-Match` header ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)), so two moderators racing approve against dismiss surface as a conflict instead of one silently overwriting the other. `QuestionRowVersion` and `PollRowVersion` look the token up from the list the row came from, and `RunConditionalModerationActionAsync` refuses outright when no token is held, toasting the generic failure rather than sending an unconditional write. A lookup finds no token only when the row has left the list since it was rendered, because a reload replaced the list. The code remark blames an item that arrived through a SignalR payload, but no payload adds a row to either list: both are filled only by the page's reads, and every row those return carries a token. `[Rubric §9, API & Contract Design]` assesses precondition semantics on the wire: the client states the version it read, and the server decides. `[Rubric §11, Security]` assesses defense in depth: the panel renders actions, but the server enforces the real per-session rights (BR-236, stated in the class doc); the page-side `_canModerate` gate is an affordance, not the trust boundary. `[Rubric §24, Forms/Validation/UX Safety]` covers the delete action, a destructive step that asks for confirmation first; the create-poll guard rails (option count held between `LivePollDTO.MinOptions` and `LivePollDTO.MaxOptions`, a question plus at least the minimum number of non-empty options before calling the service) live in the shared [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Components/CreateLivePollForm.razor.cs`).
- **Walkthrough**: injected `PollService`, `QuestionService`, `Toast`. Parameters: `SessionId`, `EventId` (the event new polls are created against), the `[EditorRequired]` `ModerationQueue` and `ManagePolls` lists, the shared `IsSaving`/`IsSavingChanged`, and the three reload callbacks `OnModerationChanged`, `OnPollCreated`, `OnPollLifecycleChanged` (the last is raised after a poll opens, closes or is deleted). `LifetimeToken` wraps `_cts.LifetimeToken()` so every call below passes a token that is cancelled, never disposed-and-throwing, after navigation. The `_deleteConfirm` reference to the `DeleteConfirmation` dialog is bound from the razor markup. There is no form state in this class: the markup renders [CreateLivePollForm](group-22-engagement-module.md#createlivepollform) with `EventId`, `SessionId`, the saving pair and `OnPollCreated` (`SessionLiveModerationPanel.razor`), so a poll created here is scoped to the session and the page's manage reload runs through the same callback. `GetManagePollRows()`, a method the markup calls for both the empty check and the row loop (`SessionLiveModerationPanel.razor`), projects the manage list into id, question, and status tuples for the lifecycle rows; because the session-scoped manage endpoint serves every moderator this panel renders for, there is no client-side fallback list. The three question transitions, `ApproveQuestionAsync`, `DismissQuestionAsync`, and `MarkQuestionAnsweredAsync`, all pass their looked-up token into `RunConditionalModerationActionAsync`, which delegates to `RunModerationActionAsync`: raise the saving flag, call, toast the success key, invoke `OnModerationChanged`, swallow the disposal cancellation, always lower the flag. `OpenPollAsync` and `ClosePollAsync` mirror the question path through `RunConditionalPollActionAsync` and `RunPollActionAsync`, which invokes `OnPollLifecycleChanged` so the page reloads both poll lists. `DeletePollAsync` is the one poll action that is not conditional on a row version: it awaits `_deleteConfirm.ShowAsync(question)`, which yields a plain `bool` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Forms/DeleteConfirmation.razor`), returns silently when that is `false`, then runs `PollService.DeleteAsync` through `RunPollActionAsync` with the `Snackbar.Deleted` key, the same confirm-first pattern as the organizer's manage panel. `ShowActionError` hands the result to the shared `ActionErrorMessage` helper, the same refusal-versus-fault split as the sibling panels. `DisposeAsync` cancels and disposes the token source.
- **Why it's built this way**: routing every transition through a conditional-write wrapper keeps the concurrency contract in one place: a transition that goes through the wrapper is never sent without a token. Splitting the change notification into three callbacks lets the container reload only the lists an action touched, which is why an approve does not refetch the poll tallies. The moderation queue and the manage rows are parameters rather than panel-owned state, so the page remains the single owner and the SignalR handler and the panel actions converge on the same reload paths. Hosting the shared create form instead of a private copy means the session and event-wide authoring surfaces cannot drift on the option bounds.
- **Where it's used**: instantiated by [SessionLive](#sessionlive) as the moderation section, guarded by the page's `_canModerate` flag inside the branch rendered only for a session eligible for the live layer (`SessionLive.razor`).
- **Caveats / not-in-source**: the moderation-queue cards, the lifecycle rows with their delete button (`SessionLiveModerationPanel.razor`), and the `DeleteConfirmation` dialog are laid out in `SessionLiveModerationPanel.razor`; the create form's field lengths bind to `LivePollDTO.QuestionMaxLength` and `LivePollOptionDTO.TextMaxLength` in `CreateLivePollForm.razor`.

### SessionLiveQuestionPanel
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveQuestionPanel.razor.cs` · Level 7 · class

- **What it is**: the presentational child component for the attendee Q&A surface: the submit box with dictation, the approved questions sorted by upvotes, the caller's own questions that are not approved (Pending or Dismissed), and the upvote toggle. It is the "questions" third of the [SessionLive](#sessionlive) split.
- **Depends on**: [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (submit and upvote calls), [SessionQuestionDTO](#sessionquestiondto) and [QuestionStatus](#questionstatus) (the question model and its states), [SubmitQuestionRequest](#submitquestionrequest) (the submit payload), [ISpeechToTextService](group-26-device-capability-layer.md#ispeechtotextservice) (dictation), [IToastService](group-15-common-ui-framework.md#itoastservice), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `ActionErrorMessage`.
- **Concept introduced**: **linked-token dictation as a toggle.** Voice input ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)) uses a second `CancellationTokenSource` linked to the component's own lifetime token (built on the `LifetimeToken` wrapper), so the same button both starts a dictation and cancels one already in flight, and component disposal tears down the in-flight listen along with everything else. `[Rubric §24, Forms/Validation/UX Safety]` assesses input UX and guard rails: the submit path warns on empty text before making any call and trims on send, and the markup caps the box at `SessionQuestionDTO.TextMaxLength`, 500 characters (`SessionLiveQuestionPanel.razor`). `[Rubric §21, Accessibility]`: the dictation button carries both an `aria-label` and a `title` that flip with the dictation state (`SessionLiveQuestionPanel.razor`), and the upvote button carries a fixed `aria-label` plus an `aria-pressed` that states whether the caller has upvoted. `[Rubric §19, State Management]` applies again: the panel patches the container-owned `Questions` list in place after an upvote, so the page stays the single owner.
- **Walkthrough**: injected `QuestionService`, `Toast`, `SpeechToText`. Parameters: `SessionId` and the `[EditorRequired]` `Questions` list, the shared `IsSaving`/`IsSavingChanged`, and the `OnQuestionSubmitted` reload callback. Two projection methods drive the markup, called from its empty check and its two loops (`SessionLiveQuestionPanel.razor`): `GetApprovedQuestions()` filters to `QuestionStatus.Approved` ordered by `UpvoteCount` descending then `CreatedOn`, and `GetMyModeratedQuestions()` surfaces the caller's own not-yet-approved questions via `IsMine`, oldest first, rendered with a status chip. `ToggleDictationAsync` cancels an in-flight dictation when one is running, otherwise creates the linked source, awaits `SpeechToText.ListenAsync` under the current UI culture, and appends the recognized text to whatever is already in the box, always clearing the dictation state in the `finally`. `SubmitQuestionAsync` validates, raises the saving flag, builds a [SubmitQuestionRequest](#submitquestionrequest) with the trimmed text, submits under `LifetimeToken`, clears the box, toasts success, and invokes `OnQuestionSubmitted` so the page reloads its lists. `ToggleUpvoteAsync` calls remove-or-add based on `MyUpvote`, both under `LifetimeToken`, then patches the returned count and the flipped marker into the list in place with a `with` expression, which `GetApprovedQuestions()` re-sorts on the next render. `ShowActionError` hands the result and the localized fallback to the shared `ActionErrorMessage` helper, the same refusal-versus-fault split the sibling panels use. `DisposeAsync` cancels and disposes the component's token source and disposes any dictation source.
- **Why it's built this way**: patching the upvote count locally rather than reloading keeps the sort responsive under rapid toggling, and the channel's `question.upvote-changed` broadcast reconciles every other client. Lifting the saving flag to the page disables the poll and moderation sections of the same page during a submit, so two such actions started from the same page do not overlap.
- **Where it's used**: instantiated by [SessionLive](#sessionlive) as the Q&A section (`SessionLive.razor`, rendered only for a session eligible for the live layer), which passes `_questions`, the session id, and the reload callback.
- **Caveats / not-in-source**: the submit box, the dictation button (rendered only when `SpeechToText.IsSupported`, `SessionLiveQuestionPanel.razor`), and the question cards live in `SessionLiveQuestionPanel.razor`.

### PresenterView
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/PresenterView.razor.cs` · Level 8 · class

- **What it is**: the chrome-less, large-type projector page for a session's live layer: the session title, the open polls as big result bars, and the top approved questions by upvotes. It takes no input; it is meant to be thrown on the room screen and left to refresh itself from the live channel.
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice) and [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice) (the data loads), [ISessionLookupService](group-22-engagement-module.md#isessionlookupservice) plus [SessionInfo](group-22-engagement-module.md#sessioninfo) (the single-session label), [SessionStatuses](group-17-conference-domain.md#sessionstatuses) (the live-layer eligibility check), [NotificationHubService](group-15-common-ui-framework.md#notificationhubservice) (the SignalR channel subscription), the channel key and event constants [LivePollChannel](#livepollchannel) and [SessionQuestionChannel](#sessionquestionchannel), the patch helper [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch), the join-once handle [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription), the supersede guard [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard), the models [LivePollResultsDTO](#livepollresultsdto) and [SessionQuestionDTO](#sessionquestiondto), [QuestionStatus](#questionstatus), [IToastService](group-15-common-ui-framework.md#itoastservice), and the [ResultUiExtensions](group-15-common-ui-framework.md#resultuiextensions) helper `IsNotFound`.
- **Concept introduced**: **patch-on-broadcast versus reload-on-broadcast for a hot channel.** The projector stays connected to the session channel for the whole of a live poll, so reloading on every broadcast would multiply backend reads at exactly the wrong moment. `HandleChannelEventAsync` therefore patches the two high-frequency tally events in place from the broadcast payload, which already carries the fresh counts (BR-229/BR-238), and only falls back to a full reload for structural events. The patch runs inside `InvokeAsync` because the SignalR callback arrives off the renderer's dispatcher, where the render tree enumerates the same lists (L215). `[Rubric §12, Performance & Scalability]` assesses how a design behaves under load: the patch path is a deliberate fan-out mitigation. `[Rubric §23, Front-End Performance]` covers client render and network cost: replacing one list element and calling `StateHasChanged` is far cheaper than a full refetch and rebind. `[Rubric §13, Observability & Operability]` is under-used here: a patch that cannot be applied degrades silently into a reload with no counter or log.
- **Walkthrough**: `TopQuestionCount = 5`; five injected services; the `Id` route parameter. State is `_loadedId` (the route id last loaded), the `LatestLoadGuard` `_load` with its `_sessionToken`, `IsLoading`, `_loadError` and `_session`, the `_isLiveUnavailable` flag (BR-49), `_polls` and `_questions`, and the join-once `LiveChannelSubscription` `_channel`. `GetTopQuestions()`, a method the markup calls for its empty check and its loop (`PresenterView.razor`), projects the approved questions by upvotes, then age, capped at `TopQuestionCount`. Blazor reuses a routed instance when only the `Id` changes (a presenter deep link to another session), so the load is per route id: `OnParametersSetAsync` short-circuits during the SSR prerender pass via `RendererInfo.IsInteractive` so the loads do not run twice per visit, skips when `Id == _loadedId`, and otherwise records the id and calls `LoadSessionAsync`. That method begins the guard, which supersedes and cancels the previous session's work, clears the session, error, live-unavailable flag and lists and raises the loading flag so a navigation never shows the previous session, and leaves the previous channel. It then point-reads the session with `SessionLookup.GetByIdAsync` under the new token, treating a not-found result as the view's own "not found" alert and anything else as a load failure. A session that [SessionStatuses](group-17-conference-domain.md#sessionstatuses)`.IsEligible` rejects (declined, cancelled or otherwise ineligible, BR-49) has no live layer: the server answers its open-poll and question lists as empty, so the view sets `_isLiveUnavailable` and returns before making any of those calls, the same rule [SessionLive](#sessionlive) applies. Otherwise it calls `LoadAsync`. Its `finally` clears `IsLoading` only when `_load.IsCurrent(generation)`, leaving the flag to the load that replaced a superseded one. `OnAfterRenderAsync` is deliberately not `firstRender`-gated: the first render fires at the first `await` of the session load while `_session` is still null, so a `firstRender`-only join never attached (BR-229/BR-238). Instead `_channel.IsJoined` is the already-joined guard, and an ineligible session is skipped as well, so it never joins its channel. The join runs on the first render after the session load completes: `_channel.JoinAsync` on `LivePollChannel.ForSession(Id)` with `HandleChannelEventAsync` as the event callback and `() => InvokeAsync(ReloadAsync)` as the reconnect callback, so a restored hub connection re-reads what was missed while it was down, once per connection. `HandleChannelEventAsync` matches `LivePollChannel.PollResultsChanged` to `LiveBroadcastPatch.TryApplyPollResults(..., preserveMyVote: false)` and `SessionQuestionChannel.QuestionUpvoteChanged` to `TryApplyUpvoteCount`, both on the dispatcher, re-rendering on a successful patch; every other event, and any payload that could not be applied, falls through to `ReloadAsync`. `ReloadAsync` is the view's one background reload, shared by a structural event, a patch that could not be applied, and a restored connection: it runs `LoadAsync`, toasts a transient failure rather than crashing the projector, re-renders on success, and swallows the disposal cancellation. `LoadAsync` refetches the open session polls and the questions under the session token, checking cancellation after each so a superseded read never assigns, and returning a failed [Result](group-01-result-error-handling.md#result) on either refusal. `FormatSessionTime` renders the start-end range under the current culture. `DisposeAsync` disposes the guard (cancelling in-flight work) and the channel handle, which leaves the channel.
- **Why it's built this way**: the projector shows no per-user data, so it passes `preserveMyVote: false` and takes the broadcast tally wholesale, unlike the attendee page, which must carry its own vote marker across the patch ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) is the transport this rests on). The SSR-prerender skip and the point read (rather than fetching the whole session catalog to label one row) are the same load-shedding instincts applied to first paint.
- **Where it's used**: a routed page at `/conference/sessions/{Id:int}/present` under `PresenterLayout` and `[Authorize]` (`PresenterView.razor`), reached from the Present button that [SessionLive](#sessionlive) renders for moderators of an eligible session.
- **Caveats / not-in-source**: the route template, the layout choice, the live-unavailable alert shown in place of the polls and questions for an ineligible session (`PresenterView.razor`), and the big result bars (percentages computed inline at `PresenterView.razor`) live in `PresenterView.razor`, not in this code-behind.

### SessionLive
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.SessionLive` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.Loading.cs` · Level 8 · class

- **What it is**: the routed session Live page and the container for the whole per-session live experience: the session's open polls with live tallies, the attendee Q&A surface, and a moderation panel rendered for LiveManage capability holders and speaker-claim holders. It owns the lists, the channel subscription, and the shared saving flag, and renders the three sections through presentational child panels. The class is split over three partial files: the main code-behind (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLive.razor.cs`), the first load of a known session, and the reload callbacks (`SessionLive.Reloads.cs`).
- **Depends on**: [ILivePollUIService](group-22-engagement-module.md#ilivepolluiservice), [ISessionQuestionUIService](group-22-engagement-module.md#isessionquestionuiservice), [ISessionLookupService](group-22-engagement-module.md#isessionlookupservice) plus [SessionInfo](group-22-engagement-module.md#sessioninfo), [NotificationHubService](group-15-common-ui-framework.md#notificationhubservice), [IToastService](group-15-common-ui-framework.md#itoastservice); the join-once handle [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription), the supersede guard [LatestLoadGuard](group-15-common-ui-framework.md#latestloadguard), and the patch helper [LiveBroadcastPatch](group-22-engagement-module.md#livebroadcastpatch); the child panels [SessionLivePollPanel](#sessionlivepollpanel), [SessionLiveQuestionPanel](#sessionlivequestionpanel), [SessionLiveModerationPanel](#sessionlivemoderationpanel); the channel constants [LivePollChannel](#livepollchannel) and [SessionQuestionChannel](#sessionquestionchannel); the models [LivePollResultsDTO](#livepollresultsdto), [SessionQuestionDTO](#sessionquestiondto), [LivePollDTO](#livepolldto); [EngagementPermissions](group-22-engagement-module.md#engagementpermissions), [ClaimNames](group-24-identity-module.md#claimnames) and [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths); [SessionStatuses](group-17-conference-domain.md#sessionstatuses) (the live-layer eligibility check); plus `AuthenticationState` and MudBlazor's `BreadcrumbItem`.
- **Concept introduced**: **container-owns-state, panels-own-actions, with post-action reload callbacks.** Each presentational panel performs its own service call. A vote or an upvote then patches the passed-in list from the returned counts; every other action invokes an `EventCallback`, so the page (the single owner of every list) reloads exactly what the action affected: `ReloadManagePollsAsync` (`SessionLive.Reloads.cs`), `ReloadQuestionListsAsync`, `ReloadModerationListsAsync`, `ReloadPollListsAsync`, kept in a partial file of their own. All four are one-liners over the same `RefreshAsync` body, and two of them widen the reload when `_canModerate` is set. `[Rubric §19, State Management]` is embodied cleanly: one source of truth per list, and a narrow patch-or-reload contract between page and panels. A second state-management idea sits beside it: the page is a routed instance that Blazor reuses when only `Id` changes, so it loads per route id and supersedes the previous session's work with a `LatestLoadGuard` (`SessionLive.razor.cs`). `[Rubric §11, Security]`: the page computes `_canModerate` from the LiveManage capability claim (`HasPermissionClaim(EngagementPermissions.LiveManage)`) or the presence of a [ClaimNames](group-24-identity-module.md#claimnames)`.SpeakerId` claim, but the code is explicit that this is a UI affordance only. The server is the authority on per-session rights (BR-236), and a speaker whose claim does not match this session gets a refusal on the moderation-queue read, at which point the page sets `_canModerate = false` and degrades to the attendee view. Only a `Forbidden` or not-found answer counts as that rights verdict; a transient failure (timeout, 5xx, transport) keeps the panel and the Present button, toasts the generic failure, and leaves the next channel event or panel action as the retry. A third idea is **overlap the reads, apply them in order**: `LoadLiveDataAsync` starts the poll, question and (for a moderator) moderation-queue reads together, then applies the results one at a time under the gates a sequential load would use. `[Rubric §23, Front-End Performance]` assesses how quickly a page becomes useful; here the independent reads overlap instead of queueing, without changing which state the page ends up showing when one of them fails.
- **Walkthrough**: five injected services (`SessionLive.razor.cs`), the cascading `AuthState`, and the `Id` route parameter. State: `_loadedId` (the route id last loaded), the `LatestLoadGuard` `_load` with its `_sessionToken` (the guard's token is cancelled by the next route change and by disposal, so a late-resuming load stops through its `OperationCanceledException` path instead of writing the previous session's lists), breadcrumbs, `IsLoading`/`IsSaving`, `_loadError` and `_canModerate`, the `_isLiveUnavailable` flag (BR-49), `_session`, `_polls`, `_questions`, `_moderationQueue`, `_managePolls`, and the [LiveChannelSubscription](group-22-engagement-module.md#livechannelsubscription) field. `OnInitialized` builds the breadcrumb trail synchronously. `OnParametersSetAsync` returns early during the SSR prerender pass, skips when `Id == _loadedId`, and otherwise calls `LoadSessionAsync`. That method begins the guard, resets the session, error, moderation flag, live-unavailable flag and every list so a navigation never shows (or hands the panels) the previous session's title, lists or rights, leaves the previous channel, computes `_canModerate`, and point-reads the session under the new token (with a not-found result rendering the page's own info alert rather than an error). A session that [SessionStatuses](group-17-conference-domain.md#sessionstatuses)`.IsEligible` rejects (declined, cancelled or otherwise ineligible, BR-49) has no live layer: the server answers its open-poll and question lists as empty and refuses its moderation reads, so the page sets `_isLiveUnavailable` and returns before any poll, question or moderation read. Otherwise it awaits `LoadLiveDataAsync`, in the partial `SessionLive.Loading.cs`. That method starts the open-poll and question reads, plus the moderation-queue read when `_canModerate` is set, awaits all of them before applying any, then applies the polls and, only if those succeeded, the questions. A failure of either sets `_loadError` and returns, so the moderation data is settled only once both loaded. The manage-poll read is deliberately not started early, because the moderation queue's answer decides whether it runs at all. `ApplyList<T>` is the shared apply step: it throws if the token was cancelled, so a superseded read never writes its list, turns a refusal into a failed `Result`, and otherwise assigns the list. Back in `LoadSessionAsync`, `IsLoading` is cleared in the `finally` only when `_load.IsCurrent(generation)` (`SessionLive.razor.cs`), so a superseded load leaves the flag to its replacement. `OnAfterRenderAsync` uses the same not-`firstRender`-gated join as the projector view, with `_channel.IsJoined` as the already-joined guard and an ineligible session skipped, so it never joins its channel; a route change resets `_session` and leaves the old channel, so the first render after the new session loads joins `LivePollChannel.ForSession(Id)` with `HandleChannelEventAsync` as the event callback and `() => InvokeAsync(ResyncAfterReconnectAsync)` as the reconnect callback. `HandleChannelEventAsync` tries the tally fast path first, then routes structural events: any `poll.` prefix reloads the poll lists, `SessionQuestionChannel.QuestionPendingCountChanged` reloads only the moderation queue and only for moderators, and any `question.` prefix reloads the question lists. `TryHandleTallyEventAsync` returns `false` for a non-tally event so the caller continues to the structural routing, and `true` once the event was handled. It patches inside `InvokeAsync` on the renderer's dispatcher, since hub callbacks run off it (L215), passing `preserveMyVote: true` so the attendee's own vote marker survives the patch, and when the payload cannot be applied it falls back to the targeted reload of just that list. The comment records the concrete reason for the patch path: reload-on-broadcast turned V voters times C viewers into V*C authenticated refetches per hot poll, colliding with the per-user rate limiter under burst voting. `RefreshAsync(params Func<Task<Result>>[])` is the page's one reload: it runs the named loads in order, stops at the first failure with a generic toast, re-renders on success, and swallows the disposal cancellation. `LoadListAsync<T>` is the one list load behind those reloads, parameterized by the fetch and the field assignment; it captures the session token, calls the fetch with it, and hands the result to the same `ApplyList` the first load uses, which is what makes `LoadPollsAsync`, `LoadQuestionsAsync`, and `LoadModerationQueueAsync` one-liners. `LoadModerationDataAsync` takes the already-applied queue result rather than fetching it: it settles the moderator view from that result and then, unless the server refused the rights, loads the manage list. `LoadManagePollsAsync` calls the session-scoped `GetSessionManagePollsAsync`, which carries the BR-236 rights rather than the LiveManage capability alone, so a speaker moderating their own session gets the real list (every status, each row carrying its concurrency token) with the server doing the filtering; it is best-effort, so any failed read, a transient one included, leaves the manage list empty and never fails a reload chain. `DisposeAsync` disposes the guard, cancelling the in-flight session load, and disposes the channel handle, which leaves the channel. The partial `SessionLive.Reloads.cs` holds the four post-action reloads named above and `ResyncAfterReconnectAsync` (`SessionLive.Reloads.cs`): SignalR delivers nothing while the hub connection is down, so on reconnect every list the viewer sees is re-read in one `RefreshAsync` chain (polls, manage polls, questions and moderation queue for a moderator; polls and questions otherwise), which stops at the first failure and reports one toast rather than one per list.
- **Why it's built this way**: the container/presentational split keeps one page from ballooning while preserving a single owner for each list and for the saving flag. The tally patch path answers a named failure mode, recorded in the code comments: refetches colliding with the per-user rate limiter. Overlapping the first reads is safe because none of them reads what another writes, and applying them in a fixed order keeps the outcome the same as a one-after-another load whichever read fails; `SessionLiveConcurrentLoadTests` pins the overlap and the load error that a failed poll or question read ends in (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/SessionLive/SessionLiveConcurrentLoadTests.cs`). Pushing the manage-poll read to a session-scoped endpoint removes a client-side session filter and a capability-only refusal that a speaker moderator would otherwise have had to work around. Testing the LiveManage capability rather than the Organizer role name keeps the moderation affordance aligned with what the API's capability check accepts. `[Rubric §18, UI Architecture]`: three panels plus one container is the decomposition; `[Rubric §9, API & Contract Design]` shows up in the read shapes, where each list has its own endpoint scoped to what the caller is allowed to see rather than one over-broad read filtered on the client.
- **Where it's used**: a routed `[Authorize]` page at `/conference/sessions/{Id:int}/live` (`SessionLive.razor`), reached from the Happening Now rows via [EngagementRoutePaths](group-22-engagement-module.md#engagementroutepaths), from the public session detail page's Live button through [ISessionLiveUIService](#isessionliveuiservice), and from the [SpeakerDashboard](group-21-conference-ui.md#speakerdashboard) through [ConferenceRoutePaths](group-21-conference-ui.md#conferenceroutepaths); it renders the Present button to [PresenterView](#presenterview) for moderators of an eligible session (`SessionLive.razor`), shows a live-unavailable alert in place of the panels for an ineligible one, and otherwise instantiates the three panels.
- **Caveats / not-in-source**: the route template, breadcrumbs, loading, error and live-unavailable states, and the three panel instantiations with their parameter wiring live in `SessionLive.razor`; the first load of the live lists lives in the partial `SessionLive.Loading.cs`; the reload callbacks and the reconnect resync live in the partial `SessionLive.Reloads.cs`.

### LivePollResultsBuilder
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.Services` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/Services/LivePollResultsBuilder.cs` · Level 9 · class (sealed)

- **What it is**: the shared read-side service that computes poll result tallies: per-option active-vote counts, the total, the caller's own vote when there is a caller, the poll's concurrency token, and a `TalliedAtTicks` monotonic marker. It computes one poll or a whole set with the same code path.
- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (for the read repository), [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) (async materialization without an EF dependency in the Application layer), `TimeProvider` (stamps the tally marker), [`LivePoll`](#livepoll) / [`LivePollVote`](#livepollvote), and the result DTOs [`LivePollResultsDTO`](#livepollresultsdto) / [`LivePollOptionResultDTO`](#livepolloptionresultdto).
- **Concept introduced, computing tallies with a grouped SQL COUNT instead of materializing votes.** `[Rubric §12, Performance & Scalability]` assesses whether hot read paths avoid loading whole tables. The comment above the grouped count states the intent: tallies come from a `GroupBy(new { LivePollId, OptionId }).Select(Count())` that returns one row per (poll, option) rather than one row per vote, on a path that runs on every vote, every results read, every open-polls listing, and every results broadcast. Centralizing this in one builder means all four surfaces compute results identically.
- **Concept introduced, batching a per-item query into a set-wide one.** `[Rubric §12, Performance & Scalability]` again, on round trips rather than row counts. `BuildManyAsync` takes the whole poll set and issues a **fixed** number of queries: one grouped `COUNT` over every poll and, only when a caller is present, one read of that caller's votes across the same set. The doc comment states the bound: a session with a dozen open polls costs at most two round trips rather than two per poll. Single-poll callers are not a separate code path; `BuildAsync` simply wraps its argument in a one-element list and takes `results[0]`, so there is only one implementation to keep correct.
- **Concept introduced, making the parts add up to the whole.** `[Rubric §9, API & Contract Design]` covers whether a payload is internally consistent. The projection keeps only the options a poll still presents (`.Where(o => !o.IsDeleted)`), so votes cast on an option that was later removed are excluded from the breakdown, and `TotalVotes` is summed from that same projected list rather than counted independently. A client computing percentages from the parts therefore always reconciles with the total. Both comments say so in place.
- **Concept introduced, a monotonic marker so unordered broadcasts can be discarded.** `[Rubric §9, API & Contract Design]` again, on whether a payload lets a consumer reason about ordering. Broadcasts are computed at dispatch and enqueued unordered, so a client can receive an older tally after a newer one. `BuildManyAsync` therefore stamps `timeProvider.GetUtcNow().UtcTicks` as `talliedAtTicks` **before** it reads (L206), and every assembled [`LivePollResultsDTO`](#livepollresultsdto) carries it as `TalliedAtTicks`. On one clock, stamping first means a tally includes every vote committed before its own stamp, and a client ignores a tally older than the one it applied. The code comment goes further, saying a later stamp always describes a later read; the stamp and the read are separate steps, so two overlapping calls can still read in the opposite order. The stamp is the replica's own wall clock, so clock skew between two Engagement replicas can still misorder two tallies. One stamp is shared by the whole poll set of a call.
- **Walkthrough**: a primary constructor takes [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor) and a `TimeProvider`; the class has three members.
  - `BuildAsync(poll, userId?, cancellationToken)`: null-checks the poll, delegates to `BuildManyAsync([poll], ...)`, and returns the single element.
  - `BuildManyAsync(polls, userId?, cancellationToken)`: null-checks, returns an empty list for an empty input before touching the database, takes a no-tracking read repository for [`LivePollVote`](#livepollvote) and the distinct poll ids, then stamps `talliedAtTicks`. It runs the grouped count over `voteRepo.TableNoTracking` filtered by `pollIds.Contains(v.LivePollId)` and folds the rows into a dictionary keyed by the `(LivePollId, OptionId)` tuple. The caller's own votes are a **separate** set-wide read issued only when `userId` is non-null: broadcast payloads pass `null` and skip it entirely (BR-229). Finally it maps every poll through `Assemble` in the order supplied, passing the shared stamp.
  - `Assemble(poll, countsByPollOption, myVoteByPoll, talliedAtTicks)`, a private static: filters to non-deleted options, orders by `Sort`, and projects each into a [`LivePollOptionResultDTO`](#livepolloptionresultdto) whose `VoteCount` comes from the dictionary via `GetValueOrDefault`, so an option with zero votes still appears. It then assembles the [`LivePollResultsDTO`](#livepollresultsdto) with poll id, question, status, the summed `TotalVotes`, the options, `MyVoteOptionId` (null when no caller or no vote), `RowVersion` and `TalliedAtTicks`. The `RowVersion` line is deliberate: the concurrency token travels with the results so a surface fed only by results holds the token it puts in the `If-Match` header of an open or close. Neither ADC manage panel relies on it: both take the token from their [`LivePollDTO`](#livepolldto) rows.
- **Why it's built this way**: the grouped count keeps the number of rows returned proportional to option count rather than vote count, and the set-wide shape keeps the round-trip count constant rather than proportional to the number of polls on screen. Skipping the "my vote" read for broadcast payloads (which have no single caller) avoids a pointless query on the fan-out path.
- **Where it's used**: registered as scoped in the module's `DependencyInjection` and injected into [`CastVoteHandler`](#castvotehandler), [`GetPollResultsHandler`](#getpollresultshandler), and [`GetOpenPollsHandler`](#getopenpollshandler) (the one outside caller of `BuildManyAsync`), and resolved out of a fresh scope by [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) for the results broadcast.
- **Caveats / not-in-source**: `Options` must already be loaded on every passed [`LivePoll`](#livepoll) (via an explicit include of `nameof(LivePoll.Options)`, as [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) does). `Assemble` reads `poll.Options` directly and does not load it; the XML docs say so.

### HappeningNow
> MMCA.ADC.Engagement.UI · `MMCA.ADC.Engagement.UI.Pages.HappeningNow` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.Loading.cs` · Level 10 · class (Blazor page)

- **What it is**: the conference-day home page at `/happening-now`. It shows now-and-next sessions, the event's open live polls with live tallies, and (for callers holding the LiveManage capability) a poll-manage tab, and it joins the event's live channel while the event is live so poll events refresh the tallies without polling. The class is split over three partial files: the main code-behind (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor.cs`), the first load of a known event, and the reload callbacks for the poll-management panel (`HappeningNow.Reloads.cs`).
- **Depends on**: injected [`ILiveEventUIService`](group-22-engagement-module.md#iliveeventuiservice), [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice), [`INowNextService`](group-22-engagement-module.md#inownextservice), [`NotificationState`](group-15-common-ui-framework.md#notificationstate), [`NotificationHubService`](group-15-common-ui-framework.md#notificationhubservice), [`IToastService`](group-15-common-ui-framework.md#itoastservice), [`IHapticFeedbackService`](group-26-device-capability-layer.md#ihapticfeedbackservice), and the BCL `TimeProvider`; the DTOs [`LiveEventContext`](group-22-engagement-module.md#liveeventcontext), [`LivePollResultsDTO`](#livepollresultsdto), [`LivePollDTO`](#livepolldto), and [`NowNextSessionInfo`](group-22-engagement-module.md#nownextsessioninfo), plus the [`NowNextSnapshot`](group-22-engagement-module.md#nownextsnapshot) the now-next read returns; the [`LivePollChannel`](#livepollchannel) key and event vocabulary; the UI helpers [`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription), [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer), and [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch); the capability constant [`EngagementPermissions`](group-22-engagement-module.md#engagementpermissions)`.LiveManage`; the [`ResultUiExtensions`](group-15-common-ui-framework.md#resultuiextensions) helpers `ActionErrorMessage` and `IsNotFound`; [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate), which records where each poll list stands; and the child component [`PollManagementPanel`](#pollmanagementpanel). It implements `IAsyncDisposable`.
- **Concept introduced, the live Blazor surface: prerender-safe load, then interactive channel join.** `[Rubric §18, UI Architecture]` (assesses component lifecycle and separation of load from live wiring), `[Rubric §19, State Management]`, and `[Rubric §23, Front-End Performance]`. The page splits its lifecycle in two. `OnInitializedAsync` starts the data load by returning `LoadAsync()`, the same method the error state's Retry action calls (`HappeningNow.razor`): it reads the manage flag from the cascading `AuthenticationState` via `HasPermissionClaim(EngagementPermissions.LiveManage)` (the capability and not the Organizer role name, so a stored grant to another role shows the same management surface the API then accepts), fetches the current [`LiveEventContext`](group-22-engagement-module.md#liveeventcontext) and returns early if there is none, then hands the event to `LoadEventDataAsync`, which starts the sessions, open-poll and (only for capability holders) manage-list reads together and applies the poll reads only once the sessions loaded. The live wiring waits for `OnAfterRenderAsync`. Note what that method is **not**: it is not `firstRender`-gated, and the comment explains why. First render fires at the first `await` inside `OnInitializedAsync`, while `_liveEvent` is still null, so a `firstRender`-only join would never attach (BR-229). Instead the join happens on the first render *after* the load, using the subscription's own `IsJoined` as the already-joined guard and `RendererInfo.IsInteractive` to keep a non-interactive component test from dialling the hub (Blazor never runs `OnAfterRenderAsync` during prerendering). It also refuses to join unless the event is live right now, reading the clock through the injected `TimeProvider` rather than the static system clock (`_liveEvent.IsLiveAt(TimeProvider.GetUtcNow().UtcDateTime)`), so a test can pin "now" inside or outside the live window. A page opened before the window does not stay dark: a [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer) armed during the load fires at the window start and re-renders, and that render performs the join (see **Loads and refresh** below). `[Rubric §28, Front-End Testing]`: the shape of this method is driven by what the component test can exercise, and a comment in `OnInitializedAsync` records the related trade-off: unlike the sibling Live and Presenter pages, this page keeps its loads on the prerender pass and accepts the double fetch, because adding the guard needs a hub-service test extension point (deferred).
- **Walkthrough**, in teaching order:
  - **Injected state and fields**: the eight injected services (the last is `TimeProvider`), the cascading `AuthState`, a `CancellationTokenSource _cts` for disposal-safe async plus a `LifetimeToken` property (`_cts.LifetimeToken()`) that every load and the vote call read instead of `_cts.Token`, since it returns a cancelled token rather than throwing `ObjectDisposedException` once the page is disposed, the breadcrumb list, the `IsLoading`/`IsSaving` flags, `_loadError`, `_canManageLive`, the loaded `_liveEvent`, the two poll lists (`_polls` for open polls with tallies, `_managePolls` for every status), the now and next session lists, a [`LiveChannelSubscription`](group-22-engagement-module.md#livechannelsubscription) `_channel` that encapsulates join and leave, and the now-and-next refresh state: a static `NowNextRefreshInterval` of 60 seconds, chosen to match the server's 60-second NowNext output cache, the `ITimer? _nowNextTimer`, a `_disposed` flag, and a [`LiveWindowStartTimer`](group-22-engagement-module.md#livewindowstarttimer) `_windowTimer`, armed when the page opens before the live window so the refresh and the join start then. The partial `HappeningNow.Loading.cs` adds two [`DetailLoadState`](group-15-common-ui-framework.md#detailloadstate) fields, `_pollsState` and `_managePollsState`, one per poll list.
  - **Load**: `OnInitializedAsync` sets breadcrumbs and subscribes to [`NotificationState`](group-15-common-ui-framework.md#notificationstate)`.OnChange` so the header announcements badge stays in sync with the shared unread count, then hands off to `LoadAsync`, which resets `IsLoading` and `_loadError` so it can double as the Retry action, reads the LiveManage capability, and fetches the current event. `GetCurrentEventAsync` returns the event together with an `eventsFailed` flag, so when there is no event the page tells a failed events read (the localized load error) apart from a genuine "no event" (no error). For a known event it awaits `LoadEventDataAsync`, which returns the outcome of the sessions read only, and a failure there becomes the localized `_loadError`. `OperationCanceledException` is swallowed as expected-during-disposal, and `IsLoading` is always cleared in `finally`. `LoadEventDataAsync` **overlaps the reads and keeps the schedule independent of the polls**: the now-and-next read, the open polls and, for a manager, the manage list all start before the first is awaited, which is safe because none reads what another writes. The sessions are applied first, and their success arms the window-start timer (`_windowTimer.ArmUntil(TimeProvider, liveEvent.LiveWindowStartUtc, ...)`) and the now-and-next refresh timer. The two poll reads are then awaited whatever the sessions answered, so no read is left unobserved, but they are applied only when the sessions loaded. A failed poll or manage-list read does not fail the page: it sets that list's state to `DetailLoadState.Failed`, and the tab states the failure with its own Retry while the schedule stays usable. A not-found answer means live polls are switched off: the state becomes `NotFound` and the tab is not rendered. `HappeningNowPollFailureTests` (`MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.UI.Tests/Pages/HappeningNow/HappeningNowPollFailureTests.cs`) covers these cases. `[Rubric §29, Resilience]`.
  - **Channel join**: joins [`LivePollChannel.ForEvent`](#livepollchannel) for the loaded event id and registers `HandleChannelEventAsync` as the handler, plus a reconnect callback, `() => InvokeAsync(ReloadPollsAsync)`, so a restored hub connection re-reads the polls missed while it was down, once per connection. `OnAfterRenderAsync` is a non-`async` method returning `Task`: the guard paths return `Task.CompletedTask` and the join path returns the `JoinAsync` task directly.
  - **Channel handling**: this is the performance heart. For a `LivePollChannel.PollResultsChanged` event it calls [`LiveBroadcastPatch`](group-22-engagement-module.md#livebroadcastpatch)`.TryApplyPollResults(_polls, payloadJson, preserveMyVote: true)` to patch the matching poll's tallies **in place** from the broadcast payload, keeping this circuit's own vote marker. The callback arrives on a SignalR thread, so the patch and the `StateHasChanged` run inside `InvokeAsync` on the renderer's dispatcher, where the render tree enumerates the same list (L215); a `patched` flag set inside it decides whether to return. Everything else (structural events such as opened and closed) falls through to `ReloadPollsAsync`. The comment records what reloading on every broadcast would cost: V votes times C viewers become V*C authenticated refetches under burst voting. `[Rubric §12, Performance & Scalability]`.
  - **Loads and refresh**: `LoadSessionsAsync` calls the public now-next endpoint through [`INowNextService`](group-22-engagement-module.md#inownextservice), and the doc comment pins the division of labour, the server owns the eligibility filter, the event-local wall clock, and the "next = the batch sharing the earliest future start" rule, so the page only renders what comes back. It shares its apply step, `ApplySessions`, with the first load. There a genuine failure returns before the lists are touched, so a failed background read keeps the lists already on screen; a not-found answer (an unpublished or deleted event) is normalized to success so the page shows an empty state rather than a load failure. `ArmNowNextRefresh` creates, once per page and only while the event is live by the injected `TimeProvider`, a periodic timer through `TimeProvider.CreateTimer` that fires `ReloadSessionsAsync` on the renderer's dispatcher every `NowNextRefreshInterval`, so a session that starts or ends while the page is open moves between the lists without a manual reload; because the timer comes from `TimeProvider`, a test can advance it. `OnLiveWindowOpenedAsync` is the window-start timer's callback: if the page is not disposed and the event is live by `TimeProvider`, it arms that refresh, re-reads now-and-next, and calls `StateHasChanged`, and that render is what joins the channel through `OnAfterRenderAsync`; a tick after the window has closed does nothing. `ReloadSessionsAsync` is silent on failure (the next tick is the retry) and re-renders only on success. The single manual Refresh control, in the polls tab, is bound to `RefreshAsync`, which refreshes both sessions and polls. `LoadPollsAsync` and `LoadManagePollsAsync` each await their service call and pass the result to `ApplyPolls` or `ApplyManagePolls`, the same two apply steps the first load uses: a success stores the list and sets its state to `Loaded`, a not-found empties the list, sets `NotFound` and counts as success, and any other failure leaves the list as it was and is returned to the caller. A later answered read therefore clears a `Failed` tab. `ReloadPollsAsync` is the background poll-refresh path, also the reconnect resync: a failure toasts and returns rather than crashing the page, because the manual refresh button and the next channel event are the retry paths. `[Rubric §29, Resilience]`.
  - **Voting**: `VoteAsync` fires a haptic click, a no-op off native heads ([ADR-042](https://ivanball.github.io/docs/adr/042-device-capability-abstraction.html)), casts the vote through [`ILivePollUIService`](group-22-engagement-module.md#ilivepolluiservice), and on success replaces the matching entry in `_polls` with the returned [`LivePollResultsDTO`](#livepollresultsdto), so the voter sees their own result immediately without waiting for the broadcast.
  - **Post-action reload callbacks** (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.Reloads.cs`): `ReloadManagePollsAsync` and `ReloadPollListsAsync` live in a separate partial-class file and are the two handlers bound to [`PollManagementPanel`](#pollmanagementpanel)'s change callbacks (`HappeningNow.razor`). The comment above them states the contract: the panel performs its own poll call, then the page (which owns the lists) reloads what the action affected, and reports a failed reload here while still inside the panel's `try` block, so a cancellation during disposal stays expected. The same file holds `RetryManagePollsAsync`, the Manage tab's Retry, which wraps that reload in its own cancellation guard because the panel is not on screen at that point.
  - **Error surfacing and formatting**: `ShowActionError` hands the failed result and the localized fallback to the shared `ActionErrorMessage` helper, which applies the same split as the panel (a stated refusal shows the server's localized Problem Details, an unexpected fault shows the generic fallback, [ADR-027](https://ivanball.github.io/docs/adr/027-multi-locale-i18n.html) Decision 9, per the doc comment), plus `FormatSessionTime`, which formats the event-local start and end with `CultureInfo.CurrentCulture`. `[Rubric §27, i18n]`: a displayed time formats with the *current* culture, unlike a channel key, which formats invariant.
  - **Disposal**: sets `_disposed` first so a pending timer tick or arm call becomes a no-op, unsubscribes from `NotificationState.OnChange`, disposes the now-and-next timer if one was armed and the window-start timer, cancels and disposes the `_cts`, and disposes the channel subscription (which leaves the SignalR group).
- **Why it's built this way**: patch-in-place from the self-contained [`LivePollResultsDTO`](#livepollresultsdto) broadcast (rather than a refetch on every event) is what keeps a hot poll from stampeding the API under burst voting ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)). Joining from `OnAfterRenderAsync`, which prerendering never runs, plus a live-window check means neither a prerender pass nor an already-ended event joins the channel. Overlapping the first reads shortens the wait for the page, and keeping a failed poll read inside its own tab means the schedule never depends on the polls. Gating the Manage tab on the LiveManage capability rather than the Organizer role keeps the UI affordance aligned with what the poll endpoints actually accept. Announcements are deliberately not duplicated on this page: they live in the shared notification inbox and are reached from the header link with a live unread badge (`HappeningNow.razor`), so there is one inbox, not two.
- **Where it's used**: routed as the conference-day landing page, `@page "/happening-now"` with `[Authorize]` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Pages/HappeningNow/HappeningNow.razor`). It renders [`PollManagementPanel`](#pollmanagementpanel) in its capability-gated Manage tab (`HappeningNow.razor`) and links out to the per-session live surface [`SessionLive`](#sessionlive) from every now-and-next row; [`PresenterView`](#presenterview) is the speaker-facing sibling.
- **Caveats / not-in-source**: the `.razor` markup owns the tab layout, the poll cards, the empty and error states, and most localization keys (the code-behind names the breadcrumb, load-error and toast ones), so the rendered structure is not determinable from `HappeningNow.razor.cs` alone. The class doc describes the manage tab as shown to holders of the LiveManage capability (Organizer by default, or a stored grant), which matches the `_canManageLive` gate in code.

### ModerateQuestionHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.UseCases.Moderate` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs` · Level 10 · class (sealed partial)

- **What it is**: the command handler that applies a moderation transition to a [`SessionQuestion`](#sessionquestion) (BR-234), enforcing the BR-236 rights, then best-effort enqueues the matching live-channel event (BR-238) for the off-request-path drain worker (BR-229).
- **Depends on**: [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) (base), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice) (the Conference gRPC boundary for session info), [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue), [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem), [`BestEffort`](group-03-querying-specifications.md#besteffort), [`LivePollAuthorization`](#livepollauthorization), the [`SessionQuestionChannel`](#sessionquestionchannel) event names, [`LivePollChannel`](#livepollchannel) for the channel key, the channel payload records ([`SessionQuestionApprovedPayload`](#sessionquestionapprovedpayload), [`SessionQuestionDismissedPayload`](#sessionquestiondismissedpayload), [`SessionQuestionAnsweredPayload`](#sessionquestionansweredpayload), [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload)), plus `System.Text.Json` and `ILogger`.
- **Concept reinforced, the load-mutate-save template method** (introduced with [`MutateEntityHandlerBase<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlerbasetcommand-tentity-tidentifiertype) in Group 05). `[Rubric §1, SOLID]` and `[Rubric §15, Best Practices & Code Quality]`. This handler writes **no** `HandleAsync` of its own. It declares `: MutateEntityHandlerBase<ModerateQuestionCommand, SessionQuestion, SessionQuestionIdentifierType>(unitOfWork)` and overrides five members: `EntityId`, `RowVersion`, `MutateAsync`, `LogMutated` and `OnMutatedAsync`. The shared sequence is `MutateCoreAsync` on the common root [`MutateEntityHandlerCore<TCommand, TEntity, TIdentifierType>`](group-05-cqrs-pipeline.md#mutateentityhandlercoretcommand-tentity-tidentifiertype) (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`): resolve the repository and load the tracked aggregate, fail `NotFound` when it is gone, stamp the caller's token, run the mutation, mark the root as modified when a token was stamped (so the token is always checked), `SaveChangesAsync`, then `LogMutated` and `OnMutatedAsync`. Reading this handler means reading only what is *different* about moderating a question.
- **Concept introduced, the best-effort side channel that can never fail the command (BR-238).** `[Rubric §29, Resilience & Business Continuity]` and `[Rubric §7, Microservices Readiness]`: a downstream service being unreachable must not fail the local write. The broadcast runs from the `OnMutatedAsync` hook, which the base calls after the save. This command is not `ITransactional`, so that save is the commit and the mutation is already durable. The work runs inside [`BestEffort`](group-03-querying-specifications.md#besteffort)`.ExecuteAsync` rather than a hand-rolled `try/catch`. Read the guard precisely: its delegate is synchronous (`_ => { ...; return Task.CompletedTask; }`) and does only JSON serialization and `void` `Enqueue` calls, so there is no database read inside it. The Pending-queue follow-up is a bare signal, not a count: moderators who receive it reload their queue. `[Rubric §13, Observability & Operability]`: using the shared helper means a broadcast that has quietly stopped working increments `besteffort.dispatch.failed` on a meter, tagged with the low-cardinality operation constant `"session-question-moderation-broadcast"`, instead of only producing a log line (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`). The caller's `CancellationToken` is deliberately **not** passed, so the helper's token parameter falls back to its default and the broadcast outlives an abandoned request instead of turning a saved moderation into a cancelled one.
- **Walkthrough**
  - The primary constructor injects the unit of work, the Conference validation service, the publish queue, and a logger; `BroadcastOperation` is the metric-tag constant.
  - `_wasPending` is the one piece of instance state: a value captured during the mutation and read back in the post-save hook. The doc comment justifies it: a command handler is resolved per DI scope and handles exactly one command, so instance state cannot leak between requests.
  - `EntityId` tells the base which aggregate to load: `command.QuestionId`.
  - `RowVersion` returns `command.RowVersion`, which is what turns on the base's concurrency stamping. The comment above it states the effect: two moderators racing approve against dismiss surface as **412 Precondition Failed** rather than the second decision silently applying ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).
  - `MutateAsync` is the interesting override, and it is `async` for a reason: for a caller who does **not** hold the LiveManage capability (`!command.CallerCanManageLive`) it fetches the session's live info across the Conference boundary through [`IEventLiveValidationService`](group-17-conference-domain.md#ieventlivevalidationservice), failing with the upstream errors when the lookup fails. A capability holder skips the lookup entirely and `sessionInfo` stays `null`; the comment tagged L228 states why: the lookup only decides a speaker's rights, so an organizer can still settle a question on a deleted or ineligible session. It then runs [`LivePollAuthorization.EnsureCanModerateQuestions`](#livepollauthorization) with `command.CallerCanManageLive`, the question-moderation variant of `EnsureCanManage` (same capability-or-assigned-speaker rule, refused with the question-specific `SessionQuestion.NotAuthorized` code); the shared rule returns true for a capability holder before it ever looks at the session info, which is what makes the `null` safe. The aggregate is already loaded and its token already stamped at this point. A rights failure short-circuits before any state change. It then captures `_wasPending` **before** the transition and dispatches the action through a `switch` expression to the domain methods `Approve()` / `Dismiss()` / `MarkAnswered()`; an unknown action becomes an `Error.Invariant` failure rather than a silent no-op.
  - `LogMutated` emits the source-generated moderation log, and `OnMutatedAsync` forwards the question, the action, and the captured `_wasPending` to the private `EnqueueModeratedAsync`.
  - `EnqueueModeratedAsync`: resolves the session channel key with `LivePollChannel.ForSession`, then builds the `(eventName, payload)` pair per action. Every arm serializes only the question and session ids; the Approve arm builds `SessionQuestionApprovedPayload(question.Id, question.SessionId)`, so no question text rides the channel. This `switch` is built **outside** the best-effort guard on purpose: its discard arm throws `ArgumentOutOfRangeException` because an unknown action is a programming error that must fault loudly, not a transient publish failure to be swallowed.
  - Inside the guard it enqueues the work item, and when a *Pending* question left the queue on Approve or Dismiss it enqueues a [`SessionQuestionPendingCountChangedPayload`](#sessionquestionpendingcountchangedpayload) built from the session id alone, so moderators' clients reload the queue ([`SessionLive`](#sessionlive) does exactly that on `QuestionPendingCountChanged`). The delegate then returns `Task.CompletedTask`.
- **Why it's built this way**: the base commits before the hook runs, and the swallow-and-count guard wraps the follow-up enqueue, giving the live layer at-most-once broadcast semantics layered over a durably committed write, which is the correct trade for ephemeral UI signals that must never block a moderation. Sending ids and a bare queue signal rather than content or a fresh count keeps the post-commit path free of reads and keeps question text off a channel every session viewer joins. Queueing rather than awaiting the publish also keeps a hung Notification peer off the moderator's request path ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) for the channel transport).
- **Where it's used**: registered for [`ModerateQuestionCommand`](#moderatequestioncommand) and invoked by [`SessionQuestionsController`](#sessionquestionscontroller)'s approve, dismiss, and mark-answered verbs, all three routed through one private `ModerateAsync`.
- **Caveats / not-in-source**: the `switch` discard arm is unreachable in practice, since `MutateAsync` already applied a known action before the post-save hook runs, and the comment there says so. A client that receives one of these id-only events reloads what it may see through its own scoped read.

### GetEventPollsHandler

> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.UseCases.GetEventPolls` · `MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetEventPolls/GetEventPollsHandler.cs` · Level 10 · class

- **What it is**: the read handler backing the organizer Manage tab. It returns every poll of an event
  (Draft, Open, and Closed) with its options, newest first.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) and
  [LivePollDTOMapper](#livepolldtomapper); it implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  as `IQueryHandler<GetEventPollsQuery, Result<IReadOnlyList<LivePollDTO>>>` over
  [LivePoll](#livepoll) and [LivePollDTO](#livepolldto).
- **Concept**: `[Rubric §6, CQRS & Event-Driven]`: a query handler returns data and never mutates.
  `[Rubric §1, SOLID]`: the DTO projection is delegated to the injected Mapperly mapper rather than
  hand-written inline, so the handler is only about fetching
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
- **Walkthrough**: `HandleAsync` resolves the poll repository through
  `unitOfWork.GetReadRepository<LivePoll, LivePollIdentifierType>()`, typed as
  `IEntityQuerier<LivePoll, LivePollIdentifierType>`, and calls
  `GetAllAsync([nameof(LivePoll.Options)], where: p => p.EventId == query.EventId, asTracking: false,
  ...)`, eager-loading the options and reading no-tracking because this is a read path
  (`[Rubric §12, Performance]`). It then orders newest-first and maps in one collection expression:
  `[.. polls.OrderByDescending(p => p.Id).Select(dtoMapper.MapToDTO)]`, and wraps the list in
  `Result.Success`.
- **Why it's built this way**: `OrderByDescending(p => p.Id)` sorts the loaded polls newest first on the
  database-generated key, so no timestamp is needed. The doc comment is honest about scale: there is no
  paging, because the observed conference volume does not need it, a deliberate simplification rather
  than an oversight.
- **Where it's used**: dispatched by the `GET /LivePolls?eventId=` action, which is gated by
  `[HasPermission(EngagementPermissions.LiveManage)]`
  (`MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`). Its per-session
  counterpart is [GetSessionManagePollsHandler](#getsessionmanagepollshandler).

### LivePollInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollInvariants.cs` · Level 6 · class (static)

- **What it is**: the invariant helper for [`LivePoll`](#livepoll) and [`LivePollOption`](#livepolloption). It re-exports the poll's field-length and option-count constants into the domain and owns the `Result`-returning checks that guard them (BR-220).
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (every check delegates to it), [`LivePollDTO`](#livepolldto) / [`LivePollOptionDTO`](#livepolloptiondto) (where the numbers actually live), [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, the constant declared once on the contract and re-exported into the domain.** `[Rubric §9, API & Contract Design]` and `[Rubric §15, Best Practices & Code Quality]`. The four `public const int` members here are not literals: each is defined as the matching constant on the shared DTO, `QuestionMaxLength = LivePollDTO.QuestionMaxLength`, `OptionTextMaxLength = LivePollOptionDTO.TextMaxLength`, `MinOptions = LivePollDTO.MinOptions`, and `MaxOptions = LivePollDTO.MaxOptions`. The numbers themselves are 200, 100, 2, and 10, declared on the `Shared` DTOs (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollDTO.cs` and `.../LivePollOptionDTO.cs`). That direction matters: `Shared` is the assembly the UI and the API contract both reference, so the organizer's poll-builder form, the validator, and the domain guard cannot disagree about the limit. Because they are `const`, the re-export costs nothing at runtime.
- **Concept reinforced, the shared invariant class** (introduced in [Group 02](group-02-domain-building-blocks.md#commoninvariants)). `[Rubric §4, DDD]`: the guards are owned by the domain, not by a controller filter.
- **Walkthrough**: five static check methods, each a one-expression delegation to [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) with a stable error code, a message, a `source`, and a `target` for tracing.
  - `EnsureEventIdIsValid` calls `CommonInvariants.EnsureIdIsNotDefault` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`) with the code `"LivePoll.EventId.Invalid"`.
  - `EnsureQuestionIsValid` calls `CommonInvariants.EnsureStringLengthIsWithin` with the range `1` to `QuestionMaxLength` and the code `"LivePoll.Question.Invalid"`. The message interpolates the constant, so it can never disagree with the number it enforces.
  - `EnsureOptionTextIsValid` does the same per option against `OptionTextMaxLength`, code `"LivePoll.Option.Invalid"`.
  - `EnsureOptionCountIsValid` calls `CommonInvariants.EnsureCountIsWithin` with `MinOptions` to `MaxOptions`, code `"LivePoll.Options.CountInvalid"`.
  - `EnsureOptionTextsAreUnique` calls `CommonInvariants.EnsureValuesAreUnique` passing `StringComparer.OrdinalIgnoreCase`, code `"LivePoll.Options.Duplicate"`, so "Yes" and "yes" cannot both be options on the same poll.
- **Why it's built this way**: pushing the comparison logic down into [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) means this file contains only *policy* (which rule, which limit, which code) and no *mechanism*, which is why every method fits on one expression. Keeping the class separate from the entity also lets the request validator take its limits from `LivePollInvariants` without depending on the [`LivePoll`](#livepoll) type itself.
- **Where it's used**: four of the checks are combined through `Result.Combine` inside [`LivePoll.Create`](#livepoll), and `EnsureOptionTextIsValid` runs inside [`LivePollOption.Create`](#livepolloption). The constants are also read by [`CreateLivePollRequestValidator`](#createlivepollrequestvalidator) (all four) and by the EF column lengths in [`LivePollConfiguration`](group-22-engagement-module.md#livepollconfiguration) and [`LivePollOptionConfiguration`](group-22-engagement-module.md#livepolloptionconfiguration).

### LivePollVoteInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollVoteInvariants.cs` · Level 6 · class (static)

- **What it is**: the invariant helper for [`LivePollVote`](#livepollvote): three id-presence checks.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants), [`Result`](group-01-result-error-handling.md#result).
- **Concept reinforced, the shared invariant class** (see [`LivePollInvariants`](#livepollinvariants)). `[Rubric §4, DDD]`. This is the compact sibling: a vote has no free-text fields and no counts, so it declares no constants and all three methods just delegate to `CommonInvariants.EnsureIdIsNotDefault` with a vote-specific error code.
- **Walkthrough**: three one-expression static methods returning [`Result`](group-01-result-error-handling.md#result): `EnsurePollIdIsValid` (code `"LivePollVote.PollId.Invalid"`), `EnsureOptionIdIsValid` (code `"LivePollVote.OptionId.Invalid"`), and `EnsureUserIdIsValid` (code `"LivePollVote.UserId.Invalid"`). Each rejects a default (zero or empty) identifier and passes `nameof(...)` as the error target.
- **Why it's built this way**: even a trivial guard is expressed as a named invariant so the factory reads as a `Result.Combine` of intent rather than a stack of `if`s, and every id-presence failure produces a consistent, traceable error code.
- **Where it's used**: combined inside [`LivePollVote.Create`](#livepollvote); `EnsureOptionIdIsValid` is also called on its own by `ChangeOption` and `Reactivate`.

### SessionQuestionInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionInvariants.cs` · Level 6 · class (static)

- **What it is**: the static rule holder for the [`SessionQuestion`](#sessionquestion) aggregate: four
  input checks its factory runs first, plus two numeric limits of the Q&A layer: the question length
  (BR-231) and the open-question cap.
- **Depends on**: [`CommonInvariants`](group-02-domain-building-blocks.md#commoninvariants) (the reusable
  lower-layer guard toolbox), [`Result`](group-01-result-error-handling.md#result) /
  [`Error`](group-01-result-error-handling.md#error) from `MMCA.Common.Shared.Abstractions`,
  [`SessionQuestionDTO`](#sessionquestiondto) (for the length constant), and the module identifier
  aliases `SessionIdentifierType` / `EventIdentifierType` / `UserIdentifierType`.
- **Concept reinforced, the invariants class as the aggregate's rule sheet.** The idiom is taught in
  [Group 02](group-02-domain-building-blocks.md#commoninvariants): input rules live in a dedicated
  static class returning [`Result`](group-01-result-error-handling.md#result), so the factory opens with a
  checklist and each rule is independently testable. The rules about state stay inside
  [`SessionQuestion`](#sessionquestion) as plain `if` checks: `Create` rejects an initial status other than
  Pending or Approved, and `Approve`, `Dismiss`, `MarkAnswered` and `CanAcceptUpvote` test the current
  status, the answered flag or the live window.
  What this class adds is two `public const` limits, and the first of them shows a deliberate
  layering choice. `TextMaxLength` does **not** declare the number:
  it reads [`SessionQuestionDTO.TextMaxLength`](#sessionquestiondto)
  (`MMCA.ADC.Engagement.Shared/SessionQuestions/SessionQuestionDTO.cs`, the literal `500`), because
  Shared is the lowest layer every consumer can reach and the Blazor input caps itself from there
  (`MMCA.ADC.Engagement.UI/Pages/SessionLive/SessionLiveQuestionPanel.razor`) without taking a
  reference on Domain. The doc comment and the DTO's own comment state that contract in both
  directions.
  `MaxOpenQuestionsPerUserPerSession = 10` is an anti-spam cap on how many Pending-or-Approved
  questions one user may hold per session; its comment explains both the motive (an event
  whose moderation default auto-approves would otherwise let one attendee flood the session, and
  dismissed questions deliberately do not count) and how the cap is enforced: the submit handler
  counts and inserts inside a cross-replica claim on `(session, user)`, so a parallel burst from one
  account is refused rather than left for moderation to drain after the fact (in a host with no Redis
  the claim is in-process, so it holds per replica only). `[Rubric §4,
  DDD]` assesses whether business rules are expressed in the domain's own vocabulary rather than
  scattered at the edges; both constants and all four checks live beside the aggregate they guard.
  `[Rubric §15, Best Practices & Code Quality]` assesses single-source-of-truth for repeated values: the length
  limit is declared once, on the DTO, and the cap is a named constant rather than a magic number in a handler.
- **Walkthrough**
  - `TextMaxLength` and `MaxOpenQuestionsPerUserPerSession`: the two constants. The first feeds the
    text check, the column length, and the validator; the second feeds the submit use case (see *Where
    it's used*).
  - `EnsureSessionIdIsValid`, `EnsureEventIdIsValid`, and `EnsureUserIdIsValid`: all three delegate to
    [`CommonInvariants.EnsureIdIsNotDefault`](group-02-domain-building-blocks.md#commoninvariants),
    failing with a stable code (`SessionQuestion.SessionId.Invalid` /
    `SessionQuestion.EventId.Invalid` / `SessionQuestion.UserId.Invalid`) when the identifier is still
    its type default. The event id is denormalized from the session, and it is validated like the
    other two: a question cannot be created against a default event.
  - `EnsureTextIsValid`: also a delegation, to
    [`CommonInvariants.EnsureStringLengthIsWithin`](group-02-domain-building-blocks.md#commoninvariants)
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`), passing a minimum
    of `1` and `TextMaxLength` as the maximum under the code `SessionQuestion.Text.Invalid`.
    The message is templated from the same constant, so tightening the number rewords the error
    automatically. Null and whitespace fail through the shared guard rather than through a local check.
- **Why it's built this way**: one shared constant means the domain check, the FluentValidation
  validator, the EF configuration, and the Blazor input all agree on one limit without duplicating a
  literal, and each check carries a stable machine-readable `code`. Every method takes a `source` argument (callers pass
  `nameof(Create)`), which threads the origin of the failure into the
  [`Error`](group-01-result-error-handling.md#error) for diagnostics.
- **Where it's used**: the four checks are combined inside [`SessionQuestion.Create`](#sessionquestion)
  (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs`). `TextMaxLength` is reused by
  `SessionQuestionConfiguration` for the column length
  ([group 22](group-22-engagement-module.md#sessionquestionconfiguration), `MMCA.ADC.Engagement.Infrastructure/Persistence/EntityConfiguration/SessionQuestions/SessionQuestionConfiguration.cs`)
  and by [`SubmitQuestionCommandValidator`](#submitquestioncommandvalidator)'s `MaximumLength` rule and
  message
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionCommandValidator.cs`).
  `MaxOpenQuestionsPerUserPerSession` is enforced by [`SubmitQuestionHandler`](#submitquestionhandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`),
  not by the entity: the cap is a cross-row rule that needs a query, so it cannot live in a factory that
  only sees one instance.

### SessionQuestionUpvoteInvariants
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvoteInvariants.cs` · Level 6 · class (static)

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
  - `EnsureQuestionIdIsValid`: `EnsureIdIsNotDefault` on the upvoted question, code
    `SessionQuestionUpvote.QuestionId.Invalid`.
  - `EnsureUserIdIsValid`: the same guard on the upvoting user, code
    `SessionQuestionUpvote.UserId.Invalid`.
- **Why it's built this way**: see [`SessionQuestionInvariants`](#sessionquestioninvariants); one guard
  unit per aggregate keeps each factory readable and each rule unit-testable in isolation.
- **Where it's used**: combined by [`SessionQuestionUpvote.Create`](#sessionquestionupvote)
  (`MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvote.cs`).

### LivePollVote
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollVote.cs` · Level 7 · class (sealed aggregate root)

- **What it is**: the aggregate root for one user's vote on a live poll. Deliberately a **separate** aggregate from [`LivePoll`](#livepoll), not a child of it.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype) (base), [`LivePollVoteChanged`](#livepollvotechanged), [`LivePollVoteInvariants`](#livepollvoteinvariants), [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), [`Result`](group-01-result-error-handling.md#result).
- **Concept introduced, splitting a high-frequency child into its own aggregate for write scalability.** `[Rubric §12, Performance & Scalability]` (which assesses contention and change-tracker load) and `[Rubric §4, DDD]` (aggregate boundaries chosen for consistency, not convenience). The doc comment states the reasoning explicitly: votes are high-frequency attendee writes, so folding them into the [`LivePoll`](#livepoll) aggregate would bloat the change tracker and make every vote contend on the poll row. Instead each vote is its own root, and "one active vote per (poll, user)" is enforced by a **filtered unique index** at the database (BR-225), not by loading sibling votes into memory. `[Rubric §8, Data Architecture]`: the index covers non-deleted rows only, and the reactivation-over-reinsert pattern below keeps soft-deleted rows for the same (poll, user) from piling up beside it ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html) for the soft-delete model).
- **Walkthrough**
  - Marked `[IdValueGenerated]`, so the database assigns the identity; the factory sets `Id = default` and lets SQL Server fill it in.
  - Three FK properties with private setters: `LivePollId`, `OptionId`, `UserId`, plus the EF parameterless constructor and a private field constructor.
  - `Create(livePollId, optionId, userId)`: combines the three [`LivePollVoteInvariants`](#livepollvoteinvariants) id checks, constructs the vote with `Id = default`, and raises [`LivePollVoteChanged`](#livepollvotechanged) with `DomainEntityState.Added`. The comment immediately above that line is the source of the zero-id contract described at [`LivePollVoteChanged`](#livepollvotechanged).
  - `ChangeOption(optionId)`: the re-vote path while a poll is open (BR-225). It validates the new option, reassigns `OptionId`, and raises the event with `DomainEntityState.Updated`. Note there is no lifecycle guard here: whether the poll is still open is checked by [`LivePoll.CanAcceptVote`](#livepoll) before this is called.
  - `Reactivate(optionId)`: the BR-135 pattern. It validates the option, calls the base `Undelete()`, and only on success reassigns the option and raises `Added`, so a vote cast where a soft-deleted row for the same (poll, user) exists reuses that row instead of adding a second one. No use case lets an attendee withdraw a vote: the only caller of `Delete()` is the account-erasure handler.
  - `Delete()`: overrides the base soft-delete, calls `base.Delete()` first, and raises [`LivePollVoteChanged`](#livepollvotechanged) with `DomainEntityState.Deleted` only when that succeeded. The row stays; `IsDeleted` flips.
- **Why it's built this way**: separating the write-hot vote from the read-hot poll is the central scalability decision of the poll subsystem. Combined with the filtered unique index and reactivation, a poll can absorb a burst of conference-day votes without serializing them on one row.
- **Where it's used**: created, re-pointed, and reactivated by [`CastVoteHandler`](#castvotehandler); soft-deleted by [`UserDeletedVotesHandler`](#userdeletedvoteshandler) when the account is erased; tallied on the read side by [`LivePollResultsBuilder`](#livepollresultsbuilder) through a grouped `COUNT`.

### SessionQuestion
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestion.cs` · Level 7 · class (sealed aggregate root)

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
  live-window end is taken from Conference's answer at submission time and stored on the row as
  `LiveWindowEndUtc`; every later upvote-timing decision is then a local field read instead of
  a gRPC round trip (BR-237, the same trick [`LivePoll`](#livepoll) plays at `Open`). That covers the
  live-window half of an upvote check only: the published-scope half (L105) still asks Conference,
  through [`LiveScopeGate`](group-22-engagement-module.md#livescopegate), which memoizes the answer
  per scope for 15 seconds. The class also
  shows the **single-event-plus-state** convention (BR-60): instead of `QuestionApproved` /
  `QuestionDismissed` / `QuestionDeleted` event types, one
  [`SessionQuestionChanged`](#sessionquestionchanged) carries a
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) discriminator.
  `[Rubric §4, DDD]` assesses invariant enforcement and explicit transitions inside the model: every
  status or deletion change here is a method returning [`Result`](group-01-result-error-handling.md#result), and
  an illegal transition fails rather than throws (only `EraseText` is unguarded and returns nothing). `[Rubric §6, CQRS and Event-Driven]` applies because
  each of those changes announces itself as a domain event for downstream handlers.
- **Walkthrough**
  - `ErasedText`: the public `"[deleted]"` placeholder written over `Text` when the asking
    account is erased. It is non-empty and well under the length cap, so an erased row still satisfies
    the BR-231 invariant and the required, length-capped column (doc comment).
  - Properties, all with `private set` (except the computed `IsTextErased`) so state changes
    only through the methods below:
    `SessionId`, `EventId` (denormalized from the session at submission), `UserId`
    (never copied onto a DTO because questions display anonymously, BR-238), `Text`,
    `Status`, `IsAnswered`, and `LiveWindowEndUtc`. `IsTextErased` is a
    computed flag, an ordinal comparison of `Text` against `ErasedText`, that lets a redelivered
    erasure recognise there is nothing left to write.
  - Constructors: a private parameterless one for EF materialization that initializes `Text`
    to empty, and a private all-args one the factory uses.
  - `Create`: combines the four [`SessionQuestionInvariants`](#sessionquestioninvariants)
    checks, so every id, the denormalized `eventId` included, must be provided. It then separately rejects any `initialStatus` other than `Pending` or `Approved`
    with code `SessionQuestion.InvalidInitialStatus`, because a question must start at the
    event's moderation default (BR-233). It constructs with `Id = default` (the
    [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute) on the
    class marks the key database-generated) and raises
    [`SessionQuestionChanged`](#sessionquestionchanged) with `Added`. The comment above the raise is the
    load-bearing detail: the id is still `0` at this point, so the event carries the
    session and the asker **by value** and consumers correlate on those rather than reading a row back
    by an id that does not exist yet. Every raise in this class passes the same five values
    (state, `Id`, `SessionId`, `UserId`, `Status`).
  - `Approve` and `Dismiss`: the moderation transitions (BR-234). Each rejects the
    no-op case (approving an already-approved question, dismissing an already-dismissed one) with an `Error.Invariant` coded `SessionQuestion.InvalidTransition`, sets `Status`,
    and raises `Updated`. Note there is no one-way door: a dismissed question can be approved again.
  - `MarkAnswered`: valid only while `Approved` (code `SessionQuestion.NotApproved`)
    and only once (code `SessionQuestion.AlreadyAnswered`); sets `IsAnswered` and
    raises `Updated`.
  - `CanAcceptUpvote`: the guard the upvote use case calls before adding an upvote (a removal skips it). It fails when the
    question is not `Approved` or when `nowUtc >= LiveWindowEndUtc`
    (`SessionQuestion.OutsideLiveWindow`), enforcing the live window purely from the
    snapshot, with no call into Conference.
  - `Delete`: overrides the base soft-delete and, on success, raises
    [`SessionQuestionChanged`](#sessionquestionchanged) with `Deleted`. Its only caller is the
    account-erasure handler; a moderator dismisses a question, which changes `Status` and keeps the row.
  - `EraseText`: irreversibly overwrites `Text` with `ErasedText` because the asking account was
    erased (GDPR right-to-be-forgotten; PRIVACY.md section 11). It is deliberately separate from `Delete`:
    hiding a question and erasing the text it carried are two different promises, and only the second is
    irreversible. The row survives (anonymize-in-place, ADR-005). It raises no domain event and is
    idempotent, since a redelivered erasure rewrites the same placeholder (doc comment).
- **Why it's built this way**: snapshotting the window end rather than asking Conference for it per
  upvote removes the live-window half of a synchronous peer call
  from the conference-day hot path, at the price that a later change to the event's dates does not reach
  questions already submitted ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) for the
  database-per-service split,
  [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) for the gRPC boundary this
  avoids). The single-event-plus-state shape (BR-60) keeps the event catalog small and lets one handler
  branch on [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate).
- **Where it's used**: created by [`SubmitQuestionHandler`](#submitquestionhandler), transitioned by
  [`ModerateQuestionHandler`](#moderatequestionhandler), checked with `CanAcceptUpvote` by
  [`ToggleUpvoteHandler`](#toggleupvotehandler), read by
  [`GetSessionQuestionsHandler`](#getsessionquestionshandler) /
  [`GetModerationQueueHandler`](#getmoderationqueuehandler) and projected by
  [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder); re-read for the fresh count by
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler); text-erased and
  soft-deleted by [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler); read for
  the data-subject export by
  [`UserEngagementExportService`](group-22-engagement-module.md#userengagementexportservice) and for the
  ticket insights by
  [`GetEngagementInsightsHandler`](group-22-engagement-module.md#getengagementinsightshandler). Its
  `Added` event earns the asker points through
  [`SessionQuestionSubmittedPointsHandler`](group-22-engagement-module.md#sessionquestionsubmittedpointshandler).
  Mapped to SQL Server by
  `SessionQuestionConfiguration`
  ([group 22](group-22-engagement-module.md#sessionquestionconfiguration)).

### SessionQuestionUpvote
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.SessionQuestions` · `MMCA.ADC.Engagement.Domain/SessionQuestions/SessionQuestionUpvote.cs` · Level 7 · class (sealed aggregate root)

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
  [`LivePollVote`](#livepollvote) makes, stated again in the class comment: upvotes are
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
  - Properties: `SessionQuestionId` and `UserId`, both `private set` scalar foreign keys,
    with no navigation to the question, which is what keeps the two aggregates independent.
  - Constructors: private parameterless for EF, private two-arg for the factory.
  - `Create`: combines the two
    [`SessionQuestionUpvoteInvariants`](#sessionquestionupvoteinvariants) checks, constructs
    with `Id = default`, and raises
    [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged) with `Added`. As on the
    question, the comment records that the id is still `0`, so consumers correlate on the
    question and the voter, never on the upvote's own id.
  - `Reactivate`: calls the inherited `Undelete()` and, on success, raises `Added` again, so consumers, the broadcast handler included, treat a re-upvote like a fresh upvote.
    Only the event's `UpvoteId` differs: it is the row's real id instead of `0`.
  - `Delete`: overrides the base soft-delete (an un-upvote) and raises `Deleted`.
- **Why it's built this way**: separating the upvote root and driving on/off through soft-delete plus
  reactivation is what lets the filtered unique index be a durable one-active-per-user guarantee while
  keeping the write traffic off the question row.
- **Where it's used**: written by [`ToggleUpvoteHandler`](#toggleupvotehandler) and soft-deleted by
  [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler) on account erasure;
  counted with a grouped SQL `COUNT` by [`SessionQuestionViewBuilder`](#sessionquestionviewbuilder),
  with a correlated `COUNT` that ranks the list in
  [`GetSessionQuestionsHandler`](#getsessionquestionshandler), and with a plain `COUNT` by
  [`ToggleUpvoteHandler`](#toggleupvotehandler) and
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler); read for the
  data-subject export by
  [`UserEngagementExportService`](group-22-engagement-module.md#userengagementexportservice).

### LivePoll
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs` · Level 8 · class (sealed aggregate root)

- **What it is**: the aggregate root for a live poll: a question with 2 to 10 authored options and a strict `Draft -> Open -> Closed` lifecycle, scoped either to a whole event or to a single session.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype), [`LivePollOption`](#livepolloption) (its child), [`LivePollInvariants`](#livepollinvariants), [`LivePollStatus`](#livepollstatus), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), the `[Navigation]` marker ([`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute)), [`Result`](group-01-result-error-handling.md#result) and [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, a lifecycle state machine with a snapshotted cross-service fact.** `[Rubric §4, DDD]` (a root that guards its own transitions) and `[Rubric §7, Microservices Readiness]` (avoiding a synchronous cross-service call on the hot vote path). The lifecycle is enforced as explicit guarded transitions, and `Open` snapshots the event's live-window end onto the poll (`LiveWindowEndUtc`) so the live-window half of every later vote check is a local field read (BR-223/BR-224). The published-scope half (L105) still asks Conference, through [`LiveScopeGate`](group-22-engagement-module.md#livescopegate), which memoizes the answer per scope for 15 seconds. The lifecycle raises **no** domain event: the open and close broadcasts are enqueued by their handlers rather than announced by the aggregate. `[Rubric §8, Data Architecture]`: the child options are held in an encapsulated `List<T>` exposed only as a read-only view.
- **Walkthrough**
  - `[IdValueGenerated]`; the properties `EventId`, `SessionId?` (null means event-wide, BR-230), `Question`, `Status`, and `LiveWindowEndUtc?` all have private setters. Options live in a private `List<LivePollOption> _options` exposed as `[Navigation(IsCollection = true)] IReadOnlyCollection<LivePollOption> Options => _options.AsReadOnly()`. There is no setter hook for the collection: it is loaded by EF Core includes of `nameof(LivePoll.Options)` (for example in `GetEventPollsHandler` and `CastVoteHandler`), with field access pinned in [`LivePollConfiguration`](group-22-engagement-module.md#livepollconfiguration).
  - `Create(eventId, sessionId, question, optionTexts)`: null-checks the texts, combines four [`LivePollInvariants`](#livepollinvariants) checks, event id, question, option count, and option uniqueness, constructs the poll with `Id = default` and `Status = Draft` (private constructor, object initializer), then builds each [`LivePollOption`](#livepolloption) in display order using the loop index as `Sort`, unwrapping each result with `TryGetValue(out var option)` and short-circuiting on the first option failure, and returns the poll without raising any event. Per-option **text** validation is not in the combined list: it happens inside [`LivePollOption.Create`](#livepolloption).
  - `Open(nowUtc, liveWindowStartUtc, liveWindowEndUtc)`: rejects any non-`Draft` poll with `"LivePoll.InvalidTransition"` and any attempt outside the live window with `"LivePoll.OutsideLiveWindow"` (note the end bound is exclusive, `nowUtc >= liveWindowEndUtc` fails), then flips `Status` to `Open` and snapshots `LiveWindowEndUtc`.
  - `Close()`: `Open` only, and no reopen path exists; flips to `Closed`.
  - `CanAcceptVote(nowUtc, optionId)`: the guard the vote handler calls. It requires `Open` status, requires `nowUtc` to be strictly before a snapshotted window end that is actually set, and requires the option to exist, be non-deleted, and belong to this poll (`_options.Exists(...)`). Each failure returns its own [`Error`](group-01-result-error-handling.md#error) code. This runs entirely against in-memory state, with no cross-service call.
  - `Delete()`: refuses to delete an `Open` poll (BR-228, `"LivePoll.DeleteWhileOpen"`), then cascade soft-deletes through the base helper and returns that result directly, `Result.Combine(DeleteChildren<LivePollOption, LivePollOptionIdentifierType>(_options), base.Delete())`. Children go first and the root last; both calls run, `Result.Combine` aggregates every child failure with the root's own, and a failed result stops [`DeleteLivePollHandler`](#deletelivepollhandler) before its save, so no half-applied delete is persisted. `DeleteChildren` is a shared method on the aggregate base class. It only reaches the options that are loaded, which is why that handler includes them.
- **Why it's built this way**: snapshotting the live-window end at `Open` removes the live-window half of a synchronous Conference call from every single vote, at the price that a later change to the event's dates does not reach a poll that is already open ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) describes the gRPC boundary this sidesteps), and the explicit transition guards make an invalid lifecycle move impossible regardless of which handler calls in. Refusing to delete an open poll rather than silently closing it means a delete can never end a running vote behind the audience's back.
- **Where it's used**: created, opened, closed, and deleted by [`CreateLivePollHandler`](#createlivepollhandler), [`OpenLivePollHandler`](#openlivepollhandler), [`CloseLivePollHandler`](#closelivepollhandler), and [`DeleteLivePollHandler`](#deletelivepollhandler) behind [`LivePollsController`](#livepollscontroller); its options loaded by EF Core includes of `nameof(LivePoll.Options)` in the read, vote, and delete handlers and in [`LivePollVoteChangedHandler`](#livepollvotechangedhandler); tallied by [`LivePollResultsBuilder`](#livepollresultsbuilder); read by [`GetEngagementInsightsHandler`](group-22-engagement-module.md#getengagementinsightshandler) to find an event's voters.

### LivePollOption
> MMCA.ADC.Engagement.Domain · `MMCA.ADC.Engagement.Domain.LivePolls` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePollOption.cs` · Level 8 · class (sealed child entity)

- **What it is**: a single answer option belonging to a [`LivePoll`](#livepoll): display text plus a sort order, authored with the poll and immutable afterwards.
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype) (note: a plain auditable **child**, not an aggregate root), [`LivePollInvariants`](#livepollinvariants), [`IdValueGeneratedAttribute`](group-02-domain-building-blocks.md#idvaluegeneratedattribute), the `[Navigation]` marker ([`NavigationAttribute`](group-11-navigation-populators.md#navigationattribute)), [`Result`](group-01-result-error-handling.md#result).
- **Concept reinforced, the child entity inside an aggregate boundary.** `[Rubric §4, DDD]`. Unlike [`LivePollVote`](#livepollvote), an option is a genuine child of the poll: it derives from [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype), so it has **no** domain-event list of its own, and it is only ever created and soft-deleted through its parent [`LivePoll`](#livepoll), whose own transitions are what the live layer reacts to; that is the practical meaning of "inside the boundary".
- **Walkthrough**: `[IdValueGenerated]`; `Text` and `Sort` have private setters. The back-reference `[Navigation] public LivePoll? LivePoll { get; private set; }` is **not** publicly settable and the class has no explicit writer for it at all: only EF Core populates it when it materializes the relationship. The FK `LivePollId` is get-only and is written by EF Core. The EF parameterless constructor seeds `Text` to `string.Empty` to satisfy nullability, and a private field constructor takes the two real values. The only factory, `Create(text, sort)`, validates through [`LivePollInvariants.EnsureOptionTextIsValid`](#livepollinvariants) and constructs the option with `Id = default`. There is no mutation method for `Text` or `Sort`: immutability is enforced by omission, and the doc comment says to re-author the Draft poll instead.
- **Why it's built this way**: modeling the option as an immutable child keeps the poll's consistency boundary simple. An option cannot be edited, so its meaning can never change under a live vote count; different options mean deleting the draft and creating a new poll. Leaving the back-reference with a private setter and no write method means nothing outside EF Core can re-parent an option.
- **Where it's used**: built inside [`LivePoll.Create`](#livepoll) and cascade-deleted by [`LivePoll.Delete`](#livepoll); loaded as a collection by EF Core includes of `nameof(LivePoll.Options)`, with its `LivePollId` relationship configured from the child side in [`LivePollOptionConfiguration`](group-22-engagement-module.md#livepolloptionconfiguration); read by [`LivePollResultsBuilder`](#livepollresultsbuilder) to label and order each tally.

### SessionQuestionUpvoteChangedHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.DomainEventHandlers` · `MMCA.ADC.Engagement.Application/SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs` · Level 8 · class (sealed)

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
  `IServiceScopeFactory`, `TimeProvider`, `ILogger`, `System.Text.Json`.
- **Concept introduced, broadcasting from the domain event instead of the command handler.** The class
  comment gives two reasons, and they generalize to any side effect attached to a write. First, a
  publish awaited on the request path would let a slow or hung Notification peer add its latency to
  every upvote; the queue keeps the gRPC publish off that path. Second, a publish made before the write
  commits could tell clients about an upvote that never persisted. Domain events are dispatched only
  after the save succeeds, and inside a transactional command the dispatch waits for the commit and is
  dropped on rollback, so a broadcast raised here is post-commit by construction.
  ([`ToggleUpvoteCommand`](#toggleupvotecommand) is not a transactional command, so its single save is
  the commit.) The dispatch itself is awaited by the save, so this handler's two reads do run on the
  request; only the publish is moved off it. `[Rubric §29, Resilience and Business Continuity]` assesses
  whether a dependency outage can corrupt or block the primary write; here a Notification outage can do
  neither, since the publish happens in the queue's drain and the whole body runs inside
  [`BestEffort.ExecuteAsync`](group-03-querying-specifications.md#besteffort). `[Rubric §6, CQRS and
  Event-Driven]` assesses using domain events as the extension point for downstream reactions.
- **Concept introduced, a swallowed failure that is still *counted*.** `[Rubric §13, Observability and
  Operability]` assesses whether an operator can tell that something stopped working. A hand-rolled
  `catch { log; }` produces a Warning line in a log nobody reads; this handler instead hands its whole
  body to [`BestEffort.ExecuteAsync`](group-03-querying-specifications.md#besteffort)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`), which does more than
  such a catch. Besides emitting exactly one Warning naming the operation, it increments the
  `besteffort.dispatch.failed` counter on the
  `MMCA.Common.BestEffort` meter tagged by `operation`, so a broadcast path
  that has quietly died is visible as a metric, and it rethrows an `OperationCanceledException` caused
  by the caller's own token instead of recording it as a failure, so a host
  shutdown still unwinds promptly. The operation name is a `private const`
  (`"session-question-upvote-broadcast"`) because
  it becomes a metric tag and has to stay low-cardinality.
- **Walkthrough**
  - The primary constructor takes `IServiceScopeFactory`,
    [`ILiveChannelPublishQueue`](group-22-engagement-module.md#ilivechannelpublishqueue), a
    `TimeProvider` (stamps the count's monotonic marker, L206), and an
    `ILogger`. The handler is a singleton per the framework convention, which is exactly why
    it must open its own scope to reach scoped services.
  - `HandleAsync`: null-guards the event, then **returns** the task produced by
    `BestEffort.ExecuteAsync(BroadcastOperation, logger, ..., cancellationToken)`. Everything below runs
    inside that lambda, under the `broadcastToken` the helper hands it.
  - Scope: `scopeFactory.CreateAsyncScope()` and
    [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) resolved from it.
  - Question re-read: a no-tracking `GetByIdAsync` with `includes: []`. A `null` result means
    the question is soft-deleted, either between the upvote committing and this dispatch or earlier (an
    erased account's upvote on a question already removed), and the handler simply returns: nothing meaningful is left to broadcast.
  - Monotonic marker: before any count is read, `timeProvider.GetUtcNow().UtcTicks` is
    captured as `talliedAtTicks` (L206). Broadcasts are computed at dispatch and enqueued unordered, so a
    client ignores a count older than the one it applied; stamping first means a count
    includes every upvote change committed before its own marker, so the count with the highest marker is
    the one to keep.
  - Count: `CountAsync` over [`SessionQuestionUpvote`](#sessionquestionupvote) filtered to
    this question. The count is computed in SQL, and the global soft-delete query filter means withdrawn
    upvotes are excluded automatically rather than by an explicit `IsDeleted` predicate.
  - Payload and enqueue: serializes a
    [`SessionQuestionUpvoteChangedPayload`](#sessionquestionupvotechangedpayload) of
    `(questionId, sessionId, upvoteCount, talliedAtTicks)` with `JsonSerializerOptions.Web`, then `Enqueue`s a
    [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) addressed
    to `LivePollChannel.ForSession(question.SessionId)` with the event name
    `SessionQuestionChannel.QuestionUpvoteChanged`. The comment above the payload is the privacy rule: it
    carries the count only, never who voted (BR-238). The work item also carries a coalescing
    key, `LiveChannelPublishWorkItem.QuestionUpvoteKey(question.Id)`, and the same `talliedAtTicks`
    marker: a newer count supersedes this one, so an upvote burst coalesces to one pending
    broadcast per question in the queue, latest by the marker winning.
- **Why it's built this way**: this is the best-effort ephemeral broadcast layered over a durably
  committed write that
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) prescribes. The queue keeps
  the gRPC publish off the request path, the domain-event timing keeps it post-commit, and
  [`BestEffort`](group-03-querying-specifications.md#besteffort) keeps it best-effort *and* measurable;
  the authoritative upvote count is always re-readable from the API, so a dropped broadcast degrades
  freshness, never correctness.
- **Where it's used**: not called directly. It is discovered by convention-based scanning
  (`ScanModuleApplicationServices<ClassReference>()`, `MMCA.ADC.Engagement.Application/DependencyInjection.cs`) and invoked by the framework's
  domain-event dispatcher whenever a [`SessionQuestionUpvote`](#sessionquestionupvote) change is saved:
  by [`ToggleUpvoteHandler`](#toggleupvotehandler), whose comment points here, and by
  [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler), which soft-deletes an
  erased account's upvotes. The work item it enqueues is drained by the hosted
  [`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor) in the
  module's Infrastructure project.

### UserDeletedSessionQuestionsHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.IntegrationEventHandlers` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandler.cs` · Level 8 · class (public sealed partial)

- **What it is**: the erasure handler for the Q&A half of the live layer. When Identity deletes an account, this erases the text of that user's [`SessionQuestion`](#sessionquestion) rows (user-authored text), soft-deletes the questions that are still active, and soft-deletes their [`SessionQuestionUpvote`](#sessionquestionupvote) rows in the Engagement database (class doc).
- **Depends on**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent) closed over Identity's [`UserDeleted`](group-24-identity-module.md#userdeleted) integration event (from `MMCA.ADC.Identity.Shared.Users.IntegrationEvents`), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`ErasedUser`](group-22-engagement-module.md#eraseduser) (the erased-account record written by `RecordErasureAsync`), [`SessionQuestion`](#sessionquestion)'s `EraseText()`, `IsTextErased` and `ErasedText`, and the `Delete()` overrides of [`SessionQuestion`](#sessionquestion) and [`SessionQuestionUpvote`](#sessionquestionupvote). Externals: `IServiceScopeFactory`, `ILogger<T>` and the source-generated `[LoggerMessage]` (which is why the class is `partial`).
- **Concept, cross-database erasure by event.** `[Rubric §30, Compliance, Privacy & Data Governance]`. Under database-per-service ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) the Identity-side erasure cannot reach rows keyed by the erased user id in the Engagement database, so the deletion arrives as an event and the owning service carries it out. No question text the attendee wrote survives: the text is overwritten before the soft delete. The base class opens one DI scope per delivery and lets any exception propagate after one error log line (a cancellation propagates without the line), which is what makes delivery at-least-once and retryable (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs`). The Engagement host registers a single `UserDeleted` consumer, in [`EngagementBrokerConsumers`](group-22-engagement-module.md#engagementbrokerconsumers), that runs every erasure handler for the type, this one included.
- **Walkthrough**
  - `HandleScopedAsync(integrationEvent, services, cancellationToken)` is the override; the base has opened the scope and passes its provider. The body takes the user id and resolves the scoped unit of work.
  - Two tracked reads (`asTracking: true`), one per table. The question read matches `UserId == userId && (!IsDeleted || Text != SessionQuestion.ErasedText)` and passes `ignoreQueryFilters: true`: a question that is already soft-deleted but still carries text must not be skipped, while a question both deleted and already erased is not matched again. The upvote read is `UserId == userId && !IsDeleted`, under the normal filter.
  - Questions are processed by `questions.Count(EraseQuestion)`. The private static `EraseQuestion` calls `EraseText()` when `IsTextErased` is false, then soft-deletes through `Delete()` only when the row is not already deleted, and returns true if either write happened. Both changes commit in the caller's single save.
  - Upvotes keep the per-row loop, counting only successful `Delete()` calls; a failed `Delete()` result is skipped without a log.
  - Erasure record (L207): `RecordErasureAsync` checks `ExistsAsync` on [`ErasedUser`](group-22-engagement-module.md#eraseduser) by `UserId` with `ignoreQueryFilters: true` and returns false if one exists. Otherwise it calls `ErasedUser.Create(userId, integrationEvent.DeletedOn)`, unwraps it with `TryGetValue(out var erasedUser)`, returning false on a failed result, and adds the unwrapped record, returning true. The record lets the Engagement write handlers refuse what the erased account's still-valid access token sends afterwards: a question, vote, upvote, bookmark, badge, check-in, sponsor visit, leaderboard opt-in, points award or ticket link (XML doc). It is written in the same commit as the question and upvote erasure, and a concurrent duplicate fails the unique index and is retried into the already-recorded state.
  - When both counts are zero and no new record was added (`!recorded`) the method returns without saving; otherwise one `SaveChangesAsync` covers both tables and the record and `LogErased` records the erased-question and deleted-upvote counts at `Information`.
- **Why it's built this way**: idempotence is a requirement, because at-least-once delivery makes redelivery normal. The question predicate matches only rows that are still active or still carry their text, so a second delivery finds nothing and writes nothing, and `IsTextErased` guards the overwrite inside the row loop. Exceptions are deliberately not caught, so a failed erasure propagates and is retried rather than acked away. `[Rubric §29, Resilience & Business Continuity]`. Going through each aggregate's own `Delete()` rather than a bulk update keeps the soft-delete and its domain event ([`SessionQuestionChanged`](#sessionquestionchanged) / [`SessionQuestionUpvoteChanged`](#sessionquestionupvotechanged) with `Deleted`) on the aggregate's one delete path, which for an upvote is also the path of a user's own un-upvote; `EraseText()` is separate because erasing text is irreversible and hiding a row is not.
- **Where it's used**: registered by the Application convention scan (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs`) and driven by the `UserDeleted` consumer that [`EngagementBrokerConsumers`](group-22-engagement-module.md#engagementbrokerconsumers) registers. Sibling erasure handler in this group: [`UserDeletedVotesHandler`](#userdeletedvoteshandler); others in the module: [`UserDeletedBadgeHandler`](group-22-engagement-module.md#userdeletedbadgehandler), [`UserDeletedBookmarksHandler`](group-22-engagement-module.md#userdeletedbookmarkshandler), [`UserDeletedPointsHandler`](group-22-engagement-module.md#userdeletedpointshandler), [`UserDeletedTicketHandler`](group-22-engagement-module.md#userdeletedtickethandler). Covered by `UserDeletedSessionQuestionsHandlerTests` ([group 29](group-29-testing-infrastructure.md#per-project-test-rollup), `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.Application.Tests/SessionQuestions/IntegrationEventHandlers/UserDeletedSessionQuestionsHandlerTests.cs`).
- **Caveats / not-in-source**: the question row survives, soft-deleted with its text replaced by `[deleted]`; upvote rows are soft-deleted only. `EraseText()` raises no `SessionQuestionChanged` event, so only the `Delete()` step publishes one. Upvotes other users cast on the erased user's questions are not touched by this handler; they remain attached to a now-deleted question.

### UserDeletedVotesHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.IntegrationEventHandlers` · `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandler.cs` · Level 8 · class (public sealed partial)

- **What it is**: the erasure handler for the poll half of the live layer. When Identity deletes an account, this soft-deletes that user's [`LivePollVote`](#livepollvote) rows in the Engagement database (class doc).
- **Depends on**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](group-04-events-outbox.md#scopedintegrationeventhandlerbasetintegrationevent) closed over [`UserDeleted`](group-24-identity-module.md#userdeleted), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) and the vote repository it obtains, and [`LivePollVote`](#livepollvote)'s `Delete()` override. Externals: `IServiceScopeFactory`, `ILogger<T>` and the source-generated `[LoggerMessage]`.
- **Concept reinforced, cross-database erasure by event** (see [`UserDeletedSessionQuestionsHandler`](#userdeletedsessionquestionshandler)). `[Rubric §30, Compliance, Privacy & Data Governance]`. This is the single-table twin: a vote carries no free text, but it is still keyed by the erased user id in a database the Identity-side erasure cannot reach.
- **Walkthrough**
  - `HandleScopedAsync`: takes the user id, resolves the unit of work and the `LivePollVote` repository.
  - One tracked read filtered to `vote.UserId == userId && !vote.IsDeleted`.
  - The loop calls `vote.Delete()` per row and counts only the successes.
  - Zero deletions return without saving; otherwise one save and an `Information` log of the count.
- **Why it's built this way**: same contract as its sibling: active-rows-only makes redelivery a no-op, and exceptions propagate so a failed erasure is retried. `[Rubric §29, Resilience & Business Continuity]`. Soft-deleting through `LivePollVote.Delete()` raises [`LivePollVoteChanged`](#livepollvotechanged) with `Deleted`, so [`LivePollVoteChangedHandler`](#livepollvotechangedhandler) broadcasts a tally without the erased votes, and it leaves the row in place, outside the filtered unique index described at [`LivePollVote`](#livepollvote).
- **Where it's used**: registered by the Application convention scan (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs`) and driven by the `UserDeleted` consumer that [`EngagementBrokerConsumers`](group-22-engagement-module.md#engagementbrokerconsumers) registers. It is the only code that soft-deletes a poll vote. Covered by `UserDeletedVotesHandlerTests` ([group 29](group-29-testing-infrastructure.md#per-project-test-rollup), `MMCA.ADC/Tests/Modules/Engagement/MMCA.ADC.Engagement.Application.Tests/LivePolls/IntegrationEventHandlers/UserDeletedVotesHandlerTests.cs`).

### SessionQuestionViewBuilder
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.SessionQuestions.Services` · `MMCA.ADC.Engagement.Application/SessionQuestions/Services/SessionQuestionViewBuilder.cs` · Level 8 · class (sealed)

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
  tables. The comment is the record of why this shape exists: counts come from a
  `GroupBy(SessionQuestionId).Select(Count())` that returns **one row per question instead of one row
  per upvote**, so a hot plenum session never re-materializes its entire upvote set per read, and the
  shape mirrors [`LivePollResultsBuilder`](#livepollresultsbuilder) on the poll side.
  `[Rubric §1, SOLID]` applies to the sharing: submit, list, and moderation all need the same
  per-question counts and per-caller flags, so the projection lives in one reusable unit rather than
  being re-derived (and re-optimized) in three handlers.
- **Walkthrough**
  - The primary constructor takes [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork)
    and [`IQueryableExecutor`](group-07-persistence-ef-core.md#iqueryableexecutor).
  - `BuildAsync(questions, callerUserId, cancellationToken)`: null-guards the input
    and short-circuits to an empty list when there is nothing to project, which keeps the
    empty-session case free of any query.
  - Grouped count: collects the question ids, takes a read repository for
    [`SessionQuestionUpvote`](#sessionquestionupvote), and runs the grouped projection over
    `TableNoTracking` through `queryableExecutor.ToListAsync`. Soft-deleted (withdrawn)
    upvotes are excluded by the global query filter, so "active" needs no explicit predicate. The result
    folds into a `countsByQuestion` dictionary.
  - The caller's own upvotes: a **separate, narrower** query issued only when `callerUserId`
    is non-null, using `GetProjectedAsync` to fetch just `SessionQuestionId` for rows owned by that user into a `HashSet`. The moderation view passes `null` and skips the query entirely
    (comment), because `MyUpvote` and `IsMine` are not meaningful there.
  - Projection: maps each question in its original order to a
    [`SessionQuestionDTO`](#sessionquestiondto), taking `UpvoteCount` from the dictionary via
    `GetValueOrDefault`, `MyUpvote` from the set, `IsMine` from the caller comparison, and carrying `RowVersion` through for the
    [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) round trip.
    `UserId` is never copied onto the DTO: questions display anonymously (BR-238), and this
    projection is the only code that builds a [`SessionQuestionDTO`](#sessionquestiondto).
- **Why it's built this way**: centralizing the projection guarantees every surface computes views
  identically, in one query without a caller and two with one, and builds the anonymous DTO in exactly
  one place; splitting the "my upvotes" read out of the grouped count keeps the moderation path from
  paying for data it will not use.
- **Where it's used**: registered scoped at
  `MMCA.ADC.Engagement.Application/DependencyInjection.cs` and injected into
  [`SubmitQuestionHandler`](#submitquestionhandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`),
  [`GetSessionQuestionsHandler`](#getsessionquestionshandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetSessionQuestions/GetSessionQuestionsHandler.cs`),
  and [`GetModerationQueueHandler`](#getmoderationqueuehandler)
  (`MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/GetModerationQueue/GetModerationQueueHandler.cs`),
  the last being the `callerUserId is null` path.

### LivePollDTOMapper
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.DTOs` · `MMCA.ADC.Engagement.Application/LivePolls/DTOs/LivePollDTOMapper.cs` · Level 9 · class (sealed partial)

- **What it is**: the Mapperly-generated mapper that turns a [`LivePoll`](#livepoll) entity, including
  its options, into a [`LivePollDTO`](#livepolldto) for read responses.
- **Depends on**:
  [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype)
  (the framework mapper contract it satisfies), [`LivePoll`](#livepoll),
  [`LivePollDTO`](#livepolldto), and the `Riok.Mapperly.Abstractions` source generator (`[Mapper]`).
- **Concept reinforced, compile-time DTO mapping
  ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).** Taught with the other
  `…DTOMapper` types: the `[Mapper]` attribute on a `partial` class makes Mapperly emit the
  property-copy code at build time, so there is no runtime reflection and no hand-written assignment to
  drift. An entity member that the DTO does not carry (`CreatedBy`, for example) is not reported:
  its diagnostic, `RMG020`, is suppressed for every ADC Application project in `Directory.Build.props`.
  `[Rubric §9, API and
  Contract Design]` assesses whether the wire contract is decoupled from the domain model; mapping the
  aggregate to a dedicated record ([`LivePollDTO`](#livepolldto), which also carries the
  [ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html) `RowVersion` token) is
  that decoupling. `[Rubric §15, Best Practices]` applies because the generated code compiles under this
  repo's warnings-as-errors setting and leaves no copy code to maintain by hand.
- **Walkthrough**
  - `MapToDTO(LivePoll entity)`: declared `partial` with no body; Mapperly generates the
    entity-to-DTO copy, including the nested [`LivePollOption`](#livepolloption) collection, from the
    two shapes.
  - `MapToDTOs(IReadOnlyCollection<LivePoll>)`: the hand-written collection overload,
    null-guarded with `ArgumentNullException.ThrowIfNull` and projecting each entity through
    `MapToDTO` into a collection-expression result.
- **Why it's built this way**: implementing the framework's mapper interface with generated code keeps
  the poll read path fast and drift-free, which is exactly the trade
  [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) records against
  reflection-based mapping.
- **Where it's used**: injected as the concrete class into
  [`CreateLivePollHandler`](#createlivepollhandler),
  [`GetEventPollsHandler`](#geteventpollshandler) and
  [`GetSessionManagePollsHandler`](#getsessionmanagepollshandler). No generic entity query service is
  registered for polls, so nothing else resolves it. Registration is convention-based:
  `ScanModuleApplicationServices<ClassReference>()` picks up every mapper in the assembly
  (`MMCA.ADC.Engagement.Application/DependencyInjection.cs`).

### LivePollsController
> MMCA.ADC.Engagement.API · `MMCA.ADC.Engagement.API.Controllers` · `MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs` · Level 10 · class (sealed)

- **What it is**: the REST controller for the live poll lifecycle: create, open, close, and delete a
  poll, plus the organizer and session-moderation manage lists. Casting a vote and reading tallies live
  on the sibling [`LivePollVotingController`](group-22-engagement-module.md#livepollvotingcontroller)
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
  `[Rubric §3, Clean Architecture]` assesses whether controllers stay thin transport adapters over
  the handler pipeline. The class attributes set two of the tiers:
  `[FeatureGate(EngagementFeatures.LivePolls)]` makes the entire surface dark when the flag is off, and
  a bare `[Authorize]` requires a token at all. The third tier is per-endpoint: only the event-wide manage
  list carries `[HasPermission(EngagementPermissions.LiveManage)]`, while the finer "this
  speaker owns this session" rule (BR-236) is evaluated *inside* the handlers via
  [`LivePollAuthorization`](#livepollauthorization), because it needs data the transport layer does not
  have. The create, open, close, and delete actions carry no permission attribute: their doc comments
  say rights are enforced in the handler, so a session's assigned speaker can discard their own session's draft or
  closed poll. The session moderation list is the same shape: its doc comment
  states that it is **deliberately not** behind `LiveManage`, so a session's assigned speakers get the
  real list from the handler's BR-236 check instead of an organizer-only 403 they would have to work
  around. Complementing all three, caller identity is bound from the token and never from the request.
  The "may manage the whole live layer" flag the controller hands to every handler except the
  event-wide list (which the attribute already gates) is the
  `LiveManage` capability ([ADR-020](https://ivanball.github.io/docs/adr/020-permission-based-authorization.html)),
  not the Organizer role: `CanManageLiveAsync()` asks `IAuthorizationService` for the same `perm:` policy
  a `[HasPermission]` endpoint uses, so role grants, stored grants and permission claims all count, and a
  role granted `engagement:live:manage` manages polls exactly like an Organizer
  (`MMCA.ADC.Engagement.API/Authorization/LiveCallerRights.cs`).
- **Concept introduced, conditional writes over the `If-Match` header
  ([ADR-035](https://ivanball.github.io/docs/adr/035-optimistic-concurrency.html)).** The lifecycle verbs
  open and close carry no body at all. `[SupportsIfMatch]` makes the precondition **mandatory**: the
  action filter reads the caller's entity tag from `If-Match`, answers a request that states none (or
  states `*`) with
  `428 Precondition Required` before the action ever runs, answers an undecodable tag with `400`, and,
  after the action, rewrites a conflict outcome (a `409` result or a concurrency exception) into
  `412 Precondition Failed`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Concurrency/SupportsIfMatchAttribute.cs`). The actions do not read the token themselves: each first awaits
  `CanManageLiveAsync()` and then returns a call to
  `ApiControllerBase.HandleConditionalCommandAsync`, which
  pulls the already-validated token with `SupportsIfMatchAttribute.RequiredToken(HttpContext)`, hands
  it to the command-building lambda, dispatches the command, and answers `204` or the
  failure (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`). Alongside it, `[Idempotent]`
  ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)) marks the three writes
  where replaying a retried request is what the caller meant, which on a
  conference-day mobile network is not a theoretical concern. The `ProducesResponseType` lists on those
  actions state the action's own answers; the `412` and `428` entries
  are not written by hand, because `SupportsIfMatchAttribute` is also an action model convention that
  appends both as Problem Details response types to every action it marks.
- **Walkthrough**
  - The primary constructor injects four command handlers, two query handlers,
    `IAuthorizationService`, and
    [`ICurrentUserService`](group-08-auth.md#icurrentuserservice). Every action follows the same three
    steps: build a message, await the handler, map the
    [`Result`](group-01-result-error-handling.md#result) to HTTP.
  - `CreateAsync`: builds [`CreateLivePollCommand`](#createlivepollcommand) from the body plus
    `GetCallerSpeakerId()` / `await CanManageLiveAsync()`, branches on `!result.TryGetValue(out var poll)` so the success arm reads the created DTO without a null-forgiving `Value!`, and returns
    `201 Created` with a relative location built under `CultureInfo.InvariantCulture`.
  - `OpenAsync` and `CloseAsync`: the lifecycle verbs, returning `204 No Content`.
    Each awaits `CanManageLiveAsync()` into a local before the token lambda runs, then
    returns `HandleConditionalCommandAsync` whose lambda
    receives the decoded row version as `token` and builds
    [`OpenLivePollCommand`](#openlivepollcommand) / [`CloseLivePollCommand`](#closelivepollcommand)
    from the id, the speaker id, that manage flag, and the token.
  - `DeleteAsync`: no permission attribute at the transport layer (`[HttpDelete]` is followed only by
    `ProducesResponseType` attributes, including one for `403`), dispatching
    [`DeleteLivePollCommand`](#deletelivepollcommand) built from the id plus the two caller-derived
    values; the BR-236 rights check and the BR-228 "close an open poll before deleting it"
    rule are applied by [`DeleteLivePollHandler`](#deletelivepollhandler) and
    [`LivePoll.Delete`](#livepoll).
  - `GetEventPollsAsync`: the organizer manage list, the one endpoint gated by
    `[HasPermission(LiveManage)]`, with `[FromQuery, Required] EventIdentifierType eventId`.
  - `GetSessionManagePollsAsync`: the session moderation panel, also without a permission attribute,
    passing `sessionId` plus the two caller-derived values into
    [`GetSessionManagePollsQuery`](#getsessionmanagepollsquery).
  - The two caller helpers are the load-bearing security detail, and both are one-line delegations to
    [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights), shared by the three live-layer
    controllers: `GetCallerSpeakerId()` reads the `ClaimNames.SpeakerId` claim and maps a
    default value to `null`, and `CanManageLiveAsync()`
    authorizes the caller against `PermissionPolicy.NameFor(EngagementPermissions.LiveManage)`,
    a capability check rather than an `IsInRole(Organizer)` test.
- **Why it's built this way**: a declarative capability gate keeps the organizer-only event list
  locked without any code, while delegating the data-scoped speaker decision to a shared handler check
  avoids duplicating BR-236 at the transport layer and keeps the same rule in force for any future
  transport. Pushing the concurrency token into a header rather than a request body means open and close
  need no body type at all and the missing-precondition case is answered by the filter instead of
  by every handler; routing both verbs through the base-class helper means no action can read the token
  and forget to answer `204`. The `[FeatureGate]` lets the whole live-poll surface ship dark and be enabled per
  environment. Splitting the vote and the tally reads onto `LivePollVotingController` keeps this controller
  to the lifecycle and manage-list shape, one concern per class.
- **Where it's used**: mounted by the Engagement service host and reached by the Blazor and MAUI clients
  through the YARP Gateway
  ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).

### SessionQuestionsController
> MMCA.ADC.Engagement.API · `MMCA.ADC.Engagement.API.Controllers` · `MMCA.ADC.Engagement.API/Controllers/SessionQuestionsController.cs` · Level 10 · class (sealed)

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
  [`LivePollsController`](#livepollscontroller), with two instructive differences: this controller has
  **no** `[HasPermission]` endpoint at all, and it refuses machine clients. Its class attributes apply
  `[FeatureGate(EngagementFeatures.SessionQA)]`, a bare `[Authorize]`, and
  `[RefuseMachineClients]`, which answers `403` to any token issued to a machine client
  ([ADR-140](https://ivanball.github.io/docs/adr/140-machine-clients-oauth-client-credentials.html)) on
  every action, because submitting, upvoting, and moderating are things a person does
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/RefuseMachineClientsAttribute.cs`).
  Every moderation decision (BR-236) is made inside the handler from the `speaker_id` claim and the
  caller's `LiveManage` capability, because "may this speaker moderate this session" is a data
  question. That is why the
  moderation-queue action documents both `403` and `404`: the handler, not the pipeline,
  decides which one applies. `[Rubric §11, Security]` and `[Rubric §9, API and Contract Design]` both
  apply for the reasons given under [`LivePollsController`](#livepollscontroller).
- **Walkthrough**
  - The primary constructor injects three command handlers, two query handlers,
    `IAuthorizationService`, and
    [`ICurrentUserService`](group-08-auth.md#icurrentuserservice).
  - **The caller guard.** The submit action, the attendee view, and the helper behind both upvote
    actions open with the same two steps:
    `currentUserService.RequireUserId("SessionQuestions.Forbidden")` and a
    `!caller.TryGetValue(out var userId)` branch that returns `HandleFailure(caller.Errors)`. `RequireUserId` is the framework extension member
    (`MMCA.Common/Source/Core/MMCA.Common.Application/Extensions/CurrentUserServiceExtensions.cs`)
    that returns the user id as a success, or one `Error` carrying the module's code with the default
    `ErrorType.Forbidden`, so the controller states
    only its module code and the unwrapped `userId` flows straight into the command or query.
  - `SubmitAsync`: `[Idempotent]` so a timed-out submit replayed with the same
    `Idempotency-Key` does not post the question twice. It binds the token subject through the caller
    guard, builds [`SubmitQuestionCommand`](#submitquestioncommand), branches on
    `!result.TryGetValue(out var question)`, and returns `201 Created` at
    `/sessionquestions/{id}` with the unwrapped DTO as the body.
  - `GetSessionQuestionsAsync`: the attendee view, which its doc comment states as
    the most upvoted approved questions, capped server-side, plus the caller's own submissions outside
    that slice; the cap and the ordering live in
    [`GetSessionQuestionsHandler`](#getsessionquestionshandler), not here. The action is keyed on
    `[FromQuery, Required] sessionId` and the guarded caller id, both passed into
    [`GetSessionQuestionsQuery`](#getsessionquestionsquery).
  - `GetModerationQueueAsync`: the all-statuses moderator view; it passes
    `GetCallerSpeakerId()` and `await CanManageLiveAsync()` into
    [`GetModerationQueueQuery`](#getmoderationqueuequery) so the rights check happens in the
    handler.
  - `ApproveAsync`, `DismissAsync`, `MarkAnsweredAsync`: three
    expression-bodied verbs that differ only by their [`ModerationAction`](#moderationaction) and all
    funnel into the private `ModerateAsync`. That helper awaits `CanManageLiveAsync()` into a
    local, then awaits and returns
    `ApiControllerBase.HandleConditionalCommandAsync`, whose lambda builds
    [`ModerateQuestionCommand`](#moderatequestioncommand) from the speaker id, that manage flag, and the
    decoded `If-Match` token;
    the base class reads the token, dispatches, and answers `204 No Content`
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs`). Each verb
    carries no body and the same `[Idempotent]` + `[SupportsIfMatch]` pair as the poll lifecycle verbs; the `412` and `428` response types are appended by the
    attribute itself rather than declared on the action.
  - `UpvoteAsync` and `RemoveUpvoteAsync`: the POST/DELETE pair on `{id}/upvotes`,
    both delegating to the private `ToggleUpvoteAsync` with `upvote: true|false`. Only the POST
    is marked `[Idempotent]`, and its comment explains why that is safe: the route
    **sets** the upvote rather than toggling it, so a replay is the same assertion, while the DELETE is
    the separate withdraw path. The helper binds the caller id through the caller guard,
    dispatches [`ToggleUpvoteCommand`](#toggleupvotecommand), and returns the fresh count as
    `200 OK`, so the clicking client updates immediately without waiting for the broadcast.
  - `GetCallerSpeakerId()` and `CanManageLiveAsync()`: the same one-line delegations
    to [`LiveCallerRights`](group-22-engagement-module.md#livecallerrights) as the poll controller's
    helpers, so the speaker id comes from the token only and the manage flag is the `LiveManage`
    capability evaluated through `IAuthorizationService`, not an `IsInRole(Organizer)` test.
- **Why it's built this way**: keeping the controller a pure transport adapter means the moderation rule
  is written once, in the [`LivePollAuthorization`](#livepollauthorization) check both moderation
  handlers call, so any other caller of those handlers meets the same check; returning the fresh
  upvote count synchronously gives the acting user immediate feedback while the
  [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html) broadcast sends a freshly
  read count to every client on the session channel, the acting user's included.
- **Where it's used**: mounted by the Engagement service host; reached through the Gateway
  ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).

### LivePollVoteChangedHandler
> MMCA.ADC.Engagement.Application · `MMCA.ADC.Engagement.Application.LivePolls.DomainEventHandlers` · `MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs` · Level 10 · class (sealed)

- **What it is**: the poll-side twin of
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler): it broadcasts fresh
  poll tallies whenever a vote is cast, changed, or soft-deleted (the `poll.results-changed` channel
  event, BR-229 / [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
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
- **Concept reinforced**: the post-commit, best-effort broadcast whose publish runs off the request path
  is taught under
  [`SessionQuestionUpvoteChangedHandler`](#sessionquestionupvotechangedhandler). The class comment here
  gives the same reason on the vote path: a command handler that enqueued before its write committed
  could announce a vote that a rollback discards. The body runs through
  [`BestEffort`](group-03-querying-specifications.md#besteffort) with its own operation name
  (`"livepoll-results-broadcast"`). Two details are specific to polls. The tally is not a single
  `COUNT` but a full [`LivePollResultsDTO`](#livepollresultsdto) built by
  [`LivePollResultsBuilder`](#livepollresultsbuilder), and the channel key is *conditional*, because a
  poll may be session-scoped or event-wide. `[Rubric §29, Resilience and Business Continuity]` and
  `[Rubric §13, Observability and Operability]` apply for the same reasons as the sibling handler.
- **Walkthrough**
  - The primary constructor takes the scope factory, the queue, and the logger. Unlike the sibling it
    needs no `TimeProvider`, because the results builder stamps the tally. The class is likewise a
    singleton that opens its own scope.
  - `HandleAsync`: null-guards the event, then returns
    `BestEffort.ExecuteAsync(BroadcastOperation, logger, …, cancellationToken)`; the lambda opens an
    async scope and resolves both
    [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) and
    [`LivePollResultsBuilder`](#livepollresultsbuilder) from it.
  - Poll re-read: a no-tracking `GetByIdAsync` that explicitly passes
    `includes: [nameof(LivePoll.Options)]`, because the results builder reads `poll.Options` and
    does not load them itself. A `null` poll means it is soft-deleted, either between the vote committing
    and this dispatch or earlier (an erased account's vote on a poll already deleted), and the handler
    returns.
  - Tally: `resultsBuilder.BuildAsync(poll, userId: null, broadcastToken)`. Passing `null` is
    deliberate and documented: a broadcast has no single caller, so `MyVoteOptionId` stays
    null and the builder skips its per-user read entirely. No per-user data ever rides the channel
    (BR-229 / [ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).
  - Channel key: `poll.SessionId is { } sessionId ? LivePollChannel.ForSession(sessionId) :
    LivePollChannel.ForEvent(poll.EventId)`, which turns the event-wide versus session-scoped
    distinction (BR-230) into a transport address. The open handler picks its channel the same way.
  - Enqueue: a
    [`LiveChannelPublishWorkItem`](group-22-engagement-module.md#livechannelpublishworkitem) with that
    key, the `LivePollChannel.PollResultsChanged` event name, the serialized results, and two
    coalescing arguments: `LiveChannelPublishWorkItem.PollTallyKey(poll.Id)` as the `CoalesceKey`
    (the key is `poll:{pollId}:results`) and
    `results.TalliedAtTicks` as the `CoalesceOrder`. The comment states the intent: a newer tally
    supersedes this one, so a vote burst coalesces to one pending broadcast per poll, the item with the
    latest `TalliedAtTicks` winning.
- **Why it's built this way**: recomputing the tally here rather than shipping a delta means every
  subscriber receives the same authoritative snapshot regardless of how many votes raced, and enqueuing
  after commit means no client ever sees a tally that a rollback erased
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)). Because each tally is a
  full snapshot, an older pending one is worthless once a newer one exists, which is what lets the queue
  hold one slot per poll key and replace the pending item instead of queueing behind it (see
  [`LiveChannelPublishQueue`](group-22-engagement-module.md#livechannelpublishqueue)): a burst of votes costs one
  publish per drain pass rather than one per vote, and a tally flood cannot push structural broadcasts
  such as `poll.opened` out of the bounded channel. Tallies are computed at dispatch and enqueued in no
  fixed order, so the slot keeps the highest `CoalesceOrder` and
  the client separately ignores a payload older than the one it already applied.
- **Where it's used**: discovered by convention-based scanning
  (`MMCA.ADC.Engagement.Application/DependencyInjection.cs`) and invoked by the domain-event
  dispatcher after [`CastVoteHandler`](#castvotehandler) saves a vote; a comment in that handler points
  here to explain why it does not publish itself. It also runs when
  [`UserDeletedVotesHandler`](#userdeletedvoteshandler) soft-deletes an erased account's votes.


---
[⬅ ADC Engagement Module (Session Bookmarks)](group-22-engagement-module.md)  •  [Index](00-index.md)  •  [ADC Identity Module (Users, Profiles, GDPR Export/Erasure) ➡](group-24-identity-module.md)
