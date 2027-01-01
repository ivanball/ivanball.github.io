# ADR-151: Holding Background Work Back After a Restore

## Status
Accepted (2026-12-26). Released in MMCA.Common v1.358.0 (`MMCA.Common/CHANGELOG.md`; what to look at when
adopting it is in `MMCA.Common/UPGRADING.md`).
Revised 2027-01-01: a feature that is switched off does not run, though the scheduler stays registered, and each switch
logs that it is off without saying whether work is waiting; the decision is unchanged.

## Context
A restore puts a database back to an earlier moment, and the hosts that start on it take up work at once. That
work was right when it was written and can be wrong now.

- **The outbox sends events again** that were delivered after the restored moment
  ([ADR-003](003-outbox-dual-dispatch.md)).
- **Saved commands run a second time** against outside systems that remember the first
  ([ADR-114](114-internal-commands-durable-job-queue.md)): a refund, a payment, an email.
- **Schedules see a due moment in the past** and run at once ([ADR-074](074-recurring-job-scheduler.md)).
- **Sweeps delete rows** the check after the restore still needs.
- **Receivers apply messages** to rows that no longer exist ([ADR-066](066-broker-transport-selection.md)).

An application that has to compare its rows with an outside system first (a payment provider, for example) needs all
of this to wait, needs some of its own commands to run meanwhile, and still has to serve its administrators. Turning
each feature off in configuration does not do that: a feature that is off does not run, turning it on again takes a
restart, and nothing says that work is waiting. The recovery objectives of
[ADR-009](009-resilience-and-recovery-objectives.md) cover how the data comes back, not what runs on it.

## Decision
1. **One question, asked by every worker.** `IBackgroundWorkHold`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/IBackgroundWorkHold.cs`) answers which
   `BackgroundWorkKinds` are held: `Outbox`, `Receivers`, `InternalCommands`, `ScheduledJobs`, `Sweeps`. Kinds
   combine, so an application can let one go on before the others.
2. **Off by default, switched by configuration.** `AddInfrastructure` and `AddBrokerMessaging` register
   `ConfiguredBackgroundWorkHold` over the `BackgroundWork` section
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/BackgroundWorkSettings.cs`). Without the
   section nothing is held. The section is read through `IOptionsMonitor`, so a source that reloads lifts the hold
   while the host runs. A key or a kind the section does not know fails the host at start.
3. **An application can answer for itself.** Its own singleton `IBackgroundWorkHold`, registered before or after
   `AddInfrastructure`, wins. One that reads a mark in the database holds without anybody changing a setting.
4. **A held loop touches no row.** The outbox processor, the internal-command processor, its lanes, the scheduler and
   the sweeps pass one gate (`BackgroundWorkGate`, same folder) before every cycle. While held they claim nothing, use
   no attempt, move no due moment and register no schedule, and they ask again every five seconds. Work that already
   started is finished.
5. **Named commands run meanwhile.** `CommandsAllowedWhileHeld` lists command types as they are saved in the queue.
   While `InternalCommands` is held they run, and only they.
6. **A receiver asks once, before its first message.** It prepares its queue and subscriptions first, so what is sent
   meanwhile is kept by the broker.
7. **A hold that cannot be read holds.** When the answer throws, every kind counts as held until it can be read
   (`BackgroundWorkHoldReading`).
8. **Nobody forgets it.** `BackgroundWorkHoldNoticeService` writes a warning when the host starts, when the held kinds
   change and every hour while anything is held, and one line when the hold ends. While sweeps are held it names each
   registered `PeriodicBackgroundService` that returns no `WorkHold`. The refresh of the stored permission grants runs
   on purpose, because it changes no data, and is not named.

## Rationale
The question sits at the start of a cycle, where a worker owns nothing yet, so a hold leaves no half-claimed row
behind and lifting it needs no repair. One gate keeps the rule "cannot be read means held" in one place. The default
is a setting, because an operator can change one before the first host starts, and the interface is there for an
application that knows better than a setting when its data is right.

## Trade-offs
- **What a request does itself is not held.** An event that is delivered inside the process of the request goes out.
  An application that must not serve requests during the check has to close its own doors.
- **A receiver that already runs goes on** until the next start. A hold for receivers belongs in place before the
  hosts start.
- **A sweep of the application's own is held only when it returns the hold** from `WorkHold`. The notice names the ones
  that do not.
- **A custom broker transport has to ask by itself.**
- **Numbers of identity columns are not moved.** Rows written after the restored moment are gone, and their numbers can
  be given out again. That stays the application's part of the check.
- **While commands are held the queue's depth metric counts only the allowed ones**, and rows written before origin
  signing ([ADR-150](150-authenticated-origin-on-background-hops.md)) are signed only after the hold.
- **Every worker asks before every cycle**, so an implementation that reads a database has to be cheap.

## Alternatives rejected
- **A switch per feature** (weighed 2026-12-26). The outbox, the scheduler and the queue each have an enabled setting
  already. It needs a restart to lift, does not cover the receivers or single commands, and its one log line at start
  does not say whether work is waiting.
- **Stop the program and check with a script** (weighed 2026-12-26). The check needs the application's own rules and
  its own commands, so it would be written twice. Right for an application whose check is a query.
- **The framework runs the check itself** (weighed 2026-12-26). What "right" means depends on the outside systems of
  each application. Revisit when a second application needs the same check.

## Consequences
- A test that pins a host's service registrations needs its list generated again.
- After a restore: set `BackgroundWork:Held` to `All`, name the commands of the check in
  `BackgroundWork:AllowedCommands`, start the hosts, check, then set `Held` to `None`.

## Revision (2027-01-01)
Re-verified against current source. The decision, the held kinds and the gate are unchanged. Two statements about the
per-feature switches are corrected.

1. **Off means it does not run, not always that it is not registered** (Context). `AddScheduledJobs`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`) registers `ScheduledJobRunner`
   whatever `Scheduler:Enabled` says, and the runner returns at start when it is false. A
   `PeriodicBackgroundService` (`Hosting/Background/`, same project) that is registered also returns at start when
   its `IsEnabled` is false; whether it is registered is up to the code that adds it. The framework does not register
   these when their switch is off: the outbox processor and its cleanup sweep, the internal-command processor, its
   lanes and its cleanup sweep, `RefreshSessionCleanupService` (`RefreshSessions:Enabled`) and
   `NotificationCleanupService` (`Notifications:RetentionEnabled`).
2. **Each switch does log that it is off** (Alternatives rejected). `OutboxDisabledNoticeService`,
   `InternalCommandsDisabledNoticeService` and `ScheduledJobRunner` write one information line when the host starts.
   None of them says whether work is waiting, so the reason for rejecting a switch per feature stands.

## Related
[ADR-003](003-outbox-dual-dispatch.md), [ADR-009](009-resilience-and-recovery-objectives.md),
[ADR-066](066-broker-transport-selection.md), [ADR-070](070-fail-fast-configuration-contract.md) (settings that fail
at start), [ADR-074](074-recurring-job-scheduler.md), [ADR-114](114-internal-commands-durable-job-queue.md).
