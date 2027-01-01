# ADR-074: Recurring Job Scheduler (Persistent Cron Jobs on the Outbox Claim-Lease Pattern)

## Status
Accepted (2026-08-13; revised 2026-08-14, 2026-08-18, 2026-08-31, 2026-10-01). Revised 2026-10-06: the
smart-wait and cron-validation statements now match the runner's actual behavior. Revised 2026-10-07:
the consumer-adoption statement now names every host that calls `AddScheduledJobs` and the combined
audit-trail migrations that create the table. Revised 2026-10-21: anchors refreshed after the outbox
claim path and the `ConfigureScheduler` mapping moved in source. Revised 2026-10-26: anchors refreshed
after the outbox claim path and the consumer `AddScheduledJobs` calls moved in source. Revised
2026-10-28: anchors refreshed after the ADC Identity host's `AddScheduledJobs` call moved in source. Revised
2026-11-07: a cron override applies when the host restarts, not on a running host (the runner reads its
settings once), and a cron with no next occurrence parks the job; see Revision (2026-11-07). Revised 2026-11-23: anchors refreshed after the outbox claim path, the
scheduler runner and settings, the `ConfigureScheduler` mapping and the consumer `AddScheduledJobs` calls
moved in source. Revised 2026-12-03 (MMCA.Common v1.331.0): the framework's interval sweeps that stay
`PeriodicBackgroundService` subclasses (the four database purges and the PostgreSQL dead-letter sweep)
run on one replica per interval through an opt-in `CycleLock`; see the Decision subsection "Interval
sweeps run on one replica" and the Revision (2026-12-03). Revised 2026-12-06: the job table is mapped
by `ScheduledJobModelContributor` (an ADR-148 model contributor, at run time and design time) rather than
an `ApplicationDbContext.ConfigureScheduler` method, and anchors refreshed. Revised 2026-12-08:
anchors refreshed after the outbox claim path and the `ApplicationDbContext` soft-delete filter and
model-contributor selection moved into partial-class files. Revised 2026-12-18: the Decision and the
lease trade-off now describe lease renewal while a job runs (v1.282.0) and the outcome-stamp retry and
per-job failure guard (v1.331.0), and no longer claim that an occurrence can never run twice or that
start lag is bounded by one polling interval. Revised 2026-12-26 (MMCA.Common v1.358.0): an expression
or a job name longer than its column stops only its own job, where it used to stop every job of the host, and the
scheduler can be held back after a restore ([ADR-151](151-holding-background-work-back-after-a-restore.md)).
Revised 2027-01-01: the settings paragraph now says which scheduler settings stop the host at boot (a cron
override and a Cosmos `DataSource` do not), and the interval-sweep subsection no longer counts the
audit-trail purge among the `PeriodicBackgroundService` subclasses. The implementation lands in the MMCA.Common "enterprise capability wave" release
and is opt-in: a host calls `AddScheduledJobs(configuration)` and sets `Scheduler:Enabled`. Until it does,
the framework creates no table and starts no runner.

## Context
The framework had two kinds of background work and neither of them is a schedule.

`OutboxProcessor` (a partial class under
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/`, `OutboxProcessor.cs`
with its claim path in `OutboxProcessor.Claim.cs`) is durable, multi-replica safe and event-driven: it runs when there is a row to drain, and its cadence is a
consequence of writes, not a calendar. [ADR-052](052-background-job-execution.md) is the opposite end: an
in-process bounded queue plus a hosted drain, started by a request, lost on restart, scoped to one replica
by design. Between them sits work that is neither, and every repo in the workspace had started inventing it
locally: purge rows older than N days, reconcile with an external system overnight, recompute a projection
before the business day. The available answer was a `PeriodicBackgroundService` subclass with an interval,
which fails on two counts. An interval is not a time of day, so "every 24 hours" drifts with each deploy and
lands at whatever hour the last restart happened to be. And an interval-driven hosted service runs on
**every** replica, so scaling a service to three instances silently triples a purge.

[ADR-075](075-audit-trail.md) forced the question: its change-history table needs a retention purge, and
shipping that as one more bespoke hosted service would have made the framework's own recurring work a
private implementation of a capability it declines to own. The unrecorded decision was whether to adopt a
scheduling product (Hangfire or Quartz.NET) or to extend the durable polling loop already in production.

## Decision

### The scheduler is the outbox claim-lease pattern applied to cron, not Hangfire and not Quartz.NET
A persistent job store plus a single-runner claim lease, reusing the exact idiom the outbox proved. The
outbox claims a batch with an `ExecuteUpdateAsync` that sets `LockedUntil` and `LockToken` in one statement
(`.../Persistence/Outbox/Processing/OutboxProcessor.Claim.cs`, inside `ClaimEligibleAsync`) over a
shared `FilterClaimable` predicate that admits only eligible, unprocessed, not dead-lettered rows whose
`LockedUntil` is null or already in the past (a batch carrying an ordering key claims through
`FilterUnblocked`, which composes it), then re-reads the claimed
set by `LockToken` so a partial claim processes only its own rows. A due job is claimed the same
way, so one replica holds an occurrence at a time, and a replica that dies mid-run releases its job when the
lease expires. Delivery is at-least-once: an occurrence whose outcome was never stamped is claimed and run
again after its lease (`.../Infrastructure/Scheduling/ScheduledJobRunner.cs`).

Hangfire would have brought its own schema, its own storage abstraction, a dashboard surface to authorize
and host, and a licensing posture that varies by storage provider. Quartz.NET would have brought a large
configuration surface and a second scheduling model beside the one the outbox already implements. Both add
a dependency that every extracted service host (ADR-008) must be reasoned about separately, in a framework
whose extraction story is that a module lifts out without acquiring new infrastructure. The missing piece
was a cron expression, not a product.

### Cron parsing is the one thing bought rather than built
**Cronos** (MIT, zero-dependency) is pinned in `Directory.Packages.props` and parses every expression.
Writing a cron parser in-house is out of scope for this wave, and interval-only schedules are below the bar
this record exists to clear.

### `IScheduledJob` is the contract, resolved scoped per execution
`IScheduledJob` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IScheduledJob.cs`) declares
`Name`, `CronExpression` (a string) and `ExecuteAsync(CancellationToken)`. Nothing else: a job is a name, a
schedule and a body. Jobs are resolved through `IServiceScopeFactory` in a **fresh scope per execution**,
the OutboxProcessor pattern, so a job body gets scoped services (a `DbContext`, a repository, the
correlation context) exactly as a request handler does, and a long-lived runner never captures a scoped
dependency.

### The job store is one row per job, in the Default source only
`ScheduledJobEntry` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs`)
carries `JobName` (the primary key), `CronExpression`, `NextRunOn`, `LastRunOn`, `LastOutcome`,
`LastError`, `LastDurationMs`, `LockedUntil` and `LockToken` (`ScheduledJobEntry.cs`). It is deliberately **not** an `IAuditableEntity`: it
self-stamps nothing, it is never soft-deleted, and no global query filter reaches it. That falls out of the
mapping rather than being asserted: the soft-delete filter is applied only to entity types assignable to
`IAuditableEntity` (`.../Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`), and
`ScheduledJobModelContributor`, the `IModelContributor` of [ADR-148](148-model-contributors-for-optional-framework-tables.md)
that `AddScheduledJobs` registers, maps the table with no `HasQueryFilter` call of its own
(`.../Infrastructure/Scheduling/ScheduledJobModelContributor.cs`, `LastError` capped at 2048
characters). That is the `OutboxMessage` precedent: infrastructure rows are not domain rows.

The table lives in the **Default** source and only there. The outbox exists once per relational database
because an outbox row must be written in the same transaction as the aggregate that produced it
([ADR-006](006-database-per-service.md)). A schedule has no such tie: a job belongs to the host that
registered it, not to a database, and a per-source job table would give a four-database host four copies of
one schedule and four claims for one occurrence. "Default" is per engine, though: the model contributor
maps the table into a source named Default on every relational engine the host configures, without
reading `DataSource` (`.../Infrastructure/Scheduling/ScheduledJobModelContributor.cs`, `.../Persistence/DbContexts/ApplicationDbContext.Model.cs`), while the runner claims only from the
Default database of the `DataSource` engine (`.../Infrastructure/Scheduling/ScheduledJobRunner.cs`).
A host with one relational engine gets one table; a host with two gets a second copy the runner never
reads.

### `ScheduledJobRunner` is a `BackgroundService` with a smart wait, not a `PeriodicBackgroundService`
`ScheduledJobRunner` (`.../Infrastructure/Scheduling/ScheduledJobRunner.cs`) subclasses `BackgroundService`
directly, because a fixed period is the wrong shape: after each cycle it waits until the **earliest**
`NextRunOn` across the store, through `TimeProvider`, capped by the polling interval and floored at one
second (`ComputeWaitTime`, `.../Infrastructure/Scheduling/ScheduledJobRunner.cs`). That mirrors the
outbox smart wait: it shortens the sleep when a job falls due before the next poll, so a job starts on time
rather than up to one interval late. It does not reduce wakes: because the polling interval is the cap, a
host whose only job is nightly still runs a cycle every interval (30 seconds at the default).

The cycle takes the due jobs one at a time, each name at most once per cycle (`RunDueJobsAsync`): claim the row with the `ExecuteUpdateAsync` lease (`TryClaimNextDueAsync`), execute
the job in a fresh scope, compute the next occurrence with Cronos in UTC, then record the outcome and
duration, advance `NextRunOn` and release the lease in one statement guarded by `LockToken`. A
failure around one job is logged and does not stop the other due jobs (`ExecuteClaimedJobGuardedAsync`).

**The lease is renewed while the job runs.** Every half `LeaseSeconds` the runner pushes `LockedUntil` out by a
full lease, guarded by `LockToken` (`RenewLeaseWhileRunningAsync`), so `LeaseSeconds` does not need
to exceed the longest job (`SchedulerSettings.cs`). A renewal that throws is retried after a quarter of
that interval. A renewal that matches no row means the row is no longer this replica's: the
job's token is cancelled, and a job that stops on it is neither stamped nor counted.

**The outcome stamp is bounded and retried once.** Each attempt has its own 5-second budget, independent of
the host stopping token, and a failed attempt is repeated once after 2 seconds. The wait between the two does honor the stopping token, so a host that stops during it skips the
second attempt. If both attempts fail, or the second is skipped, the row keeps its lease and the
occurrence runs again once that lease expires. A stamp that matches no row is dropped and logged as a lost
lease.

### A missed schedule runs once and then advances
A host that was down for six hours does not fire six catch-up runs. When the runner finds a job whose
`NextRunOn` is in the past it makes one run, not one per missed occurrence, then advances `NextRunOn` to the
next occurrence **after now** (`ScheduledJobRunner.cs`), discarding the occurrences that elapsed while
the host was gone. That run is at-least-once like any other: if its outcome is never stamped, `NextRunOn` does
not advance and the job runs again after its lease. A retention purge
that missed four nights wants one purge, not four identical passes over a table it already cleaned, and a
reconciliation sweep wants current state rather than four replays of it. The cost is in the Trade-offs: a
job that must run for every window is not served by this scheduler.

### Settings, metrics and registration
`SchedulerSettings` binds the `Scheduler` section with `Enabled`, `PollingIntervalSeconds` (default 30),
`LeaseSeconds` (default 300) and `DataSource`, the engine of the Default database the runner claims from
(default `SQLServer`; `.../Infrastructure/Scheduling/SchedulerSettings.cs`), through the mandatory
`AddOptions<T>().Bind(...).ValidateDataAnnotations().ValidateOnStart()` chain of
[ADR-070](070-fail-fast-configuration-contract.md). A value of one of those four settings that does not
convert to its type, or a `PollingIntervalSeconds` or `LeaseSeconds` outside its `[Range]`, stops the host at
boot rather than at 03:00.
Nothing else in the section is checked there: a malformed `Scheduler:Jobs:{Name}:Cron` parks its own job when
the runner first syncs (see Trade-offs), and `DataSource` accepts `CosmosDB`, which its documentation rules out
because the table is relational.

`SchedulerMetrics` (`.../Infrastructure/Scheduling/SchedulerMetrics.cs`) follows the same conventions as
`OutboxMetrics` (`.../Persistence/Outbox/Processing/OutboxMetrics.cs`) under
[ADR-041](041-observability-and-telemetry.md): one meter per subsystem, never a second `Meter` with the
same name, and outcomes carried as tags rather than as separate instruments. It is not an
instrument-for-instrument copy. The scheduler emits **one** counter, `RunCounter`, tagged by `job` and by
`outcome` (`Succeeded`, `Failed`, `Skipped`), so a failure rate is that counter split by tag rather than a
second instrument, plus two histograms: `DurationHistogram` for execution time in seconds
and `LagHistogram` for lag, actual start minus `NextRunOn`. The outbox carries a different set for
its own shape: two counters, `DeadLetterCounter` and `ProcessedCounter` (`OutboxMetrics.cs`), one
histogram, `DispatchLagHistogram`, and two observable gauges, `PendingDepthGauge` for backlog depth and `OldestPendingAgeGauge` for the age of the oldest row still awaiting dispatch, per `data_source`. The scheduler has a counterpart for neither, because depth and backlog age are questions about a
queue and a schedule has no queue.

Registration is two calls. `AddScheduledJobs(configuration)` binds the settings and registers the runner;
`AddScheduledJob<TJob>()` adds one job from any module, using the accumulate-across-modules idiom that
`AddPermissions` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authorization/AuthorizationExtensions.cs`)
and its `EnsurePermissionRegistry` helper already establish. That registration takes **no schedule argument**
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`): the schedule is the job's
own `CronExpression` property, and the one way to retime a shipped job without a release is configuration, the
`Scheduler:Jobs:{Name}:Cron` section bound by `SchedulerSettings.Jobs`
(`.../Infrastructure/Scheduling/SchedulerSettings.cs`) into `ScheduledJobOverrideSettings.Cron`. The runner
resolves the two per job on every cycle, the override when it is present and non-blank and the compiled-in
default otherwise (`ResolveCronExpression`, `.../Infrastructure/Scheduling/ScheduledJobRunner.cs`). The table
is created only when the settings flag is on, the same gating [ADR-075](075-audit-trail.md) uses: the model
contributor applies only when `Scheduler:Enabled` is set and only to a source named Default, on each
relational engine (`ScheduledJobModelContributor.cs`). Every cycle the registered jobs are **upserted by
`JobName`** (`SyncRegistrationsAsync`): a row whose expression changed has the expression rewritten and the
next occurrence recomputed from the current instant, and a row whose expression is unchanged is left alone.
**An override applies on restart, not on a running host.** The runner reads
`IOptions<SchedulerSettings>.Value` once, at construction (`ScheduledJobRunner.cs`), and every cycle resolves
the cron from that copy, so a `Scheduler:Jobs:{Name}:Cron` edit reaches the table on the first cycle after the
host restarts (`SchedulerSettings.cs`).

### Design-time gets the same flag
`DesignTimeDbContextOptions.EnableScheduler`
(`.../Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs`) is the design-time mirror of
`Scheduler:Enabled`: when it is set, `DesignTimeDbContextHelper` registers a
`ScheduledJobModelContributor` built over a fixed `SchedulerSettings { Enabled = true }`
(`.../Design/DesignTimeDbContextHelper.cs`). Without that flag the design-time
model diverges from the runtime model and `dotnet ef` breaks for every consumer.

### Interval sweeps run on one replica
Not every recurring job moves to the scheduler. The audit-trail purge runs on it (next subsection), while the
framework's interval sweeps listed below stay `PeriodicBackgroundService` subclasses, and the "every replica" problem the Context names is answered in
that base class instead: a subclass that returns a `CycleLock` runs a cycle only while it holds that
`IDistributedLock` on `CycleLockKey`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`). The lock is taken with
a time-to-live of one `Interval` and no wait, and kept until this replica's next cycle, so every other
replica that wakes inside the interval finds it held and skips, and a replica that dies hands the turn
over within one interval (class remarks, the turn, acquired, the
skip). A lock store that cannot be reached runs the cycle anyway (fail open),
so the lock is for idempotent work only, where a duplicate sweep costs time and never correctness. The
default key names the service type and the host's entry assembly, so replicas of one service share a
turn while two services sharing one lock store never take each other's.

Five framework sweeps take the lock, each through an optional `IDistributedLock` constructor parameter
that DI fills wherever a lock is registered: the notification purge
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs`), the refresh-session purge
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionCleanupService.cs`), the internal-command
purge (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandCleanupService.cs`), the outbox purge
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`) and the PostgreSQL
transport's `dead_letters` retention sweep
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs`).
`PermissionGrantRefreshService` deliberately takes none: it refreshes each replica's own in-memory
snapshot of the stored grants, so it must run on every replica.

### The framework dogfoods it
`AuditTrailCleanupJob`, the retention purge of [ADR-075](075-audit-trail.md), ships as the framework's first
`IScheduledJob`, so the contract is exercised by the package that defines it before any application depends
on it. ADC, Store and Helpdesk all call `AddScheduledJobs`: ADC in three of its four service hosts (not
Notification), Store in all three, Helpdesk in its single service host. The migration set of each host that
calls it adds the `ScheduledJobs` table once, in a migration shared with the [ADR-075](075-audit-trail.md)
audit trail rather than a scheduler-only one, so ADC and Store carry three such migrations each and
Helpdesk one.

## Rationale
- **The lease is already proven under production load.** Multi-replica correctness for recurring work is the
  hard part, and it was solved once for the outbox: an atomic claim update, a token identifying the
  claimant's rows, and an expiry that returns a dead replica's work with no operator involvement. Reusing it
  means the scheduler's riskiest property was verified before it existed.
- **A product dependency is paid for by every host, forever.** Hangfire and Quartz.NET are competent, and
  they are also a schema, a configuration model and an upgrade obligation that each extracted service host
  inherits. Adding a scheduling server to that list would have cost more than the code it replaced.
- **A cron string is the interface operators already know.** It is portable, it is diffable in configuration,
  and it expresses "03:15 every day" and "every 15 minutes on weekdays" in one grammar. An interval
  expresses neither.
- **Persistence is what makes it a schedule instead of a timer.** `NextRunOn` and `LastRunOn` survive a
  restart, so a deploy at 02:59 does not skip the 03:00 job and does not re-run it.
- **Cronos is a parser, not a framework.** MIT, zero dependencies, no storage or hosting opinion: it turns a
  string into the next `DateTime` and nothing else, which is exactly the piece not worth writing.
- **Scoped-per-execution keeps job bodies ordinary.** A job that takes an `IUnitOfWork` looks like any other
  application code, and nothing about it knows it is on a schedule. The Default source keeps the schedule
  itself in one place, since jobs are host-scoped facts and per-database copies would only contend.
- **Opt-in keeps the release non-breaking.** No table, no runner, no polling and no cost for a host that
  never calls `AddScheduledJobs`, which is what lets the capability ship in a lockstep release
  (ADR-016) that every consumer takes at once.

## Trade-offs
- **A polling loop is not a real-time scheduler.** Normal start lag is about a second, because the runner
  wakes at the earliest due occurrence, and nothing bounds it: a long job ahead in the cycle, or cycles that
  keep failing, hold a due job for as long as they last (`SchedulerMetrics.cs`). A job that must start
  within a second of its scheduled instant is not what this is.
- **The lease is a time lease, not a fence.** Renewal keeps a healthy long run claimed, but a runner
  that stalls, or whose renewals keep failing, past `LeaseSeconds` (300 by default) can have its job claimed
  by another replica while it is still executing. The runner then cancels the job at its next successful
  renewal check, and that cancellation is cooperative: a job that ignores its token keeps running, and only
  its stamp is discarded. Jobs must therefore be idempotent, the same at-least-once posture
  [ADR-003](003-outbox-dual-dispatch.md) demands of event handlers, and must honor their cancellation token.
  Lowering `LeaseSeconds` frees a dead replica's row sooner at the cost of more writes and less time to retry
  a failed renewal (`SchedulerSettings.cs`).
- **Scheduling depends on the Default database.** A service whose module database is perfectly healthy
  loses all scheduling if its Default source is unavailable, because that is where the claim is taken. That
  is the price of one schedule per host rather than one per source.
- **No per-job retry policy in v1.** A failed run records its outcome and its duration and then waits for
  the next cron occurrence. There is no backoff curve and no dead-letter equivalent of the outbox's, so a
  job that fails at 03:00 is simply not done until 03:00 tomorrow unless the job body retries internally.
- **No dashboard, no ad-hoc trigger endpoint, no run-history table.** The entry carries the **last** outcome
  and duration and nothing before it, so "did this run last Tuesday" is a question for the job's logs or
  metrics, not the table.
- **Run-once-then-advance silently drops occurrences.** A long outage loses every elapsed window but one,
  with no record that it did. That is right for a purge and wrong for a job that must produce an artifact
  per window (a nightly export, a per-period invoice run), which has to make the window explicit in its own
  state rather than infer it from the schedule.
- **Cron is evaluated in UTC only.** A daily job holds its UTC instant across a local daylight-saving shift,
  so a "3am" job becomes a 4am job for half the year in any zone that observes one. Making it zone-aware
  would put a time zone on every entry and a policy decision on every ambiguous or skipped local hour.
- **Nothing enforces that a cron expression is sensible.** A typo that still parses binds a job to a
  schedule nobody intended, and Cronos parsing is the only check. It runs when the runner syncs registrations
  on a cycle (`ScheduledJobRunner.cs`), the first one after a 15-second startup delay, not at host
  startup, and the override setting carries no validation attribute (`SchedulerSettings.cs`). A malformed
  expression such as `* * * * ? ?` does not stop the host: it is logged and its row is parked at
  `DateTime.MaxValue` with `LastOutcome` `Skipped` (`ScheduledJobRunner.cs`). An expression longer than its
  column (128 characters) is parked the same way, and a job whose name is longer than that is left out; both are
  logged as errors (`ScheduledJobRunner.Registrations.cs`). Parsing cannot catch `0 3 * * 1`
  written when `0 3 * * *` was meant. An expression that parses but has **no next occurrence**, such as
  `0 0 31 2 *` (31 February), parks the job the same way and more quietly: Cronos returns no occurrence
  rather than an error (`ScheduledJobRunner.cs`), so the row's `NextRunOn` becomes
  `DateTime.MaxValue` with no parse-error log line and no `Skipped` outcome, and the
  job never runs again until the expression changes.
- **One runner per host, and it is shared.** A slow job delays the jobs due behind it, exactly as
  [ADR-052](052-background-job-execution.md)'s single-reader drain does for its queue.

## Revision (2026-10-01)
No decision or rationale changed. The job-store field list now names `LastError`, a nullable string the
entry already carries (`.../Infrastructure/Scheduling/ScheduledJobEntry.cs`) and maps with a 2048-character
cap (`.../Persistence/DbContexts/ApplicationDbContext.cs`). Citations were refreshed to current lines:
the outbox claim (`OutboxProcessor.cs`, `FilterClaimable`), the
soft-delete filter and `ConfigureScheduler` (`ApplicationDbContext.cs`),
`AddPermissions` and `EnsurePermissionRegistry` (`AuthorizationExtensions.cs`),
`AddScheduledJob<TJob>()`, which now lives in `DependencyInjection.Jobs.cs`, `ResolveCronExpression` and
`SyncRegistrationsAsync` (`ScheduledJobRunner.cs`), and the design-time scheduler settings
(`DesignTimeDbContextHelper.cs`).

## Revision (2026-10-06)
- The smart wait no longer claims to stop a one-nightly-job host from waking 2,880 times a day. The polling
  interval caps the wait (`ScheduledJobRunner.cs`), so it shortens a sleep but never removes a wake.
- The cron trade-off no longer says parsing happens at startup or that it stops a bad expression. Parsing
  runs per cycle in `SyncRegistrationsAsync` (`ScheduledJobRunner.cs`), and an unparsable expression
  parks the row with outcome `Skipped`.
- The settings list now names `DataSource` (`SchedulerSettings.cs`). The `FilterClaimable` description
  now also names the eligible-id and unprocessed conditions (`OutboxProcessor.cs`), and the keyed
  `FilterUnblocked` claim path.
- The code references in this ADR were re-checked against the source. The `LastError` 2048-character cap is in
  `ApplicationDbContext.cs`.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale or trade-off changed; the claim lease, the
soft-delete exclusion and the `ConfigureScheduler` mapping behave as described. The consumer-adoption
statement moved.

1. The dogfooding paragraph no longer says each consumer added one migration on its Default source. ADC
   calls `AddScheduledJobs` in three of its four service hosts, not Notification (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC.Conference.Service/Program.cs`, `MMCA.ADC.Engagement.Service/Program.cs`), Store in three
   (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs`, `MMCA.Store.Sales.Service/Program.cs`, `MMCA.Store.Identity.Service/Program.cs`), and Helpdesk in
   its one service host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). The table is created by
   migrations combined with the audit trail: ADC `20260814114610`, `20260814114613` and
   `20260814114616_AddAuditTrailAndScheduler`, Store `20260814114204`, `20260814114208` and
   `20260814114212_AddAuditTrail`, Helpdesk `20260814112727_CommonV1150AuditTrailSchedulerAndTenancy`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, rationale, trade-off or adoption statement changed; the claim
lease, the partial-claim re-read, the soft-delete exclusion and the `ConfigureScheduler` mapping behave as
described, and the consumer-adoption host set is unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale, trade-off or adoption statement changed; the claim
lease, the keyed claim path, the partial-claim re-read and the consumer-adoption host set (ADC three of four
hosts without Notification, Store three, Helpdesk one) behave and stand as described.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale, trade-off or adoption statement changed; the
consumer-adoption host set (ADC three of four hosts without Notification, Store three, Helpdesk one) stands as
described.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-07)
A correction, not a behavior change. No decision, rationale or default changed.

1. **A cron override applies on restart, not on the next cycle of a running host.** The Decision said an
   override edited on a running host takes effect on the next cycle. It does not: `ScheduledJobRunner`
   copies `IOptions<SchedulerSettings>.Value` into a field once, at construction
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`), and
   `SyncRegistrationsAsync` resolves each job's cron from that copy, so a changed
   `Scheduler:Jobs:{Name}:Cron` is never seen until the host restarts. The first cycle after the restart
   rewrites the stored expression and recomputes the next occurrence. The override's
   own documentation now says so (`SchedulerSettings.cs`). The Decision paragraph is corrected.
2. **A cron with no next occurrence parks the job.** `0 0 31 2 *` parses, so it raises no parse error,
   but Cronos finds no 31 February and returns no occurrence (`ScheduledJobRunner.cs`).
   The sync stores `DateTime.MaxValue` as `NextRunOn` (for a new row, for a changed one),
   and a completed run does the same when its expression has no further occurrence. Unlike an
   unparsable expression, nothing is logged and `LastOutcome` is not set to `Skipped`, so the only sign
   is a `NextRunOn` of `DateTime.MaxValue`. The cron trade-off now records it.

## Revision (2026-11-23)
Re-verified against current source. No decision, rationale, trade-off, default or adoption statement changed;
the claim lease, the keyed claim path, the partial-claim re-read, the soft-delete exclusion, the restart-only
override, the parking of an unparsable or occurrence-less cron, the defaults (30, 300, `SQLServer`) and the
consumer-adoption host set (ADC three of four hosts without Notification, Store three, Helpdesk one) behave
and stand as described.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The scheduler, its claim lease and its defaults are unchanged. What is new is the
answer for the interval sweeps that stay outside it, recorded in the Decision subsection "Interval sweeps
run on one replica": `PeriodicBackgroundService` gains an opt-in `CycleLock` and `CycleLockKey`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`), held for one interval and failing open, and the four database purge sweeps (notification,
refresh-session, internal-command, outbox cleanup) plus the new PostgreSQL dead-letter sweep take it
(owner decision Q4). `PermissionGrantRefreshService` stays per replica. A purge on a scaled-out service
therefore runs once per interval rather than once per replica, without moving to a cron schedule.

## Revision (2026-12-06)
Re-verified against current source. No decision, rationale, trade-off, default or adoption statement
changed; the claim lease, the keyed claim path, the partial-claim re-read, the soft-delete exclusion, the
restart-only override, the parking of an unparsable or occurrence-less cron and the defaults (30, 300,
`SQLServer`) behave as described. What moved is where the job table is mapped.

1. **The table mapping is a model contributor, not a context method.** Since MMCA.Common v1.324.0
   (`MMCA.Common/CHANGELOG.md`, [1.324.0]) `ApplicationDbContext` has no `ConfigureScheduler`: the
   `ScheduledJobs` table is mapped by `ScheduledJobModelContributor`, an `IModelContributor`
   ([ADR-148](148-model-contributors-for-optional-framework-tables.md)) that `AddScheduledJobs` registers
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`). It applies only
   when `Scheduler:Enabled` is set and only to a source named Default, matched by name alone, so every
   relational engine's Default source gets the table while the runner claims only from the Default
   database of `DataSource` (`.../Infrastructure/Scheduling/ScheduledJobModelContributor.cs`, `.../Persistence/DbContexts/ApplicationDbContext.cs`, `ScheduledJobRunner.cs`); the
   job-store subsection now says so. It maps table `ScheduledJobs`
   keyed by `JobName` with no `HasQueryFilter` and caps `LastError` at 2048 characters. The Decision paragraph on the job store now names it.
2. **Design time registers the same contributor.** `DesignTimeDbContextHelper` no longer feeds a
   `SchedulerSettings` to the context; when `EnableScheduler` is set
   (`.../Design/DesignTimeDbContextOptions.cs`) it registers a `ScheduledJobModelContributor` over
   `SchedulerSettings { Enabled = true }` (`.../Design/DesignTimeDbContextHelper.cs`). The
   design-time subsection is corrected.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision, rationale, trade-off, default or adoption statement
changed; the claim lease, the keyed claim path, the partial-claim re-read, the soft-delete exclusion
and the Default-source mapping by `ScheduledJobModelContributor` behave as described. What moved is
where the code lives: `OutboxProcessor` and `ApplicationDbContext` are now split across partial-class
files, so the body anchors name those files.

1. **The outbox claim path lives in `OutboxProcessor.Claim.cs`.** `OutboxProcessor.cs` only calls
   `ClaimEligibleAsync` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`);
   the method, its filters and its re-read are in the `OutboxProcessor.Claim.cs` partial. The Context
   paragraph now names both files.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the `IScheduledJob` members, the job-store columns and the
settings with their defaults are unchanged. What moved is the description of how a claimed job is held and
stamped: the body predated two releases that changed `ScheduledJobRunner`, v1.282.0 (2026-11-08) and v1.331.0
(2026-12-03). The entries above that call the claim lease or the trade-offs unchanged missed them: the
2026-11-23 entry missed v1.282.0, and the 2026-12-03, 2026-12-06 and 2026-12-08 entries missed both. Those
entries are left as written.

1. **The lease is renewed while a job runs** (MMCA.Common v1.282.0). `RenewLeaseWhileRunningAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`) extends
   `LockedUntil` every half `LeaseSeconds` and cancels the job when its row is no longer held. The trade-off
   no longer advises raising `LeaseSeconds` for a long job; it now names the cases where another replica can
   still take the row, and that cancellation is cooperative.
2. **The outcome stamp is retried once, and one job's failure does not end the cycle** (MMCA.Common
   v1.331.0): `StampWithRetryAsync` (`ScheduledJobRunner.cs`) and `ExecuteClaimedJobGuardedAsync`. The cycle description now also states the one-row-at-a-time claim, the 5-second stamp budget and the `LockToken` guard on the stamp, which are older than both releases. The retry is
   not guaranteed at shutdown: a host stop during the 2-second wait skips it.
3. **One holder at a time, not exactly once.** The Decision said two replicas can never run the same
   occurrence, which contradicted the lease trade-off. The runner is at-least-once
   (`ScheduledJobRunner.cs`, `ScheduledJobEntry.cs`), and the Decision now says so. The
   missed-schedule subsection said "exactly once" for the same reason and now says one run rather than one
   per missed occurrence (`ScheduledJobRunner.cs`).
4. **Start lag is not bounded by the polling interval.** The trade-off gave one polling interval as the worst
   case. Normal lag is about a second, and a long job or failing cycles can exceed any interval
   (`SchedulerMetrics.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. No decision, rationale, trade-off, default or adoption statement changed.
Two statements in the Decision were broader than the code.

1. **Boot validation covers part of the `Scheduler` section, not all of it.** The Decision said a malformed
   section stops the host at boot. `SchedulerSettings`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerSettings.cs`) carries `[Range]` on
   `PollingIntervalSeconds` (1 to 3600) and `LeaseSeconds` (10 to 3600) and no other validation, so the host
   stops only on those two ranges or on an `Enabled`, `PollingIntervalSeconds`, `LeaseSeconds` or `DataSource`
   value that does not convert to its type. A cron override is parsed by the running host
   (`SyncRegistrationsAsync`, `ScheduledJobRunner.Registrations.cs`) and a bad one parks its job, as the cron
   trade-off already said. A Cosmos `DataSource` is not rejected at boot.
2. **The audit-trail purge is not an interval sweep.** The subsection "Interval sweeps run on one replica" said
   the framework's own retention purges stay `PeriodicBackgroundService` subclasses. `AuditTrailCleanupJob`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailCleanupJob.cs`) is an
   `IScheduledJob`; the subsection's `PeriodicBackgroundService` statement now covers only the sweeps it lists.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the outbox whose claim-lease idiom and smart wait this reuses
verbatim, and whose at-least-once posture it inherits along with the idempotency obligation on job bodies),
[ADR-052](052-background-job-execution.md) (in-process background execution: the request-triggered,
non-durable sibling this does not replace, the boundary being durability and ownership, since work started
by a request and safe to lose stays on the bounded queue while work owned by a clock and required to survive
a restart belongs here),
[ADR-006](006-database-per-service.md) (database-per-service, why the outbox is per-source and this job
store is Default-source-only),
[ADR-075](075-audit-trail.md) (the audit-trail retention purge that ships as this scheduler's first job),
[ADR-070](070-fail-fast-configuration-contract.md) (the validating chain `SchedulerSettings` binds through),
[ADR-041](041-observability-and-telemetry.md) (the metrics conventions `SchedulerMetrics` follows, the same
ones `OutboxMetrics` follows, with its own instrument set),
[ADR-030](030-startup-sole-migrator.md) (the startup owner that applies the migration
creating the job table).
