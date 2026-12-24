# ADR-087: Broker Poison-Message Handling: Second-Level Redelivery and Fault Observability

## Status
Accepted (2026-08-18). **Amends [ADR-009](009-resilience-and-recovery-objectives.md)**: the outbox's
broker publish gains a circuit breaker, which is the first resilience policy this workspace applies to
something other than an outbound HTTP or gRPC client. [ADR-003](003-outbox-dual-dispatch.md)'s retry,
backoff and dead-letter ladder is reused unchanged rather than amended, and
[ADR-021](021-consumer-inbox-idempotency.md)'s dedup contract is untouched. The database resilience
posture is also unchanged, recorded below as an explicit rejection rather than an omission.
Revised 2026-10-01: broker wiring and Aspire meter citations moved, and the meter-count sentence corrected.
Revised 2026-10-06: the circuit-breaker search now names its one non-breaker hit in `HttpResultExecutor.cs`.
Revised 2026-10-07: the breaker scope now notes that monolith integration events pass through it via `InProcessMessageBus` (so failing in-process handlers can open it), the database posture names both relational engines and the Sqlite and Cosmos contexts that run on the provider default, the circuit-open log latch is stated per data source, and `OutboxProcessor.cs` anchors are refreshed.
Revised 2026-10-21: the source comments now document that monolith integration events run inside the breaker (the Decision no longer calls the inline comment distributed-only), the circuit-open Warning text is corrected to "Message bus circuit is open", the per-batch log latch is re-anchored in `DispatchRowsAsync`, and anchors are refreshed.
Revised 2026-10-23: the east-west gRPC breaker values moved into `HttpResilienceDefaults` (`Grpc`-prefixed), so the database-breaker search re-anchors the gRPC defaults and handler citations there; the broker breaker is unchanged.
Revised 2026-10-26: redelivery now runs through four pluggable transports (RabbitMQ alone gates it on the flag; Azure Service Bus, Amazon SQS and PostgreSQL apply it unconditionally, SQS with its own 900-second-capped default), `RedeliveryIntervalsSeconds` defaults to `null` with the framework default held separately and `[0]` as the off switch, the fault consumer only Debug-logs faults produced by other assemblies (no Error log, no count), the fault Trade-off records the alerts and runbooks both applications now carry, and anchors are refreshed.
Revised 2026-10-28: anchors refreshed after the MMCA.ADC `infra/OPERATIONS.md` runbook headings moved down one line.
Revised 2026-11-08: a `BrokenCircuitException` no longer consumes a retry. An open circuit does not increment `RetryCount` and cannot dead-letter the row, which is re-leased for about the break duration plus jitter, capped at the lease; real publish failures and failed half-open probes still count. The section "`BrokenCircuitException` follows the ordinary failure path" is rewritten and renamed, the one-retry-ladder rationale is restated, and the anchors in those paragraphs are refreshed.
Revised 2026-11-23: anchors refreshed after `OutboxProcessor.cs`, the Azure Service Bus transport, the resilience defaults and both applications' alert and runbook files moved; `ComputeCircuitOpenBackoffSeconds` is cited at its `Persistence/Polling/` path.
Revised 2026-12-06: amended in place for the native transports ([ADR-118](118-message-transport-library-policy.md)): second-level redelivery runs on every transport through the framework receive pipeline (RabbitMQ by per-interval delay queues with no plugin, so the default-off flag and its rationale are gone, and Amazon SQS clamps intervals to its 900-second cap rather than rejecting them), the fault consumer is replaced by the pipeline's dead-letter Error log and `broker.fault.count` (tagged `event_type` and `queue`), `MMCA.Common.Broker` now holds four instruments, the monolith breaker case applies only when the host enables the outbox, both applications alert on the Service Bus dead-letter sub-queue, and anchors are refreshed.
Revised 2026-12-08: anchors refreshed after `OutboxProcessor` was split into partial files (`Dispatch`, `Retry`, `Log`) and the MMCA.Common `DependencyInjection.cs`, Aspire `Extensions.cs` and MMCA.ADC `infra/main.bicep` lines moved.
Revised 2026-12-18: the Trade-off on the duplicated meter name now records the architecture test that holds the two copies equal, the Decision states that messages refused before any handler runs (unknown event, poison body, unverified origin, past the inbox horizon) are dead-lettered without incrementing `broker.fault.count`, [ADR-150](150-authenticated-origin-on-background-hops.md) is linked for the unverified-origin case, a new Trade-off records that a refused origin matches both the outbox and the broker dead-letter alerts, and anchors are refreshed.
Revised 2026-12-19: `broker.fault.count` counts every message the framework dead-letters, tagged with its `reason` (v1.347.0), so the Decision no longer says that a message refused before any handler runs is missing from it, and anchors are refreshed.

## Context
Delivery in this workspace has always been at-least-once with retries on both legs: the outbox
retries a failed publish with jittered exponential backoff and eventually dead-letters
([ADR-003](003-outbox-dual-dispatch.md)), and the framework's broker receive pipeline applies
in-process retry on the consume side ([ADR-066](066-broker-transport-selection.md),
[ADR-118](118-message-transport-library-policy.md)). Retry answers the transient failure. Neither
leg, on its own, answers the two failures that are not transient.

**A poison message exhausts its retries and then disappears from view.** A message whose consume
retries are spent moves to the transport's dead-letter location and the consumer moves on. That is
correct behavior and, unobserved, it is also silent. The outbox's own dead-letter
path is loud by design (a metric, an Error log, `DeadLetterRetentionDays`), but that covers the
*publish* side only. A message that left the outbox successfully, reached the broker, and then failed
every consume attempt needs its own counter and log at the point it is dead-lettered, or it is
visible only to whoever thinks to look in the dead-letter location.

**A broker outage turns the outbox into a hot loop.** The outbox processor leases a batch, publishes,
fails, re-leases with backoff and comes back. When the broker is unreachable rather than slow, every
message in every batch fails identically, and the processor spends the outage opening connections,
timing them out, and writing retry rows. The backoff bounds the damage per message but not the shape
of the failure: the process keeps paying full price for an answer it already knows.

The fix for the first failure is **second-level redelivery**: after the in-process retries are
spent, the message is scheduled for redelivery minutes or hours later rather than retried
immediately. It is the right tool for the failure that immediate retry cannot fix, which is a
dependency that will come back but not within seconds. Each broker expresses "try again later"
differently, and one of them caps how far ahead it can (Amazon SQS, at 15 minutes), so the record
fixes where the policy lives and how each transport carries it out.

## Decision
Three changes, each scoped to one failure: second-level redelivery applied by the framework receive
pipeline on every transport, dead-letter observability with its own meter, and a circuit breaker
around the outbox's integration-event publish (the broker hop in a distributed host) and nothing else.

### Second-level redelivery runs on every transport, after the in-process retries
`MessageBusSettings` (the `"MessageBus"` section,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:17`) carries
`RedeliveryIntervalsSeconds` (`:220`), an `IReadOnlyList<int>?` with no initializer, so it is `null`
until configured and the framework default applies. That default is the static
`DefaultRedeliveryIntervalsSeconds` (`:197`), `[60, 600, 3600]`: one minute, ten minutes, one hour. A
configured list replaces the default rather than merging with it (`:204`); the property has no
initializer because the configuration binder appends a configured list to a non-null default
(`:210-212`). There is no enable flag: every transport applies redelivery (`:214-218`).

The policy lives once, in the framework's receive pipeline, not in the transports.
`BrokerReceivePipeline`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:14-30`)
runs the subscription's consumer with in-process exponential retry, up to `RetryLimit + 1` attempts,
each in a fresh DI scope (`:249-289`, loop at `:258`; `RetryLimit` defaults to 5 at `MessageBusSettings.cs:95`, and
the delay doubles from `RetryMinIntervalSeconds` up to `RetryMaxIntervalSeconds` through
`BrokerTransportPolicies.RetryDelay`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs:38`).
Only when every retry has failed does `AfterRetriesExhausted` (`BrokerReceivePipeline.cs:216-232`)
ask the transport for the next redelivery while one is left (`:222-227`), and dead-letter the message
once they are spent (`:229-231`). Immediate retry is therefore innermost and delayed redelivery
outside it by construction (`:142-150`), on every transport alike.

Each transport only says how it delays a message, and declares any cap through
`IBrokerTransport.MaxRedeliveryDelay`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:36`):

- **RabbitMQ** keeps one `{queue}-delay-{seconds}s` queue per interval, whose message time to live
  returns each message to the host queue through the default exchange, so delayed redelivery needs no
  plugin (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs:13-16`;
  no cap, `:31`). The Aspire development broker therefore runs the same redelivery ladder production
  does.
- **The built-in PostgreSQL transport** pushes the row's `visible_after` out, with no cap
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:21-23`, `:62`).
- **Azure Service Bus** schedules a copy on the queue, which it can do arbitrarily far ahead, so there
  is no cap (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:22-23`,
  `:62`).
- **Amazon SQS** sends a copy with `DelaySeconds` and caps the delay at 900 seconds
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:28-30`,
  `MaxDelaySeconds` at `:46`, declared at `:65`).

The pipeline builds its intervals once (`BrokerReceivePipeline.cs:100`) through
`BrokerTransportPolicies.BuildRedeliveryIntervals(settings, maxRedeliveryDelay)`
(`BrokerTransportPolicies.cs:76-86`), which drops non-positive entries (`:83`) and shortens every
interval longer than the transport's cap to it (`:80`, `:85`). On SQS the framework default
therefore runs 60, 600 and 900 seconds; there is no SQS-specific default. An operator who configures
`[0]` turns the feature off (an empty array cannot be expressed in configuration,
`MessageBusSettings.cs:204-206`). And `RedeliveryIntervalsSeconds` carries **no** DataAnnotations
attribute, unlike its neighbours `RetryLimit` (`:94`), `RetryMinIntervalSeconds` (`:101`) and
`RetryMaxIntervalSeconds` (`:107`), so the ADR-070 fail-fast chain does not validate it, and no
transport rejects an interval at registration: an over-cap interval is clamped, not refused.

### The dead-letter point makes an exhausted message visible
When the retries and redeliveries are spent, `AfterRetriesExhausted` does exactly two things before
it returns the dead-letter disposition (reason `handler-failed`, `BrokerReceivePipeline.cs:40`,
`:231`): it writes one source-generated **Error**-level log line, "Integration event {EventType}
(message {MessageId}) exhausted its retries and redeliveries and was dead-lettered from queue
{Queue}: {Reasons}" (`:230`, template at `:387`), and it increments `broker.fault.count` tagged
`event_type`, `queue` and `reason` (`:231`, through the helper at `:238-242`). It never replays the failed message. That restraint is the
point: a dead-letter step that tried to recover would be a second, undocumented retry policy layered
on the two that already exist.

The observation sits at the one place every delivery passes through, so it needs no registration.
No separate fault consumer is registered
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs:10-13`),
there is nothing per event type to opt into or out of, and every subscription a host declares is
covered. The PostgreSQL receiver also logs at Error and counts a message it dead-letters at its
delivery limit, a row claimed too many times without a decision, which never reaches the pipeline on
that claim
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs:30-37`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs:253-255`,
`:280-295`).

The counter covers every dead letter, not only handler exhaustion. The pipeline also dead-letters a
message it refuses before any handler runs, with no retry: an event the host does not consume
(`unknown-event`, `BrokerReceivePipeline.cs:179-188`), a body that does not deserialize (`poison`,
`:190-206`) and an event older than the host's inbox horizon (`past-inbox-horizon`, `:137-145`), each
with one Warning (`:372-379`). A message whose origin does not verify while origin signing is enforced
is also dead-lettered there (`origin-unverified`, `:128-135`) and logged by the signer, which counts it
on its own meter as well; [ADR-150](150-authenticated-origin-on-background-hops.md) owns when that
happens. One helper creates every one of these dispositions and counts it (`:238-242`), so a new reason
cannot be added without reaching the counter. The `event_type` tag is the subscribed event's type name,
or `unknown` when the host does not consume the event: a publisher controls the name in the message
header, and using it as a tag value would leave the number of metric series unbounded
(`BrokerMetrics.cs:27-28`, `:77-90`).

### One meter, `MMCA.Common.Broker`
`BrokerMetrics` (`BrokerMetrics.cs:20`) is an `internal static` class holding a single meter named
`MMCA.Common.Broker` (`:23`, `:25`) with four instruments, all in units of `messages`:
`broker.fault.count` (`:38-41`, tagged `event_type`, `queue` and `reason`), `broker.settle.failure.count`
(`:50-53`, a settle that failed after the pipeline decided, tagged `transport` and `queue`), the
`broker.dead_letter.depth` gauge (`:60-63`, recorded by the PostgreSQL transport on each retention
sweep, tagged `transport` and `queue`) and `broker.circuit.open.count` (`:72-75`, tagged
`event_type`). It is one of the `MMCA.Common.*` meters, beside `MMCA.Common.Cqrs` and
`MMCA.Common.Outbox` ([ADR-041](041-observability-and-telemetry.md)), and the name is duplicated as
a literal in `MMCA.Common.Aspire`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:65`, a duplication the
Infrastructure declaration records in its own doc comment at `BrokerMetrics.cs:11-13`) so the Aspire
service defaults can subscribe to it without a package reference.

### A circuit breaker around the outbox integration-event publish, and nothing else
`OutboxProcessor` holds a per-instance Polly `ResiliencePipeline`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:126`,
built at `:261-272`) and wraps **exactly one call** in it: `state.Bus.PublishAsync(state.Event, ct)`
inside `DeliverAsync` (in the `OutboxProcessor.Dispatch.cs` partial, `:189-211`, the `ExecuteAsync`
at `:200-204`, the publish at `:202`). The branch for a domain event that is not an integration
event (`IDomainEventDispatcher`, `:206-210`) is outside it, no database call is inside the delegate,
and the intent is stated at the field (`OutboxProcessor.cs:111-125`, "never the database calls" at
`:115`). The wrapped call is `IMessageBus.PublishAsync`, so
what sits behind the breaker is whichever bus the host registers: the broker in a distributed host,
and `InProcessMessageBus`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessMessageBus.cs:18`, the default
`TryAddScoped` registration at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:424`)
in a monolith. That bus calls the same `IDomainEventDispatcher` (`InProcessMessageBus.cs:24`). A
monolith reaches the breaker only when it runs the outbox, though: the outbox resolves to off for the
`InProcess` provider unless the host sets `MessageBus:EnableOutbox=true`
(`IsOutboxEnabled => EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)`, `MessageBusSettings.cs:187`), and
`OutboxProcessor` is registered only when it is on (`DependencyInjection.cs:305-309`, registration at
`:307`). In a monolith that enables the outbox, integration events pass through the breaker and only
the non-integration domain-event branch is outside it. Both the field summary
(`OutboxProcessor.cs:111-115`) and the inline comment at `OutboxProcessor.Dispatch.cs:195-199` ("Only
the IMessageBus publish is wrapped") describe that case: the broker hop with broker messaging, the
in-process integration-event handlers on a monolith. The inline comment alone adds the consequence,
that failing handlers can open the breaker too (`:197`); only the
pure domain-event branch is described as having "no transport to be dead".

Its parameters live in `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/BrokerResilienceDefaults.cs`
(`:25`) as static properties: `FailureRatio` 0.5 (`:33`), `MinimumThroughput` 10 (`:41`),
`SamplingDuration` 30 seconds (`:48`), `BreakDuration` 15 seconds (`:57`). The pipeline is a breaker
with **no retry strategy paired with it** (`BrokerResilienceDefaults.cs:18-23`,
`OutboxProcessor.cs:117-118`), because the outbox already is the retry: adding a Polly retry inside a
loop that re-leases and retries would multiply the attempt count without changing the outcome.
`ShouldHandle` excludes `OperationCanceledException` (`:269-270`) so a host shutdown never counts
toward opening the circuit.

**An open circuit is a rejection, not an attempt.** `BrokenCircuitException` is caught by the same
`catch (Exception ex)` as any publish failure (`OutboxProcessor.Dispatch.cs:161`, after the
shutdown-cancellation rethrow at `:152-159`) and handed to `ApplyDeliveryFailure` (call `:164`,
defined at `OutboxProcessor.Retry.cs:22`), which does not increment `RetryCount` for it (`:34-38`)
and so cannot dead-letter the row. It still records `LastError` (`:40-41`) and re-leases the row, but
for about the break rather than a backoff keyed on a count it did not spend:
`BrokerResilienceDefaults.BreakDuration` plus up to a quarter of it in jitter, capped at
`Outbox:LeaseSeconds` (`:51-54`, `PollingLoop.ComputeCircuitOpenBackoffSeconds`
at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:219-220`).
The jitter keeps a whole rejected batch from becoming claimable at the instant the circuit
half-opens, and the row cannot hot-spin because it is leased and the next fetch skips it. A publish
that reaches the broker and fails keeps counting, and so does the single half-open probe when it
fails, because that probe is a real attempt. Dead-lettering therefore still happens on
`RetryCount >= MaxRetries` (`OutboxProcessor.Retry.cs:74`, default 5 at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:26`),
but a very long outage spends one retry per failed probe instead of one per cycle, so it can still
dead-letter about one row per five failed probes rather than every undelivered row.

The observability is unchanged: the run increments `broker.circuit.open.count`
(`OutboxProcessor.Retry.cs:62-64`) and writes one `LogBrokerCircuitOpen` line naming the data source
**per batch** rather than per message (latch at `OutboxProcessor.Dispatch.cs:101`, passed through
`:164`, logged at `OutboxProcessor.Retry.cs:66-69`, defined at `OutboxProcessor.Log.cs:43-44`), and
the per-message retry log is skipped for those rows because the circuit branch returns first
(`OutboxProcessor.Retry.cs:71`). A batch here is one `DispatchRowsAsync` pass
(`OutboxProcessor.Dispatch.cs:89`), which `DispatchMessagesAsync` (`:56`) makes once (`:69`) over the
rows claimed for one data-source target, and each row's outcome is persisted by `RecordOutcomeAsync`
outside the `try` (`:174`). What the breaker buys in a distributed host is that it fails in
microseconds instead of a connection timeout, that the log volume during an outage is one line per
batch instead of one per message, and that an outage does not drain the retry budget of rows that
never reached the broker.

### A database circuit breaker was considered and rejected in this wave
The obvious symmetric move is a breaker on the query path, so a failing database sheds load instead of
queueing on it. It is **not** being made. A repository-wide search for `CircuitBreaker`,
`BrokenCircuitException` and `ResiliencePipeline` across `Source` finds the outbox breaker above and
otherwise only the HTTP and gRPC standard resilience handlers, the defaults they read and the gRPC
breaker predicate (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs:209-216`,
with a doc comment at `:111` and an inline comment at `:182`,
`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Resilience/GrpcCircuitBreakerPredicate.cs:32`,
named in a doc comment at `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Resilience/GrpcDeadlineObserverHandler.cs:11`,
`MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs:18,96,102,108`, with
comments at `:65` and `:76`,
`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:86`), plus one doc comment that
names `BrokenCircuitException` as a client-side transport fault the UI result executor classifies
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/HttpResultExecutor.cs:124`), which is
not a breaker. There is no breaker in any persistence path and none is added here.

The reason is that EF Core's connection resiliency and a Polly breaker do not compose: the
`EnableRetryOnFailure` execution strategy
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/SQLServerDbContext.cs:63-66`,
5 retries, 10-second maximum delay) owns retrying at the EF layer, and it constrains how a
user-initiated transaction may be written (`SQLServerDbContext.cs:60-62`,
`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IUnitOfWork.cs:47-59`), which
is why `TransactionRunner` materializes the strategy explicitly
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/TransactionRunner.cs:46`). Wrapping a breaker around a call that is
already being retried inside the strategy would either count one logical failure many times or force
the strategy to be replaced. That
is an EF execution-strategy rework, a much larger change than a breaker, and it is not what this wave
was for. **The EF retry strategy plus `CommandTimeoutSeconds` remains the database resilience
posture** on both relational engines (SQL Server at `SQLServerDbContext.cs:55`, `:63-66`; PostgreSQL at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs:94`,
`:102-105`, the same 5 retries and 10-second maximum delay), recorded here so the asymmetry is a decision
rather than an oversight. The Sqlite and Cosmos contexts (`SqliteDbContext.cs`, `CosmosDbContext.cs`)
configure neither an EF retry strategy nor a command timeout, so on those engines the posture is the
provider default.

## Rationale
- **Redelivery belongs to the framework pipeline, not to a per-transport switch.** Each transport
  states only how it delays a message and how far ahead it can (`IBrokerTransport.MaxRedeliveryDelay`),
  while the retry, redelivery and dead-letter order is one piece of code
  (`BrokerReceivePipeline.cs:216-232`). The ladder therefore means the same thing on every broker,
  and because RabbitMQ needs no plugin for it, the development broker runs the same ladder as
  production instead of a default-off variant an operator has to remember to turn on.
- **Clamping to a broker's cap beats refusing to start.** An interval longer than SQS allows is
  shortened to the cap (`BrokerTransportPolicies.cs:80`, `:85`), so the framework default works on
  every transport unchanged and one configuration serves every environment.
- **Dead-letter observability that only observes is the correct scope.** Retry policy already exists
  twice (in-process retry, and delayed redelivery). A third recovery mechanism at the dead-letter
  step would make the delivery guarantee unreadable. Making the exhausted message *visible* is the
  missing capability; recovering it is a decision for a human with the log line in hand.
- **Observing at the dead-letter point is what makes the observability real.** A per-consumer fault
  handler is registered on the consumers someone remembered, which is the audit-the-inventory failure
  this workspace keeps recording against its opt-in capabilities. Every delivery passes through the
  one receive pipeline, so every message whose handlers exhaust their retries and redeliveries is
  logged and counted with nothing to register and nothing to forget.
- **A breaker on the publish is worth it precisely because the outbox already retries.** The breaker
  adds no delivery guarantee at all. It converts a broker outage from N connection timeouts per batch
  into N microsecond short-circuits, and the log from one line per message into one per batch. That is
  a cost and a noise fix, and it is honest to describe it as only that. It holds for a host with a
  broker; in a monolith that enables the outbox there is no connection to time out, so the latency
  saving does not apply and the breaker's remaining effect is the one recorded under Trade-offs.
- **Not charging an open circuit to the row keeps the retry budget meaning "attempts that reached the broker".** Counting a rejection that never left the process walked every undelivered row to the dead-letter threshold during a long outage, which is a loss caused by the breaker rather than by the broker. The ladder stays one ladder: the same `RetryCount`, the same `MaxRetries` threshold and the same dead-letter path; only the re-lease interval differs for a rejected row.
- **Recording the database rejection is the point of recording it.** An engineer who finds a breaker
  on the broker and none on the database will otherwise conclude the second was forgotten and add it.

## Trade-offs
- **RabbitMQ redelivery adds one queue per interval.** Each configured interval is a
  `{queue}-delay-{seconds}s` queue in the host's topology (`RabbitMqBrokerTransport.cs:15-16`), so the
  interval list is also a topology shape on that transport.
- **The intervals are not validated at startup.** `RedeliveryIntervalsSeconds` sits outside the
  ADR-070 fail-fast chain, so a typo becomes a filtered-out entry at `BrokerTransportPolicies.cs:83`
  rather than a refusal to boot. An operator who writes `[0, 0, 0]` silently gets no delayed
  redelivery at all, and on Amazon SQS an interval over 900 seconds is silently shortened to 900
  (`:85`) rather than reported.
- **An hour-long redelivery window widens the duplicate window with it.** A message redelivered at
  `+3600s` runs its handlers an hour after the original attempt, so ADR-021's inbox and every
  idempotent handler must stay correct across that span, not across a retry burst. Anything that was
  implicitly time-bounded by "retries finish in seconds" no longer is.
- **The dead-letter step observes and stops there.** `broker.fault.count` incrementing means a message
  is in the dead-letter location and will stay there until someone acts. Both applications alert on
  the Service Bus dead-letter sub-queue with a metric alert rather than on the counter (MMCA.ADC
  `infra/main.bicep:825`, MMCA.Store `infra/main.bicep:577`), their outbox dead-letter log queries
  exclude the receive pipeline's "Integration event ... was dead-lettered" line so one message whose
  handlers are exhausted raises one alert (MMCA.ADC `infra/main.bicep:708-711`, MMCA.Store
  `infra/main.bicep:533-536`), and both document the manual inspect, replay or discard procedure (MMCA.ADC
  `infra/OPERATIONS.md:254`, MMCA.Store `infra/OPERATIONS.md:187`; see
  [ADR-062](062-slo-alerting-as-code.md)), but `broker.fault.count` itself drives no alert and no
  automated replay path is provided. The gap moved from invisible to visible-and-hand-actioned.
- **A refused origin matches both dead-letter alerts.** The signer's Error line for an
  `origin-unverified` message contains "dead-lettered" but starts "The origin of"
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:234-237`),
  so the outbox queries' exclusion, which covers only lines starting "Integration event" (MMCA.ADC
  `infra/main.bicep:711`, MMCA.Store `infra/main.bicep:536`), does not skip it. Both applications
  configure `Enforce` (MMCA.ADC `infra/main.bicep:2616`, MMCA.Store `infra/main.bicep:2184`), so by the
  query text one refused broker message matches the outbox dead-letter alert as well as the broker
  dead-letter metric alert.
- **`BrokerMetrics` is `internal` and its meter name is written twice.** A consumer cannot reference
  the class to add its own instruments to the meter, and the `MMCA.Common.Aspire` copy of the name
  (`Extensions.Telemetry.cs:65`) can drift from the Infrastructure declaration with no
  compiler error. An architecture test catches it instead: `FrameworkMeterExportTests`
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:18`,
  `:29`) compares the meters the Common packages publish with the exported list in both directions,
  so a mismatch fails the test run rather than surfacing as a meter that exports nothing.
- **The breaker is per processor instance, so its state is not shared.** The pipeline is a per-instance
  field (`OutboxProcessor.cs:126`, rationale `:119-124`), so with N replicas the broker sees up to N
  independent circuits and the effective failure threshold is N times the configured one, the same
  per-replica caveat ADR-019 records for the rate limiter.
- **In a monolith that enables the outbox, failing handlers can open a "broker" circuit in a host with
  no broker.** `DomainEventDispatcher.DispatchAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs:60`) has no
  catch, so an exception from an in-process integration-event handler surfaces through
  `InProcessMessageBus` into the breaker, and `ShouldHandle` counts every exception except
  cancellation (`OutboxProcessor.cs:269-270`). Enough handler failures inside the sampling window
  open the circuit for 15 seconds, deferring every integration event from that processor (not only
  the failing type), incrementing `broker.circuit.open.count` (`OutboxProcessor.Retry.cs:62-64`) and
  writing the Warning "Message bus circuit is open for data source ..." (`OutboxProcessor.Log.cs:43`)
  although no broker exists. The source names this case (the field summary at
  `OutboxProcessor.cs:111-115` and the comment at `OutboxProcessor.Dispatch.cs:195-199`), so
  the behavior is documented rather than incidental. A monolith on the default (outbox off) never
  reaches the breaker.
- **Fifteen seconds of break can be worse than none for a slow broker.** With a 0.5 failure ratio over
  a 30-second window and a 10-request minimum, a broker that is degraded rather than down trips the
  circuit repeatedly, and each open period defers work the processor would partly have completed. The
  parameters are defaults chosen for an outage, not tuned against a brownout, and nothing measures the
  brownout case today.
- **The database keeps a different resilience model.** Retry-inside-EF for the database, breaker plus
  outbox retry for the broker. Both are defensible individually and together they mean there is no
  single answer to "what does this service do when a dependency fails".

## Revision (2026-10-01)
No decision or rationale changed. The broker transport wiring now lives in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs` (`ConfigureBrokerTransport`
at `:258`, `BuildRedeliveryIntervals` at `:375-378`) rather than `DependencyInjection.cs`, and the Aspire
meter subscription moved to `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:307-315`,
where `MMCA.Common.Broker` (`:311`) is one of several `MMCA.Common.*` meters rather than a third beside
`MMCA.Common.Cqrs` and `MMCA.Common.Outbox`; the Decision sentence that called it the third meter is corrected.
Citations into `MessageBusSettings.cs`, `OutboxProcessor.cs`, the gRPC and Aspire resilience handlers and
`DbContextFactory.cs:605` are refreshed, and the circuit-breaker search now also lists the typed HTTP service
client's standard handler (`DependencyInjection.Messaging.cs:167-172`), which leaves the "no persistence
breaker" finding unchanged.

## Revision (2026-10-06)
- The database-breaker search result now also names the one non-breaker hit it returns: a doc comment in
  `HttpResultExecutor.cs:122` that lists `BrokenCircuitException` as a client-side transport fault. The
  "no persistence breaker" finding is unchanged.
- The fault-consumer registration paragraph notes that the upcasted-consumer overload carries the same
  per-event `registerFaultConsumer` parameter (`IntegrationEventConsumerExtensions.cs:124`, `:134`); the
  per-event-only opt-out still holds.
- Anchors re-verified against current source: `ConfigureBrokerTransport` is now at
  `DependencyInjection.Messaging.cs:264` and `BuildRedeliveryIntervals` at `:381-384`, the typed client
  handler at `:170-179`, and `DbContextFactory.cs:576` replaces `:605` (both recorded in the 2026-10-01
  Revision); the `OutboxProcessor.cs`, `IntegrationEventConsumerExtensions.cs` and `IUnitOfWork.cs`
  citations in the live sections are refreshed.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the outbox still holds a breaker-only
Polly pipeline with no retry strategy, `BrokenCircuitException` still follows the ordinary failure
path, and there is still no breaker in any persistence path. What moved is the `OutboxProcessor.cs`
layout (the publish now sits in `DeliverAsync`, and each row's outcome is persisted by
`RecordOutcomeAsync`), plus three clarifications the earlier text left implicit; the first narrows
the publish rationale to distributed hosts and adds one trade-off.

1. The breaker wraps `IMessageBus.PublishAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:687`),
   so in a monolith, where the registered bus is `InProcessMessageBus`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessMessageBus.cs:19`, registered
   by default at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:321`) and
   dispatches through `IDomainEventDispatcher` (`InProcessMessageBus.cs:25`), integration events still
   pass through it; only the non-integration domain-event branch (`OutboxProcessor.cs:691-695`) is
   outside it. The Decision heading and intro now say "integration-event publish" rather than "broker
   publish", the inline comment at `OutboxProcessor.cs:682-684` is recorded as describing the
   distributed case only, the Rationale's connection-timeout argument is scoped to hosts with a
   broker, and a Trade-off records that `DomainEventDispatcher.DispatchAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/DomainEventDispatcher.cs:46-86`, no
   catch) lets failing in-process handlers open the circuit, with the counter (`:557-559`) and the
   "Broker circuit is open" Warning (`:945`) firing in a host with no broker.
2. The database posture is engine-specific: SQL Server (`SQLServerDbContext.cs:55`, `:63-66`) and
   PostgreSQL (`PostgreSQLDbContext.cs:66`, `:74-77`) both set `CommandTimeoutSeconds` and
   `EnableRetryOnFailure` with 5 retries and a 10-second maximum delay, while the Sqlite and Cosmos
   contexts configure neither and run on whatever the provider defaults to.
3. The circuit-open log latch is per `DispatchMessagesAsync` call, which is one data-source target
   (`OutboxProcessor.cs:467-474`, latch at `:480`), and the log line names that data source
   (`:945-946`).
4. Anchors re-verified against current source: in `OutboxProcessor.cs` the pipeline field is at `:105`
   (summary `:93-104`, "never the database calls" `:94`, no-retry text `:96-97`, per-instance rationale
   `:98-103`), `BuildBrokerPublishPipeline` at `:868-879` with `ShouldHandle` at `:876-877`,
   `DeliverAsync` at `:676-696` (`ExecuteAsync` `:685-689`, intent comment `:682-684`), and the failure
   path at `:524-531` (shutdown rethrow), `:532`, `:534`, `:535`, `:543-544`, `:554`, `:557-559`,
   `:562-566`, `:568`, `:579-583` and `:592`; the `HttpResultExecutor.cs` doc-comment hit is at `:124`
   (comment `:118-126`, `IsTransportFault` `:127-128`), not `:122`, which also supersedes the `:122`
   recorded in the 2026-10-06 Revision.

## Revision (2026-10-19)
The error queue now has an operating procedure in both consumer applications. No framework decision
changed: the fault consumer still observes and stops there, and nothing replays automatically. What
moved is the Trade-off that read "no alert is wired to it in this record, no runbook section exists
for it": each application now alerts on the fault log line and documents how to act on it.

1. **Alert-as-code.** Each application declares a scheduled-query alert beside its outbox dead-letter
   rule that matches the static part of the `FaultIntegrationEventConsumer` Error log line, "moved to
   the error queue" (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/FaultIntegrationEventConsumer.cs:57`),
   at severity 2 over a 15-minute window with a zero threshold: MMCA.ADC `infra/main.bicep:634`
   (`adc-prod-alert-broker-error-queue`) and MMCA.Store `infra/main.bicep:494` and `:510`
   (`store-alert-broker-error-queue`). The match is on the log line rather than on
   `broker.fault.count`, so it rides the same log-alert family as the outbox dead-letter rule
   ([ADR-062](062-slo-alerting-as-code.md)).
2. **Runbook.** Each `infra/OPERATIONS.md` carries an error-queue section (MMCA.ADC `:232`, MMCA.Store
   `:175`) with the application's `_error` queue names, derived from its MassTransit endpoint names,
   and three actions: inspect the faulted message, replay it to its source queue, or discard it, with
   when to choose each. Replay is manual, a human decision with the log line in hand, which is the
   posture the Rationale already took.
3. **Still open.** `broker.fault.count` itself drives no alert, and the RabbitMQ default-off redelivery
   Trade-off is unchanged.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the outbox still holds a per-instance,
breaker-only Polly pipeline around the `IMessageBus` publish, `BrokenCircuitException` still follows
the ordinary failure path, and there is still no breaker in any persistence path. What moved is the
`OutboxProcessor.cs` layout (the per-row loop now lives in `DispatchRowsAsync`) and the source's own
wording about the monolith case and the circuit-open log line.

1. The source now documents the monolith case itself: the field summary
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:101-105`)
   and the inline comment at `:776-780` say the default `InProcessMessageBus` runs integration-event
   handlers inside the breaker, and the inline comment adds that failing handlers can open it
   (`:778`). The Decision's statement that the
   inline comment "describes the distributed case only" is replaced, and the monolith Trade-off notes
   the behavior is documented in source.
2. The circuit-open Warning now reads "Message bus circuit is open for data source {DataSourceName}:
   skipping outbox publishes this cycle and retrying the affected messages on a later one"
   (`OutboxProcessor.cs:1149`); the Trade-off quoting "Broker circuit is open" is corrected.
3. The per-batch log latch now lives in `DispatchRowsAsync` (`:524`, latch `:536`), which
   `DispatchMessagesAsync` calls once per claimed batch (`:504`) for one data-source target (`:245`),
   so "one line per batch" still holds.
4. Anchors re-verified against current source: in `OutboxProcessor.cs` the pipeline field is at `:116`
   (summary `:101-115`, "never the database calls" `:105`, no-retry text `:107-108`, per-instance
   rationale `:110-113`), `BuildBrokerPublishPipeline` at `:1072-1083` with `ShouldHandle` at
   `:1080-1081`, `DeliverAsync` at `:770-792` (`ExecuteAsync` `:781-785`, publish `:783`, domain-event
   branch `:787-791`), the failure path at `:583-590` (shutdown rethrow), `:591`, `:593`, `:594`,
   `:602-603`, `:613`, `:616-618`, `:621-625`, `:627`, `:638-642` and `:652`, and `LogBrokerCircuitOpen`
   at `:1149-1150`; `AddMeter("MMCA.Common.Broker")` at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:312` (meter chain
   `:308-316`); the default `InProcessMessageBus` registration at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:327`; the gRPC standard
   handler at `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs:129` with its
   breaker options at `:148-151`; `CreateExecutionStrategy` at `DbContextFactory.cs:602`; and the
   MMCA.ADC error-queue runbook heading at `infra/OPERATIONS.md:231`, which supersedes the `:232`
   recorded in the 2026-10-19 Revision.

## Revision (2026-10-26)
Re-verified against current source. No decision changed: RabbitMQ still gates second-level
redelivery behind a default-off flag, the fault consumer still observes and stops there, the outbox
still holds a per-instance, breaker-only Polly pipeline around the `IMessageBus` publish, and there
is still no breaker in any persistence path. What moved is the transport wiring (out of
`DependencyInjection.Messaging.cs` into pluggable `IBrokerTransport` classes sharing
`BrokerTransportPolicies`), the shape of the interval setting, and the fault consumer's scope.

1. **Four transports, one gate.** RabbitMQ passes the flag to
   `BrokerTransportPolicies.ApplyReceivePolicies`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMqBrokerTransport.cs:33`);
   Azure Service Bus (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:52`)
   and the built-in PostgreSQL transport (`PostgreSqlBrokerTransport.cs:104`) pass `true`, and
   Amazon SQS (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:109`)
   applies its own `[60, 300, 900]` default (`:55`) under a 900-second delay cap. The Decision, the
   Rationale's capability bullet and the ADR-066 Related entry no longer describe two transports.
2. **Interval setting.** `RedeliveryIntervalsSeconds` is now `IReadOnlyList<int>?` with no
   initializer (`MessageBusSettings.cs:240`, reason `:228-230`), so it is `null` by default and the
   framework default `[60, 600, 3600]` lives in `DefaultRedeliveryIntervalsSeconds` (`:217`). A
   configured list replaces the default and `[0]` is the off switch, since an empty array cannot be
   expressed in configuration (`:224-226`); the Decision's "empty interval list" wording is replaced.
   One shared guard (`BrokerTransportPolicies.cs:62`) and one non-positive filter (`:150`) serve every
   transport.
3. **Startup validation.** The intervals still carry no DataAnnotations, but Amazon SQS rejects a
   configured interval over 900 seconds at registration (`AmazonSqsTransport.cs:159-161`); the
   Trade-off is narrowed accordingly.
4. **Fault consumer scope.** A fault produced by another assembly returns early with one Debug line,
   no Error log and no count (`FaultIntegrationEventConsumer.cs:49-56`, `:83`); the counter gains a
   `faulting_assembly` tag (`:75`), and the Error text now ends with the exception messages (`:80`).
5. **Fault Trade-off and ADR-062 link.** The Trade-off body still said no alert or runbook existed,
   contradicting the 2026-10-19 Revision; it now cites the alerts (MMCA.ADC `infra/main.bicep:650`,
   MMCA.Store `infra/main.bicep:498`) and runbooks (MMCA.ADC `infra/OPERATIONS.md:231`, MMCA.Store
   `infra/OPERATIONS.md:178`). MMCA.ADC also alerts on `broker.circuit.open.count`
   (`infra/main.bicep:662`, query `:664`, runbook `infra/OPERATIONS.md:384`); MMCA.Store does not, and
   `broker.fault.count` drives no alert in either, so the Related entry for ADR-062 is corrected.
6. Anchors re-verified against current source: `MessageBusSettings.cs` section `:16`, plugin note
   `:194-197`, `EnableDelayedRedelivery` `:206`; `ApplyReceivePolicies` flag overload
   `BrokerTransportPolicies.cs:37`, `:42`, `UseDelayedRedelivery` `:65` before `ApplyMessageRetry`
   `:68` (`UseMessageRetry` `:85`); `FaultIntegrationEventConsumer.cs` class `:38-40`, id `:61`, log
   emitted `:70`, never-throws doc `:18-23`; `AddMeter("MMCA.Common.Broker")` at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:309` (meter chain
   `:305-314`); in `OutboxProcessor.cs` the pipeline field `:118` (summary `:103-117`, "never the
   database calls" `:107`, no-retry `:109-110`, per-instance rationale `:112-115`),
   `BuildBrokerPublishPipeline` `:1077-1088` with `ShouldHandle` `:1085-1086`, `DeliverAsync`
   `:772-794` (`ExecuteAsync` `:783-787`, publish `:785`, domain-event branch `:789-793`, comment
   `:778-782`), the failure path `:585-592`, `:593`, `:595`, `:596`, `:604-605`, `:615`, `:618-620`,
   `:623-627`, `:629`, `:640-643` and `:654`, `DispatchRowsAsync` `:526` (latch `:538`) called at
   `:506` from `DispatchMessagesAsync` (`:493`, called at `:247`), and `LogBrokerCircuitOpen`
   `:1154-1155`; the default `InProcessMessageBus` registration at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:342`; the Aspire
   standard handler at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:60` (breaker
   setting `:63`), with the typed-client handler formerly in `DependencyInjection.Messaging.cs` gone
   from the breaker search; and PostgreSQL `CommandTimeout` at `PostgreSQLDbContext.cs:94` with
   `EnableRetryOnFailure` at `:102-105`.

## Revision (2026-10-28)
Re-verified against current source. No decision changed: the fault consumer still observes and stops
there, both applications still alert on the fault log line and document a manual error-queue
procedure, and MMCA.ADC still alerts on the outbox broker breaker. What moved is one MMCA.ADC
runbook anchor cited in the live Trade-offs.

1. Anchors re-verified against current source: the MMCA.ADC error-queue runbook heading is at
   `infra/OPERATIONS.md:232` (the fault Trade-off is re-pointed from `:231`; the MMCA.Store heading
   stays at `infra/OPERATIONS.md:178`), and the MMCA.ADC `adc-prod-alert-outbox-broker-circuit-open`
   runbook heading is at `infra/OPERATIONS.md:385`, superseding the `:384` recorded in the
   2026-10-26 Revision.

## Revision (2026-11-23)
Re-verified against current source. No decision changed: RabbitMQ still gates second-level
redelivery behind a default-off flag while Azure Service Bus applies it unconditionally, the outbox
still holds a per-instance, breaker-only Polly pipeline around the `IMessageBus` publish with the
`BrokerResilienceDefaults` values 0.5, 10, 30 seconds and 15 seconds, an open circuit still costs no
retry, and there is still no breaker in any persistence path. What moved is line layout in the cited
files, plus several live-section anchors the 2026-11-08 change left at their 2026-10-26 positions.

1. Anchors re-verified against current source: `AzureServiceBusTransport.cs` `UsingAzureServiceBus`
   `:79`, `applyDelayedRedelivery: true` `:99`, unconditional-redelivery doc `:20-23` (`:10-17` now
   describe the Entra and connection-string sign-in); `AddMeter("MMCA.Common.Broker")` at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:311` (meter chain
   `:307-317`); `BrokerResilienceDefaults.cs` class `:25`, `FailureRatio` `:33`, `MinimumThroughput`
   `:41`, `SamplingDuration` `:48`, `BreakDuration` `:57`, no-retry text `:18-23`; in
   `OutboxProcessor.cs` the pipeline field `:121` (summary `:106-120`, monolith text `:107-110`,
   "never the database calls" `:110`, no-retry `:112-113`, per-instance rationale `:115-118`),
   `BuildBrokerPublishPipeline` `:1118-1129` with `ShouldHandle` `:1126-1127`, `DeliverAsync`
   `:810-832` (comment `:816-820`, failing handlers `:818`, `ExecuteAsync` `:821-825`, publish `:823`,
   domain-event branch `:827-831`), the failure path in `DispatchRowsAsync` (`:529`, latch `:541`,
   shutdown rethrow `:588-595`, `catch (Exception ex)` `:597`, call `:600`, `RecordOutcomeAsync`
   `:610`) and `ApplyDeliveryFailure` (`:629`, `RetryCount` skip `:641-645`, `LastError` `:648`,
   re-lease `:658-661`, counter `:669-671`, log `:673-676`, circuit return `:678`, `MaxRetries`
   `:681`), and `LogBrokerCircuitOpen` `:1196-1197`;
   `PollingLoop.ComputeCircuitOpenBackoffSeconds` at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs:219-220`;
   `InProcessMessageBus.cs` class `:18`, dispatch `:24`, default registration at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:366`; the breaker
   search hits at `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs:142`,
   `:161-164` (doc `:95`, inline `:134`), `HttpResilienceDefaults.cs:18`, `:81`, `:87`, `:93`
   (comments `:61`, `:69`) and `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:68`, `:71`;
   `CreateExecutionStrategy` at `DbContextFactory.cs:603`; the MMCA.ADC error-queue alert key at
   `infra/main.bicep:694` (query `:696`, `outbox-broker-circuit-open` key `:706`) and runbook heading
   at `infra/OPERATIONS.md:243` (circuit-open runbook `:398`); and the MMCA.Store
   `store-alert-broker-error-queue` rule at `infra/main.bicep:549` (query `:564`) and runbook heading
   at `infra/OPERATIONS.md:179`.

## Revision (2026-12-06)
Re-verified against current source, and amended in place for the native transports recorded in the
[ADR-118](118-message-transport-library-policy.md) Amendment (2026-11-23). The decision stands:
second-level redelivery after the in-process retries, an exhausted message made visible by one Error
log and one counter and never replayed, a breaker-only Polly pipeline around the outbox's
`IMessageBus` publish with the `BrokerResilienceDefaults` values 0.5, 10, 30 seconds and 15 seconds,
an open circuit that costs no retry, and no breaker in any persistence path. What moved is the
mechanism of the first two, which no longer runs on MassTransit, plus the monolith scope of the
breaker and the applications' alerts.

1. **Redelivery on every transport, no flag.** `EnableDelayedRedelivery` and the
   `rabbitmq_delayed_message_exchange` plugin requirement no longer exist. Every transport applies
   redelivery (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:214-218`):
   RabbitMQ through `{queue}-delay-{seconds}s` time-to-live queues with no plugin
   (`Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs:13-16`), PostgreSQL through the row's
   `visible_after` (`Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:21-23`), and Azure
   Service Bus and Amazon SQS natively. The Decision subsection is rewritten and retitled, and the
   default-off flag rationale and the RabbitMQ plugin trade-off are replaced (the latter by the
   per-interval delay-queue trade-off).
2. **One receive pipeline owns the order.** In-process retry, redelivery and dead-letter run in
   `BrokerReceivePipeline` (`Messaging/Consumers/BrokerReceivePipeline.cs:12-20`, `:181-202`), which
   replaces the MassTransit filter registration order (`UseDelayedRedelivery` before
   `UseMessageRetry`) and `BrokerTransportPolicies.ApplyReceivePolicies`; `BrokerTransportPolicies`
   now holds only `SettleFailureBackoff` (`:27`), `RetryDelay` (`:38`) and the two
   `BuildRedeliveryIntervals` overloads (`:63`, `:76`).
3. **Amazon SQS clamps rather than rejects.** There is no SQS-specific default and no registration
   check: SQS declares a 900-second `MaxRedeliveryDelay` (`AmazonSqsTransport.cs:46`, `:65`) and the
   shared builder shortens any longer interval to it (`BrokerTransportPolicies.cs:80-85`), so the
   framework default runs 60, 600 and 900 seconds there. The Decision, the startup-validation
   Trade-off and a new Rationale bullet say so.
4. **No fault consumer.** `FaultIntegrationEventConsumer<TEvent>`, `Fault<T>` and the
   `registerFaultConsumer` parameter are gone (`Messaging/Broker/IBrokerConsumerBuilder.cs:10-13`).
   The pipeline's dead-letter step logs one Error ("... exhausted its retries and redeliveries and was
   dead-lettered from queue {Queue}: {Reasons}", `BrokerReceivePipeline.cs:195`, `:347`) and counts
   `broker.fault.count` tagged `event_type` and `queue` (`:196-199`), with no `faulting_assembly` tag
   and no per-assembly filtering. The fault-consumer subsection, the auto-registration Rationale are
   replaced, and the per-event opt-out Trade-off is removed.
5. **Four broker instruments.** `MMCA.Common.Broker` now holds `broker.fault.count`,
   `broker.settle.failure.count`, the `broker.dead_letter.depth` gauge and `broker.circuit.open.count`
   (`Messaging/BrokerMetrics.cs:32-35`, `:44-47`, `:54-57`, `:66-69`); "two counters" is corrected.
6. **The monolith breaker case needs the outbox.** The outbox resolves to off for the `InProcess`
   provider (`MessageBusSettings.cs:187`) and `OutboxProcessor` is registered only when it is on
   (`DependencyInjection.cs:299-301`), so a default monolith never reaches the breaker; the Decision,
   the Rationale and the monolith Trade-off are scoped to a monolith that sets
   `MessageBus:EnableOutbox=true`.
7. **Alerts and runbooks.** Neither application alerts on a "moved to the error queue" log line any
   more. Both raise a metric alert on the Service Bus dead-letter sub-queue (MMCA.ADC
   `infra/main.bicep:799`, MMCA.Store `infra/main.bicep:577`), exclude the receive pipeline's
   dead-letter line from the outbox dead-letter query (MMCA.ADC `:688-691`, MMCA.Store `:533-536`),
   and document it under the broker dead-letter runbook (MMCA.ADC `infra/OPERATIONS.md:254`,
   MMCA.Store `infra/OPERATIONS.md:187`). MMCA.ADC still alerts on the outbox breaker
   (`outbox-broker-circuit-open`, `infra/main.bicep:719`, runbook `infra/OPERATIONS.md:472`);
   MMCA.Store has no such rule. The Context, the fault Trade-off and the ADR-062 and ADR-066 Related
   entries no longer cite MassTransit, `Fault<T>` or an error queue, and ADR-118 is linked.
8. Anchors re-verified against current source: `MessageBusSettings.cs` section `:17`, `RetryLimit`
   `:95` (attributes `:94`, `:101`, `:107`), `DefaultRedeliveryIntervalsSeconds` `:197`,
   `RedeliveryIntervalsSeconds` `:220` (replace `:204`, binder `:210-212`); `BrokerReceivePipeline.cs`
   intervals `:87`, `ConsumeWithRetryAsync` `:209-249` (retry loop `:218`); `IBrokerTransport.MaxRedeliveryDelay` at
   `Messaging/Transports/IBrokerTransport.cs:36`; `BrokerMetrics.cs` class `:20`, meter `:23`, literal
   doc `:11-13`; `AddMeter` literal at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:67`;
   in `OutboxProcessor.cs` the pipeline field `:133` (summary `:118-132`, "never the database calls"
   `:122`, no-retry `:124-125`, per-instance rationale `:126-131`), `BuildBrokerPublishPipeline`
   `:1255-1266` with `ShouldHandle` `:1263-1264`, `DeliverAsync` `:926-948` (comment `:932-936`,
   `ExecuteAsync` `:937-941`, publish `:939`, domain-event branch `:943-947`), `DispatchRowsAsync`
   `:643` (latch `:655`, shutdown rethrow `:702-708`, `catch (Exception ex)` `:711`, call `:714`,
   `RecordOutcomeAsync` `:724`), `ApplyDeliveryFailure` `:743` (`RetryCount` skip `:755-759`,
   `LastError` `:761-762`, re-lease `:772-775`, counter `:783-785`, log `:787-790`, circuit return
   `:792`, `MaxRetries` `:795`) and `LogBrokerCircuitOpen` `:1340-1341`; `MaxRetries` default 5 at
   `Persistence/Outbox/Administration/OutboxSettings.cs:26`; `InProcessMessageBus.cs` class `:18`,
   dispatch `:24`, default registration at `DependencyInjection.cs:418`;
   `DomainEventDispatcher.DispatchAsync` at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs:60`
   (still no catch); and the breaker search hits at
   `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs:209-216` (doc `:111`, inline
   `:182`), the new `Grpc/Resilience/GrpcCircuitBreakerPredicate.cs:32` (named in a doc comment at
   `Grpc/Resilience/GrpcDeadlineObserverHandler.cs:11`), `HttpResilienceDefaults.cs:18`, `:96`,
   `:102`, `:108` (comments `:65`, `:76`), `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:72`
   and `HttpResultExecutor.cs:124` (unchanged). `BrokerResilienceDefaults.cs` (`:25`, `:33`, `:41`,
   `:48`, `:57`) and `PollingLoop.cs:219-220` are unchanged.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the outbox still holds a per-instance,
breaker-only Polly pipeline around the `IMessageBus` publish with the `BrokerResilienceDefaults`
values 0.5, 10, 30 seconds and 15 seconds, an open circuit still costs no retry, a monolith reaches
the breaker only when it enables the outbox, and there is still no breaker in any persistence path.
What moved is the layout: `OutboxProcessor` is now split across partial files, so the publish, the
per-batch loop, the failure path and the log declaration are cited in `OutboxProcessor.Dispatch.cs`,
`OutboxProcessor.Retry.cs` and `OutboxProcessor.Log.cs` rather than `OutboxProcessor.cs`.

1. Anchors re-verified against current source: in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`
   the pipeline field `:126` (summary `:111-125`, monolith text `:112-115`, "never the database
   calls" `:115`, no-retry `:117-118`, per-instance rationale `:119-124`) and
   `BuildBrokerPublishPipeline` `:261-272` with `ShouldHandle` `:269-270`; in
   `OutboxProcessor.Dispatch.cs` `DispatchMessagesAsync` `:56` (calls `DispatchRowsAsync` at `:69`),
   `DispatchRowsAsync` `:89` (latch `:101`, shutdown rethrow `:148-155`, `catch (Exception ex)`
   `:157`, call `:160`, `RecordOutcomeAsync` `:170`) and `DeliverAsync` `:185-207` (comment
   `:191-195`, failing handlers `:193`, `ExecuteAsync` `:196-200`, publish `:198`, domain-event branch
   `:202-206`); in `OutboxProcessor.Retry.cs` `ApplyDeliveryFailure` `:22` (`RetryCount` skip
   `:34-38`, `LastError` `:40-41`, re-lease `:51-54`, counter `:62-64`, log `:66-69`, circuit return
   `:71`, `MaxRetries` `:74`); `LogBrokerCircuitOpen` at `OutboxProcessor.Log.cs:43-44` (Warning
   template `:43`); the outbox gate at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:305-309` (registration
   `:307`) and the default `InProcessMessageBus` registration at `:424`; the Aspire breaker-search hit
   at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:86`; and the MMCA.ADC
   `brokerDeadLetterAlert` at `infra/main.bicep:806` with the outbox dead-letter exclusion at
   `:695-698`. The outbox breaker's own search hits are now `OutboxProcessor.cs:126`, `:261-263` and
   `OutboxProcessor.Retry.cs:34`. `MessageBusSettings.cs:187`, `InProcessMessageBus.cs:18`, `:24`,
   `DomainEventDispatcher.cs:60`, `OutboxSettings.cs:26`, `PollingLoop.cs:219-220`, the gRPC,
   `HttpResilienceDefaults.cs` and `HttpResultExecutor.cs:124` hits, MMCA.Store
   `infra/main.bicep:577`, `:533-536` and both `infra/OPERATIONS.md` runbook headings (MMCA.ADC
   `:254`, MMCA.Store `:187`) are unchanged.

## Revision (2026-12-18)
Re-verified against current source. No decision changed: retry, redelivery and dead-lettering still
run in that order in one receive pipeline on every transport, an exhausted message still gets one
Error log and one `broker.fault.count` and is never replayed, and the outbox still holds a
per-instance, breaker-only Polly pipeline around the `IMessageBus` publish. What moved is the meter
drift Trade-off, which is now covered by a test, the stated scope of the dead-letter counter, and
line layout.

1. **The duplicated meter name is tested.** `FrameworkMeterExportTests`
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/Telemetry/FrameworkMeterExportTests.cs:18`,
   `:29`) holds `FrameworkMeterNames`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:59`) equal to the meters the
   Common packages publish, so the Trade-off no longer says drift has no test. There is still no
   compiler error, and `BrokerMetrics` is still `internal`.
2. **What the counter does not cover.** The Decision now says that `unknown-event`, `poison`,
   `past-inbox-horizon` and `origin-unverified` messages are dead-lettered before any handler runs and
   without incrementing `broker.fault.count`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:114-140`,
   `:174-200`). The last of these is the consequence of
   [ADR-150](150-authenticated-origin-on-background-hops.md), which is added to Related. The
   PostgreSQL delivery limit is the one dead letter outside the pipeline that does increment it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs:280-295`).
3. **Alert overlap for a refused origin.** The one-failure-one-alert statement is limited to messages
   whose handlers are exhausted, and a new Trade-off records that the signer's `origin-unverified`
   Error line also matches both applications' outbox dead-letter queries
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/OriginSigning/OriginSigner.cs:234-237`,
   MMCA.ADC `infra/main.bicep:711`, MMCA.Store `infra/main.bicep:536`).
4. Anchors re-verified against current source: in `BrokerReceivePipeline.cs` the class summary
   `:14-28`, `HandlerFailedReason` `:38`, intervals `:97`, consume-then-redeliver order `:142-150`,
   `AfterRetriesExhausted` `:210-231` (redelivery `:216-221`, dead-letter `:223-230`, log `:224`,
   counter `:225-228`), `ConsumeWithRetryAsync` `:238-278` (loop `:247`) and the Error template
   `:376`; the `MMCA.Common.Broker` literal at `Extensions.Telemetry.cs:65`; in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`
   the shutdown rethrow `:152-159`, `catch (Exception ex)` `:161`, `ApplyDeliveryFailure` call `:164`,
   `RecordOutcomeAsync` `:174` and `DeliverAsync` `:189-211` (comment `:195-199`, failing handlers
   `:197`, `ExecuteAsync` `:200-204`, publish `:202`, domain-event branch `:206-210`); and the MMCA.ADC
   `brokerDeadLetterAlert` at `infra/main.bicep:825` with the outbox dead-letter exclusion at
   `:708-711`.

## Revision (2026-12-19)
Re-verified against MMCA.Common v1.347.0. No decision changed: retry, redelivery and dead-lettering run
in the same order, and an exhausted message is still never replayed. What changed is what the counter
covers.

1. **`broker.fault.count` counts every dead letter, tagged with its `reason`.** `unknown-event`,
   `poison`, `past-inbox-horizon` and `origin-unverified` messages reach it beside `handler-failed`,
   and so does the PostgreSQL delivery limit. This supersedes item 2 of the 2026-12-18 revision. The
   pipeline creates its dead-letter dispositions in one helper
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:238-242`),
   which records through `BrokerMetrics.CountDeadLetter`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMetrics.cs:85-90`), and the
   counter itself is now private (`:38-41`).
2. **An event the host does not consume is tagged `unknown`.** The PostgreSQL receiver used to tag its
   delivery-limit count with the name from the message header; it now resolves the subscription first
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs:285-288`).
3. **An alert on the counter sees more than before.** A renamed event or a breaking contract now raises
   it. Neither application alerts on the counter, so the Trade-off that says so stands.
4. Anchors in `BrokerReceivePipeline.cs` and `BrokerMetrics.cs` are refreshed in the Decision and
   Rationale; the dated entries keep the values they recorded.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (the outbox publish leg this breaker wraps, and the retry,
jittered backoff and dead-lettering that real publish failures and failed half-open probes still use; an open circuit re-leases the row without spending a retry),
[ADR-066](066-broker-transport-selection.md) (the per-environment transport selection; each
`IBrokerTransport` declares how it delays a redelivery and any cap through `MaxRedeliveryDelay`),
[ADR-118](118-message-transport-library-policy.md) (the native transports and the framework receive
pipeline that own retry, redelivery and dead-lettering since the MassTransit exit),
[ADR-021](021-consumer-inbox-idempotency.md) (the consume-edge dedup that must now hold across an
hour-long redelivery gap, not only across a retry burst),
[ADR-009](009-resilience-and-recovery-objectives.md) (the resilience contract this extends from
outbound HTTP and gRPC clients to the broker publish, and whose database posture is explicitly
unchanged), [ADR-041](041-observability-and-telemetry.md) (the meter family
`MMCA.Common.Broker` joins, beside `MMCA.Common.Cqrs` and `MMCA.Common.Outbox`),
[ADR-062](062-slo-alerting-as-code.md) (the alert-and-runbook gate: both applications alert on the
Service Bus dead-letter sub-queue, MMCA.ADC also on `broker.circuit.open.count`, and
`broker.fault.count` drives no alert), [ADR-070](070-fail-fast-configuration-contract.md) (the validation chain
`RedeliveryIntervalsSeconds` sits outside of),
[ADR-054](054-saga-compensation-and-reconciliation.md) (the reconciliation backstop for the work a
poison message never completed, which is what a fault log line ultimately points an operator at),
[ADR-150](150-authenticated-origin-on-background-hops.md) (authenticated origin on background hops:
a broker message whose origin is refused is dead-lettered before its handlers run).
