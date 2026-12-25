# The transactional outbox in .NET 10: never lose an event again

> Series: MMCA.Common · Article #9 (cornerstone deep-dive) · Pillar P2/P3 · Group G04 · Rubric §6,§8 ·
> ADR-003 · ADR-066 · ADR-075 · ADR-087 · ADR-100 · ADR-107 · ADR-118 · Status: grounded in `Website/docs-src/onboarding/group-04-events-outbox.md`, `MMCA.Common/CLAUDE.md`,
> `Website/docs-src/adr/003-outbox-dual-dispatch.md` and `Website/docs-src/adr/118-message-transport-library-policy.md`, re-verified against MMCA.Common v1.344.0 source (see Notes). No em dashes.

**Subtitle:** "Save to the database, then publish to the broker" is a dual write with no atomicity.
Here is the at-least-once pattern that fixes it, in one SaveChanges call.

---

There is a two-line bug hiding in a huge number of .NET services, and it looks completely reasonable:

```csharp
await _db.SaveChangesAsync();        // 1. persist the order
await _bus.Publish(orderPlaced);     // 2. tell everyone else
```

Step 1 succeeds. Step 2 fails: a network blip, a broker restart, a redeploy mid-request. Now your
database says the order exists, and the rest of your system never heard about it. Inventory is not
decremented, the confirmation email never sends, the analytics pipeline is blind to it.

This is a **dual write**: two systems updated in two steps with no shared transaction. It cannot be
made reliable by reordering the lines or adding a try/catch. Publish-then-save has the mirror problem
(you announce an order that was never saved). There is no ordering of two independent commits that is
safe.

## Why it matters

The failure is rare per request and catastrophic in aggregate. It does not show up in tests, because
tests do not kill the broker between two awaits. It shows up in production as "the data says X but the
downstream system thinks Y," weeks later, as a reconciliation ticket nobody can reproduce.

The moment you have **more than one thing that needs to know** when something happens (and in any
non-trivial system you do), you need the persist and the publish to be atomic. That is what the
transactional outbox gives you.

## The pattern: one transaction, then a separate delivery

The transactional outbox splits the problem into two phases that are each individually safe:

1. **Record intent atomically.** When you save the order, you also write the event to an
   `OutboxMessages` table **in the same database transaction**. Either both commit or neither does.
   There is no window where the order exists and the event does not.
2. **Deliver separately, with retries.** A background processor reads unprocessed rows from the outbox
   and publishes them. If publishing fails, the row stays unprocessed and is retried. Delivery is
   **at-least-once**: it may publish twice, never zero times.

The durable record (the committed outbox row) decouples "it happened" from "everyone has been told."
The broker can be down for an hour; when it comes back, the backlog drains.

## How MMCA.Common does it: you just record intent

The reason this pattern is often skipped is that wiring it by hand is tedious. In MMCA.Common, once
the outbox is on, it is automatic. Your aggregate records a domain event, and the framework does the rest.

```csharp
// Inside your aggregate. You only declare that something happened:
AddDomainEvent(new OrderCancelled(Id, CustomerId, reason));
// SaveChanges does the rest: with the outbox on, your data row and the OutboxMessage row,
// one transaction, same database as the aggregate.
```

`AddDomainEvent` lives on the aggregate base (`AuditableAggregateRootEntity`), so any aggregate can
raise events. The interesting work happens in `SaveChangesAsync`, which runs a fixed sequence:

> stamp audit fields -> stamp the tenant (when the host registers a tenant interceptor) -> capture
> domain events from the aggregates -> serialize them to `OutboxMessage`
> rows -> `base.SaveChangesAsync()` commits **data + outbox in the same transaction** -> dispatch the
> local domain events in-process -> mark their outbox rows processed.

That commit is the whole guarantee. With the outbox on (the default for a broker transport; the
in-process default is covered under ADR-100 below), the data and the outbox rows are written under one
commit, so they cannot diverge. With it off, no rows are written and every captured event, integration
events included, is dispatched in-process. With the outbox on, the in-process dispatch is a fast path for **pure domain
events** only: an `IIntegrationEvent` gets its outbox row, but it is deliberately not dispatched in-process, so its
row stays unprocessed and only `OutboxProcessor` publishes it through `IMessageBus` (the registered
transport decides delivery). That is what keeps an integration event broker-correct once the module is
extracted. (Source: the SaveChanges flow in `MMCA.Common/CLAUDE.md` and
`Website/docs-src/onboarding/group-04-events-outbox.md`.)

## The third participant in that sequence: the change trail

The first step of that sequence, "stamp audit fields", answers who touched a row last. It cannot
answer what changed, because the stamp is a single overwrite: a row edited nine times carries the
ninth editor and nothing else. **ADR-075** adds the missing half, and it belongs in this article
because it does not invent a mechanic, it reuses this one.

`AuditTrailSaveChangesInterceptor` is one more `SaveChangesInterceptor`, registered last: after the
audit-stamp interceptor, after the tenant interceptor when a host registers one, and after the
domain-event interceptor that writes the outbox rows. The order is load-bearing: running last is what makes the diff it captures see the final stamped values
rather than a half-populated entity. It walks the change tracker, compares each modified property's
original value against its current one, and adds one `AuditTrailEntry` row per changed property into
the same `SaveChanges` call. The history therefore commits or rolls back with the data it describes,
same transaction, same database. That is the outbox guarantee applied to a different payload: a
trail that can be committed without its data, or lost to a crash in the window after the commit, is
a hint rather than a record.

It is opt-in three times over, which is what keeps the cost proportional to the value. A host has
to call `AddAuditTrail(configuration)`, it has to set `AuditTrail:Enabled` (default `false`, and the
single switch for both recording and whether the `AuditTrailEntries` table is mapped into the model
at all), and an entity has to carry the `IAuditedEntity` marker. A host that never calls
`AddAuditTrail` resolves the interceptor as null (`GetService`, not `GetRequiredService`), so nothing
joins the pipeline and the feature costs nothing. Seven hosts across the reference apps call it
today, among them Store's Sales service, ADC's Identity service, and Helpdesk's web host.

Two details follow from what a change history is. A property marked `[Pii]` records
`PiiRedactor.RedactedToken` on both sides of the change rather than the values, redacted at capture
and never at read, since a store that by construction outlives the row it describes would otherwise
become a second copy of personal data that erasure has to chase. And `AuditTrailEntry` is
deliberately not an `IAuditableEntity`, exactly like `OutboxMessage`: no audit stamps of its own
(stamping is itself a change, so it would recurse) and no soft-delete flag (a soft-deleted audit row
is rewritten history that a query filter quietly hides). Rows are append-only and leave only through
the scheduled `AuditTrailCleanupJob` (`AuditTrail:RetentionDays`, default 90), and that job runs only
when the host also calls `AddScheduledJobs(configuration)` and sets `Scheduler:Enabled`. Without the
scheduler the trail keeps recording, nothing purges it, and the retention setting is inert.

The honest cost is that this one sits on the caller's latency path. An audited entity with twenty
changed properties writes twenty extra rows inside your transaction, which is exactly not the
beside-the-request work that the outbox drain is.

## When the commit itself is ambiguous

Everything above rests on one commit, which makes it fair to ask what happens when the commit is the
thing that fails. A commit can fail after the database has applied it but before the acknowledgement
reaches the client, so the outcome is genuinely unknown: the transaction may be durable, or it may
not.

That ambiguity is dangerous here specifically because of the outbox. SQL Server's
`EnableRetryOnFailure` execution strategy classifies most commit-phase errors (timeouts, dropped
connections) as transient and re-runs the whole operation, and against a commit that may already be
durable, that duplicates every write the operation performed, including its outbox rows. The
mechanism that guarantees you never lose an event is what makes a blind retry expensive.

So the framework takes that failure out of the retry path. `DbContextFactory.ExecuteInTransactionAsync`
captures the commit failure, returns out of the execution strategy normally, and throws
`TransactionCommitAmbiguousException` only once the strategy is done with it. The placement is
deliberate: the strategy decides retriability by walking an exception's whole inner chain, so a
wrapper thrown inside it would be unwrapped and retried anyway. Failures that are not the commit are
still retried, and each retry starts from a cleared change tracker so the previous attempt's entities
(and one duplicate outbox row per event) are not written twice.

Not being retried is only half of it; the other half is being able to see what happened. The
exception carries a per-source outcome map: `CommittedSources` (their commits already succeeded, so
those writes are durable), `AmbiguousSource` (the one commit that threw, and the only outcome nobody
can vouch for), and `RolledBackSources` (never reached, rolled back best-effort, so they wrote
nothing that survives). Its message appends the same thing in words, `Per-source outcome: committed
[...]; ambiguous [...]; rolled back [...]`, leaving out any group that is empty. This matters
because commits are sequential and independent, with no two-phase commit: a failure on the second of
two sources leaves the first durable, and that partial state is now readable straight off the
exception or the log line instead of being reconstructed by database archaeology afterwards. With a
single transactional source, which is what every production host runs today, that one source is the
ambiguous outcome and the other two groups are empty.

Recovery then belongs to the caller, and the rule is to verify before resending. `[Idempotent]`
(Article 18) does not cover this case: it stores only 2xx answers, so a resend under the same key runs
the command again. The API answers a coded 500 (`Transaction.CommitOutcomeUnknown`), so a client can
tell an unknown outcome from an ordinary failure, read the resource back, and decide. If the commit
did land, whatever it wrote to the outbox is delivered by the processor anyway. The in-process dispatch deferred by the transaction
is dropped rather than flushed, so no handler acts on state that may not exist. This is an edge case
the framework ships a named exception for, not a headline feature, but it is the honest footnote to
"that commit is the whole guarantee."

That contract has a name and a record of its own. Every transactional write in the framework funnels
through one method: `IUnitOfWork.ExecuteInTransactionAsync` is the Application-layer name for it,
`UnitOfWork` forwards straight to `DbContextFactory.ExecuteInTransactionAsync`, and the CQRS
pipeline's `TransactionalCommandDecorator` calls it for any command carrying `ITransactional`.
Running the delegate inside SQL Server's retrying execution strategy (`EnableRetryOnFailure`, up to
five retries, a ten-second maximum delay) decides six things. The whole delegate is the retriable unit,
so anything computed outside it but committed inside it is silently wrong on a second attempt. Every
attempt after the first starts from `ResetForRetry`, which calls `ChangeTracker.Clear()` on every
context, because the failed attempt's entities are still `Added` and would otherwise be inserted a
second time with a duplicate outbox row per event. A returned failed `Result` rolls back exactly like
a thrown exception, which is what a framework that mandates `Result` over exceptions owes itself. A
thrown exception, cancellation included, rolls the attempt back best-effort and rethrows the original
even when the rollback itself throws, so the strategy judges retriability on the real failure rather
than on a rollback error from a connection the fault already broke. On
a successful result, `FlushEnrolledCommandsBeforeCommitAsync` runs just before the commit: it saves
internal-command rows enrolled after the handler's last save, so they commit with the caller's
change, and it throws on any other unsaved tracked change, which rolls the unit back rather than
committing while silently discarding that change. And the deferred in-process dispatch is flushed only after the commit succeeds (`FlushDeferredAsync`) and
dropped on every other path (`DropDeferred`), exactly like the internal-command processor wake owed by
commands enrolled in the unit (released after the commit, before the flush), so an in-process handler only ever sees durable state
while the outbox carries everything that crosses a process boundary. A re-entrant call joins the
ambient transaction instead of nesting, and a Cosmos context is never enlisted at all, since
`SupportsTransactions` is false for it. **ADR-107** records that contract.

## The delivery side: OutboxProcessor

A background service, `OutboxProcessor`, drains the outbox. The details that make it production-grade:

- **It only touches its own outbox.** Under database-per-service, every relational source has its own
  `OutboxMessages` table, and the processor drains the sources its host owns. A host never races for
  another service's outbox rows. (That race was a real defect, fixed by going database-per-service;
  see ADR-006.)
- **Smart waiting, not a hot loop.** It wakes on a signal when new rows are written, and with
  `Outbox:ProcessingDelaySeconds` at its default of 0 a row is eligible as soon as it commits, so an
  integration event goes out within tens of milliseconds of the save. A host that sets a delay holds
  rows back deliberately, and when the processor sees rows that are pending but not yet eligible, it
  sleeps only until the earliest becomes eligible.
  Otherwise it sleeps the full fallback interval (default 2s locally; deployed environments set it high,
  for example 300s, to cut idle polling without adding latency). An eligibility delay is not what
  keeps the processor away from an event the saving process is still handling: on the async save path
  a local domain event's row is inserted already leased (`Outbox:LeaseSeconds`, under a fresh lock
  token), so no replica's poller claims it while the in-process dispatch runs, and a failed dispatch
  releases that lease so the processor retries promptly instead of waiting out the full lease.
- **Batches and retries.** It processes in batches of 50 and gives each message at most 5 delivery
  attempts (`Outbox:MaxRetries`) before dead-lettering it. A rejection by an open broker circuit is
  not an attempt, since that publish never left the process: it spends no retry and cannot
  dead-letter the row, which is re-leased for about the circuit's break duration plus jitter, capped
  at the lease. Delivery is at-least-once, with OpenTelemetry metrics for dead-letter tracking. Retries back off
  exponentially: attempt `n` waits `Outbox:RetryBackoffBaseSeconds * 2^(n-1)` (default base 10s),
  multiplied by a random jitter factor between 0.8 and 1.2 and then capped at the lease duration.
  The jitter is what keeps a batch that failed together (one dependency outage fails all 50 rows in
  the same instant) from retrying in lockstep and re-hammering that dependency on one shared
  schedule. The explicit backoff is also what makes the retry cadence a decision: without it, a failed
  message's claim would simply never clear, and the cadence would be an accident of the 300-second
  lease.
- **Lease-based claiming for scale-out.** Before dispatching, a replica claims its batch with an atomic
  lease (`OutboxMessage.LockedUntil`/`LockToken`, `Outbox:LeaseSeconds` default 300s); other replicas
  skip leased rows, and a replica that dies mid-batch releases its rows when the lease expires. Two
  replicas can run without double-dispatching, so correctness does not depend on `minReplicas: 1` and
  the replica count is a capacity decision (ADR-003).

The idle poll spans are deliberately suppressed from telemetry export (an `OutboxPollFilterProcessor`
in the Aspire package drops the recurring `OutboxPoll` activity), so polling does not dominate your
observability bill.

## The same code dispatches in-process and over a broker

Here is where the outbox earns its place in a framework whose whole thesis is "monolith now,
microservices later." The event you raised does not know how it will be delivered.

There is one abstraction, `IMessageBus`, with two implementations:

- `InProcessMessageBus`, used while the module lives inside the monolith. Delivery is a method call.
- `BrokerMessageBus`, used once the module is its own service. It publishes through the selected
  transport's `IBrokerPublisher`, and the transports are framework code over the vendor SDKs
  (RabbitMQ and PostgreSQL built in, Azure Service Bus and Amazon SQS in adapter packages; **ADR-118**).
  The reference apps run RabbitMQ in development and Azure Service Bus in production, selected by config.

`MessageBusSettings` selects the mode. Your aggregate code, your handler code, none of it changes when
you extract the module. The outbox is what makes that switch safe: a monolith that turns it on drains
the same durable record to an in-process handler today and to a broker tomorrow. This is the dual-dispatch design recorded in
**ADR-003**.

Which transport you get is a separate decision, and **ADR-066** records it: `MessageBus:Provider`
is a string with three built-in values (`InProcess`, `RabbitMq`, `PostgreSql`), and any other value
names a transport an adapter package registers (`AzureServiceBus` from MMCA.Common.Azure, `AmazonSqs`
from MMCA.Common.Aws; see [Cloud-neutral core, vendor adapters](cloud-neutral-vendor-adapters.md)).
The value is chosen at the deployment edge (the Aspire AppHost locally, Bicep environment variables
in production) rather than anywhere in application code. Every broker transport takes its retry,
redelivery and backpressure from one shared policy (`BrokerTransportPolicies`) over one settings
object, read by the framework receive pipeline that **ADR-118**'s native-transports amendment
records, so the products stay substitutable. ADR-066 also records how the production-only Azure
Service Bus binding is exercised: a dedicated emulator test tier, authoritative and gating deployment
in both ADC and Store through a freshness check on its last weekday-nightly pass. The two apps differ
on the merge. ADC also runs the tier on every pull request as a required check, so a
Service-Bus-only regression cannot merge there. Store runs it on the nightly alone, so there the
honest residual remains: a Service-Bus-only regression blocks the next deploy, though not the merge
that introduced it.

```csharp
// One abstraction, two transports. Application code depends only on IMessageBus.
// InProcessMessageBus  -> in-monolith, method-call delivery
// BrokerMessageBus     -> extracted service, IBrokerPublisher of the selected transport (RabbitMQ dev / Azure Service Bus prod)
```

Whether there is an outbox at all is resolved from that same mode. `MessageBus:EnableOutbox` is a
`bool?` that defaults to unset, and `MessageBusSettings.IsOutboxEnabled` reads
`EnableOutbox ?? !MessageBusProviders.IsInProcess(Provider)` (a blank provider counts as
`InProcess`). The inbox resolves the same unset default from the same provider, but it is not the
same rule: `IsInboxEnabled` is `!IsInProcess(Provider) && (EnableInbox ?? true)`, so under `InProcess`
an explicit `EnableInbox: true` still leaves the inbox off, while an explicit `EnableOutbox: true`
turns the outbox on. `AddInfrastructure` resolves the outbox posture once, at
registration: on the enabled path it registers `OutboxProcessor` and `OutboxCleanupService`, and on
the disabled path it registers neither and adds `OutboxDisabledNoticeService`, which logs one startup
line naming exactly what is not running. The one combination that cannot work is refused rather than
documented: `EnsureOutboxAvailableForProvider` throws when a broker transport is paired with an
explicit `false`, because `BrokerEventBus` writes the rows and `OutboxProcessor` is the only thing
that publishes them. The `OutboxMessages` table stays mapped either way, so flipping the flag is a
restart and never a migration (**ADR-100**). The direction that costs something is the in-process
default: a monolith that wants at-least-once delivery across a crash, and an in-process test host
that asserts on outbox rows or on a retried handler, both have to say so explicitly.

```jsonc
// Unset is the default, and the transport decides:
//   InProcess        -> outbox OFF, events dispatch synchronously, no rows, no processor
//                       (one startup notice says so)
//   any broker value -> outbox ON, and an explicit false throws at registration
{
  "MessageBus": {
    "Provider": "InProcess",
    "EnableOutbox": true
  }
}
```

Application, Domain, and Shared are forbidden from referencing a transport directly: a fitness test
(`MicroserviceExtractionTests`) fails the test run if a broker SDK the transports run on
(`RabbitMQ.Client`, `Azure.Messaging.ServiceBus`, the Amazon SQS and SNS clients) or the gRPC runtime
leaks upward, and a governance test fails on any MassTransit package version at all. The reliability
pattern and the extraction boundary are the same mechanism.

## When the consumer runs out of retries

The outbox makes the publish durable. It says nothing about what happens after the broker accepts the
message, and that is the other half of delivery. The outbox's own dead-letter path (a metric, an Error
log, a retention window) covers the publish leg only. On the consume side the transports move bytes
and nothing else: every one of them (RabbitMQ, PostgreSQL, Azure Service Bus, Amazon SQS) hands each
delivery to the one framework `BrokerReceivePipeline`, and that pipeline owns the whole failure policy
(**ADR-118**, Amendment 2026-11-23).

It runs in three stages. First, in-process retry: the consumer (inbox, origin restore, handlers) runs
up to `MessageBus:RetryLimit + 1` times, each attempt in a fresh DI scope, with an exponential delay
between attempts (defaults: 5 retries, starting at 1s and doubling to a 30s cap). Second, once every
retry has failed, second-level redelivery: the pipeline asks the transport to put the message back on
the host's queue after the next `MessageBus:RedeliveryIntervalsSeconds` step (default one minute, ten
minutes, one hour), the right tool for a dependency that will come back, but not within seconds.
Third, once the redeliveries are spent too, the dead-letter: one Error log line naming the event type,
the message id and the queue, and one increment of `broker.fault.count`. That counter lives on a meter
named `MMCA.Common.Broker`, is tagged by `event_type`, `queue` and `reason`, and covers every message the
framework dead-letters. A delivery that no retry can fix skips straight to the dead-letter: a body that
does not deserialize, an event name the host has no subscription for, an origin that fails verification
where origin signing is enforced, or an event older than the inbox retention window, whose
inbox rows may already be purged.

Because the pipeline logs and counts at the moment it dead-letters, there is no fault consumer and no
fault topic: `RegisterIntegrationEventConsumer<TEvent>()` takes no arguments, and with one queue per
host each service only ever sees its own failures. The pipeline never throws for a handler or payload
failure and never replays a dead-lettered message, deliberately: recovery logic at that point would be
a third retry policy hiding behind the two that already exist. The one exception it lets out is the
host's own cancellation, and the transport then leaves the message unacknowledged so the broker
delivers it again after the restart.

Redelivery works the same way on every transport, each through its own native mechanism: RabbitMQ
through per-interval delay queues (no plugin), PostgreSQL through the row's visibility time, Azure
Service Bus and Amazon SQS through native scheduling, with any interval longer than a transport's cap
shortened to it (Amazon SQS caps a message delay at 15 minutes). A configured list replaces the default
rather than merging with it, and `[0]` turns redelivery off. Two honest costs ride along. An event
redelivered an hour later runs its handlers an hour after the original attempt, so the consumer-side
inbox and every idempotent handler have to stay correct across that span rather than across a retry
burst. And the counter only observes: a dead-lettered message sits in the transport's dead-letter
location until a human replays or discards it. Both reference applications alert on the Service Bus
dead-letter count of their host queues, but there is no automated replay path.

## The write that skips the whole pipeline

Everything above depends on one assumption: that writes go through `SaveChangesAsync`. There is a
write that does not, and it is worth knowing before you reach for it, because the pipeline failing
silently is the whole problem.

`ExecuteUpdate` issues set-based SQL directly. It never materializes entities, never populates the
change tracker, and therefore never runs the interceptor that stamps audit fields. A bulk update
written the obvious way updates the rows and quietly leaves `LastModifiedOn` and `LastModifiedBy`
holding whoever touched the row last, possibly years ago. Nothing throws. The rows are correct and the
audit trail is wrong, which is the worst combination, since the failure is invisible until an auditor
asks.

The framework's `IWriteRepository.ExecuteUpdateAsync` closes that hole by stamping the fields by hand:

```csharp
// ExecuteUpdate bypasses the save pipeline's audit interceptor, so stamp the
// modification audit fields here unless the caller assigned them explicitly.
if (!builder.SetsProperty(nameof(IAuditableEntity.LastModifiedOn)))
{
    var now = timeProvider.GetUtcNow().UtcDateTime;
    builder.Set(e => e.LastModifiedOn, (DateTime?)now);
}

// With no current user (a background or system scope) the editor is the default sentinel,
// exactly as the save pipeline attributes a system save; leaving the column alone would keep
// crediting the change to the previous human editor.
if (!builder.SetsProperty(nameof(IAuditableEntity.LastModifiedBy)))
{
    builder.Set(e => e.LastModifiedBy, currentUserService?.UserId ?? default);
}
```

The mechanism that makes this possible is small and reusable: rather than handing EF's setter builder
straight to the caller, the repository collects the assignments into an `UpdatePropertySetterBuilder`
first. Because the assignments are captured rather than applied immediately, the repository can ask
`SetsProperty(...)` what the caller already set, add what is missing, and only then replay everything
onto EF via `Apply`. Intercepting a fluent API is usually awkward; buffering it makes it easy.

The `unless the caller assigned them explicitly` clause matters, since a reconciliation sweep that
wants to attribute the change to a system actor rather than the current user can set the fields
itself and the repository will not overwrite them.

Two limits are worth stating plainly. This is a **set-based** write, so it raises no domain events and
writes no outbox rows, which means everything this article describes does not apply to it. That is
the correct trade for a maintenance sweep over thousands of rows and the wrong one for a business
operation, so reach for it when you are reconciling state, not when you are expressing intent. And
`ExecuteUpdate` will not be caught by the same review reflex as `SaveChanges`, so the safe default is
to route it through the repository rather than calling it on a `DbSet`.

## Trade-offs, honestly

The outbox is not free, and the rubric review of this framework names the rough edges:

- **At-least-once means duplicates are possible.** A consumer can receive the same event twice (publish
  succeeded, the "mark processed" step did not). The framework does not just
  document this, it ships a consumer-side inbox that is on by default for a broker transport:
  `IInboxStore` (`EfInboxStore` records processed messages in an `InboxMessages` table) dedups by
  `MessageId`, and `MessageBus:EnableInbox` is a `bool?` that resolves ON for any broker transport
  (RabbitMQ, PostgreSQL, Azure Service Bus, Amazon SQS) when unset. `NoOpInboxStore` is reached only through an explicit `EnableInbox=false`,
  and that opt-out logs a startup Warning rather than staying silent. The inbox is keyed per
  handler, not per message (**ADR-021**; every deployed service host also sets `EnableInbox: true`
  explicitly, four in ADC and three in Store). The consumer skips any handler the inbox already
  records for that message, runs the rest in order, and records each one as it returns; a throwing
  handler stops the loop with nothing recorded for it, so the retry or redelivery runs only the
  failed handler and the ones after it. The framework's persisting handlers derive from
  `ScopedIntegrationEventHandlerBase`, which stages the handler's inbox row in the scope it opens
  before the subclass runs, so the subclass's first save commits the row in the same transaction as
its own writes to the inbox's database, and a crash cannot separate them. A subclass that saves more
than once wraps the saves in `IUnitOfWork.ExecuteInTransactionAsync`; otherwise a crash between two
saves loses the later ones, because the first one already marked the message. If the subclass throws after saving, the base
  revokes that row so the redelivery runs it again. The honest residual is narrower but real: a
  handler that never saves on that scope has its row written after it returns, so a crash in that
  window redelivers the event, and a handler that saves and then fails runs again over what its
  earlier save wrote. Handlers must still be idempotent.
- **The table grows, but it self-purges.** Processed outbox rows accumulate, and the serialized
  payloads can contain PII, so the framework ships an automatic `OutboxCleanupService` that sweeps every
  relational source and deletes processed rows whose `ProcessedOn` is older than `Outbox:RetentionDays`
  (default 7 days; set `0` to disable) on an `Outbox:CleanupIntervalHours` cadence (default 6 hours). The
  same sweep also purges dead-lettered rows (retries exhausted, never delivered) on their own
  `Outbox:DeadLetterRetentionDays` window (falling back to `RetentionDays`), so failed payloads do not
  linger in the pending index forever. The
  residual decision is yours: pick a retention window that satisfies your compliance and replay needs,
  since that setting is what decides how long PII-bearing payloads linger. This is where it intersects
  the compliance category.
- **Latency.** Delivery is near-real-time, not instant. On the happy path the post-save signal wakes
  the processor and the row publishes within tens of milliseconds (`Outbox:ProcessingDelaySeconds`
  defaults to 0), and the poll interval only paces idle polling, which is why a deployed host can set
  it to 300s. The latency cost lives on the failure paths: a failed publish waits out its exponential
  backoff, and a failed consume walks through in-process retries and then redeliveries a minute, ten
  minutes and an hour apart. That is the correct trade for durability, but size the backoff and the
  redelivery intervals for your workload.
- **It is per source and best-effort sequential.** There is no two-phase commit across sources; the
  outbox is the cross-source consistency mechanism, not distributed transactions.

None of these are reasons to skip it. They are the reasons to configure it deliberately.

## Apply this even without MMCA

The idea ports to any stack:

1. Write the event row in the **same transaction** as the state change. If your ORM cannot do that,
   you do not have an outbox, you have a hopeful second write.
2. Drain it with a **separate** worker that retries on failure and marks rows processed only after a
   confirmed publish.
3. Make consumers **idempotent**, because at-least-once will eventually deliver a duplicate.
4. Give the table a **retention policy** before it becomes a compliance problem.

The rule of thumb is the takeaway: **if you ever persist and publish in two steps, you have a
consistency bug. Make it one step.**

---

**What we covered:** why "save then publish" loses messages, how the transactional outbox makes the
persist and the publish atomic, how MMCA.Common automates it through `SaveChanges` + `OutboxProcessor`,
and why the same mechanism powers both in-process dispatch and broker delivery.

**Next in the series:** Database-per-service inside a monolith, the design the outbox quietly depends on.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-003 behind this
pattern, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-003 (outbox dual-dispatch): `Website/docs-src/adr/003-outbox-dual-dispatch.md` in the docs site.

*Tags: .NET, C Sharp, Microservices, Distributed Systems, Software Architecture*

*Notes: 2026-12-24: corrected the ambiguous-commit recovery advice (`[Idempotent]` stores only 2xx,
`MMCA.Common.API/Idempotency/IdempotencyFilter.cs:474`, `:491`, `:532`; coded 500,
`MMCA.Common.Shared/Http/CommitOutcomeUnknown.cs:31`; `DbContextFactory.cs:291-299`), the fault counter tags
and the two extra straight-to-dead-letter causes (`Messaging/BrokerMetrics.cs:30-41`, `:85-90`;
`Messaging/Consumers/BrokerReceivePipeline.cs:128-145`), the inbox-row limits
(`ScopedIntegrationEventHandlerBase.cs:45-50`, `:56-58`), and three places that read as if the outbox
were on in process by default (`Messaging/MessageBusSettings.cs:187`).
Earlier: re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/CHANGELOG.md:7`), the
`/update-medium` audit of 2026-12-11 (run wf_8bed0277-173, findings `09`, verdict Needs-edit); every
changed or re-anchored claim below was re-read in source this run. Paths are under
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/` unless stated. Changes in this pass:
(1) ADR-066 residual. ADC's `cross-service-tests.yml` runs on every pull request to main
(`MMCA.ADC/.github/workflows/cross-service-tests.yml:34-35`) and `servicebus-emulator-smoke` is a
required check (`:25-30`; `MMCA.ADC/AGENTS.md` CI/CD section), job declared `:169`, weeknight cron
`:41`, deploy freshness gate requiring that job (`MMCA.ADC/.github/workflows/deploy.yml:1391-1408`).
Store's workflow has only `workflow_dispatch` and the weeknight cron
(`MMCA.Store/.github/workflows/cross-service-tests.yml:29-35`), job `:168`, freshness gate
(`MMCA.Store/.github/workflows/deploy.yml:1167`, `:1175`), and Store's required checks do not list it
(`MMCA.Store/AGENTS.md` Contribution Flow). ADR-066 records the deploy-gating tier in both apps
(`Website/docs-src/adr/066-broker-transport-selection.md:6-12`) but not ADC's merge gate, so the
article credits the merge gate to the workflow, not the ADR. (2) Outbox and inbox posture are not
the same rule: `Messaging/MessageBusSettings.cs` `IsInboxEnabled` `:149`, `IsOutboxEnabled` `:187`;
"character for character" removed. (3) Inbox bullet rewritten to the per-handler inbox:
`Messaging/Consumers/InboxHandlerLoop.cs` summary `:7-20`, `RunAsync` `:33`, skip `:61-65`, record
`:76`, rethrow `:97-105` (called from `Messaging/Consumers/IntegrationEventConsumer.cs:83`);
`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs`
staging doc `:36-51`, `Stage` `:81`, revoke on failure `:96-103`. The prior "stages, abandons,
`CompleteAsync`" description and the "never carry the staged row" residual no longer match source.
(4) Version stamp v1.319.0 to v1.344.0 in header and here.
Re-read this run behind unchanged prose: `Persistence/Outbox/Administration/OutboxSettings.cs`
`BatchSize` 50 `:17`, `MaxRetries` 5 `:26`, `PollingIntervalSeconds` 2 `:36`, `ProcessingDelaySeconds`
(default 0) `:50`, `RetentionDays` 7 `:77`, `CleanupIntervalHours` 6 `:87`, `LeaseSeconds` 300 `:100`,
`RetryBackoffBaseSeconds` 10 `:117`, `DeadLetterRetentionDays` `:130`;
`Persistence/Outbox/Processing/OutboxProcessor.Retry.cs` open circuit spends no retry `:29-38`,
re-lease `:51-54`, dead-letter at `RetryCount >= MaxRetries` `:74`, `ComputeRetryBackoffSeconds`
`:160-161`; `OutboxProcessor.Claim.cs` `ClaimEligibleAsync` `:32` (invoked `OutboxProcessor.cs:221`);
`Persistence/Polling/PollingLoop.cs` `ComputeRetryBackoffSeconds` `:197`, jitter `0.8 + r * 0.4`
`:206`, `ComputeCircuitOpenBackoffSeconds` `:219-220`, `NextJitter` `:223`;
`Messaging/MessageBusSettings.cs` `Provider` `:26`, `RetryLimit` 5 `:95`, `RetryMinIntervalSeconds` 1
`:102`, `RetryMaxIntervalSeconds` 30 `:108`, `EnableInbox` `:139` (InProcess ignores it `:133-136`),
`EnableOutbox` `:179`, redelivery default `[60, 600, 3600]` `:197`, replace-not-merge, `[0]` off and
the SQS 15-minute cap `:203-208`, per-transport mechanism `:214-217`;
`Messaging/Transports/MessageBusProviders.cs` `InProcess` `:16`, `RabbitMq` `:19`, `PostgreSql` `:28`,
`IsInProcess` (blank counts) `:42-46`; `Messaging/BrokerMetrics.cs` `MeterName` `:23`,
`broker.fault.count` `:33`; `Messaging/Consumers/BrokerReceivePipeline.cs` class `:29`, `ProcessAsync`
`:108`, `AfterRetriesExhausted` `:210`, tags `event_type` and `queue` `:227-228`;
`Messaging/Broker/IBrokerConsumerBuilder.cs:13` (no fault consumer); `DependencyInjection.cs`
`EnsureOutboxAvailableForProvider` call `:303`, enabled registration `:305-309`,
`OutboxDisabledNoticeService` `:312`; `DependencyInjection.Messaging.cs`
`EnsureOutboxAvailableForProvider` declared `:282` (call `:83`), `EfInboxStore` `:162`,
`NoOpInboxStore` `:176`; `DependencyInjection.Jobs.cs` `AddAuditTrail` `:113`; the seven
`AddAuditTrail` hosts: `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:106`, Catalog
`:94`, Identity `:102`; `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:203`,
Conference `:274`, Engagement `:129`; `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:115`;
explicit `EnableInbox: true` in the four ADC and three Store service `appsettings.json` files;
`OrderCancelled` raised at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Cancellation.cs:33`;
Service Bus dead-letter alerts `brokerDeadLetterAlert` on `DeadletteredMessages`
(`MMCA.ADC/infra/main.bicep:819`, metric `:838`; `MMCA.Store/infra/main.bicep:577`, metric `:596`).
Carried without a line re-read this run (prose unchanged, confirmed by the 2026-11-25 pass):
`TransactionCommitAmbiguousException.cs`, `SQLServerDbContext.cs` (`EnableRetryOnFailure`, 5 retries,
10s), `DbContextFactory.cs` (`ExecuteInTransactionAsync`, `ResetForRetry`, `TryCommit`, best-effort
rollback, `FlushEnrolledCommandsBeforeCommitAsync`, `SupportsTransactions`), `UnitOfWork.cs`,
`TransactionalCommandDecorator.cs`, `EFRepository.ExecuteUpdateAsync` (the snippet) and
`UpdatePropertySetterBuilder.cs`, `AuditTrailSettings.cs`, `AuditTrailSaveChangesInterceptor.cs`,
`PiiRedactor.cs`, `OutboxCleanupService.cs`, the fitness-test anchors
(`ArchitectureRules.Transport.cs`, `MicroserviceExtractionTestsBase`, `DependencyVersionTestsBase`),
and the paragraph-level anchors into ADR-003, ADR-021, ADR-075, ADR-087, ADR-100, ADR-107 and
ADR-118 (Amendment 2026-11-23).
Flag (2026-11-25, still open): ADR-087 Context and ADR-066's later sections still describe
MassTransit; reconciling them is owed to `/update-adrs`. Flag (2026-12-11): ADR-066 does not record
ADC's pull-request merge gate on `servicebus-emulator-smoke`.
Section history: "The write that skips the whole pipeline" added 2026-07-27; "When the commit itself
is ambiguous" 2026-08-01, its per-source outcome paragraph 2026-08-15; the transport-selection
paragraph 2026-08-07; "The third participant in that sequence: the change trail" 2026-08-14; "When the
consumer runs out of retries" 2026-08-19, rewritten 2026-11-25 for the native transports; the
outbox-posture and transaction-contract paragraphs 2026-09-19. Prior passes: 2026-11-25 (v1.319.0),
2026-10-29 (the v1.265 line), 2026-10-22 (v1.250.0), 2026-10-08 (v1.233.0), 2026-10-02 (v1.221.0);
their line anchors are superseded by the ones above and their change records live in this file's
Website git history.*

- Full series index: https://ivanball.github.io/writing.html
