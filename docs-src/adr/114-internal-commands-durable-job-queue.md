# ADR-114: Internal Commands, a Job Queue Built on the Outbox's Machinery

## Status
Accepted (2026-09-09). Rides the outbox machinery of
[ADR-003](003-outbox-dual-dispatch.md) without extending it. Revised 2026-09-19 (three corrections
to match the code: a schedule outside a transaction signals the processor only when the row is
already due, context restoration moved to the shared `AmbientOrigin` helper, and the queue's polling
interval matches the outbox default, with the difference coming from deployed configuration).
Revised 2026-10-01 (a schedule outside a transaction now signals the processor whether or not the row
is due, and the two processors share one polling implementation; see Revision below).
Revised 2026-10-06: a schedule enrolled in a transaction now owes a processor wake that the unit of
work releases once after a successful commit and drops on rollback.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: Decision 2 now records that the transactional execution path saves a
still-enrolled command row just before the commit when no later save follows, and live anchors
were refreshed.
Revised 2026-10-26: live anchors refreshed (the `ICurrentUserService` decoration and the deployed
polling settings), and Related now links ADR-135, noting that the queue sits outside the
shared keyspaces that record namespaces.
Revised 2026-10-28: anchors refreshed after the infra/main.bicep edits that moved the deployed
polling settings in ADC and Store.
Revised 2026-11-12: a command type can be drained by a dedicated lane instead of the shared loop (one
lane exists, for webhook deliveries), process timeouts are internal commands, and anchors into
`InternalCommandProcessor.cs` were refreshed; see Revision below.
Revised 2026-11-23: Decision 5 now records that the queue's `ProcessingDelaySeconds` default of 0
matches the outbox's (only `MaxRetryBackoffSeconds` differs) and lists `DeadLetterRetentionDays`,
the smart-wait wording matches source, and anchors were refreshed.
Revised 2026-12-03 (MMCA.Common v1.331.0): a command type can register a dead-letter callback,
`IInternalCommandDeadLetterHandler<TCommand>`, run best-effort after the dead-letter stamp, and the
push-notification page delivery uses it to mark its notification `Failed`; see Decision 5 and the
Revision (2026-12-03).
Revised 2026-12-06: live anchors refreshed after the MMCA.Common source and the ADC and Store
`infra/main.bicep` edits that moved them; behavior, defaults and deployed intervals unchanged.
Revised 2026-12-08: anchors refreshed after the MMCA.Common split of `OutboxProcessor` and
`ApplicationDbContext` into partial files and the ADC `infra/main.bicep` edits; behavior, defaults
and deployed intervals unchanged.
Revised 2026-12-18: when origin signing is configured a row's captured identity is verified before it
is restored, and under an enforced configuration a command whose origin is refused runs with no user
and no tenant ([ADR-150](150-authenticated-origin-on-background-hops.md)), a view-as capture is restored as
view-as, and Decision 1 lists the current decorator chain, applied by the framework's own helper.
Revised 2026-12-24 (MMCA.Common v1.353.0): the shared loop and a dedicated lane read their due rows
through one method, and the explicit commit that skipped the pre-commit flush is gone; see Revision
(2026-12-24).
Revised 2026-12-25 (MMCA.Common v1.356.0): a process timeout can be armed in the data source that owns its
process (Decision, "Process timeouts are internal commands").
Revised 2027-01-01 (MMCA.Common v1.364.0): a host can give any command a lane of its own, and a row
records the UI culture of its request; see Revision (2027-01-01); the record now names the hold on
background work that can pause the queue ([ADR-151](151-holding-background-work-back-after-a-restore.md))
and the owner-routed `ScheduleForAsync<TOwner>`.

## Context
The framework has had two ways to move work off the request thread and neither of them is a job
queue.

The **transactional outbox** ([ADR-003](003-outbox-dual-dispatch.md)) carries *events*.
`OutboxMessage`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`) is
written by the domain-event interceptor inside the same transaction as the aggregate change, and
`OutboxProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`)
drains one table per relational source with a claim lease, exponential backoff, dead-lettering and
OpenTelemetry instrumentation. It answers "this happened, tell whoever cares". It does not answer
"do this later", and bending it to do so means expressing an instruction as an event, which is
exactly the modelling mistake [ADR-007](007-grpc-extraction.md) and
[ADR-008](008-service-extraction-topology.md) spend their length avoiding.

The **recurring scheduler** ([ADR-074](074-recurring-job-scheduler.md)) carries *cron occurrences*.
`IScheduledJob`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IScheduledJob.cs`) plus
`ScheduledJobEntry`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs`) hold one
row per registered job in the `Default` source only, and a missed occurrence is deliberately not
replayed. That is right for "sweep the audit trail nightly" and wrong for "send this one order its
receipt", which is a single unit of work bound to a single aggregate, must not be lost, and must not
fire until the order actually commits.

So the gap is specific: a handler that wants a side effect to happen **after** its transaction
commits has, today, either a fire-and-forget `Task` (lost on a crash, invisible to operations) or a
hand-rolled table per feature. Templated email, outbound webhooks, tenant provisioning, saga
timeouts and an operations console all need the same primitive underneath, so building it once and
building it on the machinery already proven in production is the cheaper path than five bespoke
tables.

Three off-the-shelf options were weighed and rejected; the reasoning is in the Rationale below.

## Decision
**Deferred work is an ordinary CQRS command, scheduled into a per-source `InternalCommands` table
and executed later through the normal decorator pipeline.**

Five parts carry that.

**1. The contract is the one that already exists.** `IInternalCommand`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommand.cs`) is a
marker deriving from `ICommand<Result>` and nothing else. A command that opts in keeps its ordinary
`ICommandHandler<TCommand, Result>`; there is deliberately no second handler contract, because the
whole point is that a deferred execution IS the inline execution, run later. `InternalCommandDispatcher`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs`)
resolves the CLOSED `ICommandHandler<TCommand, Result>` from the execution scope, so what comes back
is already wrapped in the profiling layer (outermost, only where the host opted in with
`AddApplicationProfiling`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Profiling.cs`), the view-as check,
the feature gate, the authorization check, logging, cache
invalidation (only where the host opted in with `AddQueryCaching`), validation, the timeout budget
and the transaction
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`, applied by the
framework's own `TryDecorateWith`, `MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`). That is
[ADR-014](014-cqrs-decorator-pipeline.md)'s order, the same chain an inline command runs through.

**2. Scheduling rides the caller's unit of work.** `IInternalCommandScheduler`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs`)
exposes `ScheduleAsync(command, runAt)` and a `TimeSpan delay` overload, both returning
`Result<Guid>`. They write to the one source the queue's settings name. In a host with a database per
module, the two `ScheduleForAsync<TOwner>` overloads write instead to the data source that owns
`TOwner`, so the row commits with that entity's change; an owner no data source registers returns the
failure `InternalCommands.UnknownOwner`. The implementation
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`)
adds the row to the context handed back by the scope's own `IDbContextFactory`,
which is the same instance the calling handler's repositories use for that source. With a transaction active it
enrolls the row and records an owed processor wake against that context instead of signalling
(`EnrolledCommandWake.Defer`), so the caller's commit persists the row and a rollback erases
it. The caller's next save writes the enrolled row; when no save follows, the transactional
execution path saves it just before the commit
(`TransactionRunner.FlushEnrolledCommandsBeforeCommitAsync`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/TransactionRunner.cs`), and that flush refuses to commit, throwing so the unit rolls back, if
anything other than added `InternalCommandMessage` rows is still unsaved. `ExecuteInTransactionAsync` is
the only way to open a transaction on the unit of work
([ADR-107](107-transaction-execution-contract.md)), so no commit skips the flush. The unit of work releases the
owed wake once, after a successful commit, and drops it on rollback (`EnrolledCommandWake.Drop`, inside `DropDeferredWork`), with the wake
itself kept in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/EnrolledCommandWake.cs`.
With no transaction active it saves immediately (`InternalCommandScheduler.cs`) and signals the processor
whether or not the row is due yet
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`):
a due row runs on the wake, and a future-dated row re-arms the processor's smart wait until just
after its `ScheduledOn` plus `ProcessingDelaySeconds` (a 50 ms readiness margin), capped at the
polling interval; only a row already due but left for a later cycle waits the one-second floor
(the processor hands its loop to `PollingLoop.RunAsync` at `InternalCommandProcessor.cs`, which
calls `PollingLoop.ComputeWaitTime`; the margin is `ReadinessMargin` and the floor `MinimumWait`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`). That is the
outbox's atomicity guarantee applied to an instruction instead of an event: a transaction that
aborts schedules nothing.

**3. One table per relational source, mapped unconditionally.** `InternalCommandMessage`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs`)
is configured in `ApplicationDbContext.ConfigureInternalCommands`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`)
alongside the outbox and inbox, with three filtered indexes for the poll, the retention sweep and the
dead-letter view. It takes the engine the model is being built for and runs its partial-index
predicates through the same `QuoteColumn`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`)
and `IncludeColumns`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`)
helpers [ADR-113](113-postgresql-as-a-first-class-engine.md) introduced for the outbox, so PostgreSQL
gets double-quoted identifiers while every other engine keeps the bracketed literal it has always
produced. `PostgreSQLDbContext` calls `base.OnModelCreating`, so the fourth engine needs no
registration of its own. Cosmos ignores the entity, exactly as it ignores the outbox
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs`).
The mapping is NOT gated on `InternalCommands:Enabled`, unlike the scheduler's job table: a row must
be able to commit in the same transaction as the aggregate change, a transaction does not span
databases, and a flag that changed the schema would make enabling the queue a migration rather than a
deployment decision.

**4. Execution restores the caller's context.** The row captures the scheduling user id, roles, permission
claims (`InternalCommandMessage.UserPermissions`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs`),
tenant, correlation id and UI culture. The culture is set by the processor around the run
(`InternalCommandMessage.UiCulture`, null for background work, which then runs in the processor's own
culture), so a mail composed for the caller is in the caller's language. The processor does not restore
the rest of that context itself: before the dispatcher runs it
calls the shared `AmbientOrigin.RestoreRow`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`, called at
`InternalCommandProcessor.cs`), which the outbox processor also calls. When origin signing is configured (a
key is set and the mode is not `Off`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), `RestoreRow`
verifies the row's captured origin; otherwise it restores the origin unchecked. Either way it ends in
`AmbientOrigin.Restore` (`AmbientOrigin.cs`), the helper every background hop ends in, so every hop restores
the same shape. Only an enforced `MessageBus:OriginSigning` refuses an origin; the default `Permissive` mode
restores one that fails the check and logs a Warning (`OriginSigner.cs`). A row whose origin is refused still
runs, but with no user, roles, permissions or tenant, keeping only its correlation id (`AmbientOrigin.cs`).
[ADR-150](150-authenticated-origin-on-background-hops.md) owns the modes and the rollout. `Restore` sets the
tenant first, then rebuilds a `ClaimsPrincipal` carrying the `sub` claim, one role claim per stored role and
one `AuthClaimTypes.Permission` claim per captured permission (`AmbientOrigin.BuildPrincipal`,
`AmbientOrigin.cs`; the processor passes `row.UserPermissions` in `InternalCommandProcessor.cs`). A capture
taken from a view-as caller also gets its view-as claims back
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs`), so the deferred command is
refused as the inline one would be ([ADR-137](137-read-only-view-as-support-access.md)). `Restore` hands the
principal to `ScopedUserOverride`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ScopedUserOverride.cs`), a scoped carrier read by
`ImpersonatingCurrentUserService`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ImpersonatingCurrentUserService.cs`), which
decorates whatever `ICurrentUserService` the host registered
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). With no override set every
member reads straight through, so an HTTP request behaves exactly as before.

**5. Failure policy: the outbox's, with one deliberate divergence.** `InternalCommandProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`)
claims the due prefix of each batch with a lease token
(`ClaimDueAsync`), executes each row in a fresh DI scope, and stamps the outcome through a
set-based update guarded by that token (`StampAsync`) so a replica whose lease expired
mid-execution silently drops its stale outcome. A `Result.Failure` and a thrown exception are the
same operational fact and both consume an attempt; the backoff is
`RetryBackoffBaseSeconds * 2^(attempts-1)` with jitter in `[0.8, 1.2]`, capped at
`MaxRetryBackoffSeconds` (`ComputeRetryBackoffSeconds`, delegating to the shared
`PollingLoop.ComputeRetryBackoffSeconds` in 
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`). A failure whose
error states `RetryAfter` waits at least that long, up to one day (Common v1.357.0). A
payload that no longer deserializes is dead-lettered on the first attempt as `payload_invalid`, because retrying cannot change the stored bytes. The divergence: an unresolvable
command type (`type_unresolvable`) and a missing handler registration (`handler_missing`) are terminal on the FIRST attempt, where the outbox
retries an unresolvable type once. An outbox row's type may live in an assembly that has simply not
loaded yet; a queue row can only run on a host that registers a handler for it, and a host that
cannot name the type has no such handler, so retrying would burn the attempt budget waiting for a
fact that will not change.

Settings live under `InternalCommands`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs`)
and mirror `OutboxSettings` where the semantics match: `BatchSize` 50, `MaxAttempts` 5, `ProcessingDelaySeconds` 0 (the same default as the outbox's, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`),
`LeaseSeconds` 300, `RetryBackoffBaseSeconds` 10, `RetentionDays` 7,
`DeadLetterRetentionDays` 0, which falls back to `RetentionDays` (mirroring
`OutboxSettings.cs`), and `CleanupIntervalHours` 6. One value deliberately differs.
`MaxRetryBackoffSeconds` (600) is a separate ceiling rather than the lease, because a job
queue wants a long lease for slow handlers and a short ceiling on how long a transient failure parks
a command, where the outbox caps its backoff at `LeaseSeconds` and gets one number for both
(`OutboxProcessor.Retry.cs`).

`IInternalCommandAdministration`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandAdministration.cs`)
mirrors `IOutboxAdministration`: count pending, list dead letters, requeue, purge completed. A
requeue keeps `LastError` on purpose, because the reason a command failed is the first thing anyone
asks after a requeue.

**Dead-letter callbacks.** A dead-lettered row is not the end of the story for the feature that
scheduled it: an aggregate the command was driving would otherwise wait forever. A command type may
therefore register `IInternalCommandDeadLetterHandler<TCommand>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs`), an optional
extension point with any number of registrations. Each receives the deserialized command and an
`InternalCommandDeadLetterNotice` carrying the row id, the machine-readable reason (the value the
dead-letter counter is tagged with), the stored error and the attempt count
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandDeadLetterNotice.cs`). The processor runs the callbacks only
after the dead-letter stamp matched under this replica's claim, and only for a row whose payload still
deserializes, so a replica that lost its lease runs none and a `payload_invalid` or
`type_unresolvable` row has no typed command to hand over
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`).
They run in a fresh DI scope with the scheduling user, tenant and correlation id restored through
`AmbientOrigin.RestoreRow`, as the command itself ran (so a row whose origin is refused runs its
callbacks with no user and no tenant, Decision 4), but not through the command pipeline and not in the
stamp's transaction. They are best-effort: a failing callback is logged and never
retried, and one that throws does not stop the others (the per-callback isolation at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs`; `IInternalCommandDeadLetterHandler.cs`), so a callback must be idempotent and cheap and must not schedule work to make up for the
abandoned command. A requeue runs the command again and does not undo what a callback recorded; the
command's own handler decides whether to restore the earlier state (`IInternalCommandDeadLetterHandler.cs`). The framework's one
adopter is the push-notification page delivery:
`DeliverPushNotificationPageDeadLetterHandler` marks the notification `Failed` when a delivery page
dead-letters, so it does not stay `Pending` forever, and a requeue resumes the walk from the page's
cursor while the notification stays `Failed`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs`; registered at `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).

**Dedicated lanes.** The shared processor is not necessarily the only drainer: a command type can be
drained by a dedicated lane instead of the shared loop. A lane is an `InternalCommandLaneProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.cs`)
built from an `InternalCommandLane` record naming the lane, the stored command type it claims, a
receiver key, a concurrency and a batch start budget
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLane.cs`).
A host has as many lanes as it registers, each for one command type. The framework brings one, for
webhook deliveries: `WebhookDeliveryLane`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookDeliveryLane.cs`), registered only
when `Webhooks:Enabled` and `InternalCommands:Enabled` are both true. A host adds others with
`AddInternalCommandLane<TCommand>(configuration, laneName)`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`): its rows run one at a
time, oldest first, on the queue's own settings, with no receiver cooldown. It is meant for a command that
is queued in bulk, such as one mail per invitee: MMCA.ADC gives its invitations a lane, so a password
reset asked for afterwards does not wait behind a whole roster. Each lane registers one
`InternalCommandLaneOwnership` record (lane name and stored command type,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneOwnership.cs`)
together with its hosted service, and only where the host drains the queue; a second lane for the same
command registers nothing, and a lane name used for another command is refused at start. The shared
processor reads those records once, on its first cycle (`InternalCommandProcessor.CommandTypes.cs`). Both loops read their due rows
through one method, `ReadDueRowsAsync` (`InternalCommandProcessor.DueRows.cs`), which holds the pending
predicate, the order, the backlog count, the oldest-due gauge and the split into rows due now and
rows that only inform the wait. Each caller passes only its own slice of the command types. In a host that registers
no lane, and while nothing is held, the shared loop's slice filters nothing and its fetch and backlog count are the pending
predicate alone; its behaviour, queries and
metrics are those described above. With lanes registered each of the two queries gains exactly one
predicate, which leaves out the command types that have a lane (`InternalCommandProcessor.CommandTypes.cs`). A hold
adds one more, described under "A hold pauses the queue" below. A lane row is an ordinary
`InternalCommandMessage` row in the same table, so the lane brought no schema change and the
unconditional mapping of Decision 3 stands. The lane reuses the shared row runner rather than a copy
of it: it owns a not-started `InternalCommandProcessor` (`InternalCommandLaneProcessor.cs`, constructed in `InternalCommandLaneOwnership.Register`), and calls that processor's `ReadDueRowsAsync` with its own
command type as the slice (`InternalCommandLaneProcessor.cs`), then its `ClaimDueAsync`,
`RenewClaimAsync`, `ExecuteClaimedAsync` and `RecordFailedAttemptAsync`
(`InternalCommandLaneProcessor.cs`), which the processor exposes as
internal members (`InternalCommandProcessor.cs`) along with its
`Settings`. Retry, backoff, `MaxAttempts`, dead-lettering and requeue therefore run through
the same code for a lane row as for a shared row. What differs is what counts as an attempt: while a
receiver cools down the lane charges each of its due rows one failed attempt without running the
handler (`InternalCommandLaneProcessor.cs`), so a lane row can reach `MaxAttempts` and
dead-letter on fewer real sends than a shared row gets runs
([ADR-142](142-outbound-webhooks-and-delivery-lane.md)). The one addition to the row runner is an optional observer on
`ExecuteClaimedAsync` (`InternalCommandProcessor.cs`), invoked just before a failed attempt is recorded, which the shared
loop never passes and the lane uses to cool a failing receiver down (`ReceiverCooldowns.cs`). One
`Signal()` wakes every loop: the framework signal keeps one more wake per lane, which exists only once
that lane creates it (`InternalCommandSignal.cs`), so none steals another's permit. The
lane reports on the same `MMCA.Common.InternalCommands` meter through its own
`internal_commands.lane.*` instruments tagged by `lane` (`InternalCommandMetrics.cs`). The lane's own rules (concurrency, the per-receiver cooldown, the batch start
budget) are recorded in [ADR-142](142-outbound-webhooks-and-delivery-lane.md).

**A hold pauses the queue.** While the host's `IBackgroundWorkHold` holds `InternalCommands`, the shared
loop and every lane wait before each cycle, claim nothing and use no attempt, and ask again every five
seconds (`BackgroundWorkGate`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/BackgroundWorkGate.cs`). Only the
command types the hold allows still run: the shared loop narrows its fetch and its backlog count to them
(`SliceFor`, `InternalCommandProcessor.CommandTypes.cs`), and a lane runs when its own type is allowed
(`InternalCommandLaneProcessor.Hold.cs`). Scheduling is not held, and pending unsigned rows are signed only
after the hold. The retention sweep asks the same hold, under the kind `Sweeps`
(`InternalCommandCleanupService.WorkHold`). Nothing is held by default;
[ADR-151](151-holding-background-work-back-after-a-restore.md) owns the design.

**Process timeouts are internal commands.** A process manager's timeout is an
`IProcessTimeoutCommand<TProcessId>`, which derives from `IInternalCommand`
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/IProcessTimeoutCommand.cs`).
`ProcessTimeoutScheduler` arms it with one `IInternalCommandScheduler` call, `ScheduleAsync` from `ArmAsync`
or `ScheduleForAsync<TOwner>` from `ArmForAsync`, which writes the row to the data source that owns `TOwner`, at the
injected clock's now plus the delay, refusing a delay that is not strictly positive
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs`), and a consumer handles it with a subclass of `ProcessTimeoutHandlerBase`, an ordinary
`ICommandHandler<TCommand, Result>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs`). A timeout therefore rides this queue's scheduling, decorator pipeline and failure policy
unchanged; the process manager primitive is [ADR-143](143-process-manager-primitive.md).

## Rationale
Four alternatives were weighed, and each one gave up the atomicity guarantee or duplicated a
vocabulary the framework already owns:

**Hangfire.** It is the obvious answer and it brings its own storage, its own dashboard and its own
serialization. All three are the problem. Its storage is a separate set of tables with its own
connection, so a job enqueued inside a handler cannot commit atomically with the aggregate change
that justified it, which is precisely the guarantee this record exists to provide. Its dashboard and
its `IJobFilter` pipeline duplicate, in a second vocabulary, the operator surface and the decorator
pipeline the framework already has. And it executes a serialized method invocation, not a command,
so nothing it runs passes through feature gating, authorization, validation or the transaction
decorator without being taught to.

**Quartz.NET.** A stronger scheduler than the framework's own (calendars, misfire policies,
clustering) and a weaker fit for this problem. It is built around recurring triggers, and the
framework already has that shape in `IScheduledJob`. Its `AdoJobStore` is again a separate schema
with no way to enlist in the caller's transaction, and adopting it would mean running two schedulers
with two configuration surfaces to gain a feature set (cron calendars) nobody has asked for.

**A cloud queue (Azure Storage Queues, Service Bus).** The right answer once the work must cross a
process boundary or survive the database being unavailable, and the wrong first step. It reintroduces
the dual-write problem the outbox was adopted to solve, because a message put on a queue cannot roll
back with the transaction; the standard fix is to write an outbox row that a processor forwards to
the queue, which is this design plus one hop. It also adds an infrastructure dependency and a cost
line to every consumer, including MMCA.Helpdesk, whose whole premise is running with nothing but a
database.

**Extending the outbox to carry commands.** Tempting, since the machinery is exactly what is wanted.
Rejected because the two rows want different columns (a scheduled instant, an attempt budget, a
captured principal), different indexes, different retention and different terminal semantics for an
unresolvable type, and because the outbox's poll predicate is the hottest query the framework issues.
Widening it to serve a second workload would have made every outbox change a job-queue change. The
duplication is bounded and deliberate: the two processors share the loop mechanics (the main loop
with its smart wait, the per-source drain and the retry backoff) through the internal `PollingLoop`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`), while
each keeps its own tables, queries, logging, metrics and activities, and `ScheduledJobRunner` still
borrows the claim-lease idiom without borrowing the code.

## Trade-offs

**Consumers take one migration per relational data source.** The table is in the model of every
relational source (SQL Server, PostgreSQL and SQLite after
[ADR-113](113-postgresql-as-a-first-class-engine.md)), so a consumer bumping to this version runs
`dotnet ef migrations add AddInternalCommands` per source and applies it before deploying. That is
the cost of the atomicity guarantee, and it is paid once.

**Execution is at-least-once, and handlers must be idempotent.** A replica that dies after its
handler committed and before the row was stamped releases the row when its lease expires and the
command runs again. This is the same contract the outbox already places on event handlers, so it is
not a new obligation for anyone already using the framework, but it is now an obligation on ordinary
commands too, which previously only ever ran once per request.

**A scheduled command runs with the scheduling user's authority, not the executing host's.**
That is what makes an `IRequiresPermission` command schedulable at all, and it means the row is a
durable record of an authorization decision. If the user's roles change between scheduling and
execution, the stored roles win. That is deliberate (the decision was taken when the work was
requested). The stored authority counts only while the row's origin is accepted: a row whose origin
is refused runs with no user and no tenant (Decision 4,
[ADR-150](150-authenticated-origin-on-background-hops.md)). The durable record is also why the row is subject to the same retention discipline as the outbox: the
sweep (`InternalCommandCleanupService`) is the retention policy, and the payload can carry personal
data ([ADR-003](003-outbox-dual-dispatch.md) / [ADR-005](005-soft-delete-vs-erasure.md)).

**A command scheduled inside a transaction is woken at the commit, and the polling interval is the
fallback.** The enrolled row raises no signal at enrollment, because a signal before the commit only
buys a poll against a transaction that has not committed; the wake is owed instead and released once
after the commit succeeds (Decision 2). Anything that wake does not reach is discovered by the next
poll. `InternalCommands:PollingIntervalSeconds` ships at 2
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs`),
which is the same default `OutboxSettings` ships
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`),
so the divergence is a deployment decision rather than a framework one: ADC and Store both run the
queue at 60 seconds (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) while
pushing the outbox to 300 (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
A host that raises the interval to cut idle polling accepts that much latency on any
transaction-scheduled work the post-commit wake does not reach.

**Two poll loops, not one.** A host now runs the outbox processor and the queue processor side by
side, each with its own signal instance so a burst of schedules cannot consume the outbox's single
pending wake-up. Both poll spans are suppressed from telemetry export by the same Aspire processor
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs`), and the
queue's metrics land on their own `MMCA.Common.InternalCommands` meter
(`.../Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`). A host runs one more
loop beside these two for each dedicated lane it registers (see "Dedicated lanes" above and
[ADR-142](142-outbound-webhooks-and-delivery-lane.md)).

**What this unlocks.** Templated email, outbound webhooks with retry, tenant provisioning, saga
timeouts and an operations console over deferred work now share one durable substrate with one
retry policy, one dead-letter story and one operator surface, instead of a table and a poll loop per
feature.

## Revision (2026-10-01)
Two statements no longer matched the code. First, a schedule made outside a transaction now saves
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`)
and then signals the processor whether or not the row is due (`InternalCommandScheduler.cs`); the earlier
due-only guard is gone, so a future-dated row re-arms the processor's smart wait on its `ScheduledOn` instead
of being learned only at the next polling interval. Rows enrolled in a transaction still raise no signal.
Second, the outbox and queue processors now share an implementation of their loop mechanics, the internal
`PollingLoop` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`), used
at `OutboxProcessor.cs` and `InternalCommandProcessor.cs`; the queries, telemetry names and failure policy
stay per-processor, so the decision to keep the two tables separate is unchanged. Decision 5 also now names
the third first-attempt terminal case, an undeserializable payload (`InternalCommandProcessor.cs`).

## Revision (2026-10-06)
- A schedule enrolled in a transaction no longer leaves the row to the next poll. The scheduler
  records an owed wake (`InternalCommandScheduler.cs`, `EnrolledCommandWake.cs`), which the
  unit of work releases once after a successful commit (`DbContextFactory.cs`) and
  drops on rollback (`DbContextFactory.cs`). Decision 2 and the transaction-latency trade-off
  were reworded to match; the 2026-10-01 statement that enrolled rows raise no signal
  is superseded.
- The trade-off now cites the Store deployment alongside ADC for the 60-second queue and 300-second
  outbox intervals (`MMCA.Store/infra/main.bicep`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the five parts, every `InternalCommandsSettings` default
(`BatchSize` 50, `MaxAttempts` 5, `PollingIntervalSeconds` 2, `ProcessingDelaySeconds` 0, `LeaseSeconds` 300,
`RetryBackoffBaseSeconds` 10, `MaxRetryBackoffSeconds` 600, `RetentionDays` 7, `CleanupIntervalHours` 6) and
the deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the five parts, the failure policy, the settings defaults
and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged. One behavior
was missing from Decision 2.

1. Decision 2 now states that an enrolled row does not depend on the caller saving again: when no
   save follows the schedule, the transactional execution path flushes it just before the commit
   (`FlushEnrolledCommandsBeforeCommitAsync`, called at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`, defined), and throws, rolling the unit back, if anything other than added
   `InternalCommandMessage` rows is still unsaved. The explicit `CommitTransaction` does
   not flush. The scheduler's own comment
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`)
   describes the same contract.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the five parts, the failure policy, the settings defaults
and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged, and Related
gained one record.

1. Related now links [ADR-135](135-application-namespace-keyspace-isolation.md), which owns the
   application namespace for shared keyspaces (Redis cache, lock, rate-limit, backplane, broker queue
   names). The internal-command queue is not one of them: it is a per-source database table (Decision
   3), so no internal-command code resolves the namespace.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the five parts, the failure policy, the settings defaults
and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-12)
Re-verified against current source. The decision, the five parts, the failure policy and the settings defaults
are unchanged; Decision gained two paragraphs.

1. Decision now records dedicated lanes (one exists, for webhook deliveries,
   [ADR-142](142-outbound-webhooks-and-delivery-lane.md)) and process timeouts
   ([ADR-143](143-process-manager-primitive.md)) as part of this queue.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision, the five parts, the failure policy, the dedicated lane, the
process timeouts and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged. Decision 5's settings paragraph no longer matched the code, and the smart-wait wording was
imprecise.

1. Decision 5 no longer says `ProcessingDelaySeconds` diverges from the outbox. The outbox's
   `ProcessingDelaySeconds` now has no initializer and defaults to 0
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`),
   and its documentation states that the delay does not bound the duplicate-dispatch window, so the earlier rationale (a race with an in-process fast path) is gone. The queue's
   default of 0 (`InternalCommandsSettings.cs`) is now listed among the mirrored settings, and
   `MaxRetryBackoffSeconds` is the one value that differs (the outbox caps its backoff at
   `LeaseSeconds`, `OutboxProcessor.cs`).
2. Decision 5 now lists `DeadLetterRetentionDays` (default 0, falling back to `RetentionDays`, `InternalCommandsSettings.cs`), which mirrors `OutboxSettings.DeadLetterRetentionDays`
   (`OutboxSettings.cs`).
3. Decision 2 now describes the smart wait as source computes it: a not-yet-due row waits until it
   is ready plus a 50 ms readiness margin (`PollingLoop.cs`), capped at the polling
   interval; the one-second floor applies only to a row already due but left for a
   later cycle.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The queue, its failure policy, the lanes and the settings are unchanged. One
extension point is added to Decision 5: `IInternalCommandDeadLetterHandler<TCommand>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs`),
a per-command-type callback the processor runs after a successful dead-letter stamp, in a fresh scope
with the origin restored, best-effort and never retried
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`). Push-notification page delivery registers one that marks the notification `Failed`, so a
dead-lettered page leaves a visible terminal status instead of a notification pending forever. The
path where the stamp does not match (lease lost, callback skipped) is not covered by a test.

## Revision (2026-12-06)
Re-verified against current source. The decision, the five parts, the failure policy, every
`InternalCommandsSettings` default (`BatchSize` 50, `MaxAttempts` 5, `PollingIntervalSeconds` 2,
`ProcessingDelaySeconds` 0, `LeaseSeconds` 300, `RetryBackoffBaseSeconds` 10, `MaxRetryBackoffSeconds` 600,
`RetentionDays` 7, `DeadLetterRetentionDays` 0, `CleanupIntervalHours` 6), the dedicated lane, the process
timeouts, the dead-letter callbacks and the deployed 60-second queue and 300-second outbox intervals in ADC
and Store are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the failure policy, the outbox backoff cap at
`LeaseSeconds` and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged. What moved is where the code lives: `OutboxProcessor` is now a partial class split across
`OutboxProcessor.cs` and per-concern partial files (`.Claim`, `.Dispatch`, `.Fetch`, `.Log`,
`.Outcomes`, `.Retry`), and the framework-table mapping of `ApplicationDbContext` lives in its
partial `ApplicationDbContext.FrameworkTables.cs`. `ConfigureInternalCommands` is still a member of
`ApplicationDbContext`, so the prose names stay as written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the scheduling and commit rules, the failure
policy, every `InternalCommandsSettings` default, the dedicated lane, the process timeouts and the
deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged. What moved
is how a row's captured context is signed and restored, and how Decision 1 describes the decorator
chain.

1. **The captured identity is verified before it is restored, when origin signing is configured.** The
   processor calls
   `AmbientOrigin.RestoreRow`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`) both for
   execution and for the dead-letter callbacks
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`). With no key configured, or the mode `Off`, nothing is checked
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs`), and the default `Permissive` mode
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs`)
   restores an origin that fails the check with a Warning. Under an enforced
   `MessageBus:OriginSigning` a row whose origin is refused is not dead-lettered for it: it runs, and
   runs its dead-letter callbacks, with no user and no tenant (`AmbientOrigin.cs`).
   Decisions 4 and 5 and the scheduling-user trade-off now say so. The signing side (rows signed on
   save, and pending unsigned rows signed once per process start during the grace window, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.OriginSigning.cs`)
   is recorded in [ADR-150](150-authenticated-origin-on-background-hops.md), which owns the design.
2. **A view-as capture stays view-as.** `BuildPrincipal` restores the view-as claims along with the
   permission claims
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs`), so
   `ViewAsCommandDecorator` refuses the deferred command as it would the inline one
   ([ADR-137](137-read-only-view-as-support-access.md)).
3. **Decision 1 lists the current decorator chain.** The view-as check is outermost in the chain
   `AddApplicationDecorators` builds, cache invalidation is present only when the host opted in
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs`), a host that
   opts in with `AddApplicationProfiling` gets the profiling layer outside it, and the
   wrapping is done by the framework's own `TryDecorateWith`
   (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs`), not Scrutor.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.353.0. Scheduling, the failure policy, the settings and the table are unchanged, and a
consumer changes nothing.

1. **One read step for both loops.** The shared loop and a dedicated lane each had their own copy of the
   fetch, the backlog count, the oldest-due gauge and the due split, kept equal by hand. Both now call
   `ReadDueRowsAsync`, and each passes only the filter on command types that makes it different
   (Decision 5, Dedicated lanes).
2. **No commit without the flush.** Decision 2 noted that the explicit `CommitTransaction` did not save a
   command enrolled after the last save. That method is removed
   ([ADR-107](107-transaction-execution-contract.md)), so every transaction the unit of work opens
   saves its enrolled rows before it commits.

## Revision (2027-01-01)
MMCA.Common v1.364.0. Scheduling, the failure policy and the settings are unchanged. Every database with
the table gets one new nullable column.

1. **Lanes are open to every command.** One marker could name one command type, and the webhook lane held
   it. Each lane now carries its own ownership record, and `AddInternalCommandLane<TCommand>` is public
   (Decision 5, Dedicated lanes).
2. **A row keeps the language of its request.** An account mail for a user without a stored language was
   written in the processor's culture. The new `UiCulture` column restores the caller's (Decision 4).
3. **The hold on background work is recorded.** Decision now states what the queue, its lanes and its
   retention sweep do while `IBackgroundWorkHold` holds them
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/BackgroundWorkGate.cs`), and
   Related links [ADR-151](151-holding-background-work-back-after-a-restore.md).
4. **Owner-routed scheduling is part of Decision 2.** It named only the `ScheduleAsync` overloads; the
   `ScheduleForAsync<TOwner>` pair writes to the data source that owns `TOwner`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs`).
5. **Lane wording matches item 1 throughout.** Every lane's processor is constructed in
   `InternalCommandLaneOwnership.Register`, a host runs one extra loop per lane, and Related no longer
   calls webhook deliveries the only command type with a lane.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the claim-lease, backoff and dead-letter machinery this
record borrows as an idiom),
[ADR-014](014-cqrs-decorator-pipeline.md) (the decorator chain a deferred command runs through
unchanged),
[ADR-074](074-recurring-job-scheduler.md) (the cron scheduler this record is deliberately not),
[ADR-052](052-background-job-execution.md) (the background execution posture the processor follows),
[ADR-113](113-postgresql-as-a-first-class-engine.md) (the engine-aware index helpers the table reuses),
[ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md) (why an always-mapped table is not a
migration decision),
[ADR-135](135-application-namespace-keyspace-isolation.md) (the application namespace for shared
keyspaces, which does not reach this per-source table),
[ADR-142](142-outbound-webhooks-and-delivery-lane.md) (outbound webhooks, whose deliveries are
drained by the one dedicated lane the framework brings),
[ADR-143](143-process-manager-primitive.md) (the process-manager primitive, whose timeouts are
internal commands),
[ADR-137](137-read-only-view-as-support-access.md) (view-as access, whose read-only rule follows a
command onto the queue),
[ADR-150](150-authenticated-origin-on-background-hops.md) (the verification a row's captured origin
goes through before this queue restores it),
[ADR-151](151-holding-background-work-back-after-a-restore.md) (the hold that pauses this queue, its lanes
and its retention sweep).
