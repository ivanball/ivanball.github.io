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

## Context
ADR-052 ran two different kinds of work through one mechanism: ephemeral broadcasts that must not
put a gRPC round trip on the hot path of a vote, and an AI scoring pass that takes minutes and issues
one paid API call per session. A single in-process queue served both, and the channel's full mode
(`DropOldest` for the cheap case, `Wait` for the expensive one) plus an in-queue dedup claim carried
the difference between them.

The expensive half has moved out. Session scoring is scheduled as a durable internal command
([ADR-114](114-internal-commands-durable-job-queue.md)): the trigger endpoint writes a row through
`IInternalCommandScheduler.ScheduleAsync`
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:98-102`)
and answers `202 Accepted` once the row is written (`:110`), with a failed schedule surfaced through
`HandleFailure` (`:106`), an unknown event answered 404 by an existence check before anything is
scheduled (`:93-96`), and a `[FeatureGate(ConferenceFeatures.SessionScoring)]` gate (`:84`)
answering 404 while the flag is off, and the framework's leased, retrying,
dead-lettering processor runs the pass. Duplicate runs are held off across replicas by a per-event
`IDistributedLock` claim taken inside the handler
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Sessions/UseCases/DecisionSupport/ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs:84-86`,
`ClaimTimeToLive` of 15 minutes at `:66`, `ClaimWait` of `TimeSpan.Zero` at `:73`), and the loser of
that claim logs and returns `Result.Success()` (`:88-92`). The handler's remarks say where its
retries come from: the framework's processor completes a row only on a successful result, and
anything else consumes an attempt, backs off, and dead-letters at `InternalCommands:MaxAttempts`
(`:26-28`).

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
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:55-56`,
  with the "one concrete singleton, exposed to handlers via the interface" note at `:54`). Registering
  the two separately would give producers a queue nobody drains. Capacity is a per-job constant
  (`1024` at
  `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs:35`,
  applied by `Channel.CreateBounded` at `:57`).
- **Tallies are coalesced, latest wins.** A work item may carry an optional `CoalesceKey` and
  `CoalesceOrder`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs:19-24`);
  a tally that a newer tally fully supersedes sets the key (a poll's results via `PollTallyKey`, a
  question's upvote count via `QuestionUpvoteKey`, at `:29` and `:35`), and a structural broadcast
  leaves it null and is never coalesced. A keyed item takes ONE channel slot per key until the drain
  dequeues it: a newer tally for a key that already holds a slot replaces the pending one when its
  order is not lower, adds nothing to the channel and is counted in `CoalescedCount`
  (`LiveChannelPublishQueue.cs:96-109`, increment at `:104`, exposed at `:77`). The drain passes every item it reads
  through `Resolve` (`:126-135`), which returns a structural item as is and turns a slot into the
  newest tally its key holds, freeing the key under the lock (`:133-134`) before the publish runs
  (`LiveChannelPublishProcessor.cs:127-129`), so a tally arriving during that publish queues a new
  slot. A burst of votes on one poll therefore costs one publish per drain pass, and tallies take at
  most one slot per key (remarks at `:11-20`). That bound is per key, not in total: tallies across
  many distinct polls or questions still share the channel with the structural broadcasts.
- **The full mode is `DropOldest`, as a last resort, and the drop is invisible to the caller.** With
  tallies coalesced the channel holds the structural broadcasts plus one slot per active tally key,
  so it fills only when the drain stalls or falls behind that combined load; then the oldest items
  beyond `Capacity` are lost, structural or tally alike, and the request path still never blocks (`BoundedChannelFullMode.DropOldest` at
  `LiveChannelPublishQueue.cs:60`, remarks at `:18-20`). Until the queue is completed at host
  shutdown (`Complete()` at `:141`), `TryWrite` **always** returns true, because the mode evicts to
  make room; after completion a write is refused silently. `Enqueue` returns `void` (`:86`): it does
  not check a keyless write (`TryWrite` at `:92`), and for a keyed write it checks the result only to
  release the claimed slot when the queue is already completed (`:111-116`), so no caller can learn
  that anything was discarded. The channel's `itemDropped` callback (`:64`) is therefore the only
  real signal, and it is wired to both an `Interlocked` counter and a `Warning` log naming the
  channel, the event and the running total (`OnItemDropped` at `:143-155`, which first frees a
  dropped slot's key at `:147-151`, increment at `:153`, log call at `:154`, message at `:159`), with
  the total exposed as `DroppedCount` (`:74`).
  The full mode is a per-job choice, not a rule: a job whose requests coalesce may use a capacity-one
  channel with `DropWrite` instead, as ADC's bookmark cache-eviction signal does
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/Services/BookmarkCacheEvictionSignal.cs:27-30`),
  where any number of requests made while one is pending collapse into it and the drop is the intent.
- **A `BackgroundService` drain per queue**, `SingleReader` (`LiveChannelPublishQueue.cs:61`),
  consuming with a `WaitToReadAsync(stoppingToken)` loop. The live drain also tests the stopping
  token before each `TryRead`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:91-100`,
  test and `TryRead` at `:96`; the `BackgroundService` base at `:46`, registered by
  `AddHostedService<LiveChannelPublishProcessor>()` at
  `MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs:26`). The test and the read are two
  separate steps, so a stop that lands between them still dequeues one item onto a cancelled token.
  The bookmark eviction drain reads with no stop test, which is fine for a capacity-one signal
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Caching/BookmarkCacheEvictionProcessor.cs:56-60`).
  Because it is a hosted service the
  host owns the work. The drain is a singleton, so it resolves scoped services through
  `IServiceScopeFactory` per item (`CreateAsyncScope` at `LiveChannelPublishProcessor.cs:138`).
  Every item read, in the loop and in the shutdown drain alike, passes through the queue's `Resolve`
  first, and a slot that resolves to nothing is skipped (`PublishAsync` at `:127-130`).
- **Shutdown flushes rather than drops, inside one bounded budget.** The live drain overrides
  `StopAsync` (`LiveChannelPublishProcessor.cs:55-84`): it completes the queue first (`:59`), so the
  remaining items are a finite set, then gives the whole stop one `ShutdownDrainBudget` of 5 seconds
  (`:52`, applied at `:61`). Within that budget it cancels the stopping token and waits for
  `ExecuteAsync` to return (`base.StopAsync` at `:69`). That cancellation aborts the publish in
  progress rather than letting it finish: the drain publishes on the stopping token (`:98`),
  `BestEffort` passes it through and rethrows the cancellation
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:57-63`), and
  the gRPC adapter forwards it to the call and turns `Cancelled` into an `OperationCanceledException`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs:49-55`).
  That item was already dequeued, so it is lost. Then, only if
  the worker has let go of the single reader, publishes the remaining items in FIFO order on its own
  token (`DrainRemainingAsync` at `:76`, defined at `:111`), because the stopping token is already
  cancelled. Anything still queued when the budget runs out is counted and logged as a `Warning`
  (`:79-83`, message at `:150`) and abandoned. The flush is best effort: it narrows the loss at a
  deploy or scale-in, it does not make the queue durable.
- **One failure posture per drain, stated once.** Each item runs inside `BestEffort.ExecuteAsync`
  (`LiveChannelPublishProcessor.cs:133`) so one failed publish cannot kill the loop, and shutdown
  cancellation is handled on its own arm that returns quietly instead of recording an error
  (`:102-107`, with a second arm for an exhausted budget in `DrainRemainingAsync` at `:120-123`).
- **Post-commit work is enqueued after the write is durable, never beside it.** The failure this
  rules out is enqueuing while the write can still be undone, which leaves the queued work describing
  state that never persisted. Two shapes satisfy it and both are in use:
  - *From a domain event handler*, which gets post-commit delivery from the existing deferral
    (ADR-003) with no sequencing code in the command handler. `LivePollVoteChangedHandler` implements
    `IDomainEventHandler<LivePollVoteChanged>`
    (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:41`)
    and enqueues at `:81` with a coalesce key and order (`:85-86`);
    `SessionQuestionUpvoteChangedHandler` implements
    `IDomainEventHandler<SessionQuestionUpvoteChanged>`
    (`.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs:43`) and
    enqueues at `:88` with a coalesce key and order (`:92-93`, the order stamped at `:75`). Both are singletons that open their own scope (`:53`, `:55`) and wrap the work
    in `BestEffort.ExecuteAsync` (`:51`, `:53`).
  - *From the command handler side of a non-transactional command, once its save has returned.*
    `TransactionalCommandDecorator` wraps only commands implementing `ITransactional` and passes
    everything else straight through
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs:30-31`,
    marker at `.../UseCases/Markers/ITransactional.cs:6`); none of the four enqueuing commands
    implements it (the Engagement commands that do are the ticket roster ones, for example
    `.../Tickets/UseCases/DeleteRoster/DeleteTicketRosterCommand.cs:11`), so for these handlers
    `SaveChangesAsync` **is** the commit. Three of the four sites get the ordering
    structurally, because a `MutateEntityHandlerBase` subclass
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:347`,
    over the shared `MutateEntityHandlerCore` at `:52`) holds no save of its own: the base saves at
    `:330`, logs at `:332` and then awaits the `OnMutatedAsync` post-save hook at `:333`, and the
    enqueue is the body of that hook. `CloseLivePollHandler` declares the base at
    `.../LivePolls/UseCases/Close/CloseLivePollHandler.cs:24` and enqueues from the hook at `:71`
    (queue write at `:92-93`); `OpenLivePollHandler` at
    `.../LivePolls/UseCases/Open/OpenLivePollHandler.cs:27` and `:88` (write at `:109-110`);
    `ModerateQuestionHandler` at `.../SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:28`
    and `:97`, whose helper (`:114`) builds the event name and payload outside the guard (`:126-144`)
    and then wraps its work in `BestEffort.ExecuteAsync` (`:146`): the moderation event write is
    unconditional (`:148`), and the Pending-count write (`:158-159`) follows only when a Pending question
    was approved or dismissed (`:150`).
  - *One site keeps the ordering by hand, and the rule is stated in its own terms.*
    `SubmitQuestionHandler` implements `ICommandHandler<SubmitQuestionCommand, Result<SessionQuestionDTO>>`
    directly (`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:40`), so it owns its
    sequence. Its save is not inline: the count-decide-insert-save sequence runs inside
    `CreateUnderClaimAsync` (`:151`) under a per-`(session, user)` `IDistributedLock` claim (`:157`,
    `SaveChangesAsync` at `:193`), and `HandleAsync` calls that helper at `:102`, logs at `:106` and
    awaits `EnqueueSubmittedAsync(question)` at `:108`, whose `BestEffort.ExecuteAsync` body
    (`:215-216`) writes the queue at `:227` (approved) and `:238` (pending count). The rule a
    future edit has to keep is therefore **the enqueue stays below the `CreateUnderClaimAsync` call**,
    not below a save statement in the same method.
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
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs:27`).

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
  same reason (`LiveChannelPublishQueue.cs:23-28`, `LiveChannelPublishProcessor.cs:13-16`). The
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
  (`LiveChannelPublishProcessor.cs:69`, `:98`, `:102-107`). Accepted because
  every job left here is ephemeral by definition. Work that must survive a crash belongs in the
  outbox (ADR-003) or the internal-command queue (ADR-114), not here.
- **Drops are silent at the call site.** The producer has no way to know, and the counter
  (`LiveChannelPublishQueue.cs:74`) and the `Warning` line (`:159`) only help someone who goes
  looking at logs. A sustained backlog shows up as UI staleness before it shows up as an alert.
- **A drain is a serialization point.** One reader means a slow item delays the queue behind it. That
  is harmless for broadcasts at the observed conference-day load, and coalescing caps the tally share
  of the backlog at one slot per key; a job kind that needs parallelism needs its own queue rather
  than a wider reader, since the queue is built for one (`SingleReader` at
  `LiveChannelPublishQueue.cs:61`).
- **Coalescing is only safe for a fully superseding payload.** A keyed item is replaced, not
  queued, so a key must be set only on a tally a newer tally makes redundant; a structural
  broadcast given a key would be silently folded away. The queue cannot tell the two apart except
  by the key, which the producers take from the two key helpers
  (`ILiveChannelPublishQueue.cs:29`, `:35`).
- **One post-save ordering is remembered rather than enforced.** The three base-class handlers cannot
  express the wrong order, but `SubmitQuestionHandler` can: an edit that lifted its enqueue above the
  `CreateUnderClaimAsync` call (`SubmitQuestionHandler.cs:102`, `:108`) would broadcast a question that
  may never have persisted, and no test or analyzer catches that shape.
- **Choosing this over ADR-114 is a per-job judgement.** Putting must-run work on a `DropOldest`
  channel loses it silently, and putting a broadcast through a durable command pays a row, a poll
  interval and a lease for something worth less than the write.

## Revision (2026-10-01)
No decision or rationale changed. Two Context and Related statements are corrected: the scoring
trigger no longer answers `202 Accepted` unconditionally, because a
`[FeatureGate(ConferenceFeatures.SessionScoring)]` attribute
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:125`)
answers 404 with the flag off and a failed schedule returns `HandleFailure` (`:138-141`), leaving
`Accepted()` (`:144`) for the success path only; and ADR-025's warm-up is one of several framework
hosted services rather than the only other one (for example `OutboxProcessor` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:209`,
`InternalCommandProcessor` at `.../DependencyInjection.Jobs.cs:175`, `WarmupHostedService` at
`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:102`). Citations refreshed: the
`ScheduleAsync` call, the scoring handler's claim, TTL, wait and loser lines (the cache evict at
`ScoreEventSessionsInternalCommandHandler.cs:76` now precedes the claim), the Engagement queue
registrations, and the `TransactionalCommandDecorator` pass-through.

## Revision (2026-10-06)
No decision or rationale changed. Corrections this pass:
- The scoring trigger now checks that the event exists before scheduling and answers an unknown
  event with 404 through `HandleFailure`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs:143-146`);
  the Context paragraph records it.
- The scoring handler no longer carries the quoted "replaces the local three-attempt requeue" remark;
  Context now paraphrases its current retry remarks
  (`ScoreEventSessionsInternalCommandHandler.cs:23-27`) instead of quoting removed wording.
- The hosted services the 2026-10-01 revision cites now register at `OutboxProcessor`
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:219` and
  `InternalCommandProcessor` `.../DependencyInjection.Jobs.cs:176` (`WarmupHostedService` is
  unchanged at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:102`).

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
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:85-90`).
   The bookmark eviction drain has no such test
   (`.../Caching/BookmarkCacheEvictionProcessor.cs:56-60`).
2. Shutdown flushes rather than only cancelling: `StopAsync` (`LiveChannelPublishProcessor.cs:52-78`)
   completes the queue (`:56`, `LiveChannelPublishQueue.Complete()` at
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs:66`),
   shares one 5-second `ShutdownDrainBudget` (`:49`, `:58`) across `base.StopAsync` (`:63`) and
   `DrainRemainingAsync` (`:70`, defined at `:105`), and logs whatever it abandons (`:73-77`,
   message at `:136-139`). `base.StopAsync` cancels the publish in progress rather than letting it
   finish (`:92`; `BestEffort.cs:57-63`; `LiveChannelPublisherGrpcAdapter.cs:49-53`), so that item
   is lost. The Rationale and the "In-process only" trade-off state the flush and its limits.
3. `TryWrite` always succeeds only until the queue is completed; a write after completion is refused
   silently (remarks at `LiveChannelPublishQueue.cs:50-55`). `Enqueue` still does not check it.
4. Anchors re-verified against current source: `Enqueue` (`LiveChannelPublishQueue.cs:56`),
   `TryWrite` (`:59`), `OnItemDropped` (`:68-72`, increment `:70`, log call `:71`), the drop
   message (`:76`, also in Trade-offs); the `BackgroundService` base
   (`LiveChannelPublishProcessor.cs:43`), `CreateAsyncScope` (`:126`), `BestEffort.ExecuteAsync`
   (`:121`) and the cancellation arm (`:96-101`). Unchanged and confirmed: `Capacity` (`:18`),
   `CreateBounded` (`:33`), `DropOldest` (`:36`), `SingleReader` (`:37`), `itemDropped` (`:40`),
   `DroppedCount` (`:47`), both hosted-service registrations
   (`MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs:23-24`), the queue singletons
   (`MMCA.ADC.Engagement.Application/DependencyInjection.cs:53-54`), the bookmark signal's
   `DropWrite` channel (`BookmarkCacheEvictionSignal.cs:27-30`), the domain event handler and
   command handler enqueue lines, and the `MutateEntityHandlerBase` (`:339`, `:322`, `:325`) and
   `TransactionalCommandDecorator` (`:30`) lines.

## Revision (2026-10-21)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so
is every behavior they describe (the live drain's stop test, bounded shutdown flush and cancellation
arms, the post-commit enqueue in both shapes, and the `SubmitQuestionHandler` ordering rule); only
line numbers moved in the live drain, the upvote handler and `SubmitQuestionHandler`.
1. Anchors re-verified against current source: in
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`,
   the `BackgroundService` base (`:44`), `ShutdownDrainBudget` (`:50`), `StopAsync` (`:53-82`),
   `Complete()` (`:57`), the budget source (`:59`), `base.StopAsync` (`:67`), the
   `DrainRemainingAsync` call (`:74`, defined at `:109`), the abandon check (`:77-81`) and its
   message (`:140-143`), `ExecuteAsync` and its `WaitToReadAsync` loop (`:85-90`), the stop test
   and `TryRead` (`:94`), the publish on the stopping token (`:96`), the cancellation arm
   (`:100-105`), the `DrainRemainingAsync` arm (`:118-121`), `BestEffort.ExecuteAsync` (`:125`) and
   `CreateAsyncScope` (`:130`); in
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`,
   the `IDomainEventHandler` declaration (`:44`), `BestEffort.ExecuteAsync` (`:54`),
   `CreateAsyncScope` (`:56`) and `Enqueue` (`:87`); in
   `.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`, the `ICommandHandler`
   declaration (`:39`), `CreateUnderClaimAsync` (defined at `:148`, claim at `:154`),
   `SaveChangesAsync` (`:190`), the helper call (`:97`), the log (`:103`), the
   `EnqueueSubmittedAsync` call (`:105`, body at `:211-212`) and the queue writes (`:223`, `:238`).
   Unchanged and confirmed: `LivePollVoteChangedHandler.cs` (`:41`, `:51`, `:53`, `:79`) and the
   gRPC adapter's token forwarding and `Cancelled` mapping
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs:49-53`,
   forward at `:49`, catch at `:51`, rethrow at `:53`).

## Revision (2026-10-26)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so
is every behavior they describe (the post-commit enqueue in both shapes and the
`SubmitQuestionHandler` ordering rule, whose enqueue still follows the `CreateUnderClaimAsync`
call); only line numbers moved in `OpenLivePollHandler` and `SubmitQuestionHandler`.
1. Anchors re-verified against current source: in
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/Open/OpenLivePollHandler.cs`,
   the hook's enqueue call (`:87`, inside the `OnMutatedAsync` override at `:82`) and the queue
   write (`:108-109`); in `.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`,
   `CreateUnderClaimAsync` (defined at `:144`, claim at `:150`), `SaveChangesAsync` (`:186`), the
   helper call (`:95`), the log (`:99`), the `EnqueueSubmittedAsync` call (`:101`, body at
   `:207-208`) and the queue writes (`:219`, `:234`), also in Trade-offs. Unchanged and confirmed:
   `CloseLivePollHandler.cs` (`:24`, hook enqueue call `:73` inside the override at `:68`, write
   `:94-95`), `ModerateQuestionHandler.cs` (`:28`, `:89`, `:138`, `:140`, `:154`), and the
   `MutateEntityHandlerBase` lines (`:339`, `:52`, `:322`, `:325`).

## Revision (2026-10-28)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so
is the post-commit enqueue in both shapes; what moved is `CloseLivePollHandler` and
`ModerateQuestionHandler`, whose lines the 2026-10-26 revision listed as unchanged but which had
already moved, and the Decision's description of the moderation helper's writes.
1. The moderation helper does not write once per branch. It builds the `(eventName, payload)` pair
   outside the best-effort guard
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:126-144`),
   then inside `BestEffort.ExecuteAsync` (`:146`) writes the moderation event unconditionally
   (`:148`) and the Pending-count follow-up only when a Pending question was approved or dismissed
   (`:150`, write at `:162`). The Decision now says so.
2. Anchors re-verified against current source: in
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/Close/CloseLivePollHandler.cs`,
   the hook's enqueue call (`:71`, inside the `OnMutatedAsync` override at `:66`, helper defined at
   `:82`) and the queue write (`:92-93`); in `.../SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`,
   the hook's enqueue call (`:97`, inside the override at `:93`), the helper (`:114`) and the lines
   in item 1. Unchanged and confirmed: both base declarations (`CloseLivePollHandler.cs:24`,
   `ModerateQuestionHandler.cs:28`) and the `MutateEntityHandlerBase` lines
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:339`,
   `:52`, `:322`, `:324`, `:325`).

## Revision (2026-11-23)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so
is every behavior they describe (the scoring trigger and handler, the one-instance queue
registration, both post-commit enqueue shapes); what moved is one Decision premise and the line
numbers in the scoring trigger, the scoring handler, both Engagement registrations, the upvote
handler and `OpenLivePollHandler`.
1. The Decision no longer says that no Engagement command implements `ITransactional`. Three do,
   all ticket roster commands
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/DeleteRoster/DeleteTicketRosterCommand.cs:10`,
   `.../Tickets/UseCases/LinkExistingAccounts/LinkExistingAccountsCommand.cs:11`,
   `.../Tickets/UseCases/StartRosterImport/StartTicketRosterImportCommand.cs:18`). None of the four
   commands that enqueue live broadcasts implements it, so the conclusion (for these handlers
   `SaveChangesAsync` is the commit) holds with the premise narrowed to them.
2. Anchors re-verified against current source: in
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`,
   the `[FeatureGate]` attribute (`:135`), the `ScheduleAsync` statement (`:149-153`),
   `HandleFailure` on a failed schedule (`:157`) and `Accepted()` (`:161`); in
   `.../ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`, the claim (`:85-87`),
   `ClaimTimeToLive` (`:63`), `ClaimWait` (`:70`), the loser's `Result.Success()` block (`:89-93`)
   and the retry remarks (`:26-28`); the queue singletons
   (`MMCA.ADC.Engagement.Application/DependencyInjection.cs:59-60`, note at `:58`); both
   hosted-service registrations (`MMCA.ADC.Engagement.Infrastructure/DependencyInjection.cs:26`,
   `:27`); in `.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`,
   the `IDomainEventHandler` declaration (`:43`), `BestEffort.ExecuteAsync` (`:53`),
   `CreateAsyncScope` (`:55`) and `Enqueue` (`:86`); in
   `.../LivePolls/UseCases/Open/OpenLivePollHandler.cs`, the base declaration (`:27`), the hook's
   enqueue call (`:88`, inside the `OnMutatedAsync` override at `:83`) and the queue write
   (`:109-110`). Unchanged and confirmed: the trigger's existence check (`:143-146`) and
   `LivePollVoteChangedHandler.cs` (`:41`, `:51`, `:53`, `:79`).

## Revision (2026-12-06)
Re-verified against current source. The decision (bounded `DropOldest` channel, single-reader
hosted drain, bounded shutdown flush, post-commit enqueue in both shapes, must-run work on ADR-114)
is unchanged; what moved is the live queue, which now coalesces tallies and promises no delivery
order, plus line numbers across the queue, the drain, the scoring trigger and handler and the
enqueuing handlers.
1. Tallies are coalesced, latest wins. `LiveChannelPublishWorkItem` carries an optional
   `CoalesceKey` and `CoalesceOrder`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs:19-24`);
   a keyed item holds one channel slot per key, a newer tally replaces the pending one and is
   counted in `CoalescedCount`
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs:96-109`,
   `:77`), and the drain passes every item through `Resolve` (`:126-135`;
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs:127-130`).
   The vote and upvote handlers set the key and order
   (`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:85-86`,
   `.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs:92-93`). The
   Decision gains a coalescing bullet, and `DropOldest` is now described as the last resort when the
   drain stalls or falls behind (`LiveChannelPublishQueue.cs:18-20`).
2. `Enqueue` is still `void`, so no caller learns of a discard, but it no longer ignores the write
   result in every case: a keyless write is unchecked (`LiveChannelPublishQueue.cs:92`), and a
   keyed write that fails after completion releases its claimed slot (`:111-116`).
   `OnItemDropped` also frees a dropped slot's key (`:147-151`).
3. The Rationale no longer says the single reader gives ordering for free, and the serialization
   trade-off no longer warns that a wider reader loses ordering: the queue and drain remarks state
   that no delivery order is promised and clients drop a stale tally by `TalliedAtTicks`
   (`LiveChannelPublishQueue.cs:23-28`, `LiveChannelPublishProcessor.cs:13-16`). A new trade-off
   records that coalescing is safe only for a fully superseding payload.
4. Anchors re-verified against current source: in `LiveChannelPublishQueue.cs`, `Capacity`
   (`:35`), `CreateBounded` (`:57`), `DropOldest` (`:60`), `SingleReader` (`:61`), `itemDropped`
   (`:64`), `DroppedCount` (`:74`), `Enqueue` (`:86`), `Complete()` (`:141`), `OnItemDropped`
   (`:143-155`, increment `:153`, log call `:154`) and the drop message (`:159`, also in
   Trade-offs); the queue singletons
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/DependencyInjection.cs:55-56`,
   note at `:54`); in `LiveChannelPublishProcessor.cs`, the `BackgroundService` base (`:46`),
   `ShutdownDrainBudget` (`:52`, applied at `:61`), `StopAsync` (`:55-84`), `Complete()` (`:59`),
   `base.StopAsync` (`:69`), the `DrainRemainingAsync` call (`:76`, defined at `:111`), the
   abandon check (`:79-83`) and its message (`:150`), the `WaitToReadAsync` loop (`:91-100`), the
   stop test and `TryRead` (`:96`), the publish on the stopping token (`:98`), the cancellation arm
   (`:102-107`), the `DrainRemainingAsync` arm (`:120-123`), `BestEffort.ExecuteAsync` (`:133`)
   and `CreateAsyncScope` (`:138`); `BestEffort` now lives at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs:57-63`; the
   gRPC adapter range
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs:49-55`);
   in
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/Sessions/SessionSelectionController.cs`,
   the `[FeatureGate]` attribute (`:84`), the existence check (`:93-96`), the `ScheduleAsync`
   statement (`:98-102`), `HandleFailure` (`:106`) and `Accepted()` (`:110`); in
   `.../ScoreEventSessions/ScoreEventSessionsInternalCommandHandler.cs`, the claim (`:84-86`),
   `ClaimTimeToLive` (`:66`), `ClaimWait` (`:73`) and the loser's block (`:88-92`); the enqueue
   calls in `LivePollVoteChangedHandler.cs` (`:81`) and `SessionQuestionUpvoteChangedHandler.cs`
   (`:88`); the moderation Pending-count write
   (`.../SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:158-159`); in
   `.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`, the `ICommandHandler`
   declaration (`:40`), `CreateUnderClaimAsync` (defined at `:151`, claim at `:157`),
   `SaveChangesAsync` (`:193`), the helper call (`:102`), the log (`:106`), the
   `EnqueueSubmittedAsync` call (`:108`, body at `:215-216`) and the queue writes (`:227`, `:238`),
   also in Trade-offs; and the `MutateEntityHandlerBase` lines
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/MutateEntityHandlerBase.cs:347`,
   save `:330`, log `:332`, hook `:333`). Unchanged and confirmed: the scoring handler's retry
   remarks (`:26-28`), `MutateEntityHandlerCore` (`:52`), both domain event handler declarations,
   scopes and `BestEffort` lines, and the live poll and moderation base declarations and queue
   writes (`CloseLivePollHandler.cs:24`, `:92-93`; `OpenLivePollHandler.cs:27`, `:109-110`).

## Revision (2026-12-18)
Re-verified against current source. The decision, rationale and trade-offs are unchanged, and so is
the `ITransactional` premise (the same three ticket roster commands are the only Engagement commands
that implement it, and none of them enqueues a live broadcast); only line numbers moved.
1. Anchors re-verified against current source: the `ITransactional` declarations at
   `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Tickets/UseCases/DeleteRoster/DeleteTicketRosterCommand.cs:11`
   (also in the Decision), `.../Tickets/UseCases/LinkExistingAccounts/LinkExistingAccountsCommand.cs:12`
   and `.../Tickets/UseCases/StartRosterImport/StartTicketRosterImportCommand.cs:19`; and the
   framework hosted services the 2026-10-01 and 2026-10-06 revisions cite, now registered at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:307`
   (`OutboxProcessor`), `.../DependencyInjection.Jobs.cs:186` (`InternalCommandProcessor`) and
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:156` (`WarmupHostedService`).

## Related
[ADR-114](114-internal-commands-durable-job-queue.md) (the durable, leased, retrying queue that owns
expensive and must-run work),
[ADR-108](108-distributed-lock-primitive.md) (the cross-replica claim that replaced this record's
per-replica dedup),
ADR-039 (live channel push, the one instance of this pattern),
ADR-003 (the outbox, and the post-commit domain-event deferral the first enqueue shape relies on),
ADR-014 (the transactional decorator whose commit boundary post-commit work attaches to),
ADR-025 (startup warm-up, one of several framework hosted services alongside the outbox and
internal-command processors),
[ADR-052](052-background-job-execution.md) (superseded: the record that covered both halves).
