# ADR-003: Outbox Pattern with Dual Dispatch

## Status
Accepted. Revised 2026-07-19 (integration-event routing via `IMessageBus`, lease-based claims for safe
scale-out, dead-letter visibility, post-commit dispatch; see Revision below). Revised 2026-08-01 (explicit
exponential retry backoff supersedes polling-interval pacing; see Revision below). Revised 2026-08-07 (random
jitter on the retry backoff; see Revision below). Revised 2026-08-26 (opt-in per-key ordered dispatch, dead
letters on their own retention window and replayable, a backlog-age gauge, one transient retry before an
unresolvable type is dead-lettered, and the consumer-side inbox on by default for broker transports; see
Revision below). **Amended by [ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md)** (2026-08-29,
v1.170.0): the outbox is no longer unconditional. `MessageBus:EnableOutbox` is `bool?` and resolves from the
transport exactly as the inbox does, ON for a broker and OFF for `InProcess`, so a single-process host
dispatches events directly and runs neither background service; a broker with the outbox explicitly disabled
is refused at startup; and the `OutboxMessages` table stays mapped either way, so the flag is never a
migration. Everything below describes the outbox a host that runs it gets, unchanged. Revised 2026-09-07
(shared broker and cache resources are namespaced per application by default, so an unset
`MessageBus:EndpointPrefix` now yields prefixed queue names unless `MessageBus:PreserveDefaultEndpointNames`
is `true`: `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`). **Extended
by [ADR-114](114-internal-commands-durable-job-queue.md)** (2026-09-09): a second per-source table,
`InternalCommands`, borrows this record's claim-lease, jittered-backoff and dead-letter idiom to carry
instructions rather than events. The outbox itself is unchanged, and the two processors share one polling
core: both delegate the main loop with its smart wait, the per-source drain and the jittered retry backoff to
the internal static `PollingLoop`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`), while each keeps
its own queries, logging, metrics and activities. Revised 2026-09-11 (an outbox row now captures the ambient
request context when it is written, `TenantId`, `UserId`, `UserRoles` and `CorrelationId`, and the processor
restores that context onto a fresh per-row scope before each row is dispatched; a consumer with a relational
outbox source adds one expand-only migration; see the Revision (2026-09-11) at the end). Revised 2026-10-01
(domain event handlers do not flush a unit of work themselves, enforced by a transitive fitness rule; see
Revision below). Revised 2026-10-07: each row's lease is renewed before dispatch and its outcome written as
soon as it finishes by a lock-token-guarded update (no batch save), and async-path local domain-event rows are
inserted already leased, so the lease, not the processing delay, bounds duplicate dispatch. Revised
2026-10-21: delivered rows are buffered and stamped processed together by one lock-token-guarded update per
chunk while a failed row's retry state is still written per row, the lease is renewed for every
not-yet-dispatched row only once less than half of it remains, a crash redelivers the rows delivered since the
last flush, and a row carries a fifth ambient-context column, `UserPermissions` (see the Revision (2026-10-21)
at the end). Revised 2026-10-26: the dead-letter retention window runs from the last failed attempt
(`LockedUntil`, falling back to `OccurredOn`), the terminal unresolvable-type path stamps `LockedUntil`
instead of clearing it, and with no outbox row behind them local events are dispatched one at a time with each
failure logged at Error (see the Revision (2026-10-26) at the end). Revised 2026-10-28: code references
re-checked after later MMCA.Common releases (see the Revision (2026-10-28) at the end). Revised 2026-11-12:
draining after a dependency outage is asserted end to end by the AppHost outage tier
([ADR-117](117-apphost-integration-test-base.md)). In a broker-outage scenario the test's own during-outage
callback writes an integration event while the broker is down
(`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests/SampleOutageTests.cs`); the base then
asserts that the pending outbox count is above zero and, once the broker is back, polls
`AssertOutboxDrainedAsync`, which the base carries, until no outbox row has a null `ProcessedOn`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Aspire/Outages/DependencyOutageTestBase.cs`; the SQL Server
count, overridable per engine). Amended (2026-11-23): a row now also stores the request's W3C trace flags, so
the processor's span keeps the request's sampling decision instead of always marking its rebuilt parent
recorded, and the administration API gains a republish window for processed rows. See **Amendment
(2026-11-23)** at the end. Revised 2026-11-23: a publish the open broker circuit rejects no longer spends a
retry; the row is re-leased for the break plus jitter and counted on its own metric, so a long outage
dead-letters only rows whose real publishes or half-open probes fail (MMCA.Common v1.282.0) (see the Revision
(2026-11-23) at the end). Revised 2026-11-30 (v1.324.0): dead letters are an explicit state (`DeadLetteredOn`
and `DeadLetterReason`), so changing `Outbox:MaxRetries` no longer revives or abandons existing rows; the
in-process path finalizes each outbox-backed event on its own instead of the whole save as one unit; and the
outbox and broker serializers drop `ReferenceHandler.IgnoreCycles`, so a payload cycle throws at save (see the
Revision (2026-11-30) at the end). Revised 2026-12-05 (MMCA.Common v1.335.0): the handler-save rule walks into
framework helpers, with the framework's own by-design writers as a fixed exclusion list, so a handler that
saves through the internal-command scheduler, the audit-trail writer or the inbox store is reported (see the
Revision (2026-12-05) at the end). Revised 2026-12-06: the in-process dispatch loop and the lease release are
attributed to the shared `InProcessDispatch` helper, `InProcessEventBus` is recorded as using the same leased,
per-event path, two stale statements of the Revision (2026-10-01) are corrected (see the Revision (2026-12-06)
at the end). Revised 2026-12-08: `MessageBus:EndpointPrefix` and `MessageBus:PreserveDefaultEndpointNames` no
longer exist (only broker topics carry the application namespace, queues are named from `MessageBus:QueueName`
or the host name, and a broker host must set `Application:Namespace`), three processors share the polling
core, a dead letter's lease is cleared rather than stamped, and `OutboxProcessor` was split into partial files
(see the Revision (2026-12-08) at the end). Revised 2026-12-18: a bursty or blocked ordering key no longer
fills the poll's fetch window, `InProcessEventBus` defers its in-process dispatch to the commit of an open
transaction, `RepublishProcessedAsync` records its refusal conditions, and a row's captured identity can be
signed and verified before it is restored, which is off until a host configures a signing key
([ADR-150](150-authenticated-origin-on-background-hops.md)). Revised 2026-12-21 (v1.349.0): application code
in a host with a database per module publishes through `IEventBus.PublishForAsync<TOwner>`, so the outbox row
lands in the owner's database inside the caller's transaction; see the Revision (2026-12-21) at the end and
[ADR-006](006-database-per-service.md). Revised 2026-12-24 (MMCA.Common v1.353.0): `AddDomainEvent` is
protected and is no longer on `IAggregateRoot`, so only the aggregate raises its events; see Revision
(2026-12-24). Revised 2026-12-24 (MMCA.Common v1.354.0): while an in-process dispatch runs, a scope that a
handler opens has the tenant and the correlation id of the scope that saved, as in an outbox delivery; see
Revision (2026-12-24): the saver's tenant in a handler's scope. Revised 2027-01-01: the live sections now
say which events get an outbox row and which are dispatched in-process, that `Outbox:MaxRetries` counts
the processor's failed attempts and not a failed in-process dispatch before them, and that a hold on
background work ([ADR-151](151-holding-background-work-back-after-a-restore.md)) stops the processor; two inbox statements of
the Revision (2026-08-26) are marked superseded.

## Context
Domain events must be reliably published after aggregate changes are persisted. Two failure modes exist:
1. In-process dispatch fails (e.g., handler throws): the event is lost if not persisted.
2. Process crashes between persistence and dispatch: the event is lost if only dispatched in-memory.

## Decision
Use a dual-dispatch strategy:
1. **Outbox persistence**: Domain events, raised only by the aggregate itself (see the Revision (2026-12-24)), are serialized into `OutboxMessage` rows within the same database transaction as the aggregate changes. This guarantees at-least-once persistence. Rows are written only when the host runs the outbox and the context's engine is relational. An integration event then always gets a row. A local event gets one only when this host registers a handler for its exact type, and without one it is not dispatched either; a host that replaces `DomainEventDispatcher` keeps a row for every local event (`NeedsOutboxRow` in `MMCA.Common/.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`; see the Revision (2026-12-01)).
2. **In-process dispatch**: After `SaveChangesAsync`, local events are dispatched immediately in-process via `DomainEventDispatcher` for low-latency handling, or after the commit when the save runs inside a transaction. An integration event captured from an aggregate, with an outbox row, is not dispatched here: the background processor publishes it through `IMessageBus`. An integration event published through `IEventBus` on the in-process transport is different: `InProcessEventBus` dispatches it in-process even when it has a row, and the processor is only its retry (see Rationale, Processing delay). When no rows are written (the outbox is off, or the engine is not relational), every captured event, integration events included, is dispatched in-process. The synchronous `SaveChanges` never dispatches; with the outbox on, its rows go to the background processor (`DomainEventSaveChangesInterceptor.cs`). A scope that a handler opens meanwhile has the tenant and correlation id of the scope that saved (see the Revision (2026-12-24) on v1.354.0).
3. **Background processor**: `OutboxProcessor` (a `BackgroundService`) wakes on an in-memory signal when new entries are written, or after a fallback polling interval (`Outbox:PollingIntervalSeconds`, default 2s; ADC prod sets 300s). Entries become eligible `Outbox:ProcessingDelaySeconds` after creation (default 0, so a signalled entry goes out on the next cycle; it was 5s before MMCA.Common v1.306.0, see the Revision (2026-11-18)); when a cycle sees pending-but-not-yet-eligible entries it **smart-waits** only until just after the earliest becomes eligible instead of sleeping the full interval. Before every cycle the processor passes `BackgroundWorkGate`: while background work of the kind `Outbox` is held it claims nothing and asks again every five seconds ([ADR-151](151-holding-background-work-back-after-a-restore.md)). Eligible entries that throw during dispatch are retried until `Outbox:MaxRetries` of the processor's own attempts (default 5) have failed, then dead-lettered; a failed in-process dispatch before them is not counted (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.Retry.cs`; a message whose event type cannot be resolved is retried once before being dead-lettered; see the Revision (2026-08-26)), except that a publish the open broker circuit rejects consumes no retry and is re-leased for the break instead (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.Retry.cs`; see the Revision (2026-11-23)). A cycle claims its eligible rows under one lock token and every later write it makes is guarded on that token; there is no batch save (`OutboxProcessor.cs`). A failed row's retry or dead-letter state is written as soon as that row finishes (`RecordFailureOutcomeAsync` at `OutboxProcessor.Outcomes.cs`, ending in `StampAsync`, guard). A delivered row only joins a buffer, and the buffer is stamped processed by one set-based update per chunk of at most 500 ids (`FlushDeliveredAsync`, the update, `MaxIdsPerStatement` at `OutboxProcessor.cs`) at the end of the batch (`OutboxProcessor.Dispatch.cs`), before a lease renewal (`OutboxProcessor.Claim.cs`) and on any early exit (`OutboxProcessor.Dispatch.cs`). The lease is renewed only once less than half of `Outbox:LeaseSeconds` remains, and then for every row not yet dispatched (`RenewLeaseIfDueAsync` at `OutboxProcessor.Claim.cs`, threshold; `RenewRemainingLeasesAsync`); a row the renewal finds under another token is skipped, not dispatched (`OutboxProcessor.Dispatch.cs`).
4. **Handlers do not save**: by default a domain event handler does not flush a unit of work itself. It mutates state and the owning save persists it; a write that must happen independently goes on the outbox. The transitive IL call-graph fitness rule `DomainEventHandlersDoNotSave` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.DomainEventHandlerSaves.cs`; it reads IL through `System.Reflection.Metadata`) enforces it, run through `DomainEventHandlerSaveTestsBase` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/DomainEventHandlerSaveTestsBase.cs`). The walk enters framework helpers too: only the framework's by-design writers, a fixed `FrameworkWalkExclusions` list (the two `IEventBus` implementations and `ProcessDomainEventHandlerBase`), are never descended into, and a consumer names each accepted exception of its own in `AllowedSavingTypes`, empty by default (see the Revision (2026-12-05)).

## Rationale
- **Guaranteed delivery**: The outbox table is written atomically with the aggregate changes. Even if the process crashes after persistence, the background processor catches up.
- **Low latency**: In-process dispatch handles the happy path without polling delay. In broker mode (`BrokerEventBus` persists the event to the outbox + signals; `OutboxProcessor` then publishes it to the broker via `IMessageBus`/`BrokerMessageBus`), the signal wakes the processor as soon as the save commits, so with the default `ProcessingDelaySeconds` of 0 an integration event reaches the broker within tens of milliseconds of publish even when the fallback interval is minutes long (a configured delay adds exactly that delay).
- **Idempotent handlers**: Domain event handlers must be idempotent since the same event may be dispatched both in-process and by the background processor if the in-process mark-as-processed fails.
- **Processing delay**: The eligibility delay holds a fresh row back from the background processor for
  `Outbox:ProcessingDelaySeconds`. On the async save path it is not what bounds the duplicate-dispatch window:
  local domain-event rows are inserted already leased for `Outbox:LeaseSeconds`
  (`MMCA.Common/.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`, `ApplyLocalLease` and
  `NewLocalLease`), so no poller claims them while the in-process pipeline (save -> dispatch -> mark
  processed) runs. A failed dispatch releases that lease under its token through the shared in-process
  dispatch helper (`InProcessDispatch.ReleaseLeaseAsync` in
  `MMCA.Common/.../Outbox/Processing/InProcessDispatch.cs`, delegating to `OutboxFinalizer.cs`; called from
  the interceptor in `DomainEventSaveChangesInterceptor.cs`) and signals the processor, so the processor
  retries once the processing delay has elapsed (at once with the default of 0) rather than after the full
  lease. The release is best effort: if it throws, the failure is logged and the rows wait out the full
  `Outbox:LeaseSeconds` (`InProcessDispatch.cs`). The sync path writes no lease and never dispatches
  in-process, so its rows belong to the processor from the start (`DomainEventSaveChangesInterceptor.cs`). A
  dispatch that outlives the lease can still be re-dispatched (idempotency absorbs this). `InProcessEventBus`
  takes the leased path when `MessageBus:EnableOutbox` is true and the outbox target is a relational engine
  (`MMCA.Common/.../Messaging/InProcessEventBus.cs`): its rows are stamped with the lease and its token and
  saved, dispatched one event at a time through the same `InProcessDispatch` loop (`InProcessDispatch.cs`),
  and released on failure (`InProcessEventBus.cs`), and a handler failure does not surface to its caller.
  Unlike the interceptor it does not signal the processor after the release, so a failed row waits for the
  next fallback poll (`Outbox:PollingIntervalSeconds`), not just the processing delay. When the outbox
  target's context has an open transaction (`InProcessEventBus.cs`), the dispatch is queued until the commit
  and a rollback drops it, whether or not the outbox is on, so handlers only ever see committed state.
- **Cheap idle polling**: A long fallback interval in deployed environments cuts idle DB chatter and its telemetry; additionally, the poll query runs inside an `OutboxPoll` activity that `OutboxPollFilterProcessor` (MMCA.Common.Aspire) suppresses from telemetry export, so idle polls do not flood Application Insights ingestion.

## Trade-offs
- Domain event handlers must be idempotent (this is a good practice regardless).
- The outbox table grows until processed entries are cleaned up: `OutboxCleanupService` purges rows whose `ProcessedOn` is older than `Outbox:RetentionDays` (default 7; set `0` to disable). See ADR-005. The cleanup waits on a hold of the kind `Sweeps`, not `Outbox`, so holding only the outbox does not stop it ([ADR-151](151-holding-background-work-back-after-a-restore.md)). Dead letters never get a `ProcessedOn` and are swept on their own window, `Outbox:DeadLetterRetentionDays` (falling back to `RetentionDays` when it is `0`), measured from the moment the row was dead-lettered: the sweep keys on `DeadLetteredOn` (`MMCA.Common/.../Outbox/Administration/OutboxCleanupService.cs` for the fallback, `SweepDeadLettersAsync`, predicate, key, rationale; see the Revision (2026-11-30)).
- Two distinct failure mechanisms exist. A message whose event **type cannot be resolved** is
  retried once (the first unresolvable attempt is treated as transient; see the Revision
  (2026-08-26)) and then dead-lettered, which requires manual investigation.
  A message that **throws during dispatch** is retried until `Outbox:MaxRetries` of the processor's
  attempts (default 5) have failed, then dead-lettered. A row whose in-process dispatch failed first has
  therefore had six deliveries by then, because that failure leaves `RetryCount` at 0. Exhaustion stamps `DeadLetteredOn` (the exhaustion check at
  `MMCA.Common/.../Outbox/Processing/OutboxProcessor.Retry.cs`, `DeadLetter`), and
  the poll filters on that stamp rather than comparing `RetryCount` with the current `MaxRetries`
  (`PendingCandidates`, `OutboxProcessor.Fetch.cs`; see the Revision (2026-11-30)).
  A publish the open broker circuit rejects is the exception: it never reached the broker, so it
  consumes no retry and cannot dead-letter the row (`OutboxProcessor.Retry.cs`); see the
  Revision (2026-11-23).
- Failed-message retries are paced by an explicit exponential backoff, not by the polling interval, and the backoff is randomized. A failure re-leases its own row for `Outbox:RetryBackoffBaseSeconds * 2^(n-1)` seconds multiplied by a random jitter factor in `[0.8, 1.2]`, capped at `Outbox:LeaseSeconds` (the re-lease at `MMCA.Common/.../Outbox/Processing/OutboxProcessor.Retry.cs`; `ComputeRetryBackoffSeconds` there delegates to the jitter-then-cap formula in `PollingLoop.ComputeRetryBackoffSeconds` at `MMCA.Common/.../Persistence/Polling/PollingLoop.cs`). At the shipped defaults (base 10s, `MaxRetries` 5, lease 300s, batch 50: `MMCA.Common/.../Outbox/Administration/OutboxSettings.cs`) the four waits between the processor's five attempts are ranges rather than fixed values: about 8-12s, 16-24s, 32-48s and 64-96s. A persistently failing message therefore spends **about 150 seconds of backoff (2.5 minutes), 120s to 180s across the jitter range**, before the fifth failure dead-letters it, and the 300s cap never binds at those defaults (the longest jittered wait tops out near 96s; only a sixth attempt, nominally 320s, could reach the cap). That curve counts real failures only: a row the open broker circuit rejects is re-leased for the 15s break plus up to a quarter of it (15s to 18.75s) at no cost to its budget (`OutboxProcessor.Retry.cs`; `PollingLoop.cs`), so in a long outage the rows that dead-letter are the ones whose publishes keep failing for real (each failed half-open probe still spends a retry), not every pending row.
- That backoff total is a floor, not a schedule. A backoff that expires between cycles is only noticed when the processor next wakes, and a failed-but-eligible row never shortens the wait (the next-cycle wait is computed only from the not-yet-eligible remainder: `OutboxProcessor.cs`), so the wall-clock horizon is the floor plus poll granularity at the 2s default interval, and up to one fallback interval per retry (about 20 minutes at the 300s prod interval) when no new write signals the loop sooner. A batch that dispatched nothing also does not re-poll immediately (`HasMoreEligibleWork` requires progress: `OutboxProcessor.cs`, reasoning), so a batch of 50 that fails in full cannot hot-spin the processor. With progress, the loop re-polls at once both for a full eligible batch and for key-mates the cycle deferred behind their key's head row, so an ordering key is not serialized at one row per poll. A key cannot crowd out the rest of the outbox either: when the plain fetch returns a keyed row, the window is fetched again with blocked rows excluded, so each key takes at most one slot, its head row (`OutboxProcessor.Fetch.cs`).
- Rows orphaned by a process crash (no signal exists) wait up to the polling interval before the safety-net pickup. A local domain-event row written on the async path first waits out the lease it was inserted under (`Outbox:LeaseSeconds`, default 300s: `OutboxSettings.cs`), because nothing released it (`DomainEventSaveChangesInterceptor.cs`).
- Delivered stamps are batched, so a crash costs redelivery. The rows delivered since the last flush carry no `ProcessedOn` when the process dies (or when the exit flush itself fails), so they are redelivered once their lease expires after `Outbox:LeaseSeconds` (`OutboxProcessor.cs`): up to one batch of already-delivered rows. The consumer-side inbox absorbs that on a broker transport ([ADR-021](021-consumer-inbox-idempotency.md)); handlers stay idempotent regardless. `ProcessedOn`, and with it the `outbox.dispatch.lag` measurement, is the time of the flush rather than of each delivery (`OutboxProcessor.Outcomes.cs`, lag). A graceful shutdown narrows the window: the buffered deliveries are flushed under the 5-second `ShutdownStampTimeout` (`FlushDeliveredOnExitAsync`, budget at `OutboxProcessor.cs`, `OutboxProcessor.Outcomes.cs`), and a row that fails while shutdown is signalled has its retry state written under the same budget before the cancellation is rethrown (`RecordFailureOnShutdownAsync`, budget, rethrow). A row whose delivery itself throws `OperationCanceledException` under shutdown is rethrown before any outcome is recorded (`OutboxProcessor.Dispatch.cs`), so it is not stamped and is redelivered once its lease expires.
- A row's captured user, roles, permissions and tenant are restored for delivery as written unless the host configures a signing key under `MessageBus:OriginSigning`. The default (`Permissive`, no key) checks nothing (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`; `OriginSigner.cs`). With a key the origin is verified, and one that fails is refused only under `Enforce` once any `EnforceAfterUtc` has passed; otherwise it is logged and restored anyway (`OriginSigner.cs`). A row whose origin is refused is still dispatched, but without its captured user and tenant (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`): a row from the shared database runs with no tenant, while a row from a tenant's own database still runs under that database's tenant, which the row scope is created with (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/TenantDataSourceTargets.cs`) and a null captured tenant does not clear (`AmbientOrigin.cs`). The design is owned by [ADR-150](150-authenticated-origin-on-background-hops.md).

## Revision (2026-07-19)
Four changes from the 2026-07-19 full review:

1. **Integration events route through the outbox to `IMessageBus`, never local dispatch.** An
   `IIntegrationEvent` raised via `AddDomainEvent` used to be dispatched in-process and marked
   processed, silently never reaching the wire in broker mode. Now
   `DomainEventSaveChangesInterceptor` writes its outbox row but does NOT dispatch it in-process;
   the row stays unprocessed and `OutboxProcessor` publishes it via `IMessageBus`, so the
   registered transport (in-process for the monolith, MassTransit broker for extracted services)
   determines delivery. `AddDomainEvent(integrationEvent)` is therefore broker-correct. Pure
   domain events keep the dual-dispatch fast path described above.
2. **Lease-based claims make scale-out safe by construction.** `OutboxMessage` gains `LockedUntil`
   and `LockToken`: before dispatching, a processor replica claims the eligible batch with an
   atomic `ExecuteUpdateAsync` lease (`Outbox:LeaseSeconds`, default 300); other replicas skip
   rows under an unexpired lease and a race between two claim updates resolves per row (each
   replica processes only rows carrying its own token). A replica that dies mid-batch releases its
   rows implicitly when the lease expires. Running `minReplicas: 1` is therefore **no longer a
   correctness requirement for the outbox** (previously two replicas could drain the same rows and
   double-dispatch every event); it remains a cost choice, and ADR-030's sole-migrator rationale
   for the setting stands on its own.
3. **Dead-letter visibility.** Retry exhaustion is now loud: the `outbox.dead_letter.count` metric
   gets a `reason=retries_exhausted` tag (beside the existing `type_unresolvable`), an Error-level
   log fires at the moment of exhaustion (the operator's last signal before the row leaves the
   poll), and `Outbox:DeadLetterRetentionDays` retains dead-lettered payloads longer than
   `Outbox:RetentionDays` (0 = same retention) for diagnosis and manual replay before
   `OutboxCleanupService` purges them.
4. **In-process dispatch defers until after commit.** When the save runs inside a transaction (the
   ADR-014 Transactional path), the post-save dispatch/mark-processed work is deferred and flushed
   only after a successful commit; rollback (exception or the new business-failure rollback,
   ADR-014 Revision) drops it together with the outbox rows.

## Revision (2026-07-24)
Three capture-side corrections found in a code review. None change the dual-dispatch decision; they
close gaps between what it promised and what the interceptor did.

1. **Capture removes exactly what it captured.** The post-dispatch cleanup used to clear an
   aggregate's event list wholesale, which also discarded anything a handler raised on that same
   aggregate *during* in-process dispatch: those events arrive after the capture and were wiped
   before any later capture could see them, so they never dispatched and never reached the outbox.
   Capture now snapshots each aggregate's events and removes only those (`IAggregateRoot`
   `.RemoveDomainEvents`), leaving a handler-raised event pending for the next save.
2. **A retried operation writes one row per event.** `ExecuteInTransactionAsync` runs under an EF
   execution strategy that re-runs the whole delegate on a transient fault, against the same cached
   `DbContext` instances. Because capture runs on every `SavingChanges` pass while the aggregate's
   events are only cleared after a *successful* save, each attempt appended another outbox row per
   event: one transient SQL failure published every integration event twice. Capture now discards an
   abandoned capture's staged rows, and the retry path clears the change tracker first so entities
   added by the failed attempt are not inserted again either.
3. **Shutdown does not consume retries.** The dispatch loop's general `catch` also caught the
   cancellation raised at host shutdown, incrementing `RetryCount` and stamping `LastError` on the
   whole remainder of the batch. A graceful restart could therefore dead-letter messages that were
   never actually attempted. Cancellation now rethrows and the batch is left untouched.

## Revision (2026-08-01)
One retry-pacing correction. The dual-dispatch decision is unchanged; the Trade-offs above described
a cadence the processor no longer has.

1. **Retry backoff is explicit, and it supersedes polling-interval pacing.** Before
   `Outbox:RetryBackoffBaseSeconds` existed, a failed row simply kept the claim its cycle had taken,
   and because the poll skips leased rows the next attempt could not happen until the FULL
   `Outbox:LeaseSeconds` (300s) elapsed, whatever the polling interval or an explicit signal said:
   the retry cadence was an accident of the lease rather than a decision
   (`MMCA.Common/.../Settings/OutboxSettings.cs`). A failure now re-leases its row for
   `RetryBackoffBaseSeconds * 2^(n-1)` seconds, capped at the lease so a permanently failing message
   never holds a claim longer than a dead replica's rows would
   (`MMCA.Common/.../Outbox/OutboxProcessor.cs`, formula). At the shipped defaults that was
   10s, 20s, 40s and 80s between the five attempts: 150 seconds of enforced backoff before
   dead-lettering, shortening the first retries while still throttling a message that will never
   succeed. Those four waits are no longer exact values; the jitter added on 2026-08-07 (see the
   Revision below) spreads each of them by plus or minus 20%. The Trade-offs bullet that quoted
   "~25 minutes" at a 300s interval is replaced by the curve plus its wake-cadence ceiling above.

## Revision (2026-08-07)
One retry-pacing refinement. The decision and the curve are unchanged; the waits are no longer
identical across a batch.

1. **The retry backoff carries random jitter.** The exponential wait is multiplied by a random
   factor in `[0.8, 1.2]` before the lease cap is applied, so the four waits between the five
   attempts are about 8-12s, 16-24s, 32-48s and 64-96s at the shipped defaults instead of exactly
   10s, 20s, 40s and 80s (`MMCA.Common/.../Outbox/OutboxProcessor.cs`, cap applied). The reason is the
   failure mode the backoff alone does not cover: one dependency outage fails all 50 rows of a batch
   in the same instant, and a deterministic curve then retries all 50 on a single shared schedule,
   re-hammering that dependency in synchronized bursts. Jitter spreads the attempts apart. The
   jitter is applied before the cap so a capped backoff still lands exactly on the lease bound, and
   the generator is deliberately pseudorandom: it spaces retries and feeds no security decision.
   The practical consequence for operators is that "150 seconds before dead-lettering" is now an
   expectation (120s to 180s), not a guarantee.

## Revision (2026-08-26)
Five changes. The dual-dispatch decision is unchanged; what changes is what happens to a message
that must not overtake its predecessor, to one that never made it out, and to the duplicate a broker
hands a consumer twice.

1. **Ordered delivery per key, opt-in, with head-of-line semantics.** An event that implements
   `IHasOrderingKey` (one member, `string? OrderingKey`, typically the aggregate id:
   `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs`) has that value
   copied onto its outbox row
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`), and the processor refuses to claim a keyed row while an EARLIER unprocessed,
   non-dead-lettered row carries the same key. The guard lives in the claim itself, as a correlated
   `NOT EXISTS` inside the same `ExecuteUpdateAsync` that takes the lease
   (`.../Outbox/Processing/OutboxProcessor.cs`), so a second replica racing the
   same key loses on the row rather than on a check it made before the race started;
   ordering therefore holds across batches and across scaled-out replicas, not merely within one batch. Within a cycle, the candidate set keeps at most one row per key, so a single batch
   never dispatches two events of one key in parallel. This is
   head-of-line blocking by design: a keyed row that is failing and backing off blocks every later row
   with the same key, which is why keys must be as narrow as the ordering requirement really is (one
   key per aggregate serializes that aggregate; a constant key serializes the whole outbox:
   `IHasOrderingKey.cs`). A row that exhausts its retries stops blocking, so a poison event
   cannot freeze its key forever (`OutboxProcessor.cs`, the `RetryCount` term of the predicate). Two costs are recorded in code: a batch containing no keyed row runs exactly the query
   it always ran, so hosts that never declare a key pay nothing, not even a subquery the optimizer has
   to prove away; and the predecessor test is on `OccurredOn` alone, so two rows sharing
   a key and an exact timestamp do not block each other in SQL. A tie at tick
   resolution is not an ordering the outbox claims to observe.
2. **A dead letter is evidence, so it gets its own retention window and a way back.**
   `OutboxCleanupService` sweeps dead-lettered rows on `Outbox:DeadLetterRetentionDays`, falling back
   to `Outbox:RetentionDays` when it is `0`, and keys the cutoff on `OccurredOn` because a dead letter
   never gets a `ProcessedOn` (`.../Outbox/OutboxCleanupService.cs`; `.../Settings/OutboxSettings.cs`).
   Setting that window wider than `RetentionDays` is what keeps an undelivered payload around long enough to
   diagnose. Deletion is the one cleanup action that cannot be undone, so every sweep that removes rows logs
   one Warning per source naming the count (`OutboxCleanupService.cs`). The way back is
   `IOutboxAdministration`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/IOutboxAdministration.cs`), an
   operator surface a host exposes from an admin endpoint, a support command or a scheduled job, registered
   scoped by the framework (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`):
   `ListDeadLettersAsync(dataSource, skip, take)` pages them oldest first across every outbox source the host
   owns or one named source (`IOutboxAdministration.cs`); `ReplayDeadLettersAsync(dataSource, ids)` returns
   them to the pending pool, with `RetryCount` to zero and the lease cleared, `LastError` deliberately KEPT
   because the reason is the first thing anyone asks after a replay, and `OccurredOn` untouched so a replayed
   row keeps its place in its ordering key; and `CountPendingAsync(dataSource)` counts the tables at the
   moment of the call, including rows under a claim lease, which is the difference between it and the
   `outbox.pending.depth` gauge. Every method returns `Result` (ADR-013): an unreachable or unknown source is
   a failure an operator screen renders, not an exception. The projected `OutboxDeadLetter` record
   deliberately omits the event payload, which can carry personal data (ADR-005) and answers nothing a replay
   decision depends on.
3. **A new gauge reports how late the backlog already is.** `outbox.oldest_pending.age` (seconds, tagged
   `data_source`, on the existing `MMCA.Common.Outbox` meter: `.../Outbox/OutboxMetrics.cs`, published per
   cycle) is the age of the oldest row still awaiting dispatch, observed per source at the start of its most
   recent cycle. Where `outbox.dispatch.lag` reports how late the messages that DID arrive were, this one
   reports how late a stuck backlog is while it is still stuck, which is what an alert on a wedged outbox
   fires on. It costs nothing extra: the poll already fetches pending rows ordered by `OccurredOn`, so its
   first row IS the minimum and no `MIN()` query is ever issued. It reuses the poll's predicate, so rows under
   another replica's lease and dead letters are excluded, which makes it deliverable backlog rather than table
   age; a source with nothing pending reports `0` rather than dropping out of the series, and a source whose
   database was unreachable keeps its previous value until its next successful cycle.
4. **A stored event identity that survives refactoring is declared, not repaired afterwards.**
   `[EventName("Sales.OrderPlaced.v1")]` on the event class is the one stable-identity mechanism
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs`): the outbox row stores that name in place of the assembly-qualified type name
   (`.../Outbox/EventNameResolver.cs`, written at `.../Outbox/OutboxMessage.cs`), so a
   rename, a namespace move and an assembly move all leave the rows already written still resolvable.
   Resolution reads the stored name alone, CLR name first and the attribute scan only when that
   misses, with the result cached per stored name (`OutboxMessage.cs`, scan at
   `EventNameResolver.cs`). The trade-off is that the attribute only ever changes what NEW rows
   store, so it has to be applied BEFORE the refactoring: an event renamed without one orphans every
   row already written under its old CLR name, and those rows dead-letter
   (`EventNameAttribute.cs`). Adopting it while the outbox holds pending rows is therefore a
   two-step move: drain first, then rename. Beside it, the first unresolvable attempt is treated as
   transient and retried through the normal backoff, because the assembly declaring the type may
   simply not be loaded yet (a lazily resolved module assembly, a host still coming up) and a name
   that resolves one cycle later was never a dead letter (`.../Outbox/OutboxProcessor.cs`). Only the second attempt is terminal, which is also the point
   at which the operator has had a Warning naming the row. A host that set
   `Outbox:MaxRetries` to 1 asked for no retries at all and gets none. A payload whose
   fields changed shape is a different problem: it needs a new event type and an upcaster (ADR-090).
5. **The consumer-side inbox is on by default wherever redelivery is possible.**
   `MessageBus:EnableInbox` is now three-valued (`.../Settings/MessageBusSettings.cs`): an explicit
   setting wins in both directions, and left unset it resolves ON for a broker provider and
   OFF for the in-process one, which has no redelivery to dedup. Broker
   delivery is at-least-once by contract, so with the inbox off every redelivery became a duplicate
   side effect unless each handler happened to be idempotent on its own; a host that must
   not query the table yet sets `false` explicitly and still gets its one startup Warning
   (`.../Persistence/Inbox/InboxDisabledWarningService.cs`). The inbox row
   also stops being a separate write: `TryBeginAsync` STAGES it in the scope's unit of work unsaved
   (`.../Persistence/Inbox/EfInboxStore.cs`), so a handler that saves on that same scope commits
   the row in the same transaction as its own mutations, and the window where a crash between "handler
   committed" and "inbox written" reprocessed the whole event is closed by construction rather than by
   asking every handler to be idempotent (`CompleteAsync` writes only if nothing else did). A handler failure abandons the staged row before rethrowing, so the retry does not see
   its own abandoned attempt as a duplicate (`.../Services/IntegrationEventConsumer.cs`: abandon and rethrow; the detach is in `EfInboxStore.cs`). ADR-021 owns the inbox contract; this is the
   outbox-side consequence, and it makes the delivery story symmetric: the outbox guarantees the event
   leaves, the inbox guarantees it lands once.

## Revision (2026-09-07)
The dispatch model is unchanged. What changed is the **name** the outbox's downstream resources take
by default, from the 2026-09-07 security review (SEC-Common-53).

`ApplicationNamespace.Resolve`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`)
derives one namespace from `Application:Namespace`, falling back to the host application name, and
that namespace now supplies three defaults that used to be empty: `MessageBus:EndpointPrefix`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`, resolved at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), `Cache:KeyPrefix`
and with it the distributed-lock keyspace
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`, rationale), and the SignalR Redis backplane channel prefix (`DependencyInjection.cs`). Two
applications sharing one broker or one Redis therefore no longer share a queue name or a cache key by
accident.

**The cutover rule this creates.** Adopting the upgrade renames resources: queue names gain a prefix,
cache and lock keys gain a prefix (a cold cache after deploy), and the backplane moves channel. A
consumer that must keep its current names pins the pre-upgrade values explicitly (set
`Application:Namespace`, or the individual prefix keys) **before** upgrading; a consumer that takes
the new names drains the old broker queues on cutover, because in-flight messages sit under the old
endpoint name and nothing reads it afterwards.

## Revision (2026-09-11)
The dispatch model is unchanged: same table, same claim lease, same dual dispatch, same retry and
dead-letter policy. What changed is what a row carries, because the hop was dropping the thing that
made the delivered work attributable.

**The hole the columns close.** An event written inside a request was delivered one poll cycle later
on a background scope that had no principal, no tenant and no correlation id. A handler reading
`ICurrentUserService` saw nobody, its own writes were stamped with the audit sentinel, a host running
the shared-schema tenant filter ([ADR-073](073-multi-tenancy-model.md)) read across tenants, and
nothing in the logs joined the delivery back to the request that produced it. The deferred-command
queue ([ADR-114](114-internal-commands-durable-job-queue.md)) had already solved exactly this on its
own row; the outbox now does it through the same helper, so the two hops cannot drift.

**Four nullable columns, captured at write time.** `OutboxMessage` gains `TenantId`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`),
`UserId`, `UserRoles` and `CorrelationId`, filled from an `OutboxOrigin`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxOrigin.cs`) by
`FromDomainEvent(IDomainEvent domainEvent, OutboxOrigin origin = default)` (`OutboxMessage.cs`, assignments). The origin is produced once per save by an accessor the scoped context
factory attaches
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`)
and read through `ApplicationDbContext.CurrentOutboxOrigin`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`, backing property), so the role flattening costs one pass per save rather than one per row.
All three write paths take it from there: the domain-event interceptor
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`), `InProcessEventBus`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`) and
`BrokerEventBus`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs`). Roles
are flattened to a comma-separated list truncated to the column width by the shared helper
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`, the 512-character
cap). The mapping mirrors the `InternalCommands` columns deliberately: `varchar(64)` tenant,
`varchar(512)` roles, `varchar(64)` correlation id (`ApplicationDbContext.cs`).

**Restored per row, overwritten per row.** `OutboxProcessor` calls `AmbientOrigin.Restore` on the
cycle's scope before the row is deserialized, published or dispatched
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
stamping the rebuilt identity with the authentication type `Outbox`, which is what makes it
read as authenticated and names the hop it came back from. The restore overwrites rather than
accumulates: the principal is set or cleared on every call (`AmbientOrigin.cs`) and the
correlation id is overwritten whenever the row carries one, so one row's identity can
never answer for the next row of the same batch. The tenant is the one value that is not overwritten.
It is set only when the scope has not already resolved a different tenant
(`AmbientOrigin.cs`), because `ITenantContext` is single-valued for the life of a scope by
contract and a scope whose tenant changed mid-flight has already read rows under the previous one.

**The consumer-visible cost: one expand-only migration per relational outbox source.** Every column is
nullable, nothing is renamed and nothing is dropped, so this is an expand-only change
([ADR-057](057-expand-contract-schema-evolution-gate.md)) and the migration and the package can be
deployed in either order. A row written before the upgrade reads back as "nothing was captured",
which is exactly what it is, and the one-argument `FromDomainEvent(domainEvent)` still compiles and
still stores four nulls. Cosmos sources need nothing, because `CosmosDbContext` does not map the
outbox.

The broker half of the same hop is recorded in [ADR-021](021-consumer-inbox-idempotency.md): the same
four values travel as `MMCA-*` message headers and are restored on the consuming scope before the
inbox is touched.

## Revision (2026-10-01)
The dual-dispatch decision is unchanged. One rule is added to it (Decision item 4), and several
statements made by earlier revisions no longer describe the code. The current-state sections above
are corrected; the earlier Revision sections stay as written and are superseded where noted here.

1. **Domain event handlers do not save.** Dispatch runs after `SaveChangesAsync` (after commit
   inside an `ITransactional` command), so a handler that saves opens a second write in the middle
   of the first one: it re-enters the change tracker, can raise a fresh event cascade, and persists
   work the outer transaction may still roll back
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.DomainEventHandlerSaves.cs`).
   `DomainEventHandlersDoNotSave` reads IL through Mono.Cecil and walks the call graph
   breadth-first out of every `IDomainEventHandler<T>` method, following direct calls, delegate
   creations, interface and virtual calls expanded to their implementations, and async state
   machines, to a default depth of 6. An allowlist entry silences a type and stops
   the walk from descending into it; the shared base defaults it to `MMCA.Common`, because
   the framework's outbox event bus persists by design
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/DomainEventHandlerSaveTestsBase.cs`, the test). Its limits are stated in code: a bounded depth, interface dispatch resolved
   only inside the scanned assemblies, and reflection or DI-resolved delegates invisible (of
   the rule file). Adoption: MMCA.ADC subclasses the base
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`)
   and allowlists one accepted trade-off, the gamification `PointsAwarder`. MMCA.Store's
   `main` subclasses it
   (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`)
   and allowlists three handlers that commit an independent, idempotent follow-up write in their own
   scope: `UserRegisteredHandler`, `OrderCancelledSagaHandler` and
   `ProductReviewChangedHandler`. MMCA.Helpdesk has no subclass and does not run the rule.
2. **The two polling processors share one implementation of the loop.** The 2026-09-09 Status line
   said the outbox and internal-command processors shared an idiom rather than an implementation.
   Both now delegate to the internal static `PollingLoop`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`):
   `OutboxProcessor` at `MMCA.Common/.../Outbox/Processing/OutboxProcessor.cs`,
   `InternalCommandProcessor` at
   `MMCA.Common/.../Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`. Each passes its own cap to the shared backoff (`PollingLoop.cs`): the outbox caps at
   `Outbox:LeaseSeconds`.
3. **Each row is delivered on its own scope.** The Revision (2026-09-11) restored the captured
   context onto the cycle's scope. The processor now creates a fresh scope per row
   (`OutboxProcessor.cs`) and restores onto it; the cycle scope's context still
   tracks the rows for the batch save. The consequence for tenants differs from what that revision recorded:
   because the tenant context refuses a change once resolved, a shared scope ran every later row of a
   shared-target batch under the first row's tenant, and the fresh scope is what lets the tenant change
   between rows.
4. **Shutdown persists the stamps already earned.** The Revision (2026-07-24) item 3 says the batch
   is left untouched on cancellation. Cancellation still rethrows without counting a retry
   (`OutboxProcessor.cs`), but the cycle first saves the change-tracked stamps of the rows it
   already handled (`TryPersistStampsOnCancellationAsync`), so a message
   delivered before a graceful shutdown is not redelivered when its lease expires. Rows not yet
   reached stay untouched.
5. **Keeping the old queue names is a flag, not a prefix.** The Revision (2026-09-07) cutover rule
   says a consumer keeping its names pins `Application:Namespace` or the prefix keys. No prefix value
   reproduces the old queue names, because the endpoint formatter changed
   (`MMCA.Common/CHANGELOG.md`); the opt-out is `MessageBus:PreserveDefaultEndpointNames=true`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), which
   skips the prefixed formatter entirely
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).
6. **Two omissions, recorded.** The broker publish runs under a circuit breaker with no retry
   strategy of its own (`OutboxProcessor.cs`, applied); an open-circuit
   rejection follows the normal failure path, incrementing `RetryCount` and re-leasing the row, so a broker outage longer than the backoff curve dead-letters messages
   once `MaxRetries` is reached. And the poll fetches the oldest `BatchSize` pending rows
   with no key awareness, so a key with `BatchSize` or more pending rows fills the fetch window and
   delays unrelated newer rows until it drains or its head row dead-letters
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs`).
7. **Citations refreshed in the current-state sections.** The outbox files now sit under
   `Persistence/Outbox/Administration/` (`OutboxSettings`, `OutboxCleanupService`) and
   `Persistence/Outbox/Processing/` (`OutboxProcessor`, `OutboxMetrics`, `EventNameResolver`). For
   readers following the older revisions: `IHasOrderingKey` is at `IHasOrderingKey.cs`; `OrderingKey` is in `OutboxMessage.cs`, where it is copied and the stored event name is written and resolved; the ordering guard `FilterUnblocked` is at
   `OutboxProcessor.cs` (with its `RetryCount` and `OccurredOn` terms), chosen
   only for a batch holding a keyed row, with the one-row-per-key selection; `HandleUnresolvableType`; the dead-letter sweep at
   `OutboxCleanupService.cs`; `IOutboxAdministration` under
   `MMCA.Common.Application/Interfaces/Infrastructure/Persistence/`, registered at
   `DependencyInjection.cs`; `EnableInbox` at `Messaging/MessageBusSettings.cs`; the
   consumer's abandon at `Messaging/Consumers/IntegrationEventConsumer.cs` (with the rethrow); and
   the endpoint prefix resolved at `DependencyInjection.Messaging.cs`, the SignalR channel prefix
   at `DependencyInjection.Notifications.cs`.

## Revision (2026-10-06)
No content change: the dispatch model, the retry curve and every behavior recorded above still hold. The
load-bearing locations are:

- `OutboxProcessor` (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.cs`): `PollingLoop.RunAsync`, `PollingLoop.DrainAllAsync`, `ComputeRetryBackoffSeconds`; the
  per-row scope with `AmbientOrigin.Restore`; the cancellation catch
  and `TryPersistStampsOnCancellationAsync`; the `MaxRetries` dead-letter check;
  the `Outbox` authentication type.
- `OutboxMessage` (`MMCA.Common/.../Persistence/Outbox/OutboxMessage.cs`): `OrderingKey` (and where it is
  copied), `TenantId`, `UserRoles`, `CorrelationId`, `FromDomainEvent` (with its origin assignments), and
  where the stored event name is written and resolved.
- The origin: `ApplicationDbContext.CurrentOutboxOrigin` at
  `MMCA.Common/.../Persistence/DbContexts/ApplicationDbContext.cs` (accessor property),
  attached at `.../DbContexts/Factory/DbContextFactory.cs`; `AmbientOrigin.FlattenRoles` at
  `MMCA.Common/.../Context/AmbientOrigin.cs`, the 512-character `MaxRolesLength`,
  `Restore`.
- `IOutboxAdministration` lives at
  `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IOutboxAdministration.cs`,
  registered at `MMCA.Common/.../Infrastructure/DependencyInjection.cs` inside the
  `IsOutboxEnabled` branch.
- `MessageBus:EndpointPrefix` at `MMCA.Common/.../Messaging/MessageBusSettings.cs`, resolved at
  `MMCA.Common/.../Infrastructure/DependencyInjection.Messaging.cs`.
- `IHasOrderingKey` at `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs`,
  member `OrderingKey`.

The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The dual-dispatch decision, the claim lease, the ordering
guard and the jittered retry curve (`MMCA.Common/.../Persistence/Polling/PollingLoop.cs`)
are unchanged. What moved is how a claimed row's outcome reaches the database and how a local
domain-event row is protected while it is dispatched in-process, which supersedes the Revision
(2026-10-01) items 3 and 4 and the "no content change" line of the Revision (2026-10-06). The
current-state Rationale and Trade-offs above are corrected; the earlier Revision sections stay as
written.

1. **Each row's outcome is written as the row finishes, under the batch's lock token.** There is
   no batch save (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.cs`). After delivery
   the cycle calls `RecordOutcomeAsync`, which writes through
   `WriteOutcomeAsync` to `RecordDeliveredAsync` or `RecordFailureAsync`. Both end in `StampAsync`, a set-based `ExecuteUpdateAsync` guarded on the
   row id and the lock token only, with no `LockedUntil` term. An expired lease alone
   does not void the write: the stamp still lands while no other replica has claimed the row. Once
   another replica re-claims it under a new token, the update matches nothing, and the replica
   logs the lost lease and detaches its stale copy rather than overwriting the new owner's record. A database failure while recording the outcome is not charged to the row
   as a retry; it propagates and fails the source for the cycle.
2. **Each row's lease is renewed just before it is dispatched.** The claim lease covers the whole batch, so a
   slow batch could outlive it. `RenewLeaseAsync` resets the row's `LockedUntil` to now plus
   `Outbox:LeaseSeconds` in a statement guarded on the lock token, and a row that no longer carries the token
   is skipped, not dispatched. The cycle scope's context holds the claimed rows and writes each renewal and
   outcome; only delivery moves to the fresh per-row scope.
3. **Shutdown writes the outcome of the row in flight, then rethrows.** If the batch token is
   already cancelled when a row finishes, or is cancelled during the write,
   `RecordOutcomeOnShutdownAsync` writes that row's outcome under its own
   `ShutdownStampTimeout` of 5 seconds, logs rather than throws a failure of that write,
   and then rethrows the cancellation, so a delivery that finished before shutdown is not
   redelivered. One case is not covered: when delivery itself throws `OperationCanceledException`
   under shutdown, the catch rethrows before the outcome write, so that row is not
   stamped and becomes claimable again once its lease expires. Rows not yet reached stay untouched.
4. **Async-path local domain-event rows are inserted already leased.** The async save inserts each
   local event's row with `LockedUntil` set to now plus `Outbox:LeaseSeconds` under a fresh token
   (`MMCA.Common/.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`; `MMCA.Common/.../Outbox/Administration/OutboxSettings.cs`), so no replica's
   poller delivers the event while this process still handles it. A failed in-process dispatch
   releases the lease under that token (`DomainEventSaveChangesInterceptor.cs`; `MMCA.Common/.../Outbox/Processing/OutboxFinalizer.cs`), so the processor retries promptly.
   The release is best effort: a failed release is logged and the rows wait out the full lease. A crash leaves the rows to the processor once the lease expires. The sync path
   writes no lease. Integration-event rows are never leased at insert.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The dual-dispatch decision, the claim lease, the ordering
guard, the jittered retry curve (`MMCA.Common/.../Persistence/Polling/PollingLoop.cs`) and
the in-process insert lease are unchanged. What moved is how a claimed row's outcome and lease reach
the database (MMCA.Common v1.240.0, `MMCA.Common/CHANGELOG.md`, which restored the pre-1.233.0
drain rate after the per-row renewal and stamp of the Revision (2026-10-07) cut it from about 1,800
to about 50 messages per second on the load tier) and what a row carries (v1.247.0). This
supersedes the Revision (2026-10-07) items 1 to 3 and corrects one bullet of the Revision
(2026-10-06). The current-state Decision and Trade-offs above are corrected; the earlier Revision
sections stay as written.

1. **Delivered rows are stamped in batches; failures are still written per row.** After delivery
   the cycle calls `RecordOutcomeAsync` (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.cs`, defined). A failed row goes through `RecordFailureOutcomeAsync` to
   `RecordFailureAsync` and `StampAsync`, the same id-and-token guarded
   `ExecuteUpdateAsync` with no `LockedUntil` term. A delivered row only joins the
   batch's buffer. `FlushDeliveredAsync` stamps the buffer processed with one
   guarded update per chunk of at most `MaxIdsPerStatement` (500) ids, all sharing the flush
   time as `ProcessedOn`. The flush runs at the end of the batch, before any
   lease renewal and on every early exit. A row the flush finds under another
   token is logged as lost and detached rather than stamped (`SyncDelivered`). There is still no batch save. `WriteOutcomeAsync` and
   `RecordDeliveredAsync` no longer exist.
2. **The lease is renewed for the rest of the batch once half of it is spent.** `RenewLeaseIfDueAsync`
   (called before each row) writes nothing while at least half of
   `Outbox:LeaseSeconds` remains. Once less remains it first flushes the buffered
   stamps, then `RenewRemainingLeasesAsync` extends `LockedUntil` for every row
   not yet dispatched in one token-guarded statement per chunk; rows that no longer
   carry the token join the batch's lost set, and a lost row is skipped, not dispatched. The cycle context still writes renewals and outcomes; delivery stays on the per-row
   scope.
3. **Shutdown flushes the delivered rows and writes a failed in-flight row.** Delivered rows still
   in the buffer are flushed by `FlushDeliveredOnExitAsync` under the 5-second
   `ShutdownStampTimeout`, from the `finally`; a failure of
   that flush is logged, never thrown. A row that failed while shutdown was signalled,
   or whose failure write was cancelled, is written by `RecordFailureOnShutdownAsync` under the same budget, which then rethrows the cancellation. After
   each row's outcome the loop stops the batch if shutdown was signalled. One case is still
   not covered: when delivery itself throws `OperationCanceledException` under shutdown, the catch rethrows before any outcome is recorded, so that row is not stamped, although the rows
   delivered before it are still flushed.
4. **A crash redelivers the rows delivered since the last flush.** The cost of batching is recorded
   in code: those rows carry no `ProcessedOn` after a crash (or a failed exit flush), so they are
   redelivered once their lease expires (`OutboxProcessor.cs`), up to one batch of
   already-delivered rows (`MMCA.Common/CHANGELOG.md`). Delivery stays at-least-once; the
   consumer-side inbox ([ADR-021](021-consumer-inbox-idempotency.md)) absorbs the duplicate on a
   broker transport. The Trade-offs above carry this, and that `ProcessedOn` is the flush time.
5. **A row carries a fifth ambient-context column, `UserPermissions`.** Beside `TenantId`,
   `UserId`, `UserRoles` and `CorrelationId`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`), `UserPermissions` holds the raising user's permission claims as
   a JSON array, unbounded and never truncated, null when the user held none. It is
   filled from the origin in `FromDomainEvent`, produced by
   `AmbientOrigin.FlattenPermissions`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`) and restored
   as `permission` claims before delivery (`OutboxProcessor.cs`), so a
   claim-only grant passes the authorization gate deferred exactly as inline. The `mfa` claim is
   still not carried. It is a second consumer migration (a new nullable column on `OutboxMessages`
   and `InternalCommands`), released under **Breaking** in v1.247.0 (`MMCA.Common/CHANGELOG.md`).
   The row also carries the W3C `TraceId` and `SpanId` captured when the event was raised
   (`OutboxMessage.cs`), which the Revision (2026-09-11) did not list. For readers of that
   revision: roles are flattened by `AmbientOrigin.FlattenRoles` (`AmbientOrigin.cs`), which keeps
   only the whole roles that fit the 512-character `MaxRolesLength` rather than cutting at
   the column width.
6. **`IOutboxAdministration` is registered whatever the outbox flag says.** The Revision
   (2026-10-06) placed the registration inside the `IsOutboxEnabled` branch. That branch registers
   only the processor and the cleanup service
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), with an
   `else` that registers `OutboxDisabledNoticeService`; the scoped
   `IOutboxAdministration` registration follows the branch, so a host with the outbox
   disabled can still list, replay and count its dead letters.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The dual-dispatch decision, the claim lease, the batched
delivered stamps, the ordering guard and the jittered retry curve
(`MMCA.Common/.../Persistence/Polling/PollingLoop.cs`) are unchanged. What moved is when a
dead letter is purged and how a local event with no outbox row behind it is dispatched (MMCA.Common
v1.261.0, `MMCA.Common/CHANGELOG.md`). This supersedes the `OccurredOn` cutoff recorded
in the Revision (2026-08-26) item 2. The current-state Trade-offs above are corrected; the earlier
Revision sections stay as written.

1. **The dead-letter window runs from the last failed attempt.** The sweep deletes a dead letter
   once `LockedUntil`, falling back to `OccurredOn` when it is null, is older than the cutoff
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`, window, rationale; contract at
   `MMCA.Common/.../Outbox/Administration/OutboxSettings.cs`). The processor stamps
   `LockedUntil` on every failed attempt, the exhausting one included
   (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.cs`), and a replay clears it until the
   next failure stamps it again (`OutboxCleanupService.cs`). A dead letter still never gets
   a `ProcessedOn`, but the cutoff no longer keys on `OccurredOn` alone: a replayed row, or one
   delayed long before it failed, keeps its full window instead of being purged by the next sweep.
2. **The terminal unresolvable-type path stamps `LockedUntil` instead of clearing it.** The second
   unresolvable attempt sets `RetryCount` to `MaxRetries` and `LockedUntil` to now
   (`OutboxProcessor.cs`, reasoning), so the row leaves the poll through
   the `RetryCount` filter and its retention window starts when it was dead-lettered. The first
   unresolvable attempt is still transient and re-leased for the backoff.
3. **A local event no outbox row backs is dispatched on its own.** With the outbox off or on a non-relational
   engine, a save captures local events with no row behind them, and `DomainEventSaveChangesInterceptor`
   dispatches them through `DispatchUnbackedAsync`
   (`MMCA.Common/.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`, chosen when the save
   holds no local outbox row) one event at a time: a throwing handler is logged at Error, naming the event
   type, and the next event still dispatches. Nothing retries such an event, and the isolation is per event,
   not per handler. That outbox-off mode is owned by
   [ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md); with the outbox on, the dispatch path
   described above is unchanged.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No content change: the dual-dispatch decision, the claim lease, the
batched delivered stamps, the ordering guard, the jittered retry curve and every behavior recorded above still
hold, and the outbox-flag branch still registers `IOutboxAdministration` whatever the flag says.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-18)
The processing delay no longer holds every row back by default, and a not-yet-ready row is no
longer woken a second late (MMCA.Common v1.306.0). The dual-dispatch decision, the claim lease, the
batched delivered stamps and the retry curve are unchanged. The Decision item 3 and the Rationale
bullets above are corrected; the earlier Revision sections stay as written.

1. **`Outbox:ProcessingDelaySeconds` defaults to 0** (was 5; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`, contract). The post-save signal already woke the processor at once
   (`MMCA.Common/.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`), but every
   row stayed ineligible for the delay, so each integration event left about 5 s after its write. An
   ADC E2E run measured it end to end (deploy run 44396164152): a speaker link committed at
   21:06:50.364 was picked up at 21:06:56.291 and consumed by Identity 16 ms later, and a room
   check-in committed at 21:07:51.607 was awarded at 21:07:56.648; broker, consumer and handler
   together took 10 to 125 ms. ADC production showed the same 5 s ("deliver real messages in ~5s" in
   ADC's `infra/main.bicep`), since no consumer overrode the default.
2. **Why 0 is safe.** The delay never bounded duplicate dispatch (Rationale, "Processing delay"):
   async-path local rows are inserted under the `Outbox:LeaseSeconds` lease, sync-path rows never
   dispatch in-process, and handlers are idempotent. The one behavior that moves is the first
   processor retry of a failed in-process local dispatch: the release signals the processor
   (`DomainEventSaveChangesInterceptor.cs`), so with no delay that retry runs at once instead of
   5 s later; later failures still follow the jittered retry curve. A host that wants the pause back
   sets `Outbox__ProcessingDelaySeconds=5`. The sample AppHost tier already ran with 0
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Aspire.AppHostTests.SampleAppHost/Program.cs`).
3. **A not-yet-ready row is waited for exactly.** `PollingLoop.ComputeWaitTime`
   (`MMCA.Common/.../Persistence/Polling/PollingLoop.cs`) floored every wait at one second, so a
   wake landing a few milliseconds before a row's eligibility (another row's signal, or a timer that
   fires at the exact instant against the strict `< cutoff` comparison) cost a full extra second; the
   run above showed it on three of five sampled dispatches. A row that is not due yet is now waited
   for until it is due plus `ReadinessMargin` (50 ms; the branch). A row that is
   already due but left for a later cycle keeps the one-second `MinimumWait`, so a busy lane
   or a row that became due mid-cycle still cannot hot-loop the processor. The internal-command
   processor (ADR-114) shares the loop and gets the same exact wait.
4. **Unchanged:** `Outbox:PollingIntervalSeconds` (default 2, ADC production 300) still only paces
   idle polling; the per-replica signal still wakes only the replica that wrote the row, so a row
   whose writing replica stops before the next cycle waits for another replica's poll.

## Revision (2026-11-23)
Re-verified against current source. The dual-dispatch decision, the claim lease, the batched
delivered stamps, the ordering guard and the jittered retry curve are unchanged. What moved is how a
publish the open broker circuit rejects is charged (MMCA.Common v1.282.0, `MMCA.Common/CHANGELOG.md`, section). This supersedes the open-circuit half of the Revision (2026-10-01) item 6. The
Decision item 3 and the Trade-offs above are corrected; the earlier Revision sections stay as
written.

1. **An open-circuit rejection consumes no retry.** `ApplyDeliveryFailure` treats a
   `BrokenCircuitException` as a rejection, not a delivery attempt, and leaves `RetryCount` alone
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`); it returns before the exhaustion check, so a
   rejection cannot dead-letter the row. The row is re-leased for
   `PollingLoop.ComputeCircuitOpenBackoffSeconds` instead of the retry backoff (`MMCA.Common/.../Persistence/Polling/PollingLoop.cs`): the break times a jitter factor in
   `[1, 1.25]`, capped at `Outbox:LeaseSeconds`, so 15s to 18.75s at the shipped 15s break
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/BrokerResilienceDefaults.cs`). Each
   rejection is counted on `broker.circuit.open.count`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs`, recorded
   at `OutboxProcessor.cs`) and logged at most once per batch.
2. **What still spends a retry.** Real publish failures before the circuit opens, and every failed
   half-open probe, still increment `RetryCount` (`OutboxProcessor.cs`; `BrokerResilienceDefaults.cs`). A long broker outage can therefore still dead-letter the
   rows that keep being probed, but it no longer walks every pending row through its retry budget.
   The circuit opens at a failure ratio of 0.5 over at least 10 publishes within 30 seconds
   (`BrokerResilienceDefaults.cs`).
3. **The breaker wraps only the `IMessageBus` publish** (field at `OutboxProcessor.cs`, summary, applied). With broker messaging that is the broker hop; on a
   monolith the default `InProcessMessageBus` runs the integration-event handlers inside the same
   breaker, so failing in-process handlers can open it too. The pure
   domain-event branch and the database calls are not wrapped.
4. The code references in this ADR were re-checked against the source.

## Amendment (2026-11-23)
1. **The row keeps the request's sampling decision.** `OutboxMessage` and `InternalCommandMessage`
   gain a nullable `TraceFlags` column, captured from the ambient activity beside `TraceId` and
   `SpanId`. The processors rebuild the parent context with the stored flags instead of a hardcoded
   recorded flag, so an outbox or internal-command span is exported only when the request that raised
   it was sampled. Before this, at a 25 percent sampling rate both applications exported processor spans
   whose parent the sampler had dropped: orphan traces that cost ingestion and joined nothing. A row
   written before the column existed reads as not sampled. Each consumer adds one migration per
   database.
2. **Processed rows can be published again for a window.**
   `IOutboxAdministration.RepublishProcessedAsync(fromUtc, toUtc)` resets the integration-event rows
   processed inside the window in one set-based update per data source, so the processor publishes
   them again. It exists for a broker-side loss (and for the MassTransit cutover,
   [ADR-118](118-message-transport-library-policy.md)); the consumer inbox
   ([ADR-021](021-consumer-inbox-idempotency.md)) makes the duplicates harmless.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md`). The dual-dispatch decision,
the lease claim, the backoff and the per-key ordering are unchanged. Three behaviors changed.

1. **A dead letter is an explicit state, not a comparison.** `OutboxMessage` gains `DeadLetteredOn`
   and `DeadLetterReason`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`; mapped at `.../Persistence/DbContexts/ApplicationDbContext.cs`, the reason non-Unicode and 256
   long). The processor stamps both when it abandons a row, with the reason `retries_exhausted` or
   `type_unresolvable` (`.../Outbox/Processing/OutboxProcessor.cs`; `DeadLetter`, called), and clears the lease, since a dead letter leaves the
   poll by its own state. Before this release a row was dead only because `RetryCount >=
   Outbox:MaxRetries`, so raising `MaxRetries` revived old dead letters and lowering it abandoned
   pending rows; now the claim (`FilterClaimable`), the per-key ordering guard
   (`FilterUnblocked`), the pending count, `IOutboxAdministration`'s
   dead-letter listing, replay and pending count
   (`.../Outbox/Administration/OutboxAdministration.cs`) and the dead-letter
   retention sweep (`.../Outbox/Administration/OutboxCleanupService.cs`) all key on
   `DeadLetteredOn`. A replay clears both columns (`OutboxAdministration.cs`), the retention
   window runs from `DeadLetteredOn`, and `OutboxDeadLetter` carries both
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IOutboxAdministration.cs`).
   `IX_OutboxMessages_Pending` and `IX_OutboxMessages_Ordering` include `DeadLetteredOn` in place of
   `RetryCount` (`ApplicationDbContext.cs`). Each relational source needs a
   migration with a backfill that stamps the rows already past the old threshold
   (`MMCA.Common/UPGRADING.md`, [1.324.0] section, which gives the SQL Server and PostgreSQL
   statements). The internal-command processors drop their leftover `Attempts < MaxAttempts` claim
   term, because an internal command was already stamped `DeadLetteredOn` when abandoned; no schema
   change there (`MMCA.Common/CHANGELOG.md`).
2. **The in-process path finalizes each event on its own.** `DomainEventSaveChangesInterceptor`
   dispatches each outbox-backed local event separately and sorts it into delivered or undelivered
   (`.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`), marks the delivered
   rows processed and releases the lease on the rest, then signals the processor.
   Before this release one failing handler left the whole save's rows unprocessed, so the processor's
   retry re-ran the handlers that had already succeeded. An event with an `OrderingKey` that follows a
   failure under the same key is held back with it, so per-key order
   survives; events under other keys proceed.
3. **A payload cycle throws at save.** The outbox payload serializer and the broker wire serializer use
   the System.Text.Json defaults instead of `ReferenceHandler.IgnoreCycles` (`OutboxMessage.cs`; `.../Messaging/BrokerWire.cs`), so an event whose payload has a reference cycle fails the save
   that raised it with a `JsonException`, where it used to be written with the back-reference silently
   nulled. Rows written under the old options still read back. The usual cause, an entity on the wire,
   is caught at build time by `EventConventionTestsBase.IntegrationEvents_ShouldNotHold_Entities`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Contracts/EventConventionTestsBase.cs`, rule at `.../Rules/Contracts/ArchitectureRules.Events.cs`). The internal-command payload serializer
   keeps `IgnoreCycles` (`.../Persistence/InternalCommands/InternalCommandMessage.cs`); it was out
   of this release's scope.
4. `OutboxOrigin` takes `UserPermissions` as a positional parameter after `UserRoles`
   (`.../Persistence/Outbox/OutboxOrigin.cs`) instead of an init-only property; the row columns
   are unchanged.
5. Marked in place: the two Trade-offs sentences on the dead-letter retention cutoff and on the
   `RetryCount >= MaxRetries` poll filter. The dated Revisions keep their wording.

## Revision (2026-12-01): no outbox row for a local event nothing in the host handles
MMCA.Common v1.327.0. The dual-dispatch decision, the lease, the per-event finalization and the
dead-letter state are unchanged. One behavior changed: a local event that nothing in the host handles
is no longer written to the outbox.

1. **A local event gets a row only when this host handles it.** The capture loop writes a row only for
   events that pass `NeedsOutboxRow`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`). A local (non-`IIntegrationEvent`) event passes
   only when the host registers an `IDomainEventHandler<T>` for its exact type. A skipped event
   never reaches the list of events dispatched in-process, so it gets neither a row nor a
   dispatch (class remarks). Both save paths run the same capture,
   `CaptureEventsAndPersistToOutbox`: the async `SavingChangesAsync`
   and the sync `SavingChanges`. Before this release every captured local
   event wrote a row, and a handler-less one was inserted, dispatched to nothing and marked processed.
2. **Presence is answered by the dispatcher, per host container.**
   `DomainEventDispatcher.HasDomainEventHandlers(Type)`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`) asks the
   container's `IServiceProviderIsService` (resolved on first use) whether `IDomainEventHandler<T>` is
   registered for exactly that type, the same exact-type rule dispatch resolves handlers by. Handlers from
   every module loaded into the container count. The answer is cached per type per dispatcher instance, not
   statically, because two containers (two hosts, or two test fixtures) can register different handler sets.
3. **The check is conservative.** A container that cannot answer registration questions reports a
   handler as present, and an open generic handler registration counts as present even where
   its constraints would reject the type. A host that replaces
   `IDomainEventDispatcher` with anything other than `DomainEventDispatcher` keeps every local row,
   since that dispatcher may route by its own rule (`DomainEventSaveChangesInterceptor.cs`).
4. **Integration events always keep their row** (`DomainEventSaveChangesInterceptor.cs`): their
   handlers live wherever the transport delivers them, so the publishing host cannot answer for them.
5. **An ephemeral event with a handler still writes a row.** A local event raised only to drive a
   post-commit push, but handled in the host, passes the check and costs one row; no ephemeral-event
   marker exists to exempt it. ADR-039 records the two ADC events this affects.

## Revision (2026-12-05): the handler-save walk enters the framework

This supersedes the allowlist description in item 1 of the Revision (2026-10-01).

1. **The framework exclusions are fixed and narrow.** `DomainEventHandlerSaveTestsBase` unions
   `FrameworkWalkExclusions` (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/DomainEventHandlerSaveTestsBase.cs`) with the repo's
   `AllowedSavingTypes` when it runs the rule. The exclusions are the framework's
   by-design writes: `BrokerEventBus` and `InProcessEventBus`, whose outbox write is the
   integration-event publish, and `ProcessDomainEventHandlerBase`, which runs each step in its own
   scope and transaction while its subclasses' step overrides are still walked as handlers. Every other `MMCA.Common` type is walked, so a handler reaching
   `IInternalCommandScheduler`, the audit-trail writer or `EfInboxStore` is reported like any other
   save. `AllowedSavingTypes` is empty by default, and a consumer never restates a `MMCA.Common` entry
   (`MMCA.Common/UPGRADING.md`, 1.335.0, step 4).
2. **Adoption.** MMCA.ADC keeps its one accepted trade-off, the gamification `PointsAwarder`
   (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`). MMCA.Store keeps its three own-scope follow-up writes and records six more handlers that open
   their own scope only to schedule an internal command, one `InternalCommands` row per save with no
   cascade (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`).
   MMCA.Helpdesk subclasses the base with no entries of its own
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`).

## Revision (2026-12-06)
Re-verified against current source. The dual-dispatch decision, every default (`BatchSize` 50,
`MaxRetries` 5, poll 2s, delay 0, lease 300s, backoff base 10s, retention 7 days), the lease, the
per-event finalization, the dead-letter state and the handler-save rule are unchanged. What moved is
where the in-process loop lives, plus two statements of an earlier revision.

1. **The in-process loop and the lease release live in one shared helper.** The per-event dispatch of
   outbox-backed events (`DispatchBackedAsync`, in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`),
   the per-event dispatch of events no row backs (`DispatchUnbackedAsync`, isolation per event rather than per
   handler) and the best-effort lease release (`ReleaseLeaseAsync`, delegating to `OutboxFinalizer.cs`) are
   `InProcessDispatch` members, not interceptor methods. The interceptor calls them
   (`.../Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`) and marks the delivered rows
   processed itself. Behavior is as the Revisions (2026-10-26) and (2026-11-30) describe; only the location
   changed, and the Rationale now cites it.
2. **`InProcessEventBus` takes the same leased path.** With `MessageBus:EnableOutbox` true and a
   relational outbox target
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`) it stamps
   its rows with the `Outbox:LeaseSeconds` lease and its token before saving them, dispatches them through `InProcessDispatch.DispatchBackedAsync`, releases the
   lease of the undelivered rows and does not surface a handler failure to its caller. Unlike the interceptor (`DomainEventSaveChangesInterceptor.cs`) it does not signal
   the processor after the release (`InProcessEventBus.cs`), so its retry waits for the next
   fallback poll (`Outbox:PollingIntervalSeconds`). With the outbox off, or a non-relational target, it
   uses `DispatchUnbackedAsync`. The Rationale records this.
3. **Corrections to the Revision (2026-10-01), item 1.** `DomainEventHandlersDoNotSave` reads IL
   through `System.Reflection.Metadata`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.DomainEventHandlerSaves.cs`),
   not Mono.Cecil. MMCA.Helpdesk does subclass the base and run the rule
   (`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Cqrs/DomainEventHandlerSaveTests.cs`),
   as the Revision (2026-12-05) item 2 already states. The dated text keeps its wording.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The dual-dispatch decision, every default (`BatchSize` 50, `MaxRetries` 5,
poll 2s, delay 0, lease 300s, backoff base 10s, retention 7 days), the lease, the batched delivered stamps,
the dead-letter state and the handler-save rule are unchanged. What changed is broker naming, which earlier
revisions still describe through settings that are gone, the number of processors on the polling core, three
Status summaries, and `OutboxProcessor`, because the processor is now split into partial files
(`OutboxProcessor.cs` plus `.Claim`, `.Dispatch`, `.Fetch`, `.Log`, `.Outcomes` and `.Retry`).

1. **No endpoint-prefix settings; only topics are namespaced.** `MessageBus:EndpointPrefix` and
   `MessageBus:PreserveDefaultEndpointNames` do not exist in MMCA.Common, so the Status clause
   "Revised 2026-09-07", the Revision (2026-09-07), the Revision (2026-10-01) item 5, the
   Revision (2026-10-06) and the Revision (2026-10-28) item 1 text about them are no longer current
   (the dated text keeps its wording).
   A broker topic is `{applicationNamespace}-{eventName}`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`).
   A queue name carries no namespace: it is `MessageBus:QueueName` in kebab case when set, otherwise
   the host application name in kebab case with a trailing `-service` removed
   (`BrokerNaming.cs`, kebab case, used at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). A host
   that selects a broker transport must configure `Application:Namespace` explicitly or registration
   throws, so there is no host-name fallback and no opt-out flag
   (`DependencyInjection.Messaging.cs`, `EnsureApplicationNamespaceConfigured`).
   The namespace itself resolves through `ApplicationNamespace.Resolve`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`) and
   is also consumed for the SignalR channel prefix
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
   the cache key prefix (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CacheKeyPrefix.cs`)
   and the rate limiter
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`).
2. **Three processors share the polling core.** The ADR-114 extension in the Status and the
   Revision (2026-10-01) item 2 name two; `PollingLoop` now serves `OutboxProcessor`,
   `InternalCommandProcessor` and `InternalCommandLaneProcessor`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`).
   `OutboxProcessor` calls `PollingLoop.RunAsync` and `DrainAllAsync`
   (`.../Persistence/Outbox/Processing/OutboxProcessor.cs`), as do
   `InternalCommandProcessor`
   (`.../Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`) and
   `InternalCommandLaneProcessor`
   (`.../Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.cs`).
3. **A dead letter's lease is cleared.** The Status clause "Revised 2026-10-26" and the Revision
   (2026-10-26) items 1 and 2 say the retention window runs from `LockedUntil` and the terminal
   unresolvable-type path stamps it; since the Revision (2026-11-30) both dead-letter paths
   go through `DeadLetter`, which stamps `DeadLetteredOn` and `DeadLetterReason` and sets
   `LockedUntil` to null (`.../Outbox/Processing/OutboxProcessor.Retry.cs`, called from the unresolvable path and on exhaustion). The retention window runs from
   `DeadLetteredOn` (`.../Outbox/Administration/OutboxCleanupService.cs`). The live
   Trade-offs bullets now state this directly instead of carrying superseded-by notes.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The dual-dispatch decision, every default (`BatchSize` 50,
`MaxRetries` 5, poll 2s, delay 0, lease 300s, backoff base 10s, retention 7 days), the lease, the
batched delivered stamps, the dead-letter state and the handler-save rule are unchanged. What moved is
how the poll treats ordering keys, when `InProcessEventBus` dispatches inside a transaction, the
conditions on a republish, and how a row's captured context is restored. The current-state Rationale
and Trade-offs above are corrected; the earlier sections stay as written.

1. **An ordering key takes at most one slot of the fetch window.** The Revision (2026-10-01) item 6
   says the poll has no key awareness, so a key with `BatchSize` or more pending rows delays
   unrelated rows. That is no longer true (MMCA.Common v1.330.0, `MMCA.Common/CHANGELOG.md`). When
   the plain fetch returns any keyed row, `FetchWorkAsync` fetches again through
   `UnblockedCandidates`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Fetch.cs`, query), which applies the per-key guard `WhereNotBlocked` before the
   batch is cut. Only a key's head row can take a slot, so unkeyed rows and other keys behind a
   bursty or backing-off key are reached on the same poll. The fetch hides the successors, so
   `HasPendingKeyMatesAsync` asks the table for them and feeds the immediate re-poll
   (`.../Outbox/Processing/OutboxProcessor.cs`). Ordering itself still rests on the claim,
   which re-checks the guard atomically (`OutboxProcessor.Fetch.cs`). A host that declares no
   key runs only the plain fetch (contract at
   `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IHasOrderingKey.cs`).
2. **`InProcessEventBus` waits for the commit.** The Revision (2026-07-19) item 4 records the
   post-commit deferral for the save path only. The bus follows the same rule (v1.330.0, `MMCA.Common/CHANGELOG.md`): when its target context has an open transaction
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`) it queues
   the dispatch on the interceptor's post-commit hook, both without outbox rows and with
   them. In the second case the rows are written inside the transaction, under their
   lease. A rollback runs no handler.
3. **A republish is refused when the inbox could not absorb it.** The Amendment (2026-11-23) item 2
   states no preconditions. `RepublishProcessedAsync` returns `Outbox.RepublishRequiresInbox` and
   touches nothing when the consumer inbox is off, which includes every in-process host
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxAdministration.cs`). The window must have UTC bounds, end after it starts and span at most 7 days. It must also not start before this host's inbox horizon,
   `Inbox:RetentionDays`, or the call returns `Outbox.RepublishWindowPastInboxHorizon`; a horizon of `0` sets no age bound. The contract is at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IOutboxAdministration.cs`.
4. **The captured context can be verified, and a tenant conflict fails the row.** The processor
   restores each row through `AmbientOrigin.RestoreRow`
   (`.../Outbox/Processing/OutboxProcessor.Dispatch.cs`), which verifies the row's origin only
   when `MessageBus:OriginSigning` has a key, with the consequences the Trade-offs now state;
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns the design. The
   Revision (2026-09-11) says a scope that already resolved a different tenant keeps it. It now
   throws instead
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`), so the row
   is retried and then dead-lettered rather than run under another tenant's filter.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-21)
MMCA.Common v1.349.0. In a host with a database per module, application code publishes through
`IEventBus.PublishForAsync<TOwner>`, so the outbox row is written to the database that owns `TOwner`,
inside the caller's transaction, rather than to the one `Outbox:DataSource`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs`). The
owner-less `PublishAsync` is unchanged. [ADR-006](006-database-per-service.md) owns the decision; see its
Revision (2026-12-21).

## Revision (2026-12-24)
MMCA.Common v1.353.0. Capture, dispatch and delivery are unchanged. What changed is who can raise an
event.

1. **Only the aggregate raises its events.** `AddDomainEvent` was public, so a handler could put an
   event on an aggregate that had done nothing, and the outbox delivered it all the same. It is now
   protected on `AuditableAggregateRootEntity`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableAggregateRootEntity.cs`) and is no
   longer a member of `IAggregateRoot`. Code outside the aggregate calls a method of the aggregate that
   makes the change or states the fact, and that method raises the event. A static factory on the
   aggregate can still raise one on the instance it creates. ADC's `User.AnnounceRegistration` is an
   example (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.Announcements.cs`):
   the handler calls it once the account is saved, because the event carries the generated id.
2. **The handler-save rule looks one call deeper.** `DomainEventHandlersDoNotSave` follows seven calls by
   default instead of six (`DomainEventHandlerSaveTestsBase.cs`) and also treats the framework's
   internal `UnitOfWorkSaver` as a place that saves (`ArchitectureRules.DomainEventHandlerSaves.cs`),
   because `DbContextFactory` now hands its saves to that class.

## Revision (2026-12-24): the saver's tenant in a handler's scope
MMCA.Common v1.354.0. Storage, order, retry and delivery are unchanged. What changed is what a handler's own scope
knows during an in-process dispatch.

1. **The need.** Handlers are singletons, so one that needs a scoped service opens a scope from the root factory. The
   outbox processor restored the row's origin for such a scope. The in-process dispatch did not: during a web
   request the handler's scope had no tenant and a new correlation id, so one handler worked differently on the two
   paths of this record.
2. **The rule.** Both dispatch paths publish the origin of the scope that saved for as long as the handlers run
   (`InProcessDispatch.DispatchBackedAsync` and `DispatchUnbackedAsync`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`, through `AmbientOrigin.PublishSaver`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). It holds with the outbox on or
   off, for a dispatch deferred to a commit, and for `InProcessEventBus`. The origin is read once per save
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`) or per published batch
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`), and is the one the outbox rows carry.
3. **The user.** During a web request no user is published, so the handler's scope reads the request's own principal
   with every claim. Inside a background delivery the user of the scope that saved is published too
   (`AmbientOrigin.cs`).
4. **The limit.** The scope's tenant is fixed: a handler that works for another tenant, or for all, opens its scope with
   `CreateTenantScope`. [ADR-073](073-multi-tenancy-model.md) owns that rule.
5. Anchors of the processing-delay and refused-row entries are refreshed.

## Revision (2027-01-01)
Re-verified against current source. The dual-dispatch decision, the lease, the retry curve, the dead-letter
state and every default are unchanged. The Decision and the Trade-offs above are made more exact, and two
statements of the Revision (2026-08-26) are marked as no longer current. The earlier sections stay as written.

1. **Which events get a row, and which are dispatched in-process.** Decision items 1 and 2 now carry the rules
   of the Revision (2026-07-19) item 1, the Revision (2026-12-01) and
   [ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md), as `CaptureEventsAndPersistToOutbox` and
   `NeedsOutboxRow` apply them
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
   Without outbox rows, integration events are dispatched in-process too, because nothing else would deliver
   them.
2. **`Outbox:MaxRetries` counts the processor's attempts.** `ApplyDeliveryFailure` adds one to `RetryCount`
   for each delivery that fails in the processor and dead-letters the row once the count reaches `MaxRetries`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`).
   For a row that only the processor delivers, the default of 5 means one first attempt and four retries. For a
   row that was dispatched in-process first, a local event or one from `InProcessEventBus`, a failed dispatch
   only releases the lease (`OutboxFinalizer.ReleaseLeaseAsync`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxFinalizer.cs`) and is
   not counted, so the processor retries it up to five times after that first delivery.
3. **A hold stops the processor.** `OutboxProcessor` passes `BackgroundWorkGate` for
   `BackgroundWorkKinds.Outbox` before every cycle
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`).
   `OutboxCleanupService` overrides `WorkHold`, so it waits on the kind `Sweeps`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`).
   In-process dispatch is not held. [ADR-151](151-holding-background-work-back-after-a-restore.md) owns the
   design.
4. **The inbox setting wins only on a broker transport.** The Revision (2026-08-26) item 5 says an explicit
   `MessageBus:EnableInbox` wins in both directions. That holds for a broker provider. On `InProcess` the
   setting is ignored and the inbox is off, because that provider wires none (`IsInboxEnabled` in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`).
5. **The inbox no longer stages a row for every handler.** The same item describes `TryBeginAsync`,
   `CompleteAsync` and the abandoning of a staged row. `IInboxStore` now has `GetProcessedConsumersAsync` and
   `RecordAsync`, keyed per handler
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs`). A handler built on
   `ScopedIntegrationEventHandlerBase` stages its row in its own scope, so the first save there commits
   the row with the handler's writes when those go to the database the inbox lives in
   (`Outbox:DataSource` and `Outbox:DatabaseName`). When the scope also writes to another database, each
   database has its own transaction and the one that holds the row commits last, so a crash in between delivers
   the message to that handler again
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxRecorder.cs`). For any other
   handler, or one that never saves in that scope, the row is written after the handler returns, so a crash
   between the two also delivers the message again (`EfInboxStore.cs`). In these cases the window that item
   calls closed is open. Handlers must be idempotent.
   [ADR-021](021-consumer-inbox-idempotency.md) owns the inbox contract.
