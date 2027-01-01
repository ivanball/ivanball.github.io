# ADR-121: Ephemeral In-Process Work Queue (Bounded Channel plus Hosted Drain)

## Status
Accepted (2026-09-11). Supersedes [ADR-052](052-background-job-execution.md).
Revised 2026-10-01: the scoring trigger's feature gate and failure path, and ADR-025's place among the framework hosted services.
Revised 2026-10-06: the scoring trigger's event-existence 404 and the handler's current retry remarks.
Revised 2026-10-07: the live drain's bounded shutdown flush (complete the queue, then publish what remains within a 5-second budget) and its `WaitToReadAsync` loop.
Revised 2026-10-21: anchors refreshed after the live drain, upvote handler and question submit handler moved.
Revised 2026-10-26: anchors refreshed after the live poll open handler and question submit handler moved.
Revised 2026-10-28: the moderation handler's queue writes (one unconditional event write plus a Pending-count write only for an approved or dismissed Pending question, not one write per branch), with the live poll close and moderation handler anchors refreshed.
Revised 2026-11-23: the `ITransactional` premise narrowed to the four enqueuing commands (the ticket roster commands in Engagement do implement it), with the scoring trigger, scoring handler, queue registration, drain processor registration, upvote handler and live poll open handler anchors refreshed.
Revised 2026-12-06: the live queue coalesces tallies latest-wins (one slot per key, resolved by the drain), `DropOldest` becomes the last resort for a stuck drain, and the Rationale no longer claims ordering (no delivery order is promised; clients drop a stale tally by `TalliedAtTicks`), with queue, drain, scoring and handler anchors refreshed.
Revised 2026-12-18: anchors refreshed after ADC's MMCA.Common v1.343.0 bump moved the ticket roster commands.
Revised 2027-01-01: the post-save ordering trade-off names the shapes that can actually break it (an enqueue inside `CreateUnderClaimAsync` ahead of its save, or in a base-class handler's `MutateAsync` override), Related counts live channel push as one of two instances of the pattern, and the scoring handler's removed cache evict is recorded.

## Context
ADR-052 ran two different kinds of work through one mechanism: ephemeral broadcasts that must not
put a gRPC round trip on the hot path of a vote, and an AI scoring pass that takes minutes and issues
one paid API call per session. A single in-process queue served both, and the channel's full mode
(`DropOldest` for the cheap case, `Wait` for the expensive one) plus an in-queue dedup claim carried
the difference between them.

The expensive half has moved out. Session scoring is scheduled as a durable internal command
([ADR-114](114-internal-commands-durable-job-queue.md)): the trigger endpoint writes a row through
`IInternalCommandScheduler.ScheduleAsync`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`)
and answers `202 Accepted` once the row is written, with a failed schedule surfaced through
`HandleFailure`, an unknown event answered 404 by an existence check before anything is
scheduled, and a `[FeatureGate(ConferenceFeatures.SessionScoring)]` gate
answering 404 while the flag is off, and the framework's leased, retrying,
dead-lettering processor runs the pass. Duplicate runs are held off across replicas by a per-event
`IDistributedLock` claim taken inside the handler
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`, `ClaimTimeToLive` of 15 minutes, `ClaimWait` of `TimeSpan.Zero`), and the loser of
that claim logs and returns `Result.Success()`. The handler's remarks say where its
retries come from: the framework's processor completes a row only on a successful result, and
anything else consumes an attempt, backs off, and dead-letters at `InternalCommands:MaxAttempts`.

What remains is the half that was always a good fit for a channel: ephemeral, best-effort work owned
by one process, where a lost item costs a missed UI refresh and nothing else. This record is scoped
to that work. It is deliberately not a job system, and it no longer pretends to be the place
expensive or must-run work goes.

## Decision
Ephemeral in-process work runs as a **bounded channel plus a single-reader hosted drain**. Nothing
starts an untracked `Task` from a request, and nothing that must run lands here.

- **A bounded `Channel<T>` per job kind**, registered as a singleton with the concrete type and its
  interface both resolving to the **one** instance (`TryAddSingleton<LiveChannelPublishQueue>()` plus
  `TryAddSingleton<ILiveChannelPublishQueue>(sp => sp.GetRequiredService<LiveChannelPublishQueue>())`
  at
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs`, with the "one concrete singleton, exposed to handlers via the interface" note). Registering
  the two separately would give producers a queue nobody drains. Capacity is a per-job constant
  (`1024` at
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs`, applied by `Channel.CreateBounded`).
- **Tallies are coalesced, latest wins.** A work item may carry an optional `CoalesceKey` and `CoalesceOrder`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs`); a
  tally that a newer tally fully supersedes sets the key (a poll's results via `PollTallyKey`, a question's
  upvote count via `QuestionUpvoteKey`), and a structural broadcast leaves it null and is never coalesced. A
  keyed item takes ONE channel slot per key until the drain dequeues it: a newer tally for a key that already
  holds a slot replaces the pending one when its order is not lower, adds nothing to the channel and is
  counted in `CoalescedCount` (`LiveChannelPublishQueue.cs`, increment, exposed). The drain passes every item
  it reads through `Resolve`, which returns a structural item as is and turns a slot into the newest tally its
  key holds, freeing the key under the lock before the publish runs (`LiveChannelPublishProcessor.cs`), so a
  tally arriving during that publish queues a new slot. A burst of votes on one poll therefore costs one
  publish per drain pass, and tallies take at most one slot per key. That bound is per key, not in total:
  tallies across many distinct polls or questions still share the channel with the structural broadcasts.
- **The full mode is `DropOldest`, as a last resort, and the drop is invisible to the caller.** With
  tallies coalesced the channel holds the structural broadcasts plus one slot per active tally key,
  so it fills only when the drain stalls or falls behind that combined load; then the oldest items
  beyond `Capacity` are lost, structural or tally alike, and the request path still never blocks (`BoundedChannelFullMode.DropOldest` at
  `LiveChannelPublishQueue.cs`, remarks). Until the queue is completed at host
  shutdown (`Complete()`), `TryWrite` **always** returns true, because the mode evicts to
  make room; after completion a write is refused silently. `Enqueue` returns `void`: it does
  not check a keyless write (`TryWrite`), and for a keyed write it checks the result only to
  release the claimed slot when the queue is already completed, so no caller can learn
  that anything was discarded. The channel's `itemDropped` callback is therefore the only
  real signal, and it is wired to both an `Interlocked` counter and a `Warning` log naming the
  channel, the event and the running total (`OnItemDropped`, which first frees a
  dropped slot's key, increment, log call, message), with
  the total exposed as `DroppedCount`.
  The full mode is a per-job choice, not a rule: a job whose requests coalesce may use a capacity-one
  channel with `DropWrite` instead, as ADC's bookmark cache-eviction signal does
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/Services/BookmarkCacheEvictionSignal.cs`),
  where any number of requests made while one is pending collapse into it and the drop is the intent.
- **A `BackgroundService` drain per queue**, `SingleReader` (`LiveChannelPublishQueue.cs`),
  consuming with a `WaitToReadAsync(stoppingToken)` loop. The live drain also tests the stopping
  token before each `TryRead`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`, test and `TryRead`; the `BackgroundService` base, registered by
  `AddHostedService<LiveChannelPublishProcessor>()` at
  `MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs`). The test and the read are two
  separate steps, so a stop that lands between them still dequeues one item onto a cancelled token.
  The bookmark eviction drain reads with no stop test, which is fine for a capacity-one signal
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs`).
  Because it is a hosted service the
  host owns the work. The drain is a singleton, so it resolves scoped services through
  `IServiceScopeFactory` per item (`CreateAsyncScope` at `LiveChannelPublishProcessor.cs`).
  Every item read, in the loop and in the shutdown drain alike, passes through the queue's `Resolve`
  first, and a slot that resolves to nothing is skipped (`PublishAsync`).
- **Shutdown flushes rather than drops, inside one bounded budget.** The live drain overrides `StopAsync`
  (`LiveChannelPublishProcessor.cs`): it completes the queue first, so the remaining items are a finite set,
  then gives the whole stop one `ShutdownDrainBudget` of 5 seconds. Within that budget it cancels the stopping
  token and waits for `ExecuteAsync` to return (`base.StopAsync`). That cancellation aborts the publish in
  progress rather than letting it finish: the drain publishes on the stopping token, `BestEffort` passes it
  through and rethrows the cancellation
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`), and the gRPC adapter
  forwards it to the call and turns `Cancelled` into an `OperationCanceledException`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs`). That item
  was already dequeued, so it is lost. Then, only if the worker has let go of the single reader, publishes the
  remaining items in FIFO order on its own token (`DrainRemainingAsync`), because the stopping token is
  already cancelled. Anything still queued when the budget runs out is counted and logged as a `Warning` and
  abandoned. The flush is best effort: it narrows the loss at a deploy or scale-in, it does not make the queue
  durable.
- **One failure posture per drain, stated once.** Each item runs inside `BestEffort.ExecuteAsync`
  (`LiveChannelPublishProcessor.cs`) so one failed publish cannot kill the loop, and shutdown
  cancellation is handled on its own arm that returns quietly instead of recording an error
  (with a second arm for an exhausted budget in `DrainRemainingAsync`).
- **Post-commit work is enqueued after the write is durable, never beside it.** The failure this
  rules out is enqueuing while the write can still be undone, which leaves the queued work describing
  state that never persisted. Two shapes satisfy it and both are in use:
  - *From a domain event handler*, which gets post-commit delivery from the existing deferral
    (ADR-003) with no sequencing code in the command handler. `LivePollVoteChangedHandler` implements
    `IDomainEventHandler<LivePollVoteChanged>`
    (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`)
    and enqueues with a coalesce key and order;
    `SessionQuestionUpvoteChangedHandler` implements
    `IDomainEventHandler<SessionQuestionUpvoteChanged>`
    (`.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`) and
    enqueues with a coalesce key and order (the order stamped). Both are singletons that open their own scope and wrap the work
    in `BestEffort.ExecuteAsync`.
  - *From the command handler side of a non-transactional command, once its save has returned.*
    `TransactionalCommandDecorator` wraps only commands implementing `ITransactional` and passes everything
    else straight through
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs`,
    marker at `.../UseCases/Markers/ITransactional.cs`); none of the four enqueuing commands implements it
    (the Engagement commands that do are the ticket roster ones, for example
    `.../Tickets/UseCases/DeleteRoster/DeleteTicketRosterCommand.cs`), so for these handlers
    `SaveChangesAsync` **is** the commit. Three of the four sites get the ordering structurally, because a
    `MutateEntityHandlerBase` subclass
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`, over the
    shared `MutateEntityHandlerCore`) holds no save of its own: the base saves, logs and then awaits the
    `OnMutatedAsync` post-save hook, and the enqueue is the body of that hook. `CloseLivePollHandler` declares
    the base at `.../LivePolls/UseCases/Close/CloseLivePollHandler.cs` and enqueues from the hook;
    `OpenLivePollHandler` does the same at `.../LivePolls/UseCases/Open/OpenLivePollHandler.cs`;
    `ModerateQuestionHandler` at `.../SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`, whose
    helper builds the event name and payload outside the guard and then wraps its work in
    `BestEffort.ExecuteAsync`: the moderation event write is unconditional, and the Pending-count write
    follows only when a Pending question was approved or dismissed.
  - *One site keeps the ordering by hand, and the rule is stated in its own terms.* `SubmitQuestionHandler`
    implements `ICommandHandler<SubmitQuestionCommand, Result<SessionQuestionDTO>>` directly
    (`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`), so it owns its sequence. Its save is
    not inline: the count-decide-insert-save sequence runs inside `CreateUnderClaimAsync` under a
    per-`(session, user)` `IDistributedLock` claim (`SaveChangesAsync`), and `HandleAsync` calls that helper,
    logs and awaits `EnqueueSubmittedAsync(question)`, whose `BestEffort.ExecuteAsync` body writes the queue
    (approved and pending count). The rule a future edit has to keep is therefore **the enqueue stays below
    the `CreateUnderClaimAsync` call**, not below a save statement in the same method.
- **Work that must run does not go here.** Anything expensive, paid, long-running or not
  re-triggerable is scheduled as an internal command (ADR-114), which is durable across a restart,
  leased so one replica at a time executes a row, retried with backoff and dead-lettered on the
  ceiling, and deduplicated across replicas by an `IDistributedLock` claim inside the handler
  (ADR-108). That path accepts with `202` and silently coalesces the claim loser rather than refusing
  a duplicate, which is the correct posture for a self-deduplicating schedule and is the opposite of
  what an in-process queue could offer.

Two implementations exist: `LiveChannelPublishQueue` / `LiveChannelPublishProcessor` (ephemeral,
`DropOldest`, ADR-039) and `BookmarkCacheEvictionSignal` / `BookmarkCacheEvictionProcessor`
(ephemeral, capacity one, `DropWrite`; the processor is registered at
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs`).

## Rationale
- **The host lifetime is the point.** A `BackgroundService` is the only in-process shape the host can
  cancel and await. Everything else in the decision follows from wanting that, and a deploy or an
  Azure Container Apps scale-in then cancels the drain through its stopping token (which aborts the
  one publish in progress) and gets a bounded chance to publish what is still queued, since those
  are broadcasts attendees have not yet seen.
- **The queue is where the policy lives.** Capacity, full mode and the drop accounting are properties
  of the work, and putting them in the queue type means a caller cannot get them wrong: it calls
  `Enqueue` and the queue decides what happens under pressure.
- **`DropOldest` is the honest mode for ephemeral work.** A live broadcast has a shelf life measured
  in seconds; holding the request path open to deliver a stale one trades a real cost for a worthless
  gain. The counter and the warning keep the discard visible even though the caller cannot see it.
- **Coalescing, not ordering, is what keeps tallies correct.** The single reader drains this
  replica's queue FIFO, but no delivery order is promised: handlers enqueue after their own commits
  in no fixed order and every Engagement replica has its own queue, so a stale tally can reach a
  client after a fresher one. The tally payloads carry a monotonic marker (`TalliedAtTicks`) that
  the client uses to ignore an older one, and the slot keeps the highest `CoalesceOrder` for the
  same reason (`LiveChannelPublishQueue.cs`, `LiveChannelPublishProcessor.cs`). The
  single reader costs one item at a time; coalescing keeps that cheap under a vote burst.
- **One boundary, one question.** The split with ADR-114 reduces to "would losing this item be
  noticed as anything more than a missed UI refresh?" If yes, it is an internal command; if no, it is
  a channel item. Keeping both behind one mechanism is what made ADR-052 drift.

## Trade-offs
- **In-process only.** The queue does not survive a restart and does not span replicas. The
  shutdown flush covers what is still queued at a graceful stop within its 5-second budget only; a
  crash, a stop that outlasts the budget, or a write after the queue is completed still loses
  items, and even a stop well inside the budget loses the item being published when it lands,
  because the stopping token cancels that publish and nothing retries it
  (`LiveChannelPublishProcessor.cs`). Accepted because
  every job left here is ephemeral by definition. Work that must survive a crash belongs in the
  outbox (ADR-003) or the internal-command queue (ADR-114), not here.
- **Drops are silent at the call site.** The producer has no way to know, and the counter
  (`LiveChannelPublishQueue.cs`) and the `Warning` line only help someone who goes
  looking at logs. A sustained backlog shows up as UI staleness before it shows up as an alert.
- **A drain is a serialization point.** One reader means a slow item delays the queue behind it. That
  is harmless for broadcasts at the observed conference-day load, and coalescing caps the tally share
  of the backlog at one slot per key; a job kind that needs parallelism needs its own queue rather
  than a wider reader, since the queue is built for one (`SingleReader` at
  `LiveChannelPublishQueue.cs`).
- **Coalescing is only safe for a fully superseding payload.** A keyed item is replaced, not
  queued, so a key must be set only on a tally a newer tally makes redundant; a structural
  broadcast given a key would be silently folded away. The queue cannot tell the two apart except
  by the key, which the producers take from the two key helpers
  (`ILiveChannelPublishQueue.cs`).
- **The post-save ordering is a convention, not a guarantee.** `MutateEntityHandlerBase` gives three
  of the handlers a post-save hook, so the right place is the obvious one, but it does not rule out
  the wrong one: each holds the queue and overrides `MutateAsync`, which the base runs before the
  save, so an enqueue placed there compiles and broadcasts state that may never persist.
  `SubmitQuestionHandler` has no hook to lean on, and the same mistake there is an enqueue inside
  `CreateUnderClaimAsync`, ahead of `SaveChangesAsync` (`SubmitQuestionHandler.cs`). Only
  `OpenLivePollHandler` has a test that asserts the save comes before the enqueue
  (`OpenLivePollHandlerTests`); for the other three no test or analyzer catches the shape.
- **Choosing this over ADR-114 is a per-job judgement.** Putting must-run work on a `DropOldest`
  channel loses it silently, and putting a broadcast through a durable command pays a row, a poll
  interval and a lease for something worth less than the write.

## Revision (2026-10-01)
No decision or rationale changed. Two Context and Related statements are corrected: the scoring trigger no
longer answers `202 Accepted` unconditionally, because a `[FeatureGate(ConferenceFeatures.SessionScoring)]`
attribute
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`)
answers 404 with the flag off and a failed schedule returns `HandleFailure`, leaving `Accepted()` for the
success path only; and ADR-025's warm-up is one of several framework hosted services rather than the only
other one (for example `OutboxProcessor` in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, `InternalCommandProcessor` in
`.../DependencyInjection.Jobs.cs`, `WarmupHostedService` in
`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`). The scoring handler's cache evict
(`ScoreEventSessionsInternalCommandHandler.cs`) now precedes the claim.

## Revision (2026-10-06)
No decision or rationale changed. Corrections this pass:
- The scoring trigger now checks that the event exists before scheduling and answers an unknown
  event with 404 through `HandleFailure`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`);
  the Context paragraph records it.
- The scoring handler no longer carries the quoted "replaces the local three-attempt requeue" remark;
  Context now paraphrases its current retry remarks
  (`ScoreEventSessionsInternalCommandHandler.cs`) instead of quoting removed wording.
- The hosted services the 2026-10-01 revision cites now register at `OutboxProcessor`
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs` and
  `InternalCommandProcessor` `.../DependencyInjection.Jobs.cs` (`WarmupHostedService` is
  unchanged at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`).

Anchors in the live sections were re-verified against current source and refreshed (the trigger's
`ScheduleAsync`, `HandleFailure`, `Accepted()` and `[FeatureGate]` lines, the scoring handler's
claim, TTL, wait and loser lines, and the `MutateEntityHandlerBase` save, log and hook lines).

## Revision (2026-10-07)
Re-verified against current source. The decision (bounded `DropOldest` channel, single-reader
hosted drain, post-commit enqueue, must-run work on ADR-114) is unchanged; what moved is the live
drain's loop and shutdown behavior, which the Decision, Rationale and Trade-offs now record.
1. The drain no longer consumes with `ReadAllAsync`: it loops on `WaitToReadAsync(stoppingToken)`
   and tests the stop before each `TryRead`, which narrows (but, as two separate steps, does not
   close) the window in which an item is dequeued after the stop
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`).
   The bookmark eviction drain has no such test
   (`.../Caching/BookmarkCacheEvictionProcessor.cs`).
2. Shutdown flushes rather than only cancelling: `StopAsync` (`LiveChannelPublishProcessor.cs`) completes the
   queue (`LiveChannelPublishQueue.Complete()` at
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs`),
   shares one 5-second `ShutdownDrainBudget` across `base.StopAsync` and `DrainRemainingAsync`, and logs
   whatever it abandons. `base.StopAsync` cancels the publish in progress rather than letting it finish
   (`BestEffort.cs`; `LiveChannelPublisherGrpcAdapter.cs`), so that item is lost. The Rationale and the
   "In-process only" trade-off state the flush and its limits.
3. `TryWrite` always succeeds only until the queue is completed; a write after completion is refused
   silently (remarks at `LiveChannelPublishQueue.cs`). `Enqueue` still does not check it.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so is every
behavior they describe (the live drain's stop test, bounded shutdown flush and cancellation arms, the
post-commit enqueue in both shapes, and the `SubmitQuestionHandler` ordering rule).
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so is every
behavior they describe (the post-commit enqueue in both shapes and the `SubmitQuestionHandler` ordering rule,
whose enqueue still follows the `CreateUnderClaimAsync` call).
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so
is the post-commit enqueue in both shapes; what moved is `CloseLivePollHandler` and
`ModerateQuestionHandler`, whose lines the 2026-10-26 revision listed as unchanged but which had
already moved, and the Decision's description of the moderation helper's writes.
1. The moderation helper does not write once per branch. It builds the `(eventName, payload)` pair outside the
   best-effort guard
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`),
   then inside `BestEffort.ExecuteAsync` writes the moderation event unconditionally and the Pending-count
   follow-up only when a Pending question was approved or dismissed. The Decision now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so is every
behavior they describe (the scoring trigger and handler, the one-instance queue registration, both post-commit
enqueue shapes); what changed is one Decision premise.
1. The Decision no longer says that no Engagement command implements `ITransactional`. Three do,
   all ticket roster commands
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/DeleteRoster/DeleteTicketRosterCommand.cs`, `.../Tickets/UseCases/LinkExistingAccounts/LinkExistingAccountsCommand.cs`, `.../Tickets/UseCases/StartRosterImport/StartTicketRosterImportCommand.cs`). None of the four
   commands that enqueue live broadcasts implements it, so the conclusion (for these handlers
   `SaveChangesAsync` is the commit) holds with the premise narrowed to them.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision (bounded `DropOldest` channel, single-reader hosted drain,
bounded shutdown flush, post-commit enqueue in both shapes, must-run work on ADR-114) is unchanged; what
changed is the live queue, which now coalesces tallies and promises no delivery order.
1. Tallies are coalesced, latest wins. `LiveChannelPublishWorkItem` carries an optional
   `CoalesceKey` and `CoalesceOrder`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs`);
   a keyed item holds one channel slot per key, a newer tally replaces the pending one and is
   counted in `CoalescedCount`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs`), and the drain passes every item through `Resolve` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`).
   The vote and upvote handlers set the key and order
   (`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`, `.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`). The
   Decision gains a coalescing bullet, and `DropOldest` is now described as the last resort when the
   drain stalls or falls behind (`LiveChannelPublishQueue.cs`).
2. `Enqueue` is still `void`, so no caller learns of a discard, but it no longer ignores the write
   result in every case: a keyless write is unchecked (`LiveChannelPublishQueue.cs`), and a
   keyed write that fails after completion releases its claimed slot.
   `OnItemDropped` also frees a dropped slot's key.
3. The Rationale no longer says the single reader gives ordering for free, and the serialization
   trade-off no longer warns that a wider reader loses ordering: the queue and drain remarks state
   that no delivery order is promised and clients drop a stale tally by `TalliedAtTicks`
   (`LiveChannelPublishQueue.cs`, `LiveChannelPublishProcessor.cs`). A new trade-off
   records that coalescing is safe only for a fully superseding payload.
4. The code references in this ADR were re-checked against the source. `BestEffort` now lives in
   `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`.

## Revision (2026-12-18)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so is the
`ITransactional` premise (the same three ticket roster commands are the only Engagement commands that
implement it, and none of them enqueues a live broadcast).
1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision and rationale are unchanged, and so is the
`SubmitQuestionHandler` rule (the enqueue stays below the `CreateUnderClaimAsync` call); what changed is one
trade-off, one Related entry and a fact the 2026-10-01 revision records.
1. The remembered-ordering trade-off names the mistake that is reachable. Lifting the enqueue above the
   `CreateUnderClaimAsync` call in `HandleAsync` does not compile, because the question it enqueues comes out
   of that call's result. Enqueuing the new question inside `CreateUnderClaimAsync`, between
   `SessionQuestion.Create` and `SaveChangesAsync`, does compile
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`),
   and `SubmitQuestionHandlerTests` neither checks the save-then-enqueue order nor covers a failing save.
   The trade-off also no longer says the three `MutateEntityHandlerBase` handlers cannot express the wrong
   order: an enqueue in their `MutateAsync` override runs before the base saves
   (`MutateCoreAsync` in
   `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs`), and only
   `OpenLivePollHandlerTests` asserts the order.
2. Related no longer calls ADR-039 the one instance of this pattern. Two drains are registered,
   `LiveChannelPublishProcessor` and `BookmarkCacheEvictionProcessor`
   (`AddModuleEngagementInfrastructure` in
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs`), as the
   Decision already states.
3. The scoring handler no longer evicts a cache, before the claim or after the pass: its remarks say that the
   only response carrying scores is the permission-gated organizer dashboard, which is never output-cached
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`).
   The evict that the 2026-10-01 revision describes is gone.

## Related
[ADR-114](114-internal-commands-durable-job-queue.md) (the durable, leased, retrying queue that owns
expensive and must-run work),
[ADR-108](108-distributed-lock-primitive.md) (the cross-replica claim that replaced this record's
per-replica dedup),
ADR-039 (live channel push, one of the two instances of this pattern),
ADR-003 (the outbox, and the post-commit domain-event deferral the first enqueue shape relies on),
ADR-014 (the transactional decorator whose commit boundary post-commit work attaches to),
ADR-025 (startup warm-up, one of several framework hosted services alongside the outbox and
internal-command processors),
[ADR-052](052-background-job-execution.md) (superseded: the record that covered both halves).
