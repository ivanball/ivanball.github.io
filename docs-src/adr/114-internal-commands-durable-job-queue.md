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

## Context
The framework has had two ways to move work off the request thread and neither of them is a job
queue.

The **transactional outbox** ([ADR-003](003-outbox-dual-dispatch.md)) carries *events*.
`OutboxMessage`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:14`) is
written by the domain-event interceptor inside the same transaction as the aggregate change, and
`OutboxProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:54`)
drains one table per relational source with a claim lease, exponential backoff, dead-lettering and
OpenTelemetry instrumentation. It answers "this happened, tell whoever cares". It does not answer
"do this later", and bending it to do so means expressing an instruction as an event, which is
exactly the modelling mistake [ADR-007](007-grpc-extraction.md) and
[ADR-008](008-service-extraction-topology.md) spend their length avoiding.

The **recurring scheduler** ([ADR-074](074-recurring-job-scheduler.md)) carries *cron occurrences*.
`IScheduledJob`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IScheduledJob.cs:36`) plus
`ScheduledJobEntry`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs:21`) hold one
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
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommand.cs:39`) is a
marker deriving from `ICommand<Result>` and nothing else. A command that opts in keeps its ordinary
`ICommandHandler<TCommand, Result>`; there is deliberately no second handler contract, because the
whole point is that a deferred execution IS the inline execution, run later. `InternalCommandDispatcher`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs:141`)
resolves the CLOSED `ICommandHandler<TCommand, Result>` from the execution scope, so what comes back
is already wrapped in the profiling layer (outermost, only where the host opted in with
`AddApplicationProfiling`,
`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Profiling.cs:17`), the view-as check,
the feature gate, the authorization check, logging, cache
invalidation (only where the host opted in with `AddQueryCaching`), validation, the timeout budget
and the transaction
(`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:185-195`, applied by the
framework's own `TryDecorateWith`,
`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs:115`). That is
[ADR-014](014-cqrs-decorator-pipeline.md)'s order, the same chain an inline command runs through.

**2. Scheduling rides the caller's unit of work.** `IInternalCommandScheduler`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs:16`)
exposes `ScheduleAsync(command, runAt)` and a `TimeSpan delay` overload, both returning
`Result<Guid>`. The implementation
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs:71`)
adds the row to the context handed back by the scope's own `IDbContextFactory` (`:152`, `:155`),
which is the same instance the calling handler's repositories use. With a transaction active it
enrolls the row and records an owed processor wake against that context instead of signalling
(`EnrolledCommandWake.Defer`, `:164`), so the caller's commit persists the row and a rollback erases
it. The caller's next save writes the enrolled row; when no save follows, the transactional
execution path saves it just before the commit
(`FlushEnrolledCommandsBeforeCommitAsync`, called at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/TransactionRunner.cs:108`
and defined at `:151`), and that flush refuses to commit, throwing so the unit rolls back, if
anything other than added `InternalCommandMessage` rows is still unsaved. `ExecuteInTransactionAsync` is
the only way to open a transaction on the unit of work
([ADR-107](107-transaction-execution-contract.md)), so no commit skips the flush. The unit of work releases the
owed wake once, after a successful commit (`:117`), and drops it on rollback (`EnrolledCommandWake.Drop`
at `:247`, inside `DropDeferredWork` at `:244`), with the wake
itself kept in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/EnrolledCommandWake.cs:14`.
With no transaction active it saves immediately (`InternalCommandScheduler.cs:173`) and signals the processor
whether or not the row is due yet
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs:178`):
a due row runs on the wake, and a future-dated row re-arms the processor's smart wait until just
after its `ScheduledOn` plus `ProcessingDelaySeconds` (a 50 ms readiness margin), capped at the
polling interval; only a row already due but left for a later cycle waits the one-second floor
(the processor hands its loop to `PollingLoop.RunAsync` at `InternalCommandProcessor.cs:87`, which
calls `PollingLoop.ComputeWaitTime` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:94`, defined
at `:117`, margin and floor at `:29` and `:21`). That is the
outbox's atomicity guarantee applied to an instruction instead of an event: a transaction that
aborts schedules nothing.

**3. One table per relational source, mapped unconditionally.** `InternalCommandMessage`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs:20`)
is configured in `ApplicationDbContext.ConfigureInternalCommands`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:182`)
alongside the outbox and inbox, with three filtered indexes for the poll, the retention sweep and the
dead-letter view. It takes the engine the model is being built for and runs its partial-index
predicates through the same `QuoteColumn`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:22`)
and `IncludeColumns`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:46`)
helpers [ADR-113](113-postgresql-as-a-first-class-engine.md) introduced for the outbox, so PostgreSQL
gets double-quoted identifiers while every other engine keeps the bracketed literal it has always
produced. `PostgreSQLDbContext` calls `base.OnModelCreating`, so the fourth engine needs no
registration of its own. Cosmos ignores the entity, exactly as it ignores the outbox
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:127`).
The mapping is NOT gated on `InternalCommands:Enabled`, unlike the scheduler's job table: a row must
be able to commit in the same transaction as the aggregate change, a transaction does not span
databases, and a flag that changed the schema would make enabling the queue a migration rather than a
deployment decision.

**4. Execution restores the caller's context.** The row captures the scheduling user id, roles,
permission claims (`InternalCommandMessage.UserPermissions`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandMessage.cs:147`),
tenant and correlation id. The processor does not restore that context itself: before the dispatcher
runs it calls the shared `AmbientOrigin.RestoreRow`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs:285`, called at
`InternalCommandProcessor.cs:444`), which the outbox processor also calls. When origin
signing is configured (a key is set and the mode is not `Off`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:65`),
`RestoreRow` verifies the row's captured origin; otherwise it restores the origin unchecked. Either
way it ends in `AmbientOrigin.Restore` (`AmbientOrigin.cs:218`), the helper every background hop ends
in, so every hop restores the same shape. Only an enforced `MessageBus:OriginSigning` refuses an
origin; the default `Permissive` mode restores one that fails the check and logs a Warning
(`OriginSigner.cs:119-128`). A row whose origin is refused still runs, but with no user, roles,
permissions or tenant, keeping only its correlation id (`AmbientOrigin.cs:300-306`).
[ADR-150](150-authenticated-origin-on-background-hops.md) owns the modes and the rollout. `Restore` sets the
tenant first, then rebuilds a `ClaimsPrincipal` carrying the `sub` claim, one role claim per stored role and one
`AuthClaimTypes.Permission` claim per captured permission (`AmbientOrigin.BuildPrincipal`,
`AmbientOrigin.cs:141`, permissions added at `:166`; the processor passes `row.UserPermissions` at
`InternalCommandProcessor.cs:448`). A capture taken from a view-as caller also gets its view-as claims
back (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs:192-201`), so the
deferred command is refused as the inline one would be
([ADR-137](137-read-only-view-as-support-access.md)). `Restore` hands the principal to `ScopedUserOverride`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ScopedUserOverride.cs:28`), a scoped
carrier read by `ImpersonatingCurrentUserService`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ImpersonatingCurrentUserService.cs:22`),
which decorates whatever `ICurrentUserService` the host registered
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:330`). With no override
set every member reads straight through, so an HTTP request behaves exactly as before.

**5. Failure policy: the outbox's, with one deliberate divergence.** `InternalCommandProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs:44`)
claims the due prefix of each batch with a lease token
(`ClaimDueAsync`, `:227`), executes each row in a fresh DI scope, and stamps the outcome through a
set-based update guarded by that token (`StampAsync`, `:641`) so a replica whose lease expired
mid-execution silently drops its stale outcome. A `Result.Failure` and a thrown exception are the
same operational fact and both consume an attempt; the backoff is
`RetryBackoffBaseSeconds * 2^(attempts-1)` with jitter in `[0.8, 1.2]`, capped at
`MaxRetryBackoffSeconds` (`ComputeRetryBackoffSeconds`, `:670`, delegating at `:671` to the shared
`PollingLoop.ComputeRetryBackoffSeconds` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:197`). A
payload that no longer deserializes is dead-lettered on the first attempt as `payload_invalid`
(`:321`), because retrying cannot change the stored bytes. The divergence: an unresolvable
command type (`type_unresolvable`, `:334`) and a missing handler registration (`handler_missing`,
`:356`) are terminal on the FIRST attempt, where the outbox
retries an unresolvable type once. An outbox row's type may live in an assembly that has simply not
loaded yet; a queue row can only run on a host that registers a handler for it, and a host that
cannot name the type has no such handler, so retrying would burn the attempt budget waiting for a
fact that will not change.

Settings live under `InternalCommands`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs:15`)
and mirror `OutboxSettings` where the semantics match: `BatchSize` 50 (`:31`), `MaxAttempts` 5
(`:41`), `ProcessingDelaySeconds` 0 (`:60`, the same default as the outbox's,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:50`),
`LeaseSeconds` 300 (`:71`), `RetryBackoffBaseSeconds` 10 (`:80`), `RetentionDays` 7 (`:96`),
`DeadLetterRetentionDays` 0, which falls back to `RetentionDays` (`:104`, mirroring
`OutboxSettings.cs:130`), and `CleanupIntervalHours` 6 (`:111`). One value deliberately differs.
`MaxRetryBackoffSeconds` (600, `:89`) is a separate ceiling rather than the lease, because a job
queue wants a long lease for slow handlers and a short ceiling on how long a transient failure parks
a command, where the outbox caps its backoff at `LeaseSeconds` and gets one number for both
(`OutboxProcessor.Retry.cs:160-161`).

`IInternalCommandAdministration`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandAdministration.cs:17`)
mirrors `IOutboxAdministration`: count pending, list dead letters, requeue, purge completed. A
requeue keeps `LastError` on purpose, because the reason a command failed is the first thing anyone
asks after a requeue.

**Dead-letter callbacks.** A dead-lettered row is not the end of the story for the feature that
scheduled it: an aggregate the command was driving would otherwise wait forever. A command type may
therefore register `IInternalCommandDeadLetterHandler<TCommand>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs:34`, contract at `:10-32`), an optional
extension point with any number of registrations. Each receives the deserialized command and an
`InternalCommandDeadLetterNotice` carrying the row id, the machine-readable reason (the value the
dead-letter counter is tagged with), the stored error and the attempt count
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandDeadLetterNotice.cs:14-18`). The processor runs the callbacks only
after the dead-letter stamp matched under this replica's claim, and only for a row whose payload still
deserializes, so a replica that lost its lease runs none and a `payload_invalid` or
`type_unresolvable` row has no typed command to hand over
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs:568-572`).
They run in a fresh DI scope with the scheduling user, tenant and correlation id restored through
`AmbientOrigin.RestoreRow`, as the command itself ran (so a row whose origin is refused runs its
callbacks with no user and no tenant, Decision 4), but not through the command pipeline and not in the
stamp's transaction (`:593-625`). They are best-effort: a failing callback is logged and never
retried, and one that throws does not stop the others (`:619-624`, the per-callback isolation at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandDispatcher.cs:92-120`;
`IInternalCommandDeadLetterHandler.cs:19-23`, `:29-32`), so a callback must be idempotent and cheap and must not schedule work to make up for the
abandoned command. A requeue runs the command again and does not undo what a callback recorded; the
command's own handler decides whether to restore the earlier state (`IInternalCommandDeadLetterHandler.cs:24-28`). The framework's one
adopter is the push-notification page delivery:
`DeliverPushNotificationPageDeadLetterHandler` marks the notification `Failed` when a delivery page
dead-letters, so it does not stay `Pending` forever, and a requeue resumes the walk from the page's
cursor while the notification stays `Failed`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs:8-25`,
`:46-52`; registered at `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs:93-94`).

**Dedicated lanes.** The shared processor is not necessarily the only drainer: a command type can be
drained by a dedicated lane instead of the shared loop. A lane is an `InternalCommandLaneProcessor`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.cs:50`)
built from an `InternalCommandLane` record naming the lane, the stored command type it claims, a
receiver key, a concurrency and a batch start budget
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLane.cs:23`).
Exactly one lane exists, for webhook deliveries: `WebhookDeliveryLane`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookDeliveryLane.cs:20`) registers
the `InternalCommandLanes` registry and the lane hosted service only when `Webhooks:Enabled` and
`InternalCommands:Enabled` are both true (`:64`, `:69`, `:73`). Every lane type is internal
(`InternalCommandLanes.cs:10`, `InternalCommandLane.cs:23`, `InternalCommandLaneProcessor.cs:50`,
`WebhookDeliveryLane.cs:20`), so there is no public API through which an arbitrary command names a
lane. The shared processor resolves the excluded type once, on its first cycle, from an optional
`InternalCommandLanes` service (`InternalCommandProcessor.cs:209`, `:214`). Both loops read their due rows
through one method, `ReadDueRowsAsync` (`InternalCommandProcessor.DueRows.cs:21`), which holds the pending
predicate (`:30-33`), the order (`:81-82`), the backlog count, the oldest-due gauge and the split into rows due now and
rows that only inform the wait. Each caller passes only its own slice of the command types. In a host that registers
no lane the shared loop's slice filters nothing and its fetch and backlog count are the pending
predicate alone; its behaviour, queries and
metrics are those described above. With a lane registered each of the two queries gains exactly one
predicate, `CommandType != excluded` (`InternalCommandProcessor.cs:159`). A lane row is an ordinary
`InternalCommandMessage` row in the same table, so the lane brought no schema change and the
unconditional mapping of Decision 3 stands. The lane reuses the shared row runner rather than a copy
of it: it owns a not-started `InternalCommandProcessor` (`InternalCommandLaneProcessor.cs:51`,
constructed at `WebhookDeliveryLane.cs:74`), and calls that processor's `ReadDueRowsAsync` with its own
command type as the slice (`InternalCommandLaneProcessor.cs:249-255`), then its `ClaimDueAsync`,
`RenewClaimAsync`, `ExecuteClaimedAsync` and `RecordFailedAttemptAsync`
(`InternalCommandLaneProcessor.cs:263`, `:466`, `:473`, `:516`), which the processor exposes as
internal members (`InternalCommandProcessor.cs:227`, `:275`, `:301`, `:388`) along with its
`Settings` (`:72`). Retry, backoff, `MaxAttempts`, dead-lettering and requeue therefore run through
the same code for a lane row as for a shared row. What differs is what counts as an attempt: while a
receiver cools down the lane charges each of its due rows one failed attempt without running the
handler (`InternalCommandLaneProcessor.cs:506-527`), so a lane row can reach `MaxAttempts` and
dead-letter on fewer real sends than a shared row gets runs
([ADR-142](142-outbound-webhooks-and-delivery-lane.md)). The one addition to the row runner is an optional observer on
`ExecuteClaimedAsync` (`InternalCommandProcessor.cs:307`), invoked just before a failed attempt is recorded, which the shared
loop never passes and the lane uses to cool a failing receiver down (`ReceiverCooldowns.cs:10`). One
`Signal()` wakes both loops: the framework signal keeps a second wake that exists only once a lane
creates it (`InternalCommandSignal.cs:19`, `:28`, `:39`), so neither steals the other's permit. The
lane reports on the same `MMCA.Common.InternalCommands` meter through its own
`internal_commands.lane.*` instruments tagged by `lane` (`InternalCommandMetrics.cs:130`, `:139`,
`:145`, `:154`, `:161`). The lane's own rules (concurrency, the per-receiver cooldown, the batch start
budget) are recorded in [ADR-142](142-outbound-webhooks-and-delivery-lane.md).

**Process timeouts are internal commands.** A process manager's timeout is an
`IProcessTimeoutCommand<TProcessId>`, which derives from `IInternalCommand`
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/IProcessTimeoutCommand.cs:17`).
`ProcessTimeoutScheduler` arms it with one `IInternalCommandScheduler.ScheduleAsync` call at the
injected clock's now plus the delay, refusing a delay that is not strictly positive
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs:13`,
`:29`, `:38`), and a consumer handles it with a subclass of `ProcessTimeoutHandlerBase`, an ordinary
`ICommandHandler<TCommand, Result>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs:37`,
`:41`). A timeout therefore rides this queue's scheduling, decorator pipeline and failure policy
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
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:12`), while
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
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs:52`),
which is the same default `OutboxSettings` ships
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:36`),
so the divergence is a deployment decision rather than a framework one: ADC and Store both run the
queue at 60 seconds (`MMCA.ADC/infra/main.bicep:2772`, `MMCA.Store/infra/main.bicep:2449`) while
pushing the outbox to 300 (`MMCA.ADC/infra/main.bicep:2766`, `MMCA.Store/infra/main.bicep:2442`).
A host that raises the interval to cut idle polling accepts that much latency on any
transaction-scheduled work the post-commit wake does not reach.

**Two poll loops, not one.** A host now runs the outbox processor and the queue processor side by
side, each with its own signal instance so a burst of schedules cannot consume the outbox's single
pending wake-up. Both poll spans are suppressed from telemetry export by the same Aspire processor
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Telemetry/OutboxPollFilterProcessor.cs:63`), and the
queue's metrics land on their own `MMCA.Common.InternalCommands` meter
(`.../Persistence/InternalCommands/Processing/InternalCommandMetrics.cs:21`). A host that registers a
dedicated lane runs a third loop beside these two (see "Dedicated lanes" above and
[ADR-142](142-outbound-webhooks-and-delivery-lane.md)).

**What this unlocks.** Templated email, outbound webhooks with retry, tenant provisioning, saga
timeouts and an operations console over deferred work now share one durable substrate with one
retry policy, one dead-letter story and one operator surface, instead of a table and a poll loop per
feature.

## Revision (2026-10-01)
Two statements no longer matched the code. First, a schedule made outside a transaction now saves
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs:123`)
and then signals the processor whether or not the row is due
(`InternalCommandScheduler.cs:128`); the earlier due-only guard is gone, so a future-dated row
re-arms the processor's smart wait on its `ScheduledOn` instead of being learned only at the next
polling interval. Rows enrolled in a transaction still raise no signal (`:111`). Second, the outbox
and queue processors now share an implementation of their loop mechanics, the internal `PollingLoop`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:12`), used at
`OutboxProcessor.cs:113` and `InternalCommandProcessor.cs:82`; the queries, telemetry names and
failure policy stay per-processor, so the decision to keep the two tables separate is unchanged.
Decision 5 also now names the third first-attempt terminal case, an undeserializable payload
(`InternalCommandProcessor.cs:385`). Stale citations were re-anchored in place: `OutboxProcessor`,
`ConfigureInternalCommands`, `QuoteColumn`, `IncludeColumns`, the Cosmos `Ignore`, `ScopedUserOverride`,
the `ICurrentUserService` decoration, `InternalCommandProcessor` and its members, the
`InternalCommandsSettings` defaults, and the ADC polling settings (`MMCA.ADC/infra/main.bicep:1693`
and `:1699`).

## Revision (2026-10-06)
- A schedule enrolled in a transaction no longer leaves the row to the next poll. The scheduler
  records an owed wake (`InternalCommandScheduler.cs:113`, `EnrolledCommandWake.cs:14`), which the
  unit of work releases once after a successful commit (`DbContextFactory.cs:481` and `:634`) and
  drops on rollback (`DbContextFactory.cs:853`). Decision 2 and the transaction-latency trade-off
  were reworded to match; the 2026-10-01 statement that enrolled rows raise no signal (`:111` there)
  is superseded.
- The trade-off now cites the Store deployment alongside ADC for the 60-second queue and 300-second
  outbox intervals (`MMCA.Store/infra/main.bicep:1500` and `:1493`).
- Anchors were re-verified against current source and re-anchored in the live sections; the
  `PollingLoop` call sites recorded in the 2026-10-01 revision are now `OutboxProcessor.cs:107` and
  `InternalCommandProcessor.cs:76`, and its `payload_invalid` anchor is now
  `InternalCommandProcessor.cs:374`.

## Revision (2026-10-07)
Re-verified against current source. The decision, the five parts, every `InternalCommandsSettings`
default (`BatchSize` 50, `MaxAttempts` 5, `PollingIntervalSeconds` 2, `ProcessingDelaySeconds` 0,
`LeaseSeconds` 300, `RetryBackoffBaseSeconds` 10, `MaxRetryBackoffSeconds` 600, `RetentionDays` 7,
`CleanupIntervalHours` 6) and the deployed 60-second queue and 300-second outbox intervals in ADC and
Store are unchanged; only line anchors moved.

1. Anchors re-verified against current source: `OutboxProcessor`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:56`,
   its `PollingLoop.RunAsync` call now at `:110`), `ConfigureInternalCommands`, `QuoteColumn` and
   `IncludeColumns`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:752`,
   `:619`, `:645`), the `InternalCommandsSettings` members
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs:50`,
   `:59`, `:70`, `:79`, `:88`, `:95`, `:110`), and the ADC polling settings
   (`MMCA.ADC/infra/main.bicep:1750` for the queue and `:1744` for the outbox). The 2026-10-01 and
   2026-10-06 revisions keep their dated anchors as written.

## Revision (2026-10-21)
Re-verified against current source. The decision, the five parts, the failure policy, the settings
defaults and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged. One behavior was missing from Decision 2, and line anchors moved.

1. Decision 2 now states that an enrolled row does not depend on the caller saving again: when no
   save follows the schedule, the transactional execution path flushes it just before the commit
   (`FlushEnrolledCommandsBeforeCommitAsync`, called at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs:651`,
   defined at `:713`), and throws, rolling the unit back, if anything other than added
   `InternalCommandMessage` rows is still unsaved. The explicit `CommitTransaction` (`:498`) does
   not flush. The scheduler's own comment
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs:110`)
   describes the same contract.
2. Anchors re-verified against current source: `OutboxProcessor` (`OutboxProcessor.cs:58`, its
   `PollingLoop.RunAsync` call at `:121`); the scheduler's `GetDbContext` and `Add`
   (`InternalCommandScheduler.cs:101`, `:105`), `EnrolledCommandWake.Defer` (`:115`), immediate save
   (`:124`) and signal (`:129`); the wake release (`DbContextFactory.cs:507` and `:660`) and drop
   (`:885`, in `DropDeferredWork` at `:882`, called from `RollbackTransaction` at `:520`);
   `ConfigureInternalCommands` (`ApplicationDbContext.cs:757`); `AmbientOrigin.Restore`
   (`AmbientOrigin.cs:254`) and `BuildPrincipal` (`:179`); the `ICurrentUserService` decoration
   (`DependencyInjection.cs:247`); `StampAsync` (`InternalCommandProcessor.cs:607`) and
   `ComputeRetryBackoffSeconds` (`:633`); and the deployed polling settings
   (`MMCA.ADC/infra/main.bicep:1900` for the queue and `:1894` for the outbox,
   `MMCA.Store/infra/main.bicep:1589` and `:1582`). The 2026-10-01, 2026-10-06 and 2026-10-07
   revisions keep their dated anchors as written.

## Revision (2026-10-26)
Re-verified against current source. The decision, the five parts, the failure policy, the settings
defaults and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged; only line anchors moved, and Related gained one record.

1. Related now links [ADR-135](135-application-namespace-keyspace-isolation.md), which owns the
   application namespace for shared keyspaces (Redis cache, lock, rate-limit, backplane, broker queue
   names). The internal-command queue is not one of them: it is a per-source database table (Decision
   3), so no internal-command code resolves the namespace.
2. Anchors re-verified against current source: the `ICurrentUserService` decoration
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:262`) and the
   deployed polling settings (`MMCA.ADC/infra/main.bicep:1936` for the queue and `:1930` for the
   outbox, `MMCA.Store/infra/main.bicep:1595` and `:1588`). The 2026-10-01, 2026-10-06, 2026-10-07
   and 2026-10-21 revisions keep their dated anchors as written.

## Revision (2026-10-28)
Re-verified against current source. The decision, the five parts, the failure policy, the settings
defaults and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged; only the deployed polling anchors moved.

1. Anchors re-verified against current source: the deployed polling settings in the transaction
   trade-off (`MMCA.ADC/infra/main.bicep:1933` for the queue and `:1927` for the outbox,
   `MMCA.Store/infra/main.bicep:1596` and `:1589`). The 2026-10-01, 2026-10-06, 2026-10-07,
   2026-10-21 and 2026-10-26 revisions keep their dated anchors as written.

## Revision (2026-11-12)
Re-verified against current source. The decision, the five parts, the failure policy and the settings
defaults are unchanged; Decision gained two paragraphs and anchors into `InternalCommandProcessor.cs`
moved.

1. Decision now records dedicated lanes (one exists, for webhook deliveries,
   [ADR-142](142-outbound-webhooks-and-delivery-lane.md)) and process timeouts
   ([ADR-143](143-process-manager-primitive.md)) as part of this queue.
2. Anchors re-verified against current source: the smart wait (`InternalCommandProcessor.cs:112`),
   the `AmbientOrigin.Restore` call and `row.UserPermissions` (`:545`, `:549`), the permission claims
   (`AmbientOrigin.cs:203`), the `ICurrentUserService` decoration (`DependencyInjection.cs:279`),
   `InternalCommandProcessor` (`:44`), `ClaimDueAsync` (`:333`), `StampAsync` (`:669`),
   `ComputeRetryBackoffSeconds` (`:695`), and the `payload_invalid`, `type_unresolvable` and
   `handler_missing` dead letters (`:427`, `:440`, `:462`). The earlier revisions keep their dated
   anchors as written.

## Revision (2026-11-23)
Re-verified against current source. The decision, the five parts, the failure policy, the dedicated
lane, the process timeouts and the deployed 60-second queue and 300-second outbox intervals in ADC
and Store are unchanged. Decision 5's settings paragraph no longer matched the code, the smart-wait
wording was imprecise, and line anchors moved.

1. Decision 5 no longer says `ProcessingDelaySeconds` diverges from the outbox. The outbox's
   `ProcessingDelaySeconds` now has no initializer and defaults to 0
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:45`),
   and its documentation states that the delay does not bound the duplicate-dispatch window
   (`:35-40`), so the earlier rationale (a race with an in-process fast path) is gone. The queue's
   default of 0 (`InternalCommandsSettings.cs:58`) is now listed among the mirrored settings, and
   `MaxRetryBackoffSeconds` is the one value that differs (the outbox caps its backoff at
   `LeaseSeconds`, `OutboxProcessor.cs:1108`).
2. Decision 5 now lists `DeadLetterRetentionDays` (default 0, falling back to `RetentionDays`,
   `InternalCommandsSettings.cs:102`), which mirrors `OutboxSettings.DeadLetterRetentionDays`
   (`OutboxSettings.cs:118`).
3. Decision 2 now describes the smart wait as source computes it: a not-yet-due row waits until it
   is ready plus a 50 ms readiness margin (`PollingLoop.cs:29`, `:131`), capped at the polling
   interval (`:133`); the one-second floor (`:21`) applies only to a row already due but left for a
   later cycle (`:129-130`).
4. Anchors re-verified against current source: `OutboxProcessor` (`OutboxProcessor.cs:61`); the
   scheduler's `EnrolledCommandWake.Defer` (`InternalCommandScheduler.cs:114`), immediate save
   (`:123`) and signal (`:128`); `FlushEnrolledCommandsBeforeCommitAsync` (called at
   `DbContextFactory.cs:652`, defined at `:716`), `CommitTransaction` (`:499`), the wake release
   (`:508` and `:661`) and drop (`:892`, in `DropDeferredWork` at `:889`, called from
   `RollbackTransaction` at `:521`); `PollingLoop.ComputeWaitTime` (`PollingLoop.cs:117`) and
   `PollingLoop.ComputeRetryBackoffSeconds` (`:197`); `ConfigureInternalCommands`, `QuoteColumn` and
   `IncludeColumns` (`ApplicationDbContext.cs:906`, `:767`, `:793`);
   `InternalCommandMessage.UserPermissions` (`InternalCommandMessage.cs:130`); the
   `ICurrentUserService` decoration (`DependencyInjection.cs:285`); `StampAsync`
   (`InternalCommandProcessor.cs:675`) and `ComputeRetryBackoffSeconds` (`:701`); the
   `InternalCommandsSettings` members (`:58`, `:69`, `:78`, `:87`, `:94`, `:102`, `:109`); the lane's
   `RenewClaimAsync`, `ExecuteClaimedAsync` and `RecordFailedAttemptAsync` calls
   (`InternalCommandLaneProcessor.cs:479`, `:486`, `:529`) and its cooldown charge (`:519-540`); the
   lane counters (`InternalCommandMetrics.cs:129`, `:138`, `:144`); and the deployed polling
   settings (`MMCA.ADC/infra/main.bicep:2210` for the queue and `:2204` for the outbox,
   `MMCA.Store/infra/main.bicep:1910` and `:1903`). The earlier revisions keep their dated anchors as
   written.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The queue, its failure policy, the lanes and the settings are unchanged. One
extension point is added to Decision 5: `IInternalCommandDeadLetterHandler<TCommand>`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandDeadLetterHandler.cs:34`),
a per-command-type callback the processor runs after a successful dead-letter stamp, in a fresh scope
with the origin restored, best-effort and never retried
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs:655-660`,
`:681-713`). Push-notification page delivery registers one that marks the notification `Failed`, so a
dead-lettered page leaves a visible terminal status instead of a notification pending forever. The
path where the stamp does not match (lease lost, callback skipped) is not covered by a test.

## Revision (2026-12-06)
Re-verified against current source. The decision, the five parts, the failure policy, every
`InternalCommandsSettings` default (`BatchSize` 50, `MaxAttempts` 5, `PollingIntervalSeconds` 2,
`ProcessingDelaySeconds` 0, `LeaseSeconds` 300, `RetryBackoffBaseSeconds` 10,
`MaxRetryBackoffSeconds` 600, `RetentionDays` 7, `DeadLetterRetentionDays` 0,
`CleanupIntervalHours` 6), the dedicated lane, the process timeouts, the dead-letter callbacks and
the deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged; only
line anchors moved.

1. Anchors re-verified against current source: `OutboxMessage` (`OutboxMessage.cs:14`),
   `ScheduledJobEntry` (`ScheduledJobEntry.cs:21`), `IInternalCommand` (`IInternalCommand.cs:39`);
   the closed-handler resolution (`InternalCommandDispatcher.cs:141`); `CommitTransaction`
   (`DbContextFactory.cs:498`), the wake release (`:507` and `:661`) and the
   `RollbackTransaction` call into `DropDeferredWork` (`:520`); the smart wait, now cited through
   `PollingLoop.RunAsync` (`InternalCommandProcessor.cs:87`) and its `ComputeWaitTime` call
   (`PollingLoop.cs:94`); `InternalCommandMessage` and `UserPermissions`
   (`InternalCommandMessage.cs:20`, `:146`); `ConfigureInternalCommands`, `QuoteColumn` and
   `IncludeColumns` (`ApplicationDbContext.cs:1024`, `:864`, `:888`); the `AmbientOrigin.Restore`
   call and `row.UserPermissions` (`InternalCommandProcessor.cs:532`, `:536`), `BuildPrincipal`
   and its permission claims (`AmbientOrigin.cs:178`, `:202`); `ScopedUserOverride`
   (`ScopedUserOverride.cs:28`), `ImpersonatingCurrentUserService`
   (`ImpersonatingCurrentUserService.cs:22`) and the `ICurrentUserService` decoration
   (`DependencyInjection.cs:324`); `ClaimDueAsync`, `RenewClaimAsync`, `ExecuteClaimedAsync` and
   `RecordFailedAttemptAsync` (`InternalCommandProcessor.cs:314`, `:362`, `:388`, `:475`), the
   failed-attempt observer (`:394`), `StampAsync` (`:729`), `ComputeRetryBackoffSeconds` (`:758`,
   delegating at `:759`), the `payload_invalid`, `type_unresolvable` and `handler_missing` dead
   letters (`:408`, `:421`, `:443`), the dead-letter callback gate (`:656-660`); the lane exclusion
   (`:296`, `:301`), the pending predicate (`:235-237`, `:276-278`), the claim order
   (`:245-246`) and the lane predicate (`:241`, `:282`); the dispatcher's per-callback isolation
   (`InternalCommandDispatcher.cs:92-120`) and the push dead-letter handler registration
   (`Notifications/DependencyInjection.cs:93-94`); the `InternalCommandsSettings` members
   (`:41`, `:52`, `:60`, `:71`, `:80`, `:89`, `:96`, `:104`, `:111`); the `OutboxSettings` members
   (`OutboxSettings.cs:36`, `:50`, `:130`) and the outbox backoff cap (`OutboxProcessor.cs:1245`);
   the `MMCA.Common.InternalCommands` meter and the lane instruments (`InternalCommandMetrics.cs:21`,
   `:130`, `:139`, `:145`, `:154`, `:161`); `ProcessTimeoutHandlerBase`
   (`ProcessTimeoutHandlerBase.cs:37`, `:41`); and the deployed polling settings
   (`MMCA.ADC/infra/main.bicep:2674` for the queue and `:2668` for the outbox,
   `MMCA.Store/infra/main.bicep:2407` and `:2400`). The earlier revisions keep their dated anchors
   as written.

## Revision (2026-12-08)
Re-verified against current source. The decision, the failure policy, the outbox backoff cap at
`LeaseSeconds` and the deployed 60-second queue and 300-second outbox intervals in ADC and Store are
unchanged. What moved is where the code lives: `OutboxProcessor` is now a partial class split across
`OutboxProcessor.cs` and per-concern partial files (`.Claim`, `.Dispatch`, `.Fetch`, `.Log`,
`.Outcomes`, `.Retry`), and the framework-table mapping of `ApplicationDbContext` lives in its
partial `ApplicationDbContext.FrameworkTables.cs`. `ConfigureInternalCommands` is still a member of
`ApplicationDbContext`, so the prose names stay as written.

1. Anchors re-verified against current source: `OutboxProcessor`
   (`OutboxProcessor.cs:54`); `ConfigureInternalCommands`, `QuoteColumn` and `IncludeColumns`
   (`ApplicationDbContext.FrameworkTables.cs:182`, `:22`, `:46`); the `ICurrentUserService`
   decoration (`DependencyInjection.cs:330`); the outbox backoff cap, `ComputeRetryBackoffSeconds`
   passing `LeaseSeconds` as the cap (`OutboxProcessor.Retry.cs:160-161`, cap parameter at
   `PollingLoop.cs:197`); and the deployed polling settings (`MMCA.ADC/infra/main.bicep:2693` for
   the queue and `:2687` for the outbox, `MMCA.Store/infra/main.bicep:2407` and `:2400`, both
   unchanged). The earlier revisions keep their dated anchors as written.

## Revision (2026-12-18)
Re-verified against current source. The decision, the scheduling and commit rules, the failure
policy, every `InternalCommandsSettings` default, the dedicated lane, the process timeouts and the
deployed 60-second queue and 300-second outbox intervals in ADC and Store are unchanged. What moved
is how a row's captured context is signed and restored, and how Decision 1 describes the decorator
chain.

1. **The captured identity is verified before it is restored, when origin signing is configured.** The
   processor calls
   `AmbientOrigin.RestoreRow`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs:284`) both for
   execution and for the dead-letter callbacks
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs:532`,
   `:688`). With no key configured, or the mode `Off`, nothing is checked
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:65`,
   `:106-109`), and the default `Permissive` mode
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigningSettings.cs:34`)
   restores an origin that fails the check with a Warning. Under an enforced
   `MessageBus:OriginSigning` a row whose origin is refused is not dead-lettered for it: it runs, and
   runs its dead-letter callbacks, with no user and no tenant (`AmbientOrigin.cs:299-305`).
   Decisions 4 and 5 and the scheduling-user trade-off now say so. The signing side (rows signed on
   save, and pending unsigned rows signed once per process start during the grace window,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.OriginSigning.cs:24-56`)
   is recorded in [ADR-150](150-authenticated-origin-on-background-hops.md), which owns the design.
2. **A view-as capture stays view-as.** `BuildPrincipal` restores the view-as claims along with the
   permission claims
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/OriginClaims.cs:185-202`), so
   `ViewAsCommandDecorator` refuses the deferred command as it would the inline one
   ([ADR-137](137-read-only-view-as-support-access.md)).
3. **Decision 1 lists the current decorator chain.** The view-as check is outermost in the chain
   `AddApplicationDecorators` builds, cache invalidation is present only when the host opted in
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.cs:172-182`), a host that
   opts in with `AddApplicationProfiling` gets the profiling layer outside it (`:241-244`), and the
   wrapping is done by the framework's own `TryDecorateWith`
   (`MMCA.Common/Source/Build/DependencyInjection/ServiceCollectionDecoration.cs:115`), not Scrutor.
4. Anchors re-verified against current source: `AmbientOrigin.Restore` (`AmbientOrigin.cs:218`),
   `BuildPrincipal` (`:141`) and its permission claims (`:166`); `ClaimDueAsync`,
   `RenewClaimAsync`, `ExecuteClaimedAsync` and `RecordFailedAttemptAsync`
   (`InternalCommandProcessor.cs:315`, `:363`, `:389`, `:476`), the failed-attempt observer
   (`:395`), the `payload_invalid`, `type_unresolvable` and `handler_missing` dead letters (`:409`,
   `:422`, `:444`), the lane exclusion (`:297`, `:302`), the pending predicate (`:236-238`,
   `:277-279`), the claim order (`:246-247`) and the lane predicate (`:242`, `:283`); and the
   deployed polling settings (`MMCA.ADC/infra/main.bicep:2751` for the queue and `:2745` for the
   outbox, `MMCA.Store/infra/main.bicep:2447` and `:2440`). The earlier revisions keep their dated
   anchors as written.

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
[ADR-142](142-outbound-webhooks-and-delivery-lane.md) (outbound webhooks, whose deliveries are the one
command type drained by a dedicated lane),
[ADR-143](143-process-manager-primitive.md) (the process-manager primitive, whose timeouts are
internal commands),
[ADR-137](137-read-only-view-as-support-access.md) (view-as access, whose read-only rule follows a
command onto the queue),
[ADR-150](150-authenticated-origin-on-background-hops.md) (the verification a row's captured origin
goes through before this queue restores it).
