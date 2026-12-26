# 4. Domain & Integration Events + Outbox Dual-Dispatch

**What this chapter covers.** This group is the codebase's *event spine*: how an aggregate says
"something happened", how that fact is persisted so it cannot be lost, and how it eventually reaches
every interested handler, whether that handler lives in the same process or in an extracted
microservice across a broker. Three questions drive the whole design. *How do we publish events
reliably when persistence and dispatch are separate steps that can each fail independently?* *How do
we keep application code identical whether a module ships inside the monolith or as its own service?*
And *how does a small single-process application avoid paying for machinery it does not need?* The
answer to the first is the **transactional outbox** with an at-least-once background drainer
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)); the answer to the
second is a **transport-agnostic message bus** plus a consumer-side **inbox**
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html),
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html),
[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)); the answer to the
third is a pair of resolved posture flags that turn the outbox and the inbox on for a broker and off
for the in-process transport, with one startup log line when the outbox is off or when a broker host
turns its inbox off. The types here implement all
three: the event contracts, the in-process dispatcher, the outbox and inbox tables with their
background services and admin surface, and the swappable in-process/broker buses. Two opt-in
capabilities are built on top of that spine and live here too: outbound **webhooks**, which carry an
integration event to an external subscriber as a signed HTTP POST
([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)), and the
**process-manager** primitive, which drives a long-running process from domain events and timeouts
([ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html)).

If you have not yet met the **Result pattern**, **aggregate roots and domain events**, or the
**database-per-service** rule, skim [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)
first: this chapter builds directly on them.

## The two kinds of event

Everything starts with two interfaces in the Domain layer. [`IDomainEvent`](#idomainevent) is
the base contract: a `DateOccurred` timestamp (when the *business* action happened, not when it was
dispatched,
`MMCA.Common.Domain/Interfaces/IDomainEvent.cs`) and a `MessageId` GUID used for
consumer-side deduplication.
[`IIntegrationEvent`](#iintegrationevent) *extends* `IDomainEvent` and adds no members
(`MMCA.Common.Domain/Interfaces/IIntegrationEvent.cs`): it is a pure role marker. The distinction
is semantic and load-bearing. A **domain event** is *intra-module* (raised and handled inside one
bounded context); an **integration event** is *inter-module* (one module publishes, others react,
for example Identity's `UserRegistered` consumed by another module). Because integration events *are*
domain events, they ride the exact same outbox table and processor, whether an aggregate raises them or
code publishes them through `IEventBus`. What differs is only how they are *delivered* after capture, which the routing rules below
make precise.

The base records supply the defaults. [`BaseDomainEvent`](#basedomainevent) stamps `DateOccurred` at
construction (`MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs`) and mints a fresh `MessageId`, both `init` so a deserialized event keeps
the values it was created with. Its remarks call out the trap that follows from being a `record`:
structural equality is *not* a deduplication mechanism, because those two defaults differ per
instance, so two logically identical events are never equal. Dedup is the
inbox's job, keyed on `MessageId` plus the handler's name. A second remark defends the creation-time stamp as a domain-modelling
choice rather than an untestable clock: an event's occurrence instant *is* the moment the aggregate
raises it, and threading a `TimeProvider` through every aggregate to move that stamp would not improve
the model.

[`BaseIntegrationEvent`](#baseintegrationevent) adds a `virtual SchemaVersion` defaulting to `1`
(`MMCA.Common.Domain/DomainEvents/BaseIntegrationEvent.cs`). Additive or optional field changes keep
the version, but a breaking change (a renamed, removed, or retyped field) requires a NEW event type
plus an **upcaster**, never a silent reshape of an existing contract
([ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html)). That
upcaster is a registration, not a convention
([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)): the module calls
`services.AddEventUpcaster<FooV1, FooV2, FooUpcaster>()`, and a host still receiving the retired
contract over a broker adds `RegisterUpcastedIntegrationEventConsumer<FooV1>()` beside its
`RegisterIntegrationEventConsumer<FooV2>()`. Handlers are then
written once, against the newest contract. `SchemaVersion` is virtual with a default, so an event declares it only
when its version is not `1`.

Two reusable shapes sit on top of those bases.
[`EntityChangedEvent<TIdentifierType>`](#entitychangedeventtidentifiertype) is a CRUD-lifecycle event
carrying a [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate)
(Added/Updated/Deleted) and the affected `EntityId`
(`MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs`), so entities do not each hand-roll
three near-identical event records; its own remarks reserve it for generic lifecycle events and send
state-machine transitions such as `OrderPaid` back to `BaseDomainEvent`. [`OutputCacheEvictionRequested`](#outputcacheevictionrequested) is the
framework's one concrete integration event
(`MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs`): a tag list broadcast to every service that subscribes to it with `RegisterOutputCacheEvictionConsumer()` (one replica of each takes the message, so a Redis-backed output cache is what shares the eviction with the others), because ASP.NET Core's output cache is per host and a
write in the owning service otherwise leaves a stale response in front of every other replica. Its `Tags` list defaults to empty rather than being
`required`, so a message arriving without the field deserializes into a harmless no-op instead of
faulting a consumer, and it carries an explicit
`[EventName("Common.OutputCacheEvictionRequested.v1")]` identity.

This split (markers and base records in `Domain`, all dispatch and persistence machinery in
`Application`/`Infrastructure`) is textbook `[Rubric §3, Clean Architecture]` (the domain declares
*what* an event is; outer layers decide *how* it travels) and `[Rubric §6, CQRS & Event-Driven]` (an
explicit, first-class event model rather than implicit side effects). The `SchemaVersion` plus
upcaster convention is the `[Rubric §9, API & Contract Design]` angle: an event on the wire is a
versioned contract like any API surface.

## Stored identity: what a row remembers an event as

An event in memory is a CLR type; an event in a table is a *string*. Which string it is decides
whether a row survives a refactoring, and [`EventNameResolver`](#eventnameresolver) is the
cached lookup that answers it in Infrastructure for both storage sites
(`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs`);
[`InboxConsumer`](#inboxconsumer) restates the inbox half in the Application layer. An event that declares
[`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) is stored under that
declared name, which no rename, namespace move, or assembly move changes. An event without one keeps
its default identity: `GetStorageName` falls back to the
assembly-qualified name for the outbox and `GetInboxName` to the short
type name for the inbox. That fallback is what makes the attribute opt-in. The declared name is cached per type, including the
`null` "no attribute" answer, so the common unannotated case pays one reflection lookup per type per
process rather than one per event. The reverse direction, resolving a
stored name that is not a CLR name, scans loaded assemblies lazily and degrades to the types that did
load when a dependency is missing.

## Raising and capturing: where the outbox is written

Aggregates raise events by calling `AddDomainEvent()` (see
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
in G02), which simply buffers them on the entity. Nothing is dispatched yet; the events ride along
until the next save. The actual capture happens in EF Core's save pipeline, in
[`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
(G07). On `SavingChanges` it snapshots the change tracker's aggregate roots that have buffered events
and calls [`OutboxMessage.FromDomainEvent(...)`](#outboxmessage) for each event that needs a row. An
integration event always gets one; a local event gets one only when this host has a handler registered
for its exact type, and otherwise it is neither stored nor dispatched. The factory serializes the event
to JSON with the System.Text.Json defaults, so an event that holds a reference cycle fails the save with
a `JsonException` instead of being stored with data missing. It also resolves the stored `EventType`
through `EventNameResolver`, captures the current W3C trace id, span id and trace flags, and copies the caller's ambient
[`OutboxOrigin`](#outboxorigin) (user, roles, permission claims, tenant, correlation id) onto the row
(`MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`). Those
[`OutboxMessage`](#outboxmessage) rows are `Add`ed to the *same* `DbContext`, so the outbox row and the
aggregate change land in **one atomic transaction**
(`MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
This is the single most important guarantee in the chapter, and it holds wherever rows are written: on
a relational context with the outbox on. The outbox is on in every
broker deployment and in any monolith that sets `MessageBus:EnableOutbox=true`; a default in-process host
writes no rows at all, as the posture section below explains. Where it holds, if the business data committed, every event that
needs a row is durably recorded; if the transaction rolled back, neither the data nor
the events exist. There is no window where they
disagree. `[Rubric §8, Data Architecture]` (transactional integrity) and `[Rubric §6]` both hinge on
this atomicity. Crucially, the rows go to the same physical database as the aggregate: every
relational source owns its own `OutboxMessages` table, never a shared one
([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html); the table, its origin
columns, and its three filtered indexes, pending, processed, and ordering, are configured in
`MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`, together
with the inbox's table and its unique (message, consumer) index; see the
[primer on database-per-service](00-primer.md#2-architectural-styles-this-codebase-commits-to)).

Two details of the capture exist to stop *duplicate* rows. The interceptor snapshots exactly the events
it captured and removes exactly those again after dispatch, so anything a handler raises mid-dispatch
survives to a later capture instead of being wiped. Inside an open transaction it removes them at once,
before the deferred dispatch, so a second save in the same transaction cannot capture them again. And a save that started but never completed (a failed
save followed by an execution-strategy retry) has its still-Added outbox rows detached before the next
capture, so the retry does not write a second row per event.

## The routing split: local events dispatch in-process, integration events wait for the bus

Here is the detail that most people get wrong, and it is the heart of the design. After the
transaction commits (`SavedChanges`), the interceptor does **not** treat all captured events the same.
Pure **domain** events (the *local* events) are dispatched in-process through
[`IDomainEventDispatcher`](#idomaineventdispatcher) and their outbox rows are then marked processed.
**Integration** events are deliberately *not* dispatched in-process at all: their outbox rows stay
unprocessed, and the background [`OutboxProcessor`](#outboxprocessor) later publishes them through
[`IMessageBus`](#imessagebus), so the registered transport (in-process for the monolith, broker for an
extracted service) decides delivery. That
routing is what makes `AddDomainEvent(someIntegrationEvent)` broker-correct: without it, such an event
would be dispatched locally and marked processed, silently never reaching the wire. On the asynchronous
save path the local rows are also inserted already **leased**: each save stamps them with a
`LockedUntil` of `LeaseSeconds` ahead under a fresh `LockToken`, so the processor cannot claim a local
row while its in-process dispatch is still running, unless that work outlasts the lease; the synchronous path never dispatches in-process, so its rows go in unleased. When the context
has no outbox table (Cosmos) *or* the outbox is off, which is what the in-process transport resolves to
unless the host sets `MessageBus:EnableOutbox=true`, the interceptor writes no rows and falls back to
dispatching *everything* in-process, since nothing would carry integration events to a processor
anyway. That fallback runs on an asynchronous save only: a synchronous save dispatches nothing and leaves
the events on their aggregates for a later asynchronous save. One more subtlety: when the save runs inside
a Transactional command's transaction, all this post-save work is *deferred until after commit*
by [`TransactionRunner`](group-07-persistence-ef-core.md#transactionrunner), which flushes it once the
commit succeeds and drops it on rollback (`ApplicationDbContext` does the same for the transaction it
opens itself), so handler side effects never act on state that could still roll back.

The mark-processed step is not a second nested `SaveChanges`. It goes through
[`OutboxFinalizer`](#outboxfinalizer), which stamps every row in the batch with a single set-based
`ExecuteUpdate` and then re-syncs the change tracker (original value first, then clearing `IsModified`)
so a later save does not re-issue the statement
(`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxFinalizer.cs`), keeping the hottest write
path (every event-raising command) free of an extra full save. The `ProcessedOn` stamp comes from an
injected `TimeProvider`, so a test's fake clock moves it together with the processor's lease, backoff,
and retention arithmetic.

Which rows reach that step is decided one event at a time. [`InProcessDispatch`](#inprocessdispatch)
is the dispatch loop the interceptor and [`InProcessEventBus`](#inprocesseventbus) share, so the two
cannot drift on how a failing event is settled
(`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`). Its
`DispatchBackedAsync` hands the dispatcher one event per call and reports which outbox rows were
delivered and which were not, so the caller marks processed exactly the events that succeeded. A failure
holds back only the later events that share the failed event's ordering key, handed to the processor
unattempted so that key stays in order, while unkeyed events and other keys carry on; each failure is one `Warning` naming the event type. `DispatchUnbackedAsync` is the path with no outbox row behind it (the
outbox is off, or the engine is not relational): nothing retries such an event, so each failure is
logged at `Error` and the next event still dispatches. In both, the
isolation is per event, not per handler: the dispatcher runs one event's handlers in sequence, so a
throwing handler still skips the handlers registered after it for that event. The undelivered rows go
back through `ReleaseLeaseAsync`, which clears their lease guarded by the save's own token, so a row a
processor has since claimed is left alone, and the processor can take them once the processing delay has
elapsed instead of waiting out the full lease. That release is best
effort: a failure there is logged and the rows simply wait out the lease.

The dispatcher itself
([`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher)) is a small, performance-conscious piece of
machinery. For each event it resolves every registered
[`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent) and, if the event is also
an integration event, every
[`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
(`MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`), invoking each through a **compiled
expression-tree delegate cached per (event type, handler interface)** so the generic `HandleAsync` call
avoids reflection and boxing at runtime, relevant to
`[Rubric §12, Performance & Scalability]`. The integration branch runs the event through
[`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry) first, so a retired
contract (including one deserialized from an outbox row written before an upgrade) reaches the handlers
written against its successor; the domain-event branch is deliberately
untouched, because intra-module handlers keep receiving the original type and instance.

Two optional bases exist for handlers that perform side effects (email, downstream writes), and the
contract of both is the opposite of what "safe" suggests.
[`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent) logs the failure with
handler and event context and then lets the exception **propagate unchanged**, through an exception
filter so the log write precedes any unwinding and the stack trace stays intact
(`MMCA.Common.Application/DomainEvents/SafeDomainEventHandler.cs`);
`OperationCanceledException` passes straight through with no log line, because host shutdown is not a
delivery failure. Swallowing would make the "the outbox will retry it"
promise false: a handler that reports success gets its outbox row marked processed, so nothing retries
and the side effect is lost. Redelivery is **per event**, as the
class remarks state: the shared dispatch loop settles each event on its own and leaves unprocessed only
the failed event and any later event sharing its ordering key, and the whole batch goes back to the
processor only when the dispatch is cancelled or the mark-processed step itself fails. What the processor repeats is every
handler of the failed event, including the ones that had already succeeded before the throw.
[`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
is its cross-module sibling and adds the one thing integration handlers all need: because they are
registered as singletons they cannot constructor-inject a scoped service, so the base opens an
`AsyncServiceScope` per delivery and hands the subclass that scope's provider
(`MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs`), with the same
log-and-rethrow envelope and an overridable `LogHandlerFailure` for source-generated logging. On a broker consume it also stages the handler's
inbox row in that scope before the subclass runs and revokes it if the subclass throws, covered in the
inbox section below. Subclasses of either base
must be idempotent: on the outbox path a redelivery re-runs every handler of the failed event, and on
the broker path the per-handler inbox narrows that to the failed handler and the ones after it.

## Who the delivery runs as: the captured origin

A delivered event runs a poll cycle later, on another thread and possibly in another process, so
without help it would run as an anonymous, tenant-less system call: a handler reading
`ICurrentUserService` would see nobody, its writes would carry the system audit sentinel, a
shared-database host would read no tenant-owned rows, and the delivery could not be joined back to the
interaction that produced it. [`OutboxOrigin`](#outboxorigin) is the record struct that closes that
gap: five positional values (user id, roles as a comma-separated list, permission claims as JSON, tenant id, correlation id,
`MMCA.Common.Infrastructure/Persistence/Outbox/OutboxOrigin.cs`). The permissions value is an array of
strings, or an object when it also carries view-as claims or an origin signature. It is deliberately the
mirror of [`InternalCommandOrigin`](group-07-persistence-ef-core.md#internalcommandorigin) so the two
background hops capture the same values through the same helper and cannot drift. It carries no trace context, because
[`OutboxMessage`](#outboxmessage)'s `TraceId`, `SpanId` and `TraceFlags` already do and are stamped from the ambient `Activity` rather than from a scope. A `default` value means "nothing was captured", which is exactly what a
seeder, a design-time write, or a row written before these columns existed reads back as; `FromDomainEvent`'s `origin` parameter is defaulted for the same reason, so a caller with nothing to capture passes only the event.

Capture is one read per save, not one per event. The interceptor is a singleton and cannot reach a
scoped service, so [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) attaches a
live accessor to the scoped context and the interceptor reads it once
through `CurrentOutboxOrigin`; the two event buses do the same once per batch. One save is one scope's work, so every row
of that save carries the same origin by construction. The values land on five nullable columns of the
row: tenant, roles, and correlation id are mapped with explicit widths, while
the permissions column is unbounded and never truncated.

Restore is per row, immediately before delivery, and on a scope of the row's own. The processor creates
a FRESH DI scope for each row, for the batch's target, and hands the row's five values to the shared
[`AmbientOrigin`](group-14-module-system-composition.md#ambientorigin) helper, which writes them onto
that scope before the payload is even deserialized, stamping the rebuilt identity with an `Outbox`
authentication type (`OutboxProcessor.Dispatch.cs`). A fresh scope is what lets the tenant change
between rows of one shared-target batch, since the tenant context refuses a change once resolved, and it
means one row's identity can never answer for another's; the cycle scope's context still holds the
claimed rows and writes the lease renewals and the outcomes, so only delivery moves to the row scope. The
in-process path then gets the right ambient context for free, and on the broker path
[`BrokerMessageBus`](#brokermessagebus) reads those same scoped services back out to stamp tenant,
user, roles, permissions, and correlation headers on the outgoing message, collecting only values that are actually
present so an absent header keeps meaning "the publisher had nothing to say" rather than becoming a
false answer. On the far side,
[`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) applies the mirror step through
`ConsumerOriginRestore` *before* the inbox is touched, because under database-per-tenant the restored
tenant is what routes the store to the right database, and a message without those headers restores nothing (the helper itself is in
[G14](group-14-module-system-composition.md#consumeroriginrestore)). The restore handle stays open for
the whole consume, so a handler that opens its own scope from the root factory still runs as the
publisher's origin. The identity rebuilt from those
headers is stamped with an `IntegrationEvent` authentication type, which is what makes it count as
authenticated and names the hop it came back from. One mechanism
therefore carries the authorization principal, the audit stamps, the tenant routing, and the
correlation id across both asynchronous hops: `[Rubric §11, Security]` and
`[Rubric §13, Observability & Operability]` at the same time.

An event handled in the process that raised it crosses no hop, but its handlers still need the saver's
context when they open their own scope. Both paths of [`InProcessDispatch`](#inprocessdispatch)
therefore publish the saver's origin for the duration of the dispatch, through
`AmbientOrigin.PublishSaver`: a scope opened by a handler gets the saver's tenant and correlation id. The
saver's user is handed on this way only when the dispatch runs inside a background hop; during a web
request the handler's scope reads the request's own principal.

A restored identity is only as trustworthy as the row or message it came from, so both hops can be signed
([ADR-150](https://ivanball.github.io/docs/adr/150-authenticated-origin-on-background-hops.html)). When a
host configures keys under `MessageBus:OriginSigning`,
[`OriginSigner`](group-14-module-system-composition.md#originsigner) computes an HMAC-SHA256 over the
origin values and the payload. A save-changes interceptor signs each row, `BrokerMessageBus` signs each
message, and the receiving side verifies before any handler runs. An origin with no user, roles,
permissions or tenant is neither signed nor checked. The default `Permissive` mode restores an
unsigned or failed origin anyway, with a `Warning`. Under `Enforce` (from `EnforceAfterUtc`, when that is
set), an outbox row that fails runs with no user and without the row's tenant, and a broker message that
fails is dead-lettered without running a handler.

## The safety net: how the processor schedules itself

The [`OutboxProcessor`](#outboxprocessor) is a `BackgroundService` and the most intricate type in the
group; most of its complexity is about **not** wasting work. It exists because the steps between
*commit* and *mark-processed* can be interrupted: the process can crash, or in-process dispatch can
throw. When that happens the row stays unprocessed (and the interceptor releases its lease and signals
the processor on its failure path) and the processor
catches it on a later cycle. This is the **at-least-once** guarantee of
[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html). Its unavoidable cost is
that the *same* event may be delivered more than once, so **handlers must be idempotent**. That is not
a wart; it is the documented contract and a healthy discipline regardless.

The processor never blindly polls on a fixed clock. Its loop is the shared `PollingLoop`
(`MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`): after a five second startup delay it drains every outbox
**target** once per cycle and aggregates the per-target results into an
[`OutboxCycleResult`](#outboxcycleresult), then waits on
[`IOutboxSignal`](#ioutboxsignal) for whichever comes first: a **signal** (a writer called `Signal()`
after persisting a row; [`OutboxSignal`](#outboxsignal) is a thin wrapper over the shared `WakeUpSignal`, a `SemaphoreSlim(0, 1)` whose single-permit cap deliberately absorbs a burst of surplus signals, since
one wake-up is enough: a full batch that makes progress re-polls at once,
`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxSignal.cs`, `MMCA.Common.Infrastructure/Persistence/Polling/WakeUpSignal.cs`), the moment the earliest
pending-but-not-yet-eligible row *becomes* eligible (the **smart wait**), or the fallback
`PollingIntervalSeconds` (computed by
`PollingLoop.ComputeWaitTime`, with a one second floor so an overdue row cannot hot-loop the service). A target is one owned relational source against the shared database, plus one
extra unit per tenant that keeps its own copy of a source, because a tenant database has its own
`OutboxMessages` table that nothing else would ever open; the processor asks the injected
`FrameworkTableTargets` for that list. Each target is visited in its
own DI scope with the tenant set before the context is asked for, since the tenant is what routes the
factory to the right database (the same per-target scoping the admin surface documents).

Rows are eligible `ProcessingDelaySeconds` after creation, and that delay defaults to `0` (range 0 to
600), so an integration event is published as soon as the post-save signal wakes the processor, tens of
milliseconds after the save ([`OutboxSettings`](#outboxsettings)). The fetched
batch is split against a cutoff computed once per target visit (`OutboxProcessor.cs`). That delay sets eligibility only; the property's own remarks are explicit
that it does *not* bound the duplicate-dispatch window, because local rows of an asynchronous save are
inserted under the `LeaseSeconds` lease, so the in-process pipeline (save, dispatch, mark processed)
races the processor only once that lease expires, and handlers must be idempotent regardless. A host
raises it only to hold rows back deliberately, for example to give a failed in-process local dispatch a
pause before the processor retries it. The smart wait means that even
when the fallback interval is raised in a deployed environment (the default is 2s and the property's
own remarks give 300 as an example of a deployed value that cuts idle polling), a signalled
event still goes out promptly and a held-back row goes out as soon as its delay elapses. A batch is at most
`BatchSize` rows, 50 by default. One
unreachable database cannot starve the others: the targets are drained through the shared
`PollingLoop.DrainAllAsync` with a per-source error callback, and a failing target simply contributes
nothing (and zero backlog) to this cycle.

## Claiming, scale-out, and ordered delivery

Because a deployment may run more than one replica, each cycle **claims** its eligible prefix with a
lease (`LockedUntil` plus `LockToken`,
`MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`) via a conditional
`ExecuteUpdate` before dispatching (`OutboxProcessor.Claim.cs`), and the poll query skips rows under
an unexpired lease (`OutboxProcessor.Fetch.cs`). While a lease holds, no second replica
dispatches the same row, and a replica that dies mid-batch releases its rows when the lease expires (`LeaseSeconds`, default 300). When the claim comes back partial, the processor works only the
ids that carry *its own* token. That is scale-out
safety by construction, not merely by the `minReplicas: 1` deployment convention. The claim is not the
end of it, because one lease covers the whole batch and a slow batch could outlive it: before each row
the remaining lease is checked against the clock, and once less than half of `LeaseSeconds` is left the
processor flushes its buffered stamps and renews every not-yet-dispatched row of the batch with a
set-based update (one statement per 500 ids) guarded on the batch's lock token; a row that renewal finds under another token is skipped
(`OutboxProcessor.Dispatch.cs`). Outcomes are written two ways. A failed row's retry or
dead-letter state is written, token-guarded, as soon as that row is done (`OutboxProcessor.Outcomes.cs`).
Delivered rows are buffered and stamped processed together, by one guarded set-based update per flush:
at the end of the batch, before a lease renewal, and on every early exit (a shutdown, a failed write), in chunks of at most 500 ids, well under SQL Server's parameter
limit. A replica that lost a row mid-dispatch therefore drops its stale stamp
instead of overwriting the new owner's. A shutdown signalled while a row is in flight still records the
outcomes of the rows already done, under a five second budget of its own; what a crash (or a failed exit flush) costs is the rows
delivered since the last flush, which are redelivered once their lease expires.

The claim is also where **ordered delivery** is enforced. An event that opts in by implementing
[`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey) has its key copied onto the
outbox row at capture, and the claim predicate then refuses that row while
any earlier unprocessed, non-dead-lettered row shares the key, expressed as a correlated `NOT EXISTS`
inside the update itself so a racing replica loses on the row rather than on a check made before the
race (`OutboxProcessor.Claim.cs`, `OutboxProcessor.Fetch.cs`). The fetch applies the same guard before the window is cut,
but only when the plain fetch returned a keyed row: the window is then fetched again without the rows
their key blocks, so a blocked or bursty key occupies at most one of the `BatchSize` slots instead of
the whole window. Within one cycle, `SelectOrderedCandidates`
keeps at most the first row per key, and a cycle that deferred such
key-mates, or whose key-aware fetch hid them, asks for an immediate re-poll once it delivers a row or
dead-letters an unresolvable one, rather than serializing a key at one row per polling interval. A
batch containing no keyed row skips that predicate entirely, so hosts that never declare a key pay
nothing for the feature. The cost is head-of-line blocking,
documented on the interface itself: a retrying keyed row blocks its successors until it succeeds or is
dead-lettered, at which point it stops blocking so a poison event cannot freeze its key; keys must therefore be as narrow as the requirement really is (one per
aggregate, never a constant).

## Failures, dead-letters, and keeping the table (and telemetry) bounded

Delivery failures split into outcomes worth keeping straight. A *transient* failure (a handler or
broker publish throwing) increments the row's `RetryCount`, records `LastError`, and **re-leases** the
row for an explicit exponential backoff rather than leaving this cycle's claim on it
(`OutboxProcessor.Retry.cs`). The backoff is `RetryBackoffBaseSeconds * 2^(n-1)` (base 10s) multiplied by a random jitter factor in `[0.8, 1.2]` and capped at the lease
(`OutboxProcessor.Retry.cs`, delegating to `PollingLoop.cs`); the jitter is what stops fifty rows that failed together on one
dependency outage from retrying in lockstep against that same dependency. Abandonment is an explicit
state on the row rather than a reading of `RetryCount` against the setting: once a failure brings
`RetryCount` to `MaxRetries` (5 by default) the row is **dead-lettered**, which
stamps `DeadLetteredOn` from the processor's clock, records a `DeadLetterReason`, and clears the lease,
counts it on the `outbox.dead_letter.count` counter with `reason=retries_exhausted`, and writes one loud
`Error` log line at the moment of exhaustion. Every poll,
claim and pending count filters on `DeadLetteredOn` being null (`OutboxProcessor.Fetch.cs`, `OutboxProcessor.Claim.cs`), so a
dead letter leaves the poll whatever `MaxRetries` is later changed to: raising the setting
does not silently replay old dead letters, and lowering it does not silently abandon rows still pending. A row whose stored `EventType` resolves to nothing is treated more
gently: the FIRST such attempt is retried through the normal backoff with a `Warning`
naming the fix (give the event an `[EventName]`), because the declaring assembly may simply not be
loaded yet; only the second attempt is terminal, and it dead-letters the row the same way (`ProcessedOn`
left null, `DeadLetteredOn` and the reason stamped), counting it with `reason=type_unresolvable`. The row therefore leaves the poll, so an undeliverable payload
cannot block the queue behind it, yet stays a dead letter an operator can find and replay. A host
configured with `MaxRetries` of 1 gets no retry here, and neither does a row whose `RetryCount` is
already above zero from another failure. Bus
publishes additionally run inside a **circuit breaker** built from
[`BrokerResilienceDefaults`](group-16-aspire-orchestration.md#brokerresiliencedefaults) and carrying no
retry strategy of its own, since the outbox already owns retry; a host shutdown's
`OperationCanceledException` does not count toward its failure ratio. The breaker wraps *only* the `IMessageBus` publish of an
integration event: that is the broker hop on a host with broker messaging, but on a monolith the default
`InProcessMessageBus` runs the integration-event handlers inside the breaker, so failing handlers can
open it too. The pure domain-event branch and the processor's own database calls stay outside it, since a breaker on
those would open exactly when the processor most needs to persist retry state
(`OutboxProcessor.Dispatch.cs`). An open circuit is a rejection, not a delivery attempt: the row does not
spend a retry and cannot be dead-lettered by it, so a long outage cannot walk every undelivered row
through its whole budget without one real attempt. It is reported
as its own fact: one `BrokerMetrics.CircuitOpenCounter` increment per row and one `Warning` per batch
rather than fifty identical lines, and the rejected row is
re-leased for a backoff derived from the breaker's break duration, capped at the lease,
instead of the per-attempt exponential one.

The instruments themselves live in [`OutboxMetrics`](#outboxmetrics), a single OpenTelemetry meter
named `MMCA.Common.Outbox` (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs`)
carrying the dead-letter counter, a success counter, an end-to-end **delivery lag** histogram in seconds, the number that
answers "how far behind is eventual consistency right now" (recorded in
`OutboxProcessor.Outcomes.cs`), an observable **backlog depth** gauge, and an **oldest-pending age** gauge per data source, which is what an alert
on a wedged outbox fires on. Both gauges are per instance, not fleet-wide,
and both are derived from the fetch wherever they can be: the poll is already ordered by `OccurredOn`,
so its first row *is* the oldest (`OutboxProcessor.Fetch.cs`), and a short batch *is* the whole
backlog, so only a saturated batch pays for a `COUNT`. This is dense
`[Rubric §13, Observability & Operability]` and `[Rubric §31, Cost/FinOps]` territory: the poll, the
key-aware re-fetch and that count each run inside a named `OutboxPoll` activity which
[`OutboxPollFilterProcessor`](group-16-aspire-orchestration.md#outboxpollfilterprocessor) (G16)
suppresses from telemetry export, so a fleet of idle services polling around the clock does not flood
Application Insights, and the per-message success line is `Debug` for the same reason. Each dispatched message whose row stores a trace context also re-parents an `OutboxProcess` consumer
activity onto it (a row written with no ambient `Activity` gets no such activity), so the broker hop stays linked to the request that
raised the event. The parent is rebuilt with the row's stored W3C trace flags, the request's sampling
decision, so a parent-based sampler exports the delivery span only when the request itself was sampled,
and a row with no stored flags reads as not sampled (`OutboxProcessor.Dispatch.cs`).

A sibling [`OutboxCleanupService`](#outboxcleanupservice) keeps the tables bounded. It runs three
sweeps, each with its own retention setting (the dead-letter one follows the processed one until it is set)
(`MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`). Every
`CleanupIntervalHours` (default 6; the first sweep waits one whole interval so it
never competes with startup) it purges processed rows older than
`RetentionDays` (default 7), then purges
*dead-lettered* rows on their own `DeadLetterRetentionDays` window, falling back to `RetentionDays` when
that setting is left at its default of zero,
since those rows never get a `ProcessedOn` and would otherwise accumulate forever inside the pending
index that every poll re-scans. That window runs from the row's `DeadLetteredOn` stamp, so a replayed
and re-dead-lettered row gets a full window again; every dead-letter deletion is logged at `Warning`
with its count. The third sweep purges inbox rows older than
the inbox's own `RetentionDays` (default 30, independent of the outbox window), read through
[`InboxPosture`](#inboxposture), which reports `0` for a host with no inbox, so that sweep runs only
where the inbox is enabled. A window that resolves to `0` keeps those
rows forever. The service is registered only where the outbox is on, and there it stays idle only when all three windows are `0`. The purge is idempotent, and it takes the distributed lock
`AddInfrastructure` registers. With Redis configured that lock is shared, so the purge runs on one replica
per interval; without Redis the lock is local to the process and every replica runs it. Because payloads may contain personal data, this sweep is also part of
the privacy posture of [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html).
Both background services take an injected `TimeProvider` so tests can drive an hour-scale loop deterministically instead of
waiting on wall-clock time, a small but real `[Rubric §14, Testability]` win.

Dead letters are not only swept, they are **operable**. [`OutboxAdministration`](#outboxadministration)
is the scoped EF-backed admin surface behind
[`IOutboxAdministration`](group-07-persistence-ef-core.md#ioutboxadministration): it lists dead letters
with merged paging across every target and a hard 500-row page cap
(`MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxAdministration.cs`), counts pending rows, and replays dead letters as one set-based `UPDATE` per target, which
clears the dead-letter stamp, followed by a `Signal()` so the processor picks them up immediately rather
than on the next interval. Its fourth operation,
`RepublishProcessedAsync`, re-publishes the integration events processed within a UTC window of at most
7 days: it asks each source for the distinct stored names in the window, resolves them as the processor
would, updates only the names that resolve to an `IIntegrationEvent`, and signals the processor. It refuses to run unless the consumer inbox is enabled,
because the inbox is what turns a republish into a harmless duplicate, and it refuses a window that
starts before the inbox horizon, because consumers dead-letter such old events unrun; both answers come
from [`InboxPosture`](#inboxposture). It visits
the same tenant-expanded targets in the same per-scope way the two background services do. Its validation failures, and a database
that cannot be reached (`Outbox.DataSourceUnavailable`), come back as
[`Result`](group-01-result-error-handling.md#result) errors rather than exceptions.

## The pluggable transport, and the posture flags that decide it

Here is the boundary that makes a module extractable without rewriting its handlers. Application code
that wants to publish an integration event depends on [`IEventBus`](#ieventbus) (or on the lower-level
[`IMessageBus`](#imessagebus), both defined in `Application`, so neither ever sees a broker client).
Infrastructure supplies two interchangeable implementations of each, selected by registration:

- **Monolith mode** (the default registrations,
  `MMCA.Common.Infrastructure/DependencyInjection.cs`). What
  [`InProcessEventBus`](#inprocesseventbus) does depends on the outbox posture described below. With
  the outbox off, which is this transport's default, or on a context with no outbox support, it is a plain
  in-process dispatch with no rows behind it. With the outbox on, it
  writes the events to the outbox in one save under a lease,
  dispatches them in-process, and marks them processed through the same [`OutboxFinalizer`](#outboxfinalizer) path as
  the interceptor (`MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`), settling each event on its own
  through [`InProcessDispatch`](#inprocessdispatch).
  Inside an open
  transaction both branches defer the dispatch to the same post-commit hook the save interceptor uses, so
  handlers see only committed state and a rollback runs none of them. [`InProcessMessageBus`](#inprocessmessagebus) just hands the event
  straight to the dispatcher (`MMCA.Common.Infrastructure/Messaging/InProcessMessageBus.cs`); it is
  what the `OutboxProcessor` calls when draining an integration-event row in a monolith that runs the
  outbox.
- **Broker mode** (`AddBrokerMessaging`, which *replaces* both registrations). [`BrokerEventBus`](#brokereventbus) writes the whole batch to the
  outbox in ONE save and then **signals the processor without dispatching in-process**
  (`MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs`), because the consumers live in other
  processes, so an in-process dispatch would be wrong; a data source with no outbox support throws
  loudly here rather than silently dropping events. The `OutboxProcessor`
  then drains the row and publishes it through [`BrokerMessageBus`](#brokermessagebus), which serializes
  the event as its **runtime** type and publishes it on that type's topic, so routing binds to the
  concrete event class rather than the `IIntegrationEvent` base interface
  (`MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs`). The bytes go out through the
  `IBrokerPublisher` of whichever transport `MessageBus:Provider` selects: RabbitMQ and PostgreSQL are
  built in, and a vendor adapter such as `MMCA.Common.Azure` or `MMCA.Common.Aws` registers its own. The bus starts a Producer span and writes its W3C `traceparent`
  and `tracestate` as message headers, so distributed traces stay connected across the broker hop.

Which database an `IEventBus` publish writes to depends on the call. `PublishAsync` writes to the one outbox
source the host configures (`Outbox:DataSource` and `Outbox:DatabaseName`). `PublishForAsync<TOwner>` writes
to the database that owns the `TOwner` entity, so inside the caller's transaction the event commits or rolls
back with the change it announces. In both, `BrokerEventBus` inside an open transaction holds its signal
until the commit, since the processor cannot see the rows earlier.

Whether the outbox exists at all is itself configuration, and it resolves from the transport.
[`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings) exposes
`IsOutboxEnabled` and `IsInboxEnabled`, each defaulting to ON for a broker provider and OFF for
`InProcess` (`MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`). A single-process
application dispatches every event inside the process that raised it, so store-and-forward costs it two
background services and a poll loop and buys only retry and delivery across a crash; a broker deployment cannot deliver at all
without it. An explicit `EnableOutbox` wins in both directions for the in-process transport, so a monolith that
wants at-least-once delivery across a crash sets `MessageBus:EnableOutbox=true`. `EnableInbox` counts only
under a broker: the in-process transport has no inbox whatever it says. Turning the outbox OFF under a broker is refused at registration with
a startup failure rather than honored, because it would drop every cross-service event silently. Neither off position is invisible: with the outbox off,
[`OutboxDisabledNoticeService`](#outboxdisablednoticeservice) logs one startup `Information` line naming
the changed guarantee (`MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxDisabledNoticeService.cs`), and with the inbox explicitly off under a broker,
[`InboxDisabledWarningService`](#inboxdisabledwarningservice) logs one `Warning`
(`MMCA.Common.Infrastructure/Persistence/Inbox/InboxDisabledWarningService.cs`). The level difference is deliberate: the first is the default posture of a
small application, the second is an opt-out of a safety feature.

The inbox has a second dimension besides on or off: how long its rows dedupe.
[`InboxSettings`](#inboxsettings) binds the optional `Inbox` section and carries one value,
`RetentionDays`, default 30 and range 0 to 3650, deliberately independent of `Outbox:RetentionDays` so
the dedup window and the outbox table size are two separate decisions
(`MMCA.Common.Infrastructure/Persistence/Inbox/InboxSettings.cs`). That value is the host's
deduplication **horizon**: an event redelivered after its inbox rows were purged would run its handlers
again, so the broker receive pipeline dead-letters, without running a handler, an event whose
`DateOccurred` is older than the horizon, and the republish operation refuses a window starting before
it; `0` keeps the rows forever and turns both checks off.
[`InboxPosture`](#inboxposture) is the one rule every reader of that horizon resolves through, so the
cleanup sweep, the republish guard and the receive pipeline cannot disagree: `IsEnabled` mirrors
`MessageBusSettings.IsInboxEnabled`, `RetentionDays` is the configured value only when the inbox is
enabled and `0` otherwise, and `Horizon` is that many days or null when it is `0`
(`MMCA.Common.Infrastructure/Persistence/Inbox/InboxPosture.cs`). A host with no inbox therefore has
no inbox rows to purge and no horizon to enforce, whatever `Inbox:RetentionDays` says. It is registered
as a singleton beside the bound `Inbox` options, and the broker wiring
builds the same posture from configuration to hand the receive pipeline its horizon.

The selection between transports is a pure DI swap: no application or domain code changes. That is the
whole point of `[Rubric §7, Microservices Readiness]`: transport choices live at the edges, and the
architecture transport-boundary rule forbids `Application`/`Domain`/`Shared` from referencing the broker
clients it names (RabbitMQ, Azure Service Bus, Amazon SQS and SNS, and MassTransit, which is banned outright)
or gRPC and Protobuf (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`, `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`, [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). Note the deliberate
division of labor: the **`*EventBus`** types own *outbox persistence* (`BrokerEventBus` writes and signals;
`InProcessEventBus` writes only with the outbox on, and dispatches in-process either way); the
**`*MessageBus`** types own *delivery only* and are invoked by the processor when draining
already-persisted rows.

## Consuming from the broker: the inbox and the generic consumer

On the receiving side of a broker hop, application code keeps writing plain
`IIntegrationEventHandler<TEvent>` implementations; there is no broker-specific consumer class to
author per event. The generic [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) is
the single adapter that bridges a broker-delivered `TEvent` to all the registered in-process handlers
(`MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs`), registered per
event type with `RegisterIntegrationEventConsumer<TEvent>()` on the
[`IBrokerConsumerBuilder`](group-14-module-system-composition.md#ibrokerconsumerbuilder) that the
`configureConsumers` callback of `AddBrokerMessaging` receives
(`MMCA.Common.Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs`). Each call adds one
subscription that binds the event's topic to the host's single queue, and registering the same event (or
the same event name) twice throws (`MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs`).
Because a host has one queue, named by `MessageBus:QueueName` or else its application name, two services consuming the same event do not compete as long as their queue names differ, and there
is no per-consumer endpoint configuration; no separate fault consumer is registered either, since a
message that exhausts its in-process retries and its redeliveries is dead-lettered by
[`BrokerReceivePipeline`](group-14-module-system-composition.md#brokerreceivepipeline), which logs it once
at Error and adds one to the `broker.fault.count` counter. Two siblings sit beside it:
`RegisterUpcastedIntegrationEventConsumer<TEvent>()` drains a retired contract through
[`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
into the handlers of its successor (`IBrokerConsumerBuilder.cs`, [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)); the builder picks
the closed consumer type from the subscription kind, and registering
both kinds for one event is exactly the duplicate it rejects. And
[`IntegrationEventConsumerExtensions`](#integrationeventconsumerextensions) adds
`RegisterOutputCacheEvictionConsumer()`, an `extension(IBrokerConsumerBuilder)` member that is the named
shorthand for the framework's own eviction broadcast, forwarding to
`RegisterIntegrationEventConsumer<OutputCacheEvictionRequested>()`
(`MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`). The handlers themselves run
through the shared [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop). A handler that throws is logged at `Error` with the failing
handler's type and rethrown with nothing recorded for it, so the framework receive pipeline retries it in
a fresh scope (exponential backoff, `MessageBusSettings.RetryLimit` retries) and then redelivers or
dead-letters it (`MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs`), and a
message with no registered handler in this process is completed with an `Information` line rather than
being retried forever.

Because broker delivery is *also* at-least-once, the consumer guards against duplicates with the
**inbox** ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)), and the
shape of that guard is the subtle part: it is keyed per **handler**, not per message. An
[`InboxMessage`](#inboxmessage) row records that one consumer processed one `MessageId`
(`MMCA.Common.Infrastructure/Persistence/Inbox/InboxMessage.cs`), and the consumer is named by
[`InboxConsumer`](#inboxconsumer): the handler's
[`InboxConsumerNameAttribute`](#inboxconsumernameattribute) value when it declares one, otherwise its full
type name truncated to the 256-character column, resolved once per handler type
(`MMCA.Common.Application/DomainEvents/InboxConsumer.cs`, `MMCA.Common.Application/DomainEvents/InboxConsumerNameAttribute.cs`). The attribute exists for
renames: without it, renaming or moving a handler class changes its key and the next redelivery of an
already-processed message runs it once more, so a team applies it, with the CURRENT full type name,
before the rename. [`IInboxStore`](#iinboxstore) is a two-method
contract: `GetProcessedConsumersAsync` returns, in one read, the consumer names already recorded for a
message (possibly including the empty legacy name), and `RecordAsync` records one consumer, idempotently
(`MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs`), so a message costs about k + 1
round trips for k handlers. [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop)
drives it in registration order: it takes that one read when the first handler comes up (a message with
no handler touches no inbox), skips a handler the set names (or every handler when a legacy row is
present), and otherwise runs the handler and then records it. A throw stops the loop
with the earlier handlers already recorded, so the retry or redelivery runs only the failed handler and
the ones after it.

The atomic half lives on the handler side. Around each handler, and its record, the loop sets an
[`InboxConsumeScope`](#inboxconsumescope) marker: an `AsyncLocal` [`Entry`](#entry) of message id and
consumer name, whose disposable [`Handle`](#handle) restores the previous marker so a nested consume
never leaks into the outer one; the entry also carries a `Staged` flag that tells the record step
whether the handler staged its own row
(`MMCA.Common.Infrastructure/Persistence/Inbox/InboxConsumeScope.cs`).
[`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
resolves the optional [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder) from the scope it
opens and stages the row before the subclass runs.
[`EfInboxRecorder`](#efinboxrecorder) adds that row, unsaved, to the scope's context for the inbox data
source, but only when the marker matches both the message and the consumer, so the in-process dispatcher
path and a nested event's handler never stage one; a staging marks the entry as staged
(`MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxRecorder.cs`). A subclass that saves
on that scope therefore commits the dedup row in the same transaction as its writes, closing the window
where a crash between "handler committed" and "inbox written" re-ran it; that atomicity covers the handler's writes to the database
the inbox lives in. When the scope also writes to other databases, the context holding the inbox row is
saved and committed last
([`ScopedContextSet`](group-07-persistence-ef-core.md#scopedcontextset)`.SnapshotInWriteOrder`), so a crash in
between leaves the message unmarked and the handler runs again. Because the
row rides the scope's first successful save, a subclass that saves and then throws has already committed
it, so the base revokes it from a fresh scope under a five second budget, a set-based delete of that
handler's row only; a revoke that fails is logged at `Error` and the handler's original exception
propagates.

[`EfInboxStore`](#efinboxstore) is the consume-scope half. `GetProcessedConsumersAsync` is one query over
the (`MessageId`, `Consumer`) index whatever the number of handlers
(`MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs`). `RecordAsync` reads before it
writes only when the handler staged its own row during this consume, the one case where the handler's
save may already have committed it, and then writes nothing if the row is there; every other handler is
recorded with a single insert after it returned. Concurrent duplicate deliveries
are absorbed by the unique index on (`MessageId`, `Consumer`): the
store detaches the rejected row, re-queries, and treats the rejection as recorded, rethrowing any other
write failure so a message is never acknowledged with its record missing. A
row with an empty consumer is a legacy message-wide row and answers "processed" for every handler, which
is the value the column's `''` default backfills, so an upgrade never re-runs a message the old inbox
recorded.
The event half of the row is the event's `[EventName]`, else its short type name, kept for diagnostics
only: the consumer resolves it with `EventNameResolver.GetInboxName`, a staged row with
`InboxConsumer.EventNameOf`, and the two apply the same rule. On a broker host with the inbox enabled the EF store and the recorder are
registered; on a broker host with it disabled the no-op [`NoOpInboxStore`](#noopinboxstore) is registered, which never
dedups and records nothing, and with no recorder nothing is staged. The in-process transport registers
neither a store nor a recorder
(`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, `MMCA.Common.Infrastructure/Persistence/Inbox/NoOpInboxStore.cs`). The outbox is the
*producer-side* idempotency mechanism; the inbox is its *consumer-side* mirror.
Together they make the cross-service event flow effectively-once per handler on top of at-least-once transport
(`[Rubric §6]`, `[Rubric §29, Resilience & Business Continuity]`).

## Outbound webhooks: the spine reaching outside the system

Integration events can also leave the system entirely, as signed HTTP POSTs to subscriber URLs
([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)). The feature
is opt-in twice: a host calls `AddWebhooks(configuration)` and sets `Webhooks:Enabled`, which defaults to
false ([`WebhookSettings`](#webhooksettings),
`MMCA.Common.Application/Webhooks/WebhookSettings.cs`); with it off the fan-out stays inert, every
administration endpoint answers 404 and no context maps the `WebhookSubscriptions` table, because
[`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor), the
[`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor) `AddWebhooks` registers, applies
the mapping before the entity passes and only to the source `Webhooks:DataSourceName` names while
`Webhooks:Enabled` is true
(`MMCA.Common.Infrastructure/Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs`). Turning it on
also takes `pipeline.AddWebhookDelivery()`, one `AddWebhookEvent<TEvent>(name)` per published event, the
migration on the `Webhooks:DataSourceName` database, and a controller deriving from
[`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase) granted `webhooks:manage`
([`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions),
`MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`).

[`WebhookSubscription`](#webhooksubscription) is the entity: a target URL plus the webhook types it
lists (or every type), with its signing secret stored as the host's data-protection layer protected it
and returned in plaintext only once, at create or rotate. After a rotation the previous secret keeps
signing beside the new one until it expires, so a receiver can switch without dropping deliveries
(`MMCA.Common.Domain/Webhooks/WebhookSubscription.cs`; the grace is `PreviousSecretGraceHours`, default 24). Its tenant is a plain column the store filters explicitly, not
an `ITenantEntity`.
[`DataProtectionWebhookSecretProtector`](#dataprotectionwebhooksecretprotector) implements
[`IWebhookSecretProtector`](#iwebhooksecretprotector) under the purpose `MMCA.Common.Webhooks.Secret.v1`;
a multi-replica host needs the shared key ring, and a secret one replica cannot read surfaces as
`Webhooks.SecretUnreadable`, never as an exception
(`MMCA.Common.Infrastructure/Webhooks/DataProtectionWebhookSecretProtector.cs`). The admin surface,
[`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase), lists, lists the publishable
event types, creates, updates, rotates, disables, enables and deletes, every subscription call scoped to the caller's
tenant (the event-type list is the host's one catalog), with refusals such as `Webhooks.TargetNotAllowed` (400), `Webhooks.NotFound` (404, also for
another tenant's id) and `Webhooks.LimitReached` (409)
(`MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`); that limit is
`MaxSubscriptionsPerTenant`, 25 by default and soft under concurrent creates.
Behind it sit [`IWebhookSubscriptionService`](#iwebhooksubscriptionservice) /
[`WebhookSubscriptionService`](#webhooksubscriptionservice) and the EF store
[`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore). A target is checked at registration by
[`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator) (the default
[`IWebhookTargetValidator`](#iwebhooktargetvalidator)), which applies the outbound address policy and,
unless insecure targets are allowed, refuses a host whose DNS answer is empty or contains ANY address
that is not public; that is an early answer for the operator, and the connect-time check stays
authoritative (`MMCA.Common.Infrastructure/Webhooks/DnsWebhookTargetValidator.cs`).

Delivery rides two pipelines this chapter already described.
[`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) is an ordinary
[`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
subclass registered by `AddWebhookEvent<TEvent>(name)`, so it receives the event through whichever
transport the host runs; under a broker that takes a host which also registers the consumer for that event
(`MMCA.Common.Application/Webhooks/Delivery/WebhookFanOutHandler.cs`). It
returns at once unless webhooks are on and [`WebhookEventCatalog`](#webhookeventcatalog) knows the event's
webhook name, lists the enabled subscriptions of the event's tenant that
subscribe to that name, skips with one warning an event whose serialized payload exceeds
`MaxPayloadBytes` (65536 by default), because redelivering it cannot make it smaller, and otherwise schedules one
[`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand) per matching subscription inside ONE
transaction. The [`WebhookDeliveryId`](#webhookdeliveryid) is derived
from the event's `MessageId` and the subscription id, so a redelivered event schedules rows with an
unchanged `webhook-id`; a failed schedule throws so the outbox or the broker redelivers the event (an
in-process host with the outbox off only logs the failure). Every delivery is therefore an internal-command row, and
its retries and dead-lettering come from the `InternalCommands` settings rather than a webhook-specific
budget.

Those rows are drained not by the shared internal-command loop but by the lane
[`WebhookDeliveryLane`](#webhookdeliverylane) registers, a dedicated `InternalCommandLaneProcessor` keyed by
subscription, so a slow or failing receiver cannot delay the other internal commands, a failing
subscription is cooled down on its own, and one replica never runs two deliveries to one subscription at
once. Both the cooldown and that rule are per replica
(`MMCA.Common.Infrastructure/Webhooks/WebhookDeliveryLane.cs`). The lane sends up to
`DeliveryConcurrency` (default 4) deliveries at once per replica, starts no delivery after
`TimeoutSeconds` (default 10) into a batch, and cools a failed subscription for
`ReceiverCooldownSeconds` (default 60), during which each delivery that comes due spends one attempt. It is registered only when both
`Webhooks:Enabled` and `InternalCommands:Enabled` are true.
[`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler) runs each row: it reads
the subscription under the tenant the processor restored for the row, posts the signed envelope, and maps
the outcome onto the subscription's last-outcome columns and onto the row. A 2xx, a 410 and a refused
target complete the row, because retrying cannot change them, and a 410 also disables the subscription. When another writer changes the
row at the same moment, the store applies that disable again while the row still targets the same URL. A
subscription that is missing, deleted or disabled completes the row without sending. Everything else fails
it so the processor retries with backoff
(`MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs`).

[`HttpWebhookSender`](#httpwebhooksender), the default [`IWebhookSender`](#iwebhooksender), sends one POST
through the `MMCA.Webhooks` named client, signed once per readable secret with the current one first
(when the current one cannot be read, nothing is sent), and maps the outcome from the status code or the exception alone, never reading the response body; a
target that fails the address policy is refused before anything is sent
(`MMCA.Common.Infrastructure/Webhooks/HttpWebhookSender.cs`). The signature is the Standard
Webhooks scheme in [`WebhookSignature`](#webhooksignature): a `whsec_`-prefixed secret of 32 random
bytes, the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers, and a `v1,`-prefixed
HMAC-SHA256 over `{id}.{timestamp}.{body}` that a receiver verifies with `Verify` or any Standard Webhooks
library (`MMCA.Common.Application/Webhooks/Delivery/WebhookSignature.cs`). The client's primary
handler follows no redirect, uses no proxy and keeps no cookies; every host-default handler (a resilience
pipeline, service discovery) is cleared so the internal-command queue is the only retry policy; its
default loggers are removed so the target URL, which often carries the receiver's token, is never logged
by the client stack; and no `traceparent`, `tracestate` or `baggage` header reaches the receiver. The authoritative guard against server-side request
forgery is [`WebhookConnectCallback`](#webhookconnectcallback): the client's connect callback resolves the
host itself (through [`IWebhookDnsResolver`](#iwebhookdnsresolver)) and, unless insecure targets are
allowed, throws [`WebhookTargetRefusedException`](#webhooktargetrefusedexception) before opening a socket
when any resolved address is not public, and it never dials an address it did not check, which is what
holds the policy against DNS rebinding
(`MMCA.Common.Infrastructure/Webhooks/WebhookConnectCallback.cs`). The development switch that
allows insecure targets is honored only in a Development environment, decided in one place by
[`WebhookInsecureTargets`](#webhookinsecuretargets), and
[`InsecureWebhookTargetsNoticeService`](#insecurewebhooktargetsnoticeservice) is the startup notice for
that switch when it is ignored. This is the
`[Rubric §11, Security]` face of the event spine, with its delivery reliability inherited
from the internal-command queue (`[Rubric §29]`).

## Process managers: a long-running process as an aggregate

The spine also drives multi-step processes
([ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html)).
[`ProcessManagerAggregateRoot<TIdentifierType>`](#processmanageraggregateroottidentifiertype) is the base
for an aggregate that IS the state of a process: its own status columns decide every step, and it declares
no property and no field, so deriving from it changes neither the EF model nor any migration snapshot
(`MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs`). Its one notion of time is
`GetLastTransitionOn()`, `LastModifiedOn` or else `CreatedOn`, a method rather than a property for that
same reason. Its one decision is `DecideTimeout`, which an
override implements by matching the fired [`ProcessTimeout`](#processtimeout) by name and re-deriving the
due instant from stored state, so a stale or re-armed timeout is a no-op by construction. A `ProcessTimeout` is a named, strictly positive window measured
from the last transition (`MMCA.Common.Domain/ProcessManagers/ProcessTimeout.cs`), and the answer is a
[`ProcessTimeoutDecision`](#processtimeoutdecision) built only through its factories, `NotApplicable`
(the default), `NotYetDue(dueAt)`, `Applied`, or `Rejected(errors)` with at least one error, whose
outcome is a [`ProcessTimeoutOutcome`](#processtimeoutoutcome)
(`MMCA.Common.Domain/ProcessManagers/ProcessTimeoutDecision.cs`).

Steps run on domain events through
[`ProcessDomainEventHandlerBase<TDomainEvent, TProcess, TProcessId>`](#processdomaineventhandlerbasetdomainevent-tprocess-tprocessid),
an `IDomainEventHandler<TDomainEvent>` that opens one scope, runs one transaction on its unit of work,
loads the correlated process tracked, and hands it with a [`ProcessStepContext`](#processstepcontext) to
the subclass's `HandleStepAsync`
(`MMCA.Common.Application/ProcessManagers/ProcessDomainEventHandlerBase.cs`). The step owns its
saves: the base never calls `SaveChangesAsync`, and the transaction refuses to commit unsaved changes, so
a step that forgets to save fails loudly. The one exception is newly scheduled internal commands, such as an
armed timeout: when nothing else is unsaved, the transaction saves those rows itself. A missing process
leaves the event handled; a failed `Result` rolls the unit back
and the default `OnStepFailed` throws [`ProcessStepFailedException`](#processstepfailedexception), unless an
override returns normally. With the outbox on, that throw makes the processor redeliver the event; with it
off (the in-process default) the failure is logged and not retried. The context carries the event's scope, its unit of
work, and the timeout scheduler, which is null unless the module or the host called `AddProcessManagers()`
(`MMCA.Common.Application/ProcessManagers/ProcessStepContext.cs`).

Timeouts are internal commands, not timers. A step arms one through
[`IProcessTimeoutScheduler`](#iprocesstimeoutscheduler); the default
[`ProcessTimeoutScheduler`](#processtimeoutscheduler) refuses a zero or negative delay with
`ProcessManagers.TimeoutNotInFuture` and otherwise writes one internal-command row due at the injected
clock's now plus the delay, the same clock the handler later decides with
(`MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs`). `ArmAsync` writes the row to the one
configured data source; `ArmForAsync<TOwner, TProcessId>` writes it to the database that owns the process, so
in a host with a database per module the deadline still commits with the step. The row is a consumer-owned
[`IProcessTimeoutCommand<TProcessId>`](#iprocesstimeoutcommandtprocessid)
(`MMCA.Common.Application/ProcessManagers/IProcessTimeoutCommand.cs`), handled by a sealed subclass of
[`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid)
that the module scan registers as a closed command handler inside the decorator pipeline
(`MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs`). The handler loads the
process tracked, lets it decide against the injected `TimeProvider`, and saves once, only when the timeout
applied. Every outcome completes the row with success; a lost concurrency race is one of them,
because it means another writer already moved the process. Any other exception, from resolving the
timeout, loading the process or saving it, propagates so the row retries with backoff. A `NotYetDue` decision completes the row without scheduling
another, so a step that still wants the timeout arms it again and a host keeps a reconciliation sweep for
what no step covers. Each handled command yields a
[`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid) tagged with a
[`ProcessTimeoutHandling`](#processtimeouthandling) value for an `OnHandled` override to log. The primitive adds no table and no configuration key (ADR-143);
it is testable because every decision runs against an injected clock (`[Rubric §14, Testability]`) and
correct under redelivery because every decision is re-derived from stored state (`[Rubric §6]`).

## Putting it together, one event's life

To see the whole spine at once, follow a single integration event from a producer service to a consumer
service in **broker mode**. (1) A command mutates an aggregate, which raises an integration event via
`AddDomainEvent(...)`; the interceptor captures it into an [`OutboxMessage`](#outboxmessage) in the same
transaction, stores its identity through [`EventNameResolver`](#eventnameresolver), and, because it is
an integration event, deliberately does *not* dispatch it in-process: it only signals the processor.
(2) Once the row is eligible (after `ProcessingDelaySeconds`) and unblocked by any earlier row sharing
its `OrderingKey`, the [`OutboxProcessor`](#outboxprocessor) claims it under a lease, deserializes it,
sees it is an [`IIntegrationEvent`](#iintegrationevent), and publishes it through
[`IMessageBus`](#imessagebus) behind the broker circuit breaker, which in broker mode is
[`BrokerMessageBus`](#brokermessagebus) to the selected transport's publisher to the broker, then stamps the row processed and
records its delivery lag on [`OutboxMetrics`](#outboxmetrics). (3) In the consumer service,
[`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) receives it, reads once from the
[`IInboxStore`](#iinboxstore) which handlers already processed this `MessageId`, and then, per
`IIntegrationEventHandler<TEvent>`, skips a recorded handler and otherwise runs it (a scoped handler committing its own
inbox row with its writes) and records it, so a redelivery re-runs only the handlers that have not
succeeded. (4) Back on the producer,
[`OutboxCleanupService`](#outboxcleanupservice) eventually purges the processed row, and anything that
dead-lettered stays visible to [`OutboxAdministration`](#outboxadministration) until its own retention
window closes. In monolith mode steps 2 and 3 collapse: with the outbox on, the registered
[`IMessageBus`](#imessagebus) is [`InProcessMessageBus`](#inprocessmessagebus), which hands the event to
the same [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) that local events already flow through, and
application code that publishes directly uses [`InProcessEventBus`](#inprocesseventbus) to write,
dispatch, and finalize in one call; with the outbox off (the in-process default) that same call is a
straight synchronous dispatch and no row is written at all (inside an open transaction the dispatch waits for
the commit in both cases). The *contracts the application code touches
never change*, which is exactly the property that lets a module graduate to its own service without a
rewrite ([ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). For the
mechanics of *why* each design choice was made,
[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (outbox and at-least-once),
[ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) (per-service outbox),
[ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html) (event
versioning), [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)
(upcaster registration), [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)
(consumer inbox), and [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) with
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) (transport at the
edge) are the primary references.

### InboxConsumerNameAttribute
> MMCA.Common.Application · `MMCA.Common.Application.DomainEvents` · `MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/InboxConsumerNameAttribute.cs` · Level 0 · class (sealed attribute)

- **What it is**: an opt-in class attribute that gives an integration-event handler a STABLE inbox identity, stored in the `Consumer` column of every inbox row that handler records in place of its full type name. It targets classes only, is not inherited and may appear once.
- **Depends on**: nothing first-party; BCL `Attribute`. It is read by [`InboxConsumer`](#inboxconsumer).
- **Concept introduced, a per-handler inbox key that survives a rename.** The consumer-side inbox is keyed per handler, message id plus consumer name, so a redelivery after one handler failed re-runs only the handlers that have not succeeded yet ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)). By default the consumer name is the handler's full type name, so renaming the class or moving its namespace changes the key, and the next redelivery of a message the old name already processed runs the handler once more. Handlers are idempotent by contract, so that is one extra run rather than a correctness break; the attribute removes even that. `[Rubric §10, Messaging & Integration Architecture]` assesses delivery guarantees across a process boundary; this attribute keeps the at-least-once dedupe key independent of refactoring. The remarks give the usage rule: apply it BEFORE a rename with the CURRENT full type name as its value, and keep it unique among the handlers of one event in one service.
- **Walkthrough**
  - `MaxLength = 256` is the width of the inbox `Consumer` column, and the EF model uses the same constant for it (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`), so the two cannot drift apart.
  - `Name` is initialised from the primary-constructor parameter through `Validated`.
  - `Validated` throws on a null, empty or whitespace name and on one longer than `MaxLength`.
- **Why it's built this way**: the validation runs at construction because both bad shapes would only fail later and quietly. A blank name would collide with the legacy inbox rows, whose empty consumer means "every handler ran", and an oversized one would fail the inbox insert on every delivery.
- **Where it's used**: resolved only by [`InboxConsumer`](#inboxconsumer)`.NameOf` (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/InboxConsumer.cs`); exercised by `InboxConsumerTests` (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DomainEvents/InboxConsumerTests.cs`).
- **Caveats / not-in-source**: uniqueness among the handlers of one event is a documented obligation; nothing in the attribute or its reader checks it. No production handler in Common, ADC, Store or Helpdesk declares the attribute; only tests do.

### ProcessTimeoutHandling
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandling.cs` · Level 0 · enum

- **What it is**: the six outcomes [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid) can reach for one fired timeout: `ProcessMissing`, `NotApplicable`, `NotYetDue`, `Applied`, `Rejected`, `LostRace`.
- **Depends on**: nothing first-party.
- **Concept**: an application-layer widening of the aggregate's own verdict. The domain's [`ProcessTimeoutOutcome`](#processtimeoutoutcome) only knows what the aggregate decided; this enum adds the two outcomes only the handler can observe (no process row at all, and a save that lost a concurrency race). `[Rubric §13, Observability & Operability]` assesses whether a system tells an operator what it did; every handled timeout ends in exactly one of these values, handed to the `OnHandled` logging hook inside a [`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid).
- **Walkthrough**: explicitly numbered members. Only `Applied = 3` means a save succeeded. `LostRace = 5` means the save was tried and lost the concurrency race. The doc comments of the other four record that nothing was saved, and `Rejected` adds that the row is not retried.
- **Why it's built this way**: none of the six outcomes fails the internal-command row. The handler returns `Result.Success()` for all of them. Four are decided by stored state, so a retry of the same row has nothing to add; `NotYetDue` also depends on the clock, but its row still completes, so a step that still wants the timeout arms it again; `LostRace` means another writer already moved the process, and that writer's change stands. The enum is therefore a reporting vocabulary, not a retry signal. Recorded in [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html).
- **Where it's used**: set by the handler base, which maps the domain outcome in a switch, and carried as the first positional member of [`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid). Store's `ExpireUnpaidOrderInternalCommandHandler` switches on it to pick a log line.

### InboxConsumer
> MMCA.Common.Application · `MMCA.Common.Application.DomainEvents` · `MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/InboxConsumer.cs` · Level 1 · class (static)

- **What it is**: the static helper that names the consumer half of an inbox key (message id plus consumer, ADR-021): the identity under which one integration-event handler records that it processed one message.
- **Depends on**: [`InboxConsumerNameAttribute`](#inboxconsumernameattribute) (Level 0), [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute); BCL `ConcurrentDictionary` and reflection.
- **Concept**: see [`InboxConsumerNameAttribute`](#inboxconsumernameattribute) for the per-handler key. What this type adds is a single naming rule shared by both writers of an inbox row: the broker consumer and [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent) both call `NameOf` on the same handler type, so the row a handler stages in its own scope and the row the consumer records after it are the same key. `[Rubric §10, Messaging & Integration Architecture]`: a dedupe key computed in two places by two rules would let one delivery record two rows; one function removes that risk.
- **Walkthrough**
  - Two caches, `Names` per handler type and `EventNames` per event type, because the attribute lookup is reflection.
  - `NameOf(Type handlerType)` null-guards, then returns the declared `InboxConsumerNameAttribute.Name` when present, otherwise the full type name truncated to `InboxConsumerNameAttribute.MaxLength`. The result is never empty.
  - `EventNameOf(Type eventType)` is `internal` and supplies the event half of an inbox row's diagnostics: the event's `EventNameAttribute` value when declared, otherwise its short type name.
- **Why it's built this way**: `EventNameOf` restates the broker consumer's rule (Infrastructure's `EventNameResolver.GetInboxName`) because the Application layer cannot reference Infrastructure; see [`EventNameResolver`](#eventnameresolver). Truncation rather than rejection on the fallback path is deliberate: only a pathological generic name reaches 256 characters, and the column must still accept the insert.
- **Where it's used**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent) (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs`) and the broker consumer's [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop) (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs`); named in the docs of [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder), [`IInboxStore`](#iinboxstore) and [`InboxMessage`](#inboxmessage). Tested by `InboxConsumerTests` (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DomainEvents/InboxConsumerTests.cs`); `InboxEventNameParityTests` checks that `EventNameOf` and `GetInboxName` agree.
- **Caveats / not-in-source**: two handler types whose full names share the first 256 characters would truncate to the same key; the source accepts that as unreachable in practice rather than guarding it.

### ProcessStepFailedException
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessStepFailedException.cs` · Level 2 · class

- **What it is**: the exception the default `OnStepFailed` of [`ProcessDomainEventHandlerBase<TDomainEvent, TProcess, TProcessId>`](#processdomaineventhandlerbasetdomainevent-tprocess-tprocessid) throws when a step returned a failed result. With the outbox on, the throw makes the processor redeliver the event; with it off, the failure is logged and not retried.
- **Depends on**: [`Error`](group-01-result-error-handling.md#error); BCL `Exception`.
- **Concept**: the one deliberate bridge from `Result` back to an exception. Domain-event handlers return `Task`, not `Result`, so the only way for a handler to tell the outbox "this did not work, try again" is to throw. See the outbox at [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) and [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html).
- **Walkthrough**: the three standard exception constructors plus a process constructor that sets `ProcessType`, `ProcessId` and `Errors` (`Errors` falls back to empty). `BuildMessage` joins the error codes, or says `no error code`.
- **Why it's built this way**: the message carries codes only, never error descriptions, so a log line names the failure without copying step detail. `ProcessId` is a string formatted with the invariant culture by the caller, which keeps the exception non-generic.
- **Where it's used**: thrown only by `ProcessDomainEventHandlerBase.OnStepFailed`.

### ProcessTimeoutReport<TProcessId>
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutReport.cs` · Level 2 · record

- **What it is**: what [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid) did with one fired timeout, handed to its `OnHandled` hook for logging.
- **Depends on**: [`ProcessTimeoutHandling`](#processtimeouthandling), [`Error`](group-01-result-error-handling.md#error).
- **Concept**: see [`ProcessTimeoutHandling`](#processtimeouthandling). `[Rubric §13, Observability & Operability]`: the record gives a consumer one structured value to log per timeout instead of a set of ad-hoc overrides.
- **Walkthrough**: six positional members: `Handling`, `ProcessId`, `TimeoutName`, `DueAt` (filled for `NotYetDue` only), `Errors` (filled for `Rejected` only) and `StateBefore` (the state described before the aggregate decided). `TProcessId : notnull`.
- **Why it's built this way**: the handler builds the decision-bearing report directly from the aggregate's decision, and every other one through a private helper that leaves `DueAt` null and `Errors` empty.
- **Where it's used**: built only by the handler base and read by `OnHandled` overrides. The production one is Store's `ExpireUnpaidOrderInternalCommandHandler`, which writes one log line per outcome (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`).

### SafeDomainEventHandler<TDomainEvent>
> MMCA.Common.Application · `MMCA.Common.Application.DomainEvents` · `MMCA.Common.Application/DomainEvents/SafeDomainEventHandler.cs` · Level 2 · class (abstract)

- **What it is**: a base class for domain-event handlers that must log their own failure with handler
  and event context before the exception continues to the dispatcher. It wraps an abstract
  `HandleSafelyAsync` in an exception **filter** that writes one error line and then lets the
  exception propagate unchanged. Despite the name, it does
  not swallow anything.
- **Depends on**: [`BaseDomainEvent`](#basedomainevent) (Level 1),
  [`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent) (Level 1); externally
  `Microsoft.Extensions.Logging.ILogger`, taken through the primary constructor.
- **Concept introduced, log-and-propagate handlers and the at-least-once delivery contract.**
  `[Rubric §6, CQRS & Event-Driven]` assesses whether event delivery is reliable end to end, and the
  class comment states why swallowing would defeat it: a handler
  that reports success has its outbox row marked processed, so nothing retries and the side effect is
  lost with only a log line to show for it. Propagating hands the decision to the delivery mechanism,
  which is built for exactly this.
  `[Rubric §29, Resilience & Business Continuity]`: on the [`OutboxProcessor`](#outboxprocessor) path
  the failed message keeps its retry count, backs off, and dead-letters after `Outbox:MaxRetries`
  attempts (default 5, [`OutboxSettings`](#outboxsettings); the
  dead-letter branch that stamps an exhausted row is
  `MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Retry.cs`, and the fetch
  predicate stops picking it up through its `DeadLetteredOn == null` filter, `MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Fetch.cs`). `[Rubric §13, Observability & Operability]`: the one job the base class
  keeps is the error line naming the concrete handler and the event type, so an operator can tell
  which handler failed for which event without every subclass hand-rolling that context.
- **Concept introduced, per-event redelivery.** The class comment states the contract: the events of one save (or one published batch) are dispatched
  one at a time and each is settled on its own outcome, so a rethrowing handler leaves only its own
  event unprocessed, together with the later events of the batch that share its ordering key. The
  interceptor implements exactly that.
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  hands the outbox-backed local events of one save to `InProcessDispatch.DispatchBackedAsync`
  (`MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`),
  which dispatches them one at a time and reports each outcome
  (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`). Only the
  events that succeeded are marked processed; a failed
  event, plus any later event that shares its ordering key (held back unattempted so that key stays
  in order), goes back to the outbox processor. A cancellation or a
  failed finalize still hands every local row of the save back, including rows whose handlers already
  ran but were not yet stamped processed. The
  dispatcher runs one event's handlers in sequence, so a redelivered event runs every one of its
  handlers again, including those that succeeded the first time.
  Delivery is therefore at-least-once, and subclasses must be idempotent for a repeat of their own
  event and, in the rare whole-batch case, for a repeat of a sibling event raised by the same save.
- **Walkthrough**
  - Primary constructor takes an `ILogger`, constrained
    `where TDomainEvent : BaseDomainEvent`.
  - `HandleAsync` awaits `HandleSafelyAsync` inside
    `catch (Exception ex) when (ex is not OperationCanceledException && LogAndRethrow(ex))`. `OperationCanceledException` is excluded from the filter, so
    host shutdown propagates with no log line, because it is not a delivery failure.
  - `LogAndRethrow` logs the exception with `GetType().Name` and
    `typeof(TDomainEvent).Name` under the message
    `"Domain event handler {HandlerType} failed for event {EventType}. The event is redelivered by the outbox processor when the outbox is on."` and always returns `false`, so the filter never matches and the exception keeps propagating.
    The message's closing clause is conditional on purpose: redelivery happens only when the outbox
    is enabled for the host, so the log line does not promise a retry the deployment may not run.
    The `throw;` inside the catch body is unreachable and is commented as such.
  - Doing the log in a *filter* rather than a catch block is the point, and the method doc says so: filters run on the first pass, ahead of any unwinding, so the
    handler context is recorded even if an outer frame wraps or rethrows, and the original stack trace
    stays untouched.
  - `HandleSafelyAsync` is the abstract method subclasses implement;
    its doc restates the idempotency obligation and points back to the class remarks for the
    per-event redelivery contract.
- **Why it's built this way**: it puts the at-least-once contract of
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) where that ADR expects
  the retry decision to live, in the delivery mechanism rather than in each handler. The handler
  reports the truth and the outbox decides on retry, backoff, and dead-lettering, and the ADR's
  matching obligation is that handlers stay idempotent. `[Rubric §1, SOLID]`: this is a template
  method, the invariant (log, then propagate, except on cancellation) is sealed in the base and only
  the varying step is abstract, so no subclass can accidentally re-introduce swallowing. A failed
  handler still does not roll back the primary save, but that is the caller's doing rather than the
  base class's: the interceptor's flush runs after the data is committed, the per-event dispatch
  loop catches the propagated exception itself, and the flush releases
  the lease on the undelivered rows and signals the processor so they are picked up.
- **Where it's used**: reached at runtime through [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher),
  whichever caller dispatched the event (the save-changes interceptor after `SaveChangesAsync`,
  [`InProcessEventBus`](#inprocesseventbus) or [`InProcessMessageBus`](#inprocessmessagebus), or the
  background [`OutboxProcessor`](#outboxprocessor)). The one production subclass is Helpdesk's
  `NotifyRequesterOfStatusChangeHandler`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/DomainEventHandlers/NotifyRequesterOfStatusChangeHandler.cs`),
  which handles `TicketChanged` and pushes a live message to the ticket's requester when the status
  changed. ADC and Store derive none. The unit-test subclass is
  [`TestSafeDomainEventHandler`](group-29-testing-infrastructure.md#per-project-test-rollup)
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DomainEvents/SafeDomainEventHandlerTests.cs`),
  driven by
  [`SafeDomainEventHandlerTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  which pin the three behaviours: log **and** propagate, the log lands before the caller sees the
  exception, and `OperationCanceledException` passes through unlogged. The cross-module sibling for
  integration events is
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent),
  which most of the applications' integration-event handlers derive from.
- **Caveats / not-in-source**: the redelivery contract in the class remarks describes the callers, not this class: the base class only logs
  and propagates, and the per-event settlement lives in `InProcessDispatch.cs` and the
  interceptor's flush. The base class cannot enforce the idempotency it demands: that stays a subclass
  obligation with no compile-time or runtime guard. Helpdesk's handler shows the consequence: it keeps no
  record of what it sent, so a redelivered `TicketChanged` sends the live message again.

### ScopedIntegrationEventHandlerBase<TIntegrationEvent>
> MMCA.Common.Application · `MMCA.Common.Application.DomainEvents` · `MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs` · Level 3 · class (abstract)

- **What it is**: the base class for integration-event handlers, the cross-module sibling of
  [`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent). It supplies the two
  blocks every such handler would otherwise repeat: the DI scope preamble and the log-and-rethrow
  envelope.
- **Depends on**:
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
  (Level 2), [`IIntegrationEvent`](#iintegrationevent) (Level 1),
  [`InboxConsumer`](#inboxconsumer) (Level 1) and
  [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder) (Level 0, resolved optionally from the
  scope); externally
  `Microsoft.Extensions.DependencyInjection.IServiceScopeFactory` and
  `Microsoft.Extensions.Logging.ILogger`, both taken through the primary constructor, constrained
  `where TIntegrationEvent : IIntegrationEvent`.
- **Concept introduced, why a singleton handler has to open its own scope.**
  `[Rubric §15, Best Practices & Code Quality]` assesses whether repeated infrastructure ceremony is factored
  out of business code, and `[Rubric §1, SOLID]` covers the template-method shape that does it. The
  class doc states the constraint:
  `IIntegrationEventHandler<T>` implementations are registered as **singletons** by the module scan,
  so they cannot constructor-inject a scoped service such as
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) without a captive-dependency bug. Each
  handler therefore has to open its own scope per delivery. This base runs the subclass inside an
  `IServiceScopeFactory.CreateAsyncScope()`-derived async scope and hands it that scope's
  `IServiceProvider`, so a handler body is only its own resolutions plus its own logic, and the scope
  is always disposed. That last guarantee is the reason to have a base class at all: an
  `await using` that every handler hand-rolled would eventually be forgotten in one of them.
- **Concept reinforced, log-and-propagate, identical to the domain-event side.** The exception
  handling matches [`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent)
  exactly: the subclass body runs
  inside an exception filter that writes one error log line and then lets the exception propagate
  unchanged, while `OperationCanceledException` passes straight through with no log line because host
  shutdown is not a delivery failure. `[Rubric §29, Resilience & Business Continuity]`: what propagating buys
  differs between the two delivery paths, which is the detail that distinguishes this class from its
  domain-event sibling. On the **outbox** path the message keeps its retry count, backs off, and dead-letters after
  `Outbox:MaxRetries` attempts; on the **broker** path this handler's inbox row is not recorded, or is revoked when a save had already committed it, and the framework broker receive pipeline
  ([`BrokerReceivePipeline`](group-14-module-system-composition.md#brokerreceivepipeline)) retries,
  redelivers and then moves the message to the dead-letter queue. Delivery is at-least-once either way, so
  subclasses must be idempotent.
- **Concept introduced, the scope runs as the publisher's.** The scope the base opens has the tenant and
  the correlation id of the scope that published the event, whether the event is handled in the
  publishing process or delivered by the outbox processor or a broker. A delivery also restores the
  publisher's user, while a handler called during a web request reads the request's own principal. When
  the publisher had a tenant, `SetAllTenants()` or another tenant's `SetTenant` therefore throws on this
  scope. Work for another tenant opens its own scope with
  [`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets)`.CreateTenantScope`.
  `[Rubric §11, Security]`: a handler cannot step out of the tenant it was called for by
  accident.
- **Concept introduced, the per-handler inbox row staged in the handler's own transaction.**
  `[Rubric §10, Messaging & Integration Architecture]` assesses exactly-once effects over an
  at-least-once transport. On the broker path the base stages this handler's inbox row
  ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)) in the scope it
  opens, through [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder), BEFORE the subclass runs. A subclass that saves on that scope commits the row in
  the same transaction as its own writes to the inbox's database, so a rollback discards both and a crash
  cannot separate them;
  the redelivery then skips this handler and runs only the ones that have not succeeded yet. A subclass
  that never saves leaves the row unsaved, and the broker consumer records it after the handler
  returns. With the inbox disabled, or outside a broker consume, nothing is staged. Because the row
  rides the scope's FIRST successful save, a subclass that saves and THEN fails has already committed
  it, so the base revokes the row whenever the subclass throws, cancellation included, and the
  redelivery runs the handler again.
- **The limits of that promise.** When the scope also writes to other databases, the one holding the
  inbox row is saved and committed last, so a crash before it leaves the message unmarked and the
  handler runs again over whatever the crash left behind. Two writes are not covered. The scope's first
  save marks the message, so a subclass that saves more than once does it inside
  `IUnitOfWork.ExecuteInTransactionAsync`; otherwise a crash between two saves loses the later ones. And
  a domain event raised by an aggregate in the inbox's own database is handled only after that database,
  row included, is written. If that event's handler writes to another database and the process dies
  first, the message is not delivered again. With the outbox on, the outbox delivers
  that event again, provided its handler saves its own work before it returns. With the outbox off, or with
  a handler that leaves the save to the scope, nothing recovers the write.
- **Walkthrough**
  - `RevokeBudgetSeconds = 5` caps the post-failure revoke.
  - `HandleAsync` null-guards the event and computes the consumer name once with
    [`InboxConsumer`](#inboxconsumer)`.NameOf(GetType())`.
    It then opens the scope with `scopeFactory.CreateAsyncScope()`, disposes it through
    `await using (scope.ConfigureAwait(false))`, stages the
    inbox row with `GetService<IInboxRecorder>()?.Stage(messageId, eventName, consumer)`, which is a
    no-op when no recorder is registered, and passes
    `scope.ServiceProvider` to the subclass.
  - That block sits inside an inner
    `catch (Exception ex) when (ex is not OperationCanceledException && LogAndRethrow(ex, integrationEvent))`. As on the domain-event side, the `throw;` in the catch
    body is unreachable and commented as such; the
    filter is the mechanism, so the log write lands ahead of any unwinding and the original stack
    trace is preserved.
  - An outer `catch (Exception)` catches every failure,
    cancellation included, awaits `RevokeInboxRowAsync` and then rethrows the original exception
    unchanged.
  - `RevokeInboxRowAsync` resolves the recorder from a
    FRESH scope, because the handler's scope is already
    disposed and its context may be the very one the failure left unusable. It runs `RevokeAsync` under its own 5-second
    `CancellationTokenSource` rather than the delivery token, which is already cancelled on shutdown. A failing revoke is logged at Error with the
    consumer and message id and swallowed, so the
    caller still rethrows the handler's ORIGINAL exception.
  - `HandleScopedAsync` is the abstract member a
    subclass implements. Its signature takes the event, the scope's `IServiceProvider`, and the
    cancellation token; its doc restates that the scope is opened before the call and disposed after
    it, and that implementations must be idempotent.
  - `LogHandlerFailure` is `virtual`, not private, and
    that is the one genuine extension point beyond `HandleScopedAsync`. The default writes
    `"Integration event handler {HandlerType} failed for event {EventType}. The delivery mechanism will redeliver the event."`
    with `GetType().Name` and `typeof(TIntegrationEvent).Name`. Its doc tells a subclass to override it in order to log the
    event's own identifiers through a source-generated `[LoggerMessage]` method, and imposes the two
    rules that follow from where it runs: the override executes inside the exception filter, so it
    must not throw and must not rethrow.
  - `LogAndRethrow` is the private filter predicate.
    It calls `LogHandlerFailure` and always returns `false`, so the filter never matches and the
    exception keeps travelling.
- **Why it's built this way**: it is the same ADR-003 division of labour as
  [`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent), with the retry
  decision left to the delivery mechanism, plus the scope management that the singleton handler
  lifetime forces, plus the per-handler inbox staging and revoke of ADR-021, which only work if every
  handler opens its scope the same way. Sealing these concerns in a base class means a new integration-event handler in any
  module is a constructor, an override, and nothing else.
- **Where it's used**: it is the base of 17 integration-event handlers in ADC (11 in Engagement, 3 in
  Conference, 3 in Identity) and 5 in Store (3 in Sales, 2 in Catalog), and of the framework's own
  [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent). Examples are ADC's
  `UserRegisteredHandler`
  (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`),
  `SpeakerLinkedToUserHandler`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Speakers/IntegrationEventHandlers/SpeakerLinkedToUserHandler.cs`),
  `SpeakerUnlinkedFromUserHandler`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Speakers/IntegrationEventHandlers/SpeakerUnlinkedFromUserHandler.cs`),
  `TicketHolderInvitedHandler`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/IntegrationEventHandlers/TicketHolderInvitedHandler.cs`),
  the Engagement points handlers (`AttendeeCheckedInPointsHandler`,
  `EventFeedbackSubmittedPointsHandler`, `SessionFeedbackSubmittedPointsHandler`,
  `UserDeletedPointsHandler`), and Store's `CustomerErasedHandler`
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Application/Reviews/IntegrationEventHandlers/CustomerErasedHandler.cs`).
  Its behaviour is pinned by
  [`ScopedIntegrationEventHandlerBaseTests`](group-29-testing-infrastructure.md#per-project-test-rollup),
  and its inbox staging and revoke by `IntegrationEventConsumerInboxTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Messaging/Consumers/IntegrationEventConsumerInboxTests.cs`).
  At runtime the subclasses are reached either through
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) in monolith mode or through
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) in broker mode.
- **Caveats / not-in-source**: the base cannot enforce the idempotency it requires, and it cannot stop
  a `LogHandlerFailure` override from throwing inside the filter; both stay subclass obligations
  documented in the remarks. A revoke that itself fails leaves a committed row
  behind, so the redelivery skips this handler for that message; the source only surfaces this through
  the Error log line, it does not repair it.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IProcessTimeoutCommand<TProcessId>
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/IProcessTimeoutCommand.cs` · Level 4 · interface

- **What it is**: the contract for a consumer-owned internal command that fires a named timeout on one process aggregate.
- **Depends on**: [`IInternalCommand`](group-14-module-system-composition.md#iinternalcommand); [`InternalCommandNameAttribute`](group-14-module-system-composition.md#internalcommandnameattribute) by convention.
- **Concept**: a process timeout is not a new mechanism; it is an ordinary durable internal command ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)) with a due time. This interface only adds the correlation (`ProcessId`) the generic handler needs. The doc comment asks every implementation for a stable `[InternalCommandName]` and a handler derived from [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid), and the convention test base `ProcessTimeoutConventionTestsBase` in `MMCA.Common.Testing.Architecture` checks it in a repo that derives a test from it, as Store does (`[Rubric §34, Architecture Governance & Documentation]`).
- **Walkthrough**: one member, `ProcessId`. It may be an explicit interface implementation over the command's own id property; `System.Text.Json` does not serialize explicit implementations, so adopting the interface does not change what stored rows carry.
- **Why it's built this way**: keeping the payload shape stable lets an existing internal command become a process timeout without a data migration. See [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html).
- **Where it's used**: the parameter type of [`IProcessTimeoutScheduler`](#iprocesstimeoutscheduler)`.ArmAsync` and `.ArmForAsync`, and the `TCommand` constraint of the handler base. Store implements it with `ExpireUnpaidOrderInternalCommand`, the payment deadline of an order (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommand.cs`); ADC and Helpdesk have no implementation.

### IProcessTimeoutScheduler
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/IProcessTimeoutScheduler.cs` · Level 5 · interface

- **What it is**: the one service of the process-manager primitive: arm a timeout command to run after a delay.
- **Depends on**: [`IProcessTimeoutCommand<TProcessId>`](#iprocesstimeoutcommandtprocessid), [`Result`](group-01-result-error-handling.md#result).
- **Concept**: see [`IProcessTimeoutCommand<TProcessId>`](#iprocesstimeoutcommandtprocessid). `[Rubric §6, CQRS & Event-Driven]` assesses whether long-running workflows are modelled explicitly; a step arms its next deadline through this interface instead of a timer, so the deadline survives a restart as a stored row.
- **Walkthrough**: two methods, both returning `Task<Result<Guid>>`.
  - `ArmAsync<TProcessId>(timeout, after, cancellationToken)` returns the scheduled row id, a `ProcessManagers.TimeoutNotInFuture` validation failure for a zero or negative delay, or the internal command scheduler's own failure. The write inherits that scheduler's atomicity: enrolled in the active transaction when there is one, saved outright otherwise. The row goes to the one data source the `InternalCommands` settings name.
  - `ArmForAsync<TOwner, TProcessId>(timeout, after, cancellationToken)` (constrained `where TOwner : class`) writes the row to the data source that owns `TOwner`, normally the process aggregate, in the caller's transaction. It returns the same results, plus the scheduler's failure for an owner no data source is registered for. The cancellation token has no default, and neither does the method: the doc comment says a default body could only ignore the owner, and the timeout would then commit in the wrong database without a word.
- **Why it's built this way**: arming inside the step's transaction means the state change and its deadline commit or roll back together. In a host with a database per module only `ArmForAsync` gives that, because `ArmAsync` can write to a different database and then needs a second commit. See [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html) and the earlier deferral in [ADR-086](https://ivanball.github.io/docs/adr/086-process-manager-deferred.html).
- **Where it's used**: registered scoped by `AddProcessManagers()`, which Store's Sales module calls, and exposed to steps as [`ProcessStepContext`](#processstepcontext)`.Timeouts`.

### ProcessTimeoutScheduler
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs` · Level 6 · class (sealed)

- **What it is**: the [`IProcessTimeoutScheduler`](#iprocesstimeoutscheduler) implementation: a guard plus one call to the internal command scheduler.
- **Depends on**: [`IInternalCommandScheduler`](group-14-module-system-composition.md#iinternalcommandscheduler), [`Error`](group-01-result-error-handling.md#error); BCL `TimeProvider`.
- **Concept**: see [`IProcessTimeoutScheduler`](#iprocesstimeoutscheduler). `[Rubric §14, Testability]`: the clock is the injected `TimeProvider`, so a test fixes "now" and checks the due time exactly.
- **Walkthrough**: `TimeoutNotInFutureCode = "ProcessManagers.TimeoutNotInFuture"`. `ArmAsync` null-checks the command, returns a validation failure for `after <= TimeSpan.Zero`, and otherwise calls `ScheduleAsync(timeout, timeProvider.GetUtcNow() + after, cancellationToken)`. `ArmForAsync<TOwner, TProcessId>` makes the same two checks and calls `ScheduleForAsync<TOwner>` with the same due time. It is an explicit interface implementation, so a caller needs an `IProcessTimeoutScheduler` reference to reach it. Both build the failure through the private `NotInFuture` helper, which records the calling method's name on the error.
- **Why it's built this way**: no state of its own, so transactional behavior is exactly the internal command scheduler's ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)). `AddProcessManagers()` also adds `TimeProvider.System` with `TryAddSingleton`, so a host's own clock wins.
- **Where it's used**: resolved through [`ProcessStepContext`](#processstepcontext) by process steps. Store constructs it directly, in `CheckOutDeadlineScheduler` and `OrderPaymentFailedSagaHandler`, over an internal-command scheduler and a clock, and both arm the order's payment deadline with `ArmForAsync<Order, OrderIdentifierType>`. Covered by `ProcessTimeoutSchedulerTests`; `InternalCommandSchedulerOwnerRoutingTests` checks that the row lands in the owner's database.

### ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs` · Level 8 · class (abstract)

- **What it is**: the generic handler for a fired process timeout: load the process tracked, let the aggregate decide against the injected clock, save once when it applied.
- **Depends on**: [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IConcurrencyConflictDetector`](group-07-persistence-ef-core.md#iconcurrencyconflictdetector), [`ProcessManagerAggregateRoot<TIdentifierType>`](#processmanageraggregateroottidentifiertype), [`ProcessTimeout`](#processtimeout), [`ProcessTimeoutOutcome`](#processtimeoutoutcome), [`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid); BCL `TimeProvider`.
- **Concept introduced, the process-manager timeout.** `[Rubric §6, CQRS & Event-Driven]` assesses whether long-running workflows have explicit state and deadlines. The aggregate owns the rule (`DecideTimeout`); this base owns only loading, saving and classifying. `[Rubric §29, Resilience & Business Continuity]`: every outcome decided by stored state completes the row with success. An exception from resolving the timeout, loading the process or saving it propagates so the row retries with backoff, except a concurrency conflict on the save, which counts as `LostRace`.
- **Walkthrough**:
  - `Includes` defaults to none.
  - `HandleAsync` resolves the timeout first, loads with `asTracking: true`, and reports `ProcessMissing` when the row is gone.
  - It captures `DescribeState` before deciding, maps the outcome with a switch whose default arm is `NotApplicable`, and for anything but `Applied` reports without saving.
  - On `Applied` it calls `SaveChangesAsync` once; a concurrency conflict becomes `LostRace`, otherwise `Applied`.
  - Extension points: abstract `ResolveTimeout`, virtual `DescribeState` returning null, virtual no-op `OnHandled`.
- **Why it's built this way**: a `NotYetDue` decision schedules nothing new, so each step that still wants the timeout re-arms it and the host keeps a reconciliation sweep for the rest (compensation and reconciliation in [ADR-054](https://ivanball.github.io/docs/adr/054-saga-compensation-and-reconciliation.html)). One sealed subclass per command lets the module scan register a closed `ICommandHandler<TCommand, Result>` the decorator pipeline wraps. See [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html).
- **Where it's used**: consumer subclasses found by the module scan. Store has one, `ExpireUnpaidOrderInternalCommandHandler`, which cancels an order whose payment window has passed (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`); ADC and Helpdesk have none. The architecture rules in `ArchitectureRules.ProcessTimeouts.cs`, which Store's `ProcessTimeoutConventionTests` runs, check that every timeout command declares a stable name and has exactly one such handler.
- **Caveats / not-in-source**: the only subclasses inside Common itself are test fixtures.

### ProcessStepContext
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessStepContext.cs` · Level 12 · class (sealed)

- **What it is**: the bundle a process step receives: the event's scope provider, its unit of work, and the timeout scheduler when registered.
- **Depends on**: [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`IProcessTimeoutScheduler`](#iprocesstimeoutscheduler); BCL `IServiceProvider`.
- **Concept**: a parameter object. See [`ProcessDomainEventHandlerBase<TDomainEvent, TProcess, TProcessId>`](#processdomaineventhandlerbasetdomainevent-tprocess-tprocessid) for the step model.
- **Walkthrough**: the constructor null-checks both arguments and resolves the scheduler with `GetService`, not `GetRequiredService`. `Services`, `UnitOfWork` (the step owns every save) and nullable `Timeouts`.
- **Why it's built this way**: `Timeouts` is null when the host never called `AddProcessManagers()`, so a process that needs no deadlines works without that registration. Passing one object keeps the abstract `HandleStepAsync` signature stable if the context grows.
- **Where it's used**: constructed per step inside the transaction.

### ProcessDomainEventHandlerBase<TDomainEvent, TProcess, TProcessId>
> MMCA.Common.Application · `MMCA.Common.Application.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessDomainEventHandlerBase.cs` · Level 13 · class (abstract)

- **What it is**: runs one process step per domain event: one scope, one transaction, the correlated process loaded tracked, then the consumer's `HandleStepAsync`.
- **Depends on**: [`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent), [`IDomainEvent`](#idomainevent), [`ProcessManagerAggregateRoot<TIdentifierType>`](#processmanageraggregateroottidentifiertype), [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork), [`ProcessStepContext`](#processstepcontext), [`ProcessStepFailedException`](#processstepfailedexception); `IServiceScopeFactory`.
- **Concept**: the event-driven half of the process manager (the timeout half is [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid)). `[Rubric §6, CQRS & Event-Driven]`: a domain event moves a stored process aggregate one step, inside its own transaction ([ADR-107](https://ivanball.github.io/docs/adr/107-transaction-execution-contract.html)). `[Rubric §10, Messaging & Integration]`: a failed step throws by default, so the outbox redelivers the event when the outbox is enabled; with the outbox off (the in-process default) the failure is logged and not retried ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Walkthrough**:
  - `HandleAsync` calls `OnStepStarting` before any scope, opens an async scope and resolves that scope's `IUnitOfWork`.
  - Inside `ExecuteInTransactionAsync` it loads by `CorrelateProcessId` with `asTracking: true`; a missing process calls `OnProcessMissing` and succeeds; otherwise it returns `HandleStepAsync` with a new [`ProcessStepContext`](#processstepcontext).
  - A failed result calls `OnStepFailed` after the rollback, whose default throws `ProcessStepFailedException` with the process type name and the id formatted invariantly.
  - Extension points: abstract `CorrelateProcessId` and `HandleStepAsync`, virtual `Includes`, `OnStepStarting`, `OnProcessMissing` and `OnStepFailed`.
- **Why it's built this way**: the base never saves; the transaction refuses to commit unsaved changes, so a step that forgets to save fails loudly (the one exception is internal-command rows, such as an armed timeout, which the transaction saves itself when nothing else is pending). A step's own exception propagates unchanged and cancellation is never caught. The redelivery that the default `OnStepFailed` throw buys depends on the outbox: on the in-process path the throw is logged and the event is not retried. An override of `OnStepFailed` that returns normally keeps the event handled. See [ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html), [ADR-054](https://ivanball.github.io/docs/adr/054-saga-compensation-and-reconciliation.html) and [ADR-086](https://ivanball.github.io/docs/adr/086-process-manager-deferred.html).
- **Where it's used**: consumer subclasses found by the module scan. Store has one, `OrderCancelledSagaHandler`, which returns a cancelled order's stock and overrides `OnStepFailed` to keep the event handled (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Saga/OrderCancelledSagaHandler.cs`); ADC and Helpdesk have none.
- **Caveats / not-in-source**: the only subclasses inside Common itself are test fixtures in `ProcessDomainEventHandlerBaseTests.cs`.

### WebhookDeliveryId
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookDeliveryId.cs` · Level 0 · class (static)

- **What it is**: computes the deterministic `webhook-id` of one (event, subscription) pair, so a
  redelivered event schedules the same id and a receiver can dedupe on it.
- **Depends on**: nothing first-party; BCL `System.Security.Cryptography.SHA256`.
- **Concept introduced, outbound webhooks and receiver-side idempotency.**
  `[Rubric §10, Messaging & Integration Architecture]` (assesses at-least-once delivery paired with an
  idempotency key the other side can use): MMCA.Common can push integration events to tenant-registered
  HTTP endpoints ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
  Delivery is at-least-once, so every attempt for the same event and subscription must carry the
  same id; this type is the inbound [`IDomainEvent`](#idomainevent) `MessageId` idea turned outward.
- **Walkthrough**: one method, `For(eventId, subscriptionId)`. It writes the
  two GUIDs into a 32-byte stack buffer, hashes it with SHA-256 into a
  second stack buffer, and returns the first 16 hash bytes as a `Guid`.
- **Why it's built this way**: a hash of the pair is stable across retries, replicas and redeliveries
  without a lookup table: any replica that fans the same event out again computes the same id.
- **Where it's used**: [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) stamps it into each
  [`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand), and
  [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler) passes it to the
  sender as the `webhook-id` header value.

### WebhookDeliveryRequest
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookDeliveryRequest.cs` · Level 0 · record

- **What it is**: the input to [`IWebhookSender`](#iwebhooksender): what one POST sends.
- **Depends on**: nothing first-party at the type level (BCL `Uri`, `IReadOnlyList<string>`).
- **Concept**: part of the outbound webhook delivery path introduced at
  [`WebhookDeliveryId`](#webhookdeliveryid).
- **Walkthrough**: four positional members: `Target` (the
  subscription URL), `WebhookId` (the `webhook-id` header value), `Body` (the
  [`WebhookEnvelope`](#webhookenvelope) JSON, sent verbatim), and `ProtectedSecrets` (the signing
  secrets still protected, current first; one signature is sent per readable secret).
- **Why it's built this way**: carrying the secrets *protected* keeps the plaintext key out of the
  Application-layer delivery handler; only the sender unprotects them.
  `[Rubric §11, Security]` (assesses secret handling) applies to that choice.
- **Where it's used**: built by [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler)
  and consumed by [`HttpWebhookSender`](#httpwebhooksender).

### WebhookEnvelope
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookEnvelope.cs` · Level 0 · class (static)

- **What it is**: builds the delivery body in the Standard Webhooks payload shape
  `{"type":...,"timestamp":...,"data":...}`, with the event payload carried verbatim.
- **Depends on**: the `AsUtc()` extension from
  [`UtcDateTimeExtensions`](group-08-auth.md#utcdatetimeextensions) (MMCA.Common.Shared); BCL `StringBuilder`,
  `System.Text.Json.JsonSerializer`.
- **Concept**: `[Rubric §9, API & Contract Design]` (assesses stable, documented external contracts):
  the receiver-facing body follows a published shape instead of an MMCA-specific one, so any Standard
  Webhooks consumer can parse it.
- **Walkthrough**: one method, `Build(eventType, occurredOn, payloadJson)`.
  It rejects a blank type or payload, normalizes `occurredOn` to UTC with
  the shared `AsUtc()` extension (a UTC value is kept, `Local` is converted, anything else is stamped
  as UTC), then concatenates with a pre-sized `StringBuilder`: `type` is JSON-escaped via
  `JsonSerializer.Serialize`, `timestamp` is the round-trip `"O"` format
  in the invariant culture, and `data` is the payload string appended
  without re-serialization.
- **Why it's built this way**: appending the payload verbatim avoids a parse-and-reserialize round trip
  and keeps `data` character-for-character what the fan-out serialized.
- **Where it's used**: called by [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler).
- **Caveats / not-in-source**: `payloadJson` is not validated as JSON here; the method trusts its caller
  (the payload comes from the fan-out's `JsonSerializer.Serialize`).

### WebhookSendStatus
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookSendStatus.cs` · Level 0 · enum

- **What it is**: how one webhook POST ended, classified by what the delivery handler should do next.
- **Depends on**: nothing first-party.
- **Concept**: `[Rubric §29, Resilience & Business Continuity]` (assesses retry with a clear line
  between transient and permanent failure): the doc comment of each failure member states what follows,
  a retry, no retry, or a disabled subscription.
- **Walkthrough**: six explicitly numbered members. `Delivered = 0`: 2xx.
  `Rejected = 1`: any other status, redirects included; retried.
  `Gone = 2`: 410, the subscription is disabled. `TargetRefused = 3`: before anything is sent, a URL
  that is not https or whose host is `localhost` or a non-public IP literal, or, at connect time, a host
  that resolves to a non-public address; not retried. `TransportFailed = 4`: transport
  failure, timeouts included; retried. `SecretUnreadable = 5`: the current
  signing secret could not be read (it does not unprotect on this replica, or it is not a `whsec_`
  Base64 key), nothing was sent; retried.
- **Why it's built this way**: the sender classifies, the handler decides; keeping the classification
  in one enum lets [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler) map
  each status to complete-or-retry in one place.
- **Where it's used**: produced by [`HttpWebhookSender`](#httpwebhooksender) (its private `Classify` maps the
  status code: 410 to `Gone`, 2xx to `Delivered`, anything else to `Rejected`); carried by [`WebhookSendOutcome`](#webhooksendoutcome).

### WebhookErrorCodes
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookErrorCodes.cs` · Level 0 · class (static)

- **What it is**: the eleven stable `Webhooks.*` error codes the outbound-webhook feature returns inside an [`Error`](group-01-result-error-handling.md#error).
- **Depends on**: nothing first-party (string constants only).
- **Concept**: a per-feature error-code catalog, the same convention the Result pattern uses everywhere (see [`Error`](group-01-result-error-handling.md#error)). `[Rubric §9, API & Contract Design]` assesses whether clients get stable, machine-readable failures; each constant's doc comment pins the error type and, for the codes the API returns, the HTTP status, so the code is the contract a subscriber-management client can switch on.
- **Walkthrough**: nine codes are documented with an HTTP status: `NotFound` (404); the validation set `UrlInvalid`, `TargetNotAllowed`, `EventTypesRequired`, `TooManyEventTypes` (more than 20 distinct types, or a joined list over 2048 characters), `EventTypeUnknown`, `DescriptionTooLong` (over 200 characters), `SecretRequired` (400; the subscription service generates every secret itself, so this one guards the entity's factory); and `LimitReached` (409). Two never reach a subscription-API caller: `DeliveryFailed`, a queue-only failure (Unavailable, or Unexpected while webhooks are disabled) that makes the internal-command processor retry, and `SecretUnreadable` (Unexpected), raised when the signing secret cannot be read: it does not unprotect on the current replica, or it is not a `whsec_`-prefixed Base64 key. The delivery queue, the secret protector and `WebhookSignature.DecodeSecret` return it.
- **Why it's built this way**: one class keeps the code strings in one place for the Application and Infrastructure code that returns them. The Domain cannot reference the Application layer, so the [`WebhookSubscription`](#webhooksubscription) entity repeats the five codes it returns (`UrlInvalid`, `DescriptionTooLong`, `EventTypesRequired`, `TooManyEventTypes`, `SecretRequired`) as literals. See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: [`WebhookSubscriptionService`](#webhooksubscriptionservice), [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator), [`DataProtectionWebhookSecretProtector`](#dataprotectionwebhooksecretprotector), [`WebhookSignature`](#webhooksignature) and [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler).

### WebhookEventRegistration
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookEventRegistration.cs` · Level 0 · record

- **What it is**: one positional record pairing an integration-event CLR type with the webhook event type name subscribers list (for example `ticket.opened`).
- **Depends on**: nothing first-party; `System.Type`.
- **Concept**: a DI-registered descriptor. Instead of a mutable static registry, each `AddWebhookEvent<TEvent>(eventType)` call (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`) adds one singleton instance of this record, and [`WebhookEventCatalog`](#webhookeventcatalog) receives the whole set through `IEnumerable<WebhookEventRegistration>`. See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Walkthrough**: two members, `EventClrType` and `EventType`.
- **Why it's built this way**: registrations live in the service collection, so `AddWebhookEvent` can inspect the earlier ones before adding another: the same type under the same name is a no-op, and a name reused for a different type, or a type registered under a second name, throws `InvalidOperationException`.
- **Where it's used**: written by `AddWebhookEvent` and read by the [`WebhookEventCatalog`](#webhookeventcatalog) constructor.

### WebhookSettings
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookSettings.cs` · Level 0 · class

- **What it is**: the outbound-webhook options bound from the `Webhooks` configuration section; nothing is delivered and the `WebhookSubscriptions` table is not mapped until `Enabled` is true.
- **Depends on**: nothing first-party; `System.ComponentModel.DataAnnotations` for `[Range]`.
- **Concept**: fail-fast options. `[Rubric §29, Resilience & Business Continuity]` assesses whether one bad dependency can degrade the rest; here the knobs that bound a slow receiver (timeout, per-replica concurrency, cooldown) are explicit, range-checked and defaulted low. `AddWebhooks(configuration)` in Infrastructure binds the section with `ValidateDataAnnotations()` and `ValidateOnStart()`, so an out-of-range value fails startup ([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
- **Walkthrough**:

  | Member | Default | Range / note |
  |--------|---------|--------------|
  | `SectionName` | `"Webhooks"` | const |
  | `Enabled` | `false` | master switch |
  | `DataSourceName` | `"Default"` | logical data source whose database holds `WebhookSubscriptions` |
  | `TimeoutSeconds` | 10 | 1 to 30; the `HttpClient` timeout of one POST, and the time after which a lane batch starts no further delivery |
  | `DeliveryConcurrency` | 4 | 1 to 16, per replica; never two deliveries to one subscription at once |
  | `ReceiverCooldownSeconds` | 60 | 5 to 120, per replica; a cooling subscription's due deliveries are not sent and each spends one attempt; [`InternalCommandLaneProcessor`](group-07-persistence-ef-core.md#internalcommandlaneprocessor) clamps it lower, with one startup warning, when it leaves no room for an attempt inside the shortest retry span |
  | `MaxPayloadBytes` | 65536 | 1024 to 1048576; a larger event is skipped with a warning |
  | `PreviousSecretGraceHours` | 24 | 0 to 168; how long a rotated-out secret keeps signing beside the new one |
  | `MaxSubscriptionsPerTenant` | 25 | 1 to 500; soft limit, concurrent creates can exceed it |
  | `AllowInsecureTargetsInDevelopment` | `false` | http, localhost and private targets; honoured only in Development, else ignored with one startup warning |

- **Why it's built this way**: retries are deliberately absent. Each delivery is one internal-command row, so retry counts come from the `InternalCommands:*` settings; this class only owns what is webhook-specific. The `TimeoutSeconds` remarks explain why the timeout is kept low: one slow receiver holds at most one lane slot for up to that many seconds per attempt. See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: [`WebhookDeliveryLane`](#webhookdeliverylane) for the lane's concurrency, cooldown and start budget; [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) for the switch and the payload cap; [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler) for the switch; [`WebhookSubscriptionService`](#webhooksubscriptionservice) for the subscription limit and the secret grace period; [`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor) to decide whether the table is mapped; [`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore) for `DataSourceName`; [`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions) for the HTTP client's timeout; and [`WebhookInsecureTargets`](#webhookinsecuretargets) for the development switch, on behalf of the HTTP client, [`HttpWebhookSender`](#httpwebhooksender), [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator) and the startup notice. The startup check [`WebhookRegistrationValidator`](#webhookregistrationvalidator) validates this options type but reads none of its values.

### WebhookSendOutcome
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookSendOutcome.cs` · Level 1 · record

- **What it is**: the result of one webhook POST.
- **Depends on**: [`WebhookSendStatus`](#webhooksendstatus) (Level 0).
- **Concept**: see [`WebhookSendStatus`](#webhooksendstatus) for the retry classification.
- **Walkthrough**: three positional members: `Status`, `HttpStatusCode`
  (`int?`, set only when the receiver answered) and `Detail` (`string?`, the failure detail when there
  is one: `"ExceptionType: message"` for an exception, a fixed sentence when the sender refused the
  target's URL or could not read the current secret).
- **Why it's built this way**: a plain value instead of an exception lets the handler record transport
  failures and HTTP rejections on the subscription the same way.
- **Where it's used**: returned by [`IWebhookSender`](#iwebhooksender); read by
  `ApplyOutcome` in [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler),
  which turns `HttpStatusCode` into an `HTTP {code}` reason for a rejected or gone delivery, records a
  fixed reason for a refused target (its `Detail` goes only to the log), and otherwise uses `Detail`,
  then the status name.

### WebhookEventCatalog
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookEventCatalog.cs` · Level 1 · class (sealed partial)

- **What it is**: the host's two-way map between webhook event type names and integration-event CLR types, built from every registered [`WebhookEventRegistration`](#webhookeventregistration); empty when nothing is registered.
- **Depends on**: [`WebhookEventRegistration`](#webhookeventregistration); BCL `GeneratedRegex`, `NotNullWhen`.
- **Concept**: an allow-list for an outbound contract. `[Rubric §11, Security]` assesses whether data leaves the system only on purpose; a subscription may name only a registered event type (or `"*"`), so no integration event reaches a third party unless the host opted it in with `AddWebhookEvent`.
- **Walkthrough**:
  - Two dictionaries, `_byName` (ordinal comparer) and `_byType`. The constructor fills both with `TryAdd`, so a duplicate is ignored here; `AddWebhookEvent` already rejected conflicting ones.
  - `EventTypes` is the ordinal-sorted name list.
  - `Contains(eventType)` is null-safe; `TryGetEventType(Type, out string?)` maps the other way.
  - `IsValidEventTypeName` (internal) accepts 1 to `MaxEventTypeLength = 100` characters matching `^[a-z][a-z0-9]*([._-][a-z0-9]+)*$` with a 1000 ms regex timeout.
- **Why it's built this way**: `AddWebhookEvent`, `AddWebhookDelivery` and Infrastructure's `AddWebhooks` each call `TryAddSingleton`, so the catalog exists once whichever runs first. The name rule lives on the catalog, and `AddWebhookEvent` is its only caller: it throws `ArgumentException` for a malformed name at registration, so the catalog itself never re-checks one. See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: [`WebhookSubscriptionService`](#webhooksubscriptionservice) exposes `EventTypes` and checks `Contains`; [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) resolves the published name with `TryGetEventType`.

### IWebhookSender
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/IWebhookSender.cs` · Level 2 · interface

- **What it is**: posts one signed webhook delivery.
- **Depends on**: [`WebhookDeliveryRequest`](#webhookdeliveryrequest), [`WebhookSendOutcome`](#webhooksendoutcome).
- **Concept**: `[Rubric §3, Clean Architecture]` (assesses that the Application layer owns abstractions
  and Infrastructure owns I/O): the delivery handler in Application depends on this port, and the
  `HttpClient` code lives behind it in Infrastructure.
- **Walkthrough**: one member, `SendAsync(request, cancellationToken)`. Its
  contract: it signs and posts, never reads the response body, and lets
  cancellation propagate.
- **Why it's built this way**: not reading the body bounds what a hostile receiver can make the host
  allocate; returning an outcome instead of throwing keeps failure classification inside the sender.
- **Where it's used**: implemented by [`HttpWebhookSender`](#httpwebhooksender), registered
  scoped by `AddWebhooks`
  ([`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions)),
  and injected into [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler).

### WebhookSignature
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookSignature.cs` · Level 3 · class (static)

- **What it is**: the Standard Webhooks signing scheme: a `whsec_`-prefixed Base64 secret, and a
  `v1,`-prefixed Base64 HMAC-SHA256 over `{id}.{timestamp}.{body}`; receivers verify with `Verify` or
  any Standard Webhooks library.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error) (G01),
  [`WebhookErrorCodes`](#webhookerrorcodes); BCL `HMACSHA256`, `RandomNumberGenerator`,
  `CryptographicOperations`.
- **Concept introduced, signed outbound webhooks.** `[Rubric §11, Security]` (assesses authenticity,
  replay protection and constant-time comparison of secrets): a receiver can only trust a webhook it
  can authenticate, so every delivery is signed with a per-subscription key and stamped with a send
  time the receiver checks for freshness. Following a published scheme
  ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)) means
  the receiver does not need MMCA code to verify.
- **Walkthrough**: constants first: `SecretPrefix = "whsec_"` and the three
  header names `webhook-id`, `webhook-timestamp`, `webhook-signature`,
  plus the private `"v1,"` version prefix and a 32-byte key size.
  `GenerateSecret()` is the prefix plus Base64 of 32 random bytes.
  `DecodeSecret(secret)` returns a `Result<byte[]>`: a missing prefix or an
  empty or invalid Base64 tail is a `Webhooks.SecretUnreadable` error of type
  `Error.Unexpected`, never an exception. `Compute(webhookId, timestamp, body, key)` UTF-8 encodes `{id}.{timestamp}.{body}` in the invariant culture and returns `v1,` plus the Base64 HMAC.
  `Verify(...)` returns `false` for a blank signature header or a null id or body,
  rejects a timestamp outside the tolerance, then accepts if any
  space-separated `v1,` entry matches the recomputed signature under
  `CryptographicOperations.FixedTimeEquals`. The private
  `IsWithinTolerance` saturates both bounds at the `long` range so a hostile
  timestamp cannot overflow the comparison.
- **Why it's built this way**: a space-separated list of signatures lets a rotated subscription send
  one signature per still-valid secret, so a receiver keeps verifying through a rotation; constant-time
  comparison and the saturated window close timing and overflow attacks on the receiver side.
- **Where it's used**: [`HttpWebhookSender`](#httpwebhooksender) joins one `Compute` per readable key
  into the signature header;
  [`WebhookSubscriptionService`](#webhooksubscriptionservice) mints secrets with `GenerateSecret`.
  `Verify` has no production caller in MMCA.Common; it is exposed for receivers and exercised by
  `WebhookSignatureTests` and `HttpWebhookSenderTests`.

### DeliverWebhookInternalCommand
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommand.cs` · Level 4 · record

- **What it is**: one webhook delivery, as a durable internal-command row the fan-out schedules per
  matching subscription. The row *is* the delivery history (attempts, last error, dead letter, requeue).
- **Depends on**: [`IInternalCommand`](group-14-module-system-composition.md#iinternalcommand) (G14) and
  [`InternalCommandNameAttribute`](group-14-module-system-composition.md#internalcommandnameattribute)
  (G14); [`AuthorizationNotRequiredAttribute`](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  (G05).
- **Concept**: `[Rubric §29, Resilience & Business Continuity]`: rather than a bespoke delivery table,
  each delivery is an internal-command row, so retry with backoff, dead-lettering and requeue come
  from the existing internal-command queue. While webhooks are enabled the rows are drained by a dedicated
  [`InternalCommandLaneProcessor`](group-07-persistence-ef-core.md#internalcommandlaneprocessor), not by
  the shared [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor) loop,
  so a slow receiver cannot delay other internal commands
  ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)). A host
  with `Webhooks:Enabled` false registers no lane, so its shared loop picks up any leftover row and the
  handler fails it without sending.
- **Walkthrough**: six positional members: `SubscriptionId`,
  `DeliveryId` (from [`WebhookDeliveryId`](#webhookdeliveryid)), `EventType`, `EventId` (the event's
  `MessageId`), `OccurredOn` (its `DateOccurred`) and `PayloadJson` (the event serialized by its runtime
  type with web defaults). The stable storage name is pinned by
  `[InternalCommandName("MMCA.Webhooks.Deliver.v1")]`, so a
  rename of the CLR type cannot orphan queued rows. `[AuthorizationNotRequired(...)]` carries the reason
  no permission is demanded: only the fan-out schedules the command, and the subscriptions it targets
  are managed through permission-gated endpoints.
- **Why it's built this way**: the payload is captured at fan-out time, so a delivery replays exactly
  what was scheduled even if the event type later changes shape.
- **Where it's used**: created by [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent);
  handled by [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler), registered
  by `AddWebhookDelivery()` in
  `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`; its lane is defined by
  [`WebhookDeliveryLane`](#webhookdeliverylane), which resolves the storage name the lane filters on and
  keys each row by its `SubscriptionId`.

### DeliverWebhookInternalCommandHandler
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs` · Level 6 · class (internal sealed partial)

- **What it is**: delivers one [`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand): reads
  the subscription under the tenant the processor restored for the row, posts the signed envelope, and
  maps the outcome onto the subscription and onto the row. It is not `ITransactional`: the outcome is
  recorded on its own save.
- **Depends on**: [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore),
  [`IWebhookSender`](#iwebhooksender), [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) (G05),
  [`WebhookSettings`](#webhooksettings), [`WebhookEnvelope`](#webhookenvelope),
  [`WebhookSubscription`](#webhooksubscription), [`WebhookErrorCodes`](#webhookerrorcodes); implements
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  (G05); BCL `TimeProvider`, `IOptions<T>`, `ILogger<T>`.
- **Concept**: `[Rubric §29, Resilience & Business Continuity]`: success completes the row, failure
  returns a failed `Result` so the internal-command processor retries with backoff and dead-letters
  after its attempt limit.
  `[Rubric §13, Observability & Operability]`: one source-generated log line per outcome.
- **Walkthrough**: `HandleAsync` first fails when
  `Webhooks:Enabled` is false, returning an `Error.Unexpected` with `Webhooks.DeliveryFailed`, so a row queued before
  webhooks were switched off retries and dead-letters where it stays requeue-able. A missing, deleted
  or disabled subscription completes the row with nothing sent.
  Otherwise it builds the [`WebhookDeliveryRequest`](#webhookdeliveryrequest) with the delivery id
  formatted `"D"`, the envelope, and the signing secrets valid now,
  sends it, applies the outcome and saves the subscription through the store's `RecordOutcomeAsync`. `ApplyOutcome`:
  `Delivered` records success; `TargetRefused`
  records a fixed reason ("not a public address" or "not an https address", chosen by the stored URL
  scheme) and completes, keeping the
  address-bearing detail to the server-side warning;
  `Gone` records the failure, disables the subscription and completes;
  `Rejected`, `TransportFailed` and `SecretUnreadable` record the failure and return a failed `Result`: an unreadable secret is an `Error.Unexpected`
  with `Webhooks.SecretUnreadable`, while a rejected or failed send is an `Error.Unavailable` with
  `Webhooks.DeliveryFailed`.
- **Why it's built this way**: a delivery's own save means the outcome survives even when the row is
  about to retry (a last-outcome stamp that loses a concurrency race is dropped; only a 410's disable is
  saved again, on a fresh read); recording a fixed refusal reason keeps resolved internal addresses out of the tenant
  admin API, which returns `LastFailure`.
- **Where it's used**: registered scoped as `ICommandHandler<DeliverWebhookInternalCommand, Result>`
  by `AddWebhookDelivery()`, inside the application pipeline so every decorator wraps it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`), and invoked by
  the lane processor for rows on the [`WebhookDeliveryLane`](#webhookdeliverylane), or by the shared
  internal-command loop when webhooks are disabled and no lane is registered.

### WebhookRegistrationValidator
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs` · Level 6 · class (internal sealed)

- **What it is**: an `IValidateOptions<WebhookSettings>` that fails startup when `AddWebhookDelivery()` was called but no [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore) is registered.
- **Depends on**: [`WebhookSettings`](#webhooksettings), [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore); `IServiceProviderIsService`, `IValidateOptions<T>`.
- **Concept**: a wiring check expressed as options validation. `[Rubric §15, Best Practices & Code Quality]`: the Application layer cannot reference the Infrastructure store, so it asks the container whether one exists and turns a per-row runtime failure into one startup error ([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
- **Walkthrough**: `Validate` returns `Success` when `IsService(typeof(IWebhookSubscriptionStore))`, else a failure naming `services.AddWebhooks(configuration)` from `MMCA.Common.Infrastructure.Webhooks`.
- **Why it's built this way**: it ignores `Enabled` on purpose: a missing store is a mistake whatever the switch says. `ValidateOnStart()` makes it run at host start.
- **Where it's used**: registered only by `AddWebhookDelivery()` (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`).

### WebhookFanOutHandler<TEvent>
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Delivery` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookFanOutHandler.cs` · Level 8 · class (internal sealed partial)

- **What it is**: turns one published integration event into one
  [`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand) per enabled subscription of the
  event's tenant that lists its webhook type (or `"*"`), all scheduled inside one transaction.
- **Depends on**: [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  (its base), [`IIntegrationEvent`](#iintegrationevent), [`WebhookSettings`](#webhooksettings),
  [`WebhookEventCatalog`](#webhookeventcatalog), [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore),
  [`WebhookDeliveryId`](#webhookdeliveryid),
  [`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand),
  [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) (G05),
  [`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) (G07),
  [`IInternalCommandScheduler`](group-14-module-system-composition.md#iinternalcommandscheduler) (G14);
  BCL `System.Text.Json`.
- **Concept**: `[Rubric §10, Messaging & Integration Architecture]`: the bridge from the internal event
  stream to external HTTP subscribers. It consumes the same integration event as any
  other handler, and hands each delivery to the durable internal-command lane rather than posting
  inline ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
- **Walkthrough**: two constructors: one with a logger and one that
  uses `NullLogger` for a container with no logging. Both hand the scope
  factory to the base, which opens one scope per handled event; every delivery row for the event is
  scheduled in that scope.
  `HandleScopedAsync` returns early unless `WebhookSettings.Enabled` is
  true and the catalog maps `TEvent` to a webhook type. It lists the
  tenant's enabled subscriptions, keeps those that subscribe to the
  type, and returns when none match. It serializes the event by its runtime type with
  `JsonSerializerDefaults.Web`; a payload whose UTF-8 size is over
  `MaxPayloadBytes` is logged and skipped, because redelivery cannot
  shrink it. That log line is one source-generated warning carrying the webhook type, the event's
  `MessageId` as the `WebhookEventId` property, the payload size and the limit. It builds one command per match, schedules all of them
  inside `IUnitOfWork.ExecuteInTransactionAsync`, and throws when
  any schedule fails.
- **Why it's built this way**: throwing on a failed schedule makes the outbox or broker redeliver the
  event, and the deterministic delivery id keeps the redelivered rows' `webhook-id` unchanged; one transaction means a partial fan-out is never committed.
  With the outbox off (the in-process default) nothing redelivers it: the failure is logged and that event's deliveries are lost.
  Being inert without settings lets `AddWebhookEvent` register it in
  any host.
- **Where it's used**: registered per event by `AddWebhookEvent<TEvent>(name)` as a singleton
  `IIntegrationEventHandler<TEvent>`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`), so it runs
  alongside the event's other [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
  registrations.

### IDomainEvent
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IDomainEvent.cs` · Level 0 · interface

- **What it is**: the marker contract for **domain events**: something meaningful happened inside an
  aggregate boundary, to be dispatched after successful persistence.
- **Depends on**: nothing first-party (BCL `DateTime`/`Guid` only).
- **Concept introduced, domain events + idempotency keys.** `[Rubric §6, CQRS & Event-Driven]`
  (assesses reliable events, idempotent consumers, and events carrying enough context) and
  `[Rubric §4, DDD]` (aggregates raise events on state change). An aggregate does not call other
  modules directly; it *records* that something happened (for example ADC's `SessionChanged`) as an
  `IDomainEvent`, and the framework dispatches it after the data is safely saved, the basis of the
  **Outbox pattern** ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).
- **Walkthrough**: two get-only properties. `DateOccurred` is the UTC time *when the domain action
  occurred*, not when it was dispatched, and the XML doc says exactly that. `MessageId` (a `Guid`) is a unique per-instance id
  used for **consumer-side idempotency** (inbox dedup): on a host with the inbox enabled, a
  redelivery skips the handlers already recorded for that id. It is minted at event
  creation by [`BaseDomainEvent`](#basedomainevent) (alongside the
  `DateOccurred` default), survives outbox serialization inside the JSON payload and, for an
  integration event sent through a broker, travels with the message and lands in an
  [`InboxMessage`](#inboxmessage) as the message half of the dedup key
  ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)).
- **Why it's built this way**: a minimal marker keeps the domain free of dispatch mechanics, and the
  two members are exactly what the outbox/inbox machinery needs (ordering and eligibility by
  occurrence time, dedup by id). Note what is *not* here: no `Version`, no routing key, no transport
  metadata. Those live one layer out, on [`OutboxMessage`](#outboxmessage) and on
  [`BaseIntegrationEvent`](#baseintegrationevent).
- **Where it's used**: implemented by concrete domain events in each module, usually through
  [`BaseDomainEvent`](#basedomainevent); raised by
  [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (G02), captured from aggregates during `SaveChangesAsync` by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  (G07), serialized into an [`OutboxMessage`](#outboxmessage) by `OutboxMessage.FromDomainEvent` when
  the host's outbox is enabled (an event that is not an integration event gets a row only when this
  host has a handler for it), and dispatched by [`IDomainEventDispatcher`](#idomaineventdispatcher) or the
  [`OutboxProcessor`](#outboxprocessor).

### ProcessTimeout
> MMCA.Common.Domain · `MMCA.Common.Domain.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessTimeout.cs` · Level 0 · record

- **What it is**: a named time window measured from a process's last transition. A process aggregate
  matches a fired timeout by its `Name` and computes when it is due with `DueAfter`.
- **Depends on**: nothing first-party (BCL `TimeSpan`/`DateTime` and the `ArgumentException` guards).
- **Concept introduced, the timeout half of a process manager.** `[Rubric §6, CQRS & Event-Driven]`
  (assesses long-running workflows coordinated through events and commands rather than call chains):
  a process manager advances on events, but it also has to advance when *nothing* happens (an
  unanswered request, an expired hold). This record is the vocabulary for that "nothing happened in
  time" step; the aggregate that interprets it is
  [`ProcessManagerAggregateRoot<TIdentifierType>`](#processmanageraggregateroottidentifiertype)
  ([ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html)).
- **Walkthrough**: a sealed record with an explicit constructor that rejects
  a blank name and a zero or negative window, so an
  invalid timeout cannot exist. `Name` and `Window`
  are get-only. `DueAfter(lastTransitionOn)` is just
  `lastTransitionOn + Window`: this record and the process aggregate base derive the due instant and never
  store it (the scheduled internal-command row does store when it runs, but the aggregate does not trust it).
- **Why it's built this way**: keeping the due instant a pure function of the stored last-transition
  time is what lets a stale or re-armed timeout become a no-op (the aggregate re-derives it and answers
  [`ProcessTimeoutDecision`](#processtimeoutdecision) `NotYetDue`); the record carries no process id
  and no state, so it is safe to construct anywhere.
- **Where it's used**: passed to `ProcessManagerAggregateRoot.DecideTimeout`;
  produced by the abstract `ResolveTimeout(TCommand)` of
  [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid),
  which copies the timeout's `Name` into the
  [`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid).

### ProcessTimeoutOutcome
> MMCA.Common.Domain · `MMCA.Common.Domain.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessTimeoutOutcome.cs` · Level 0 · enum

- **What it is**: what a process aggregate decided about a fired timeout.
- **Depends on**: nothing first-party.
- **Concept**: the result vocabulary of the process-manager timeout step introduced at
  [`ProcessTimeout`](#processtimeout); `[Rubric §6, CQRS & Event-Driven]` applies the same way.
- **Walkthrough**: four explicitly numbered members. `NotApplicable = 0`
  is the default: the timeout does not apply to the process in its current state or by its name.
  `NotYetDue = 1`: it applies, but a stale or re-armed row fired early.
  `Applied = 2`: the aggregate transitioned. `Rejected = 3`: the aggregate refused the transition.
- **Why it's built this way**: the zero value is a no-op, so an unset outcome never reads as a transition.
  An aggregate that never overrides `DecideTimeout` is safe too, because the base
  [`ProcessManagerAggregateRoot<TIdentifierType>`](#processmanageraggregateroottidentifiertype) returns
  `NotApplicable`.
- **Where it's used**: carried by [`ProcessTimeoutDecision`](#processtimeoutdecision); each member is mapped
  to the same-named member of [`ProcessTimeoutHandling`](#processtimeouthandling) by
  [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid),
  which reports `LostRace` instead of `Applied` when the save loses a concurrency race.

### IIntegrationEvent
> MMCA.Common.Domain · `MMCA.Common.Domain.Interfaces` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IIntegrationEvent.cs` · Level 1 · interface

- **What it is**: a marker interface distinguishing **integration events** (cross-module or
  cross-service) from plain domain events (intra-module).
- **Depends on**: [`IDomainEvent`](#idomainevent) (Level 0), which it extends.
- **Concept introduced, domain versus integration events.** `[Rubric §6, CQRS & Event-Driven]`
  (reliable events across module boundaries) and `[Rubric §7, Microservices Readiness]` (loose coupling
  via events). The doc comment draws the line: *domain events* are
  intra-module, raised and handled within the same bounded context by
  [`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent); *integration events*
  are facts that other modules, possibly in other processes, need to react to, handled by
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent) and
  transported through [`IMessageBus`](#imessagebus). Because it still extends `IDomainEvent`, an
  integration event flows through the **same outbox pipeline** (at-least-once). The marker changes the
  route: with the outbox enabled, the capture step writes the row but does not dispatch the event
  in-process, and the [`OutboxProcessor`](#outboxprocessor) publishes it through the message bus rather
  than the in-process dispatcher. With the outbox off (the default for the in-process provider) the
  save dispatches it in-process like any other event. The interface is empty
  (`public interface IIntegrationEvent : IDomainEvent;`): membership itself is the marker.
- **Why it's built this way**: making integration events a *subtype* of domain events means one outbox
  mechanism serves both, and each routing decision is an `is IIntegrationEvent` pattern match (in the
  save-time capture of
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor),
  in the processor's `DeliverAsync`, and in the in-process
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher)),
  with no parallel capture pipeline to keep in step.
- **Where it's used**: implemented by integration events across modules and by
  [`BaseIntegrationEvent`](#baseintegrationevent), which adds the `SchemaVersion` convention; routed
  by the [`OutboxProcessor`](#outboxprocessor) to [`IMessageBus`](#imessagebus); published by [`InProcessEventBus`](#inprocesseventbus) and
  [`BrokerEventBus`](#brokereventbus); consumed via
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent), whose type parameter is
  constrained to `class, IIntegrationEvent`.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### ProcessTimeoutDecision
> MMCA.Common.Domain · `MMCA.Common.Domain.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessTimeoutDecision.cs` · Level 2 · record

- **What it is**: the decision a process aggregate returns from `DecideTimeout`. Only `NotYetDue`
  carries `DueAt` and only `Rejected` carries `Errors`.
- **Depends on**: [`ProcessTimeoutOutcome`](#processtimeoutoutcome) (Level 0) and
  [`Error`](group-01-result-error-handling.md#error) (G01).
- **Concept**: the process-manager timeout step is introduced at [`ProcessTimeout`](#processtimeout).
  The shape here is a closed set of named factories over a private constructor, the same idea as
  [`Result`](group-01-result-error-handling.md#result): invalid combinations cannot be built.
- **Walkthrough**: the constructor is private. Three get-only
  properties: `Outcome`, `DueAt` and
  `Errors`. Four factories: `NotApplicable()`, `NotYetDue(dueAt)`, `Applied()` and `Rejected(errors)`, which
  throws when the list is null or empty and stores a copy of it.
- **Why it's built this way**: a rejected decision with no reason would be unreportable, so the guard
  makes it impossible; the defensive copy keeps the decision immutable after the aggregate returns it.
- **Where it's used**: returned by `ProcessManagerAggregateRoot.DecideTimeout`;
  read by [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid),
  which, for every decision except `Applied`, copies `DueAt` and `Errors` into the
  [`ProcessTimeoutReport<TProcessId>`](#processtimeoutreporttprocessid).

### ProcessManagerAggregateRoot<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.ProcessManagers` · `MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs` · Level 5 · class (abstract)

- **What it is**: the base class for an aggregate that *is* the state of a long-running process (a
  process manager, or saga): its own status columns decide every step, and named timeouts are applied
  by re-deriving the due instant from what is stored.
- **Depends on**: [`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (G02), [`ProcessTimeout`](#processtimeout), [`ProcessTimeoutDecision`](#processtimeoutdecision).
- **Concept introduced, the process manager as an aggregate.** `[Rubric §4, DDD]` (assesses whether
  aggregates own their invariants) and `[Rubric §6, CQRS & Event-Driven]` (assesses coordination of
  multi-step workflows): instead of a separate saga-state row kept in step with the business
  aggregate, the business aggregate itself is the process state. Event-driven steps run through
  [`ProcessDomainEventHandlerBase<TDomainEvent, TProcess, TProcessId>`](#processdomaineventhandlerbasetdomainevent-tprocess-tprocessid)
  and timeouts through
  [`ProcessTimeoutHandlerBase<TCommand, TProcess, TProcessId>`](#processtimeouthandlerbasetcommand-tprocess-tprocessid)
  ([ADR-143](https://ivanball.github.io/docs/adr/143-process-manager-primitive.html); see also
  [ADR-054](https://ivanball.github.io/docs/adr/054-saga-compensation-and-reconciliation.html) and
  [ADR-086](https://ivanball.github.io/docs/adr/086-process-manager-deferred.html)).
- **Walkthrough**: `GetLastTransitionOn()` returns
  `LastModifiedOn ?? CreatedOn` through a private static helper.
  `DecideTimeout(timeout, utcNow)` is virtual and returns
  `NotApplicable` by default. Its doc comment fixes the override recipe: check the timeout's name and the
  stored state, return `NotYetDue` when `timeout.DueAfter(GetLastTransitionOn())` lies after `utcNow`,
  otherwise apply the transition; a stale or re-armed timeout is then a no-op by construction.
- **Why it's built this way**: the base declares no property and no field,
  and `GetLastTransitionOn` is a method rather than a property on purpose: a property declared here
  would map into every adopter's EF model. Deriving from it
  therefore leaves migrations unchanged.
- **Where it's used**: the `TProcess` constraint of both process handler bases;
  the timeout base calls `DecideTimeout`. The adopter is MMCA.Store: its `Order` aggregate derives from
  this class (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`) and overrides
  `DecideTimeout` to measure from its own `PaymentWindowStartedOn`, falling back to
  `GetLastTransitionOn()` only when that is null; its
  `ExpireUnpaidOrderInternalCommandHandler` from the timeout base and its `OrderCancelledSagaHandler`
  from the domain-event base.
- **Caveats / not-in-source**: no MMCA.ADC aggregate derives from it, and ADC uses neither handler base.

### OutboxOrigin
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxOrigin.cs` · Level 0 · record struct (public readonly)

- **What it is**: the five pieces of ambient context (`UserId`, `UserRoles`, `UserPermissions`,
  `TenantId` and `CorrelationId`) captured onto an [`OutboxMessage`](#outboxmessage) row at write time,
  so a handler running a poll cycle later sees the same principal, tenant and correlation the raising
  request did.
- **Depends on**: nothing first-party beyond the module's `UserIdentifierType` alias; a plain
  `readonly record struct` with five positional properties and no body.
- **Concept introduced, ambient-context capture for asynchronous delivery.** `[Rubric §10, Messaging &
  Integration Architecture]` (the outbox row carries the caller's context across the process/thread
  boundary) and `[Rubric §29, Resilience & Business Continuity]` (a crash-and-retry replay still
  restores the original principal rather than an anonymous one). A synchronous handler reads
  `ICurrentUserService` and `ITenantContext` directly; an outbox-delivered handler runs on a background
  poll with neither populated, so [`OutboxMessage.FromDomainEvent`](#outboxmessage) captures this
  struct at write time and the delivery path restores it before the handler runs.
- **Walkthrough**: five positional properties, all nullable: `UserId`
  (`UserIdentifierType?`), `UserRoles` (`string?`, a comma-separated list),
  `UserPermissions` (`string?`, the raising user's permission claims in the
  [`OriginClaims`](group-14-module-system-composition.md#originclaims) form: a JSON array of strings, or
  a JSON object when they carry view-as claims or a signature; null when they hold none), `TenantId`
  (`string?`) and `CorrelationId` (`string?`). None of the five has a default, so
  a construction site passes all of them. Every field is optional because the struct's own
  default value (all nulls) is exactly what a caller with nothing to capture, or every row written
  before these columns existed, reads back as.
- **Why it's built this way**: a single positional struct groups the five values so
  `FromDomainEvent(domainEvent, origin = default)` takes one extra optional parameter instead of five,
  and a defaulted struct argument costs a caller nothing when there is no ambient context to capture
  (an unauthenticated background job, for instance). Keeping it a `record struct` rather than a class
  avoids a heap allocation on the hot save path for what is, per row, five small fields copied once.
- **Where it's used**: constructed in the origin accessor that
  [`DbContextFactory`](group-07-persistence-ef-core.md#dbcontextfactory) attaches to every context it
  creates, from `ICurrentUserService`, `AmbientOrigin.FlattenRoles`, `AmbientOrigin.FlattenPermissions`,
  the tenant context and the correlation context, and exposed through
  `ApplicationDbContext.OutboxOriginAccessor`/`CurrentOutboxOrigin` (the latter falling back to
  `default`). The save-time event capture and both event buses read `CurrentOutboxOrigin` and pass it to
  [`OutboxMessage.FromDomainEvent`](#outboxmessage), which populates the row's five capture columns.
  [`InProcessDispatch`](#inprocessdispatch) also takes it, so that scopes opened by in-process handlers
  run with the saver's tenant and correlation id.
- **Caveats / not-in-source**: the struct itself does not restore anything, it only carries the values;
  the restore side (putting the captured user/tenant/correlation back onto a delivery scope) is the job
  of the outbox processor, through
  [`AmbientOrigin`](group-14-module-system-composition.md#ambientorigin)`.RestoreRow`, not this type's.
  Trace context is not part of it either: the row stamps that from the ambient `Activity`.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### Entry
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxConsumeScope.cs` · Level 0 · record (internal sealed, nested)

- **What it is**: the value [`InboxConsumeScope`](#inboxconsumescope) holds while a broker consume
  runs: one handler consuming one message, as the pair `(MessageId, Consumer)`, plus a flag that
  records whether that handler staged its own inbox row.
- **Depends on**: nothing first-party (BCL `Guid`, `string` and `StringComparison`). Nested in, and
  only constructed by, [`InboxConsumeScope`](#inboxconsumescope).
- **Concept**: the ambient consume marker is introduced at [`InboxConsumeScope`](#inboxconsumescope);
  this record is its payload. `[Rubric §6, CQRS & Event-Driven]` applies through that type.
- **Walkthrough**: a positional record with two positional members and a small body.
  - `MessageId` is the integration event's `MessageId` and `Consumer` is the handler's inbox consumer name, the
    same name [`InboxMessage`](#inboxmessage) stores in its `Consumer` column.
  - `Staged` is a `bool` with a private setter, flipped only by
    `MarkStaged()`. Its doc names the reason the flag lives on the entry
    object: the same instance is shared by every scope on the flow, so
    the consumer sees the flag after the handler returns.
  - `Matches(messageId, consumer)` is the one comparison every reader
    uses: the same message id and an ordinally equal consumer name.
- **Why it's built this way**: the identity pair is immutable and a fresh instance is set per `Enter`
  call; `null` (the `Entry?` the scope exposes) is the "outside any broker
  consume" state. The one mutable member is the `Staged` flag, and it is mutable on purpose: the
  handler-side recorder sets it inside the handler's own scope, and the consume-side store reads it
  afterwards to decide whether recording must read before it writes. Readers do not lean on record
  equality (which would also compare `Staged`): they call `Matches`, which compares the two identity
  fields only.
- **Where it's used**: created in `InboxConsumeScope.Enter`, held in the
  scope's `AsyncLocal<Entry?>`, exposed through `Current`, read by `InboxConsumeScope.HasStaged`,
  and captured as the value to restore by [`Handle`](#handle).
  [`EfInboxRecorder`](#efinboxrecorder) calls `Matches` and then `MarkStaged` in `Stage`,
  and `Matches` again in its revoke guard.
- **Caveats / not-in-source**: the simple name is shared with unrelated private nested `Entry` types,
  for example the health-report cache slot in `CachedHealthReportProvider` (G16); they share nothing but
  the name.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IInboxStore
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs` · Level 0 · interface

- **What it is**: the consumer-side idempotency port, keyed per **handler**. It answers whether one
  integration event handler has already processed one message, and records that it has, so an
  at-least-once redelivery skips exactly the handlers that already succeeded.
- **Depends on**: nothing first-party (BCL `Guid`/`Task`). Conceptually keyed by
  [`IDomainEvent`](#idomainevent)'s `MessageId` plus the handler's consumer name from
  [`InboxConsumer`](#inboxconsumer) (`InboxConsumer.NameOf`, which honors
  [`InboxConsumerNameAttribute`](#inboxconsumernameattribute)), and backed by
  [`InboxMessage`](#inboxmessage) rows in the EF implementation.
- **Concept introduced, the consumer-side Inbox ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)).** `[Rubric §6, CQRS & Event-Driven]`
  (idempotent consumers) and `[Rubric §29, Resilience & Business Continuity]` (assesses tolerance of
  duplicate or redelivered messages). The *inbox* is the consumer-side complement to the *outbox*.
  Every reliable broker guarantees **at-least-once** delivery, so the same message can arrive more
  than once after a transient failure. The inbox records which handlers have processed which
  message; on redelivery the store answers "already processed" for those handlers and the consumer
  skips them without re-running their side effects. The doc comment states the protocol: one `GetProcessedConsumersAsync` read per message, then, per handler, skip
  when the set names it (or holds a legacy message-wide row), or run the handler -> `RecordAsync`, which
  comes to about k + 1 round trips for k handlers. A handler built on
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  has usually committed its own row already, staged through
  [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder) in its own scope and saved with its own
  writes, so `RecordAsync` then finds the row and writes nothing.
- **Concept introduced, why the key is the handler and not the message.** With several handlers for
  one event, a message-wide row cannot say which of them succeeded: a redelivery after one handler
  failed would either re-run them all or skip them all. Keyed per handler, the redelivery runs only
  the handlers with no row yet. A legacy row with an empty consumer, written
  when the key was message-wide, still answers "processed" for every handler, so an upgrade never
  re-runs a message the old inbox recorded.
- **Walkthrough**: two members, both abstract.
  - `GetProcessedConsumersAsync(Guid messageId, CancellationToken)`: returns,
    in one read, the set of inbox consumer names already recorded for the message, compared
    ordinally and empty when nothing is recorded. The set may contain `string.Empty`, the legacy
    message-wide row that means every handler already ran. The port answers
    with data, not a verdict: deciding which handler to skip is the caller's job.
  - `RecordAsync(Guid messageId, string eventType, string consumer, CancellationToken)`: records that the handler processed the message, on the consume scope.
    The contract calls itself idempotent: a row the handler already committed, or one a concurrent
    duplicate delivery wrote first, counts as recorded, while any other write failure surfaces so the
    message is not acknowledged with its record missing. `eventType` is the
    event's inbox name, kept for diagnostics.
- **Why it's built this way**: the port lets the no-op and EF-backed implementations be swapped by
  configuration without touching consumer code, a §1/§6 dependency-inversion win. Reading the whole
  recorded set once per message, instead of asking per handler, keeps the check to one query whatever
  the number of handlers. Keeping the port to two data operations leaves the per-handler ordering rule
  (check, run, record) in one place,
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop), which both broker
  consumers share. **[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)** records this inbox as the broker-consume sibling of
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)'s outbox (producer side) and [ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)'s HTTP-edge idempotency, deduping broker
  redeliveries per (message, handler) in the consumer's own database with a unique index as the race
  guard.
- **Where it's used**: taken as a primary-constructor parameter by
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent)
  and [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent),
  both of which hand it to `InboxHandlerLoop.RunAsync`. The loop calls
  `GetProcessedConsumersAsync` once, lazily when the first handler comes up, so a message with no
  handler touches no inbox, skips a handler when its name or the legacy
  empty name is in the set, and calls `RecordAsync` after a handler
  returns, inside the consume marker; a handler exception records
  nothing and is rethrown, so the receive pipeline's retry runs that handler again. The loop adds each
  recorded consumer to its local copy of the set, so a handler type registered twice still runs once
  per message. Implemented by
  [`EfInboxStore`](#efinboxstore) and [`NoOpInboxStore`](#noopinboxstore).
- **Caveats / not-in-source**: both registrations live inside `AddBrokerMessaging`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), which returns
  early when the configured provider is in-process, so a host on that provider, or one
  that never calls the method, has no `IInboxStore` in the container at all. That is consistent (nothing
  consumes the port without a broker consumer) but it does mean the inbox posture is a *broker-mode*
  decision, not a container-wide one.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InboxDisabledWarningService
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxDisabledWarningService.cs` · Level 0 · class (internal sealed partial, `IHostedService`)

- **What it is**: a one-shot hosted service that writes a single Warning at startup when a host runs
  broker messaging with consumer-side inbox deduplication **explicitly** turned off. It does nothing
  else: no timer, no per-message work.
- **Depends on**: `ILogger<InboxDisabledWarningService>` via primary constructor and `Microsoft.Extensions.Hosting.IHostedService`. It names [`NoOpInboxStore`](#noopinboxstore) in its doc
  comment but has no code dependency on it.
- **Concept introduced, making a disabled safety feature audible.** `[Rubric §13, Observability &
  Operability]` (assesses whether an operator can tell the running posture of the system from its
  own output) and `[Rubric §29, Resilience & Business Continuity]` (duplicate tolerance). The class
  comment states the argument: a silently disabled safety
  feature is indistinguishable from an enabled one until the first duplicate side effect reaches a
  customer, so the off state is made loud exactly once, at startup, where it costs one log line and
  nothing per message. Because the inbox **defaults to ON for every broker transport**
  ([`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings)`.IsInboxEnabled`), reaching
  this service means the host set `MessageBus:EnableInbox=false` deliberately, so the text reads as an
  opt-out record rather than a nudge about a default. This is
  the deliberate opposite of the per-message success log in [`OutboxProcessor`](#outboxprocessor),
  which is Debug precisely because it recurs.
- **Walkthrough**: `StartAsync` calls the source-generated
  `LogInboxDisabled` and returns `Task.CompletedTask`; `StopAsync` is a completed task. The message itself is the teaching
  artifact: it names the setting and the store that produced
  the posture, states that the broker default is ON, explains that at-least-once delivery means every
  redelivered message runs its handlers again and duplicates their side effects until each handler is
  idempotent on its own, gives the remedy (remove the setting or set it to `true`), and notes that the
  `InboxMessages` table is already part of the model (a database that has not had that migration applied
  still needs it before the inbox is turned back on).
- **Why it's built this way**: registering the warning **only on the disabled branch** means a host
  that keeps the default never constructs this service at all, so the correct configuration pays
  nothing. Emitting it from `StartAsync` rather than from the DI registration puts it in the host's
  startup log next to the rest of the boot sequence, where an operator reads it.
- **Where it's used**: added by `AddBrokerMessaging` inside the `else` branch of the
  `IsInboxEnabled` check, immediately after the [`NoOpInboxStore`](#noopinboxstore) registration
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, the
  `AddHostedService` call). Covered by `InboxDisabledWarningServiceTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Inbox/InboxDisabledWarningServiceTests.cs`),
  which captures the output with a hand-written `ILogger` and asserts exactly one Warning naming the
  setting and its remedy, and nothing from `StopAsync` (`[Rubric §14, Testability]`).
- **Caveats / not-in-source**: because the whole registration sits inside `AddBrokerMessaging`, which
  returns early for the in-process provider, a monolith host on that provider never
  sees this warning. That provider wires no inbox at all, and with `MessageBus:EnableOutbox=true` its
  [`OutboxProcessor`](#outboxprocessor) can still deliver an event more than once, so the
  absence of the line is not by itself evidence that dedup is on.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InboxMessage
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxMessage.cs` · Level 0 · class (public sealed)

- **What it is**: a deduplication record saying "this handler already processed the integration
  event with this `MessageId`". It is an EF entity that lives in the consumer
  service's *own* database, mirroring the outbox.
- **Depends on**: nothing first-party (BCL only). Its `MessageId` carries
  [`IDomainEvent`](#idomainevent)'s id semantics, its `Consumer` carries the name
  [`InboxConsumer`](#inboxconsumer) derives for a handler, and it is read and written through
  [`IInboxStore`](#iinboxstore) and [`EfInboxRecorder`](#efinboxrecorder).
- **Concept introduced, the inbox row (idempotency table), keyed per handler.**
  `[Rubric §6, CQRS & Event-Driven]` (idempotent consumers) and `[Rubric §8, Data Architecture]` (a
  deliberate dedup table per service). The key is the PAIR (message, handler): with several handlers
  for one event, a redelivery after one of them failed runs only the handlers with no row yet, which a
  message-wide row could not tell apart. A row is either staged by
  [`EfInboxRecorder`](#efinboxrecorder) into the handler's own scope and committed by the handler's
  own save, or written by [`EfInboxStore`](#efinboxstore) after the handler returns. Because the table
  lives in the consumer's own database, the dedup respects the database-per-service boundary
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) and can be committed in the same transaction as a handler's own writes.
- **Walkthrough**: five `init`-only properties. `Id` (surrogate `Guid` PK
  defaulted to `Guid.NewGuid()`) is the EF key. `MessageId` (`required`) is the event's own id. `EventType` (`required`) is
  retained for diagnostics. `Consumer` (`required`) is the handler's
  `[InboxConsumerName]` value, else its full type name; the empty string is reserved for rows written
  before the key was per handler, and such a row means every handler of that message already ran. `ProcessedOn` is the UTC timestamp of the
  record. The shape only makes sense together with its EF configuration
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`):
  the table is `dbo.InboxMessages`, `EventType` is capped at 500
  non-Unicode characters, `Consumer` is required, non-Unicode, capped
  at `InboxConsumerNameAttribute.MaxLength` and defaulted to `''` in the database so the migration that
  adds it backfills every existing row with the legacy value.
  The pair carries a **unique** index named `IX_InboxMessages_MessageId_Consumer`. It is never unique on
  `MessageId` alone, which would reject the second handler's row; the leading `MessageId` column still
  serves per-message lookups. `ProcessedOn` carries a second, non-unique index
  `IX_InboxMessages_ProcessedOn` purely so the age-based retention
  purge has something to seek instead of scanning the table (`[Rubric §12, Performance & Scalability]`).
- **Why it's built this way**: separating `Id` (the PK for EF internals) from the business dedup key
  (the unique pair) follows the surrogate-key convention used elsewhere in the codebase, and the
  unique index is what turns a racing duplicate delivery into a catchable `DbUpdateException` rather
  than a read-then-write race. Storing it as a plain entity lets the same EF stack purge it (see
  [`OutboxCleanupService`](#outboxcleanupservice)) and lets a handler's own `SaveChangesAsync` commit
  it. **[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)** governs the mechanism, and the row lives in the consumer's own database
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)).
- **Where it's used**: written and queried by [`EfInboxStore`](#efinboxstore); staged and revoked by
  [`EfInboxRecorder`](#efinboxrecorder); purged by [`OutboxCleanupService`](#outboxcleanupservice) when
  the inbox window it reads from [`InboxPosture`](#inboxposture) is above zero (the inbox is enabled and
  `Inbox:RetentionDays` is not `0`); configured on every
  relational context by `ApplicationDbContext.ConfigureInbox` (G07).
- **Caveats / not-in-source**: the type itself has **no** first-party reference (it is a plain POCO),
  so the links to `IInboxStore`/`IDomainEvent` above are conceptual, not compile dependencies. The
  configuration is skipped by the Cosmos context, which overrides `OnModelCreating`. There is also no tenant column: a tenant with its own database
  gets its own `InboxMessages` table instead (see [`OutboxCleanupService`](#outboxcleanupservice)).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InboxSettings
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxSettings.cs` · Level 0 · class (public sealed)

- **What it is**: the options class for the consumer-side inbox, bound from the optional `Inbox`
  configuration section. It carries one setting, how long an
  [`InboxMessage`](#inboxmessage) row is kept.
- **Depends on**: nothing first-party; `System.ComponentModel.DataAnnotations` for the `[Range]`
  attribute. Its doc refers to [`InboxMessage`](#inboxmessage) and
  [`InboxPosture`](#inboxposture), the type through which it is read.
- **Concept introduced, the inbox retention is the deduplication horizon.** `[Rubric §6, CQRS &
  Event-Driven]` (idempotent consumers) and `[Rubric §29, Resilience & Business Continuity]`. An
  inbox row is the only proof that a handler already ran a message. Once the row is purged, a
  redelivery of that message would run its handlers again, so the retention period is also the window
  inside which redelivery is safe. The doc spells out that the horizon is
  enforced on both sides: the broker receive pipeline dead-letters, with a
  Warning and without running any handler, an event whose `DateOccurred` is older than the horizon
  (the usual route is a resubmit from a broker dead-letter queue, which brokers keep indefinitely by
  default), and `IOutboxAdministration.RepublishProcessedAsync` refuses a republish window that starts
  before the horizon, since every event in it would meet that same refusal at the consumer.
- **Walkthrough**: two members.
  - `SectionName`, a `static readonly string` set to `"Inbox"`.
  - `RetentionDays`, an `init`-only `int` defaulted to `30` and validated by
    `[Range(0, 3650)]`. It is independent of `Outbox:RetentionDays`, so the
    dedup window and the outbox table size are two separate decisions.
    `0` keeps inbox rows forever and turns both horizon checks off.
- **Why it's built this way**: separating the inbox window from the outbox retention keeps a
  decision about table size from silently shortening the dedup guarantee. The doc gives the sizing
  rule: set it at least as long as the longest delay after which a message can still be redelivered
  or resubmitted. The value is never read directly by the cleanup sweep, the
  republish guard or the receive pipeline; they read it through [`InboxPosture`](#inboxposture), which
  zeroes it when the host has no inbox.
- **Where it's used**: bound with `ValidateDataAnnotations` and `ValidateOnStart` in
  `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) and passed to
  the singleton [`InboxPosture`](#inboxposture) registered just below it; read straight from configuration in `AddBrokerMessaging`, falling
  back to a default instance when the section is absent, to compute the receive pipeline's horizon
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).
  Exercised by `InboxPostureTests`, `OutboxCleanupServiceTests` and `OutboxAdministrationTests`.
- **Caveats / not-in-source**: the two registration paths read the section independently (options
  binding in `AddInfrastructure`, a direct `Get<InboxSettings>()` in `AddBrokerMessaging`, which a
  host wiring the broker without `AddInfrastructure` still honours);
  the direct read does not run the `[Range]` validation itself.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### Handle
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxConsumeScope.cs` · Level 1 · struct (internal readonly, nested)

- **What it is**: the disposable token `InboxConsumeScope.Enter` returns. Disposing it restores the
  consume marker that was current before `Enter` ran.
- **Depends on**: [`Entry`](#entry) (Level 0), the private `AsyncLocal<Entry?>` of its enclosing
  [`InboxConsumeScope`](#inboxconsumescope), and BCL `IDisposable`.
- **Concept**: the ambient consume marker is introduced at [`InboxConsumeScope`](#inboxconsumescope);
  this struct is the restore-on-dispose half of it, the same shape as a logging scope.
- **Walkthrough**: a `readonly struct` with a primary constructor that captures the previous
  [`Entry`](#entry), possibly `null`. Its only member, `Dispose()`, writes that captured value back into the async-local slot.
- **Why it's built this way**: restoring the previous value rather than clearing the slot is what
  keeps a nested consume from leaking its marker into the outer one.
  A `readonly struct` consumed by a `using` statement adds no heap allocation for the handle on a path
  that runs once per handler invocation.
- **Where it's used**: returned by `InboxConsumeScope.Enter` and
  disposed by the `using` block around each handler invocation in
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### NoOpInboxStore
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/NoOpInboxStore.cs` · Level 1 · class (internal sealed)

- **What it is**: the [`IInboxStore`](#iinboxstore) used when a broker host explicitly disables the
  inbox. It never dedups and records nothing, so every handler runs on every delivery, exactly as it
  would with no inbox at all.
- **Depends on**: [`IInboxStore`](#iinboxstore) (the port it implements); BCL `Task`/`Guid` only.
- **Concept reinforced, the Null Object pattern.** `[Rubric §2, Design Patterns]` (assesses idiomatic
  use of patterns) and `[Rubric §17, DevOps & Deployment]`. `GetProcessedConsumersAsync` always
  returns the same cached task over an empty ordinal set and `RecordAsync`
  returns `Task.CompletedTask`. The consumer pipeline is written against
  [`IInboxStore`](#iinboxstore) and runs identically whether or not dedup is enabled: the Null Object
  removes a runtime `if (inbox enabled)` branch from every consumer.
- **Walkthrough**: the class implements the port's two members plus one private static field,
  `Nothing`, a `Task<IReadOnlySet<string>>` built once from an empty `HashSet<string>` with
  `StringComparer.Ordinal`, so the per-message read allocates nothing.
  Because the set is always empty, the per-handler check in
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop) never finds an earlier
  delivery's record, and the `RecordAsync` after each handler writes nothing. (The loop still adds each
  handler it ran to its local set, so a handler type registered twice runs once per delivery.)
  The handler-side half is off too: [`EfInboxRecorder`](#efinboxrecorder)
  is registered only on the enabled branch, so the optional `GetService<IInboxRecorder>()` call in
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  returns null and nothing is staged.
- **Why it's built this way**: the inbox resolves ON for a broker transport
  ([`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings)`.IsInboxEnabled`), so this store is the deliberate
  opt-out path for a host that cannot query the `InboxMessages` table yet, not a quiet default. Note
  that it is registered as a **singleton** while [`EfInboxStore`](#efinboxstore) is scoped: a stateless no-op needs no per-request lifetime, an
  EF-backed store that reads and writes through the consume scope's context does. The same `else` branch also registers
  [`InboxDisabledWarningService`](#inboxdisabledwarningservice), so
  choosing the Null Object is never silent (**[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)**).
- **Where it's used**: registered as `IInboxStore` inside `AddBrokerMessaging` on the
  `else` branch of `settings.IsInboxEnabled`, that is when `MessageBus:EnableInbox=false` is set
  explicitly (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`);
  consumed by [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) and
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxMessage
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs` · Level 2 · class (public sealed)

- **What it is**: a row in an `OutboxMessages` table: a JSON-serialized domain event persisted **in the
  same database transaction as its aggregate**, ready for reliable asynchronous dispatch, plus all the
  bookkeeping the processor needs (retry and dead-letter state, claim lease, trace context, ordering
  key).
- **Depends on**: [`IDomainEvent`](#idomainevent) and
  [`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey) (G02),
  [`EventNameResolver`](#eventnameresolver), [`OutboxOrigin`](#outboxorigin); BCL `System.Text.Json`,
  `System.Diagnostics.Activity` (trace capture) and `System.Collections.Concurrent` (the type cache).
- **Concept introduced, the Transactional Outbox pattern.** `[Rubric §6, CQRS & Event-Driven]`
  (reliable at-least-once delivery), `[Rubric §8, Data Architecture]` (the event is written in the same
  transaction as the aggregate) and `[Rubric §29, Resilience & Business Continuity]` (the delivery
  guarantee survives a crash).
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) is the governing
  decision. The problem it solves: if you save an aggregate and *then* publish an event, a crash
  between the two loses the event. The fix is to write the event to an `OutboxMessages` row in the
  **same database transaction** as the aggregate change; the [`OutboxProcessor`](#outboxprocessor)
  then reads unprocessed rows and dispatches them, re-dispatching after a crash (at-least-once). Each
  service owns its own outbox table
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), so there is no
  cross-service race. The outbox can be off: `MessageBusSettings.IsOutboxEnabled` resolves to true for a
  broker transport and false for the in-process provider unless the host sets `MessageBus:EnableOutbox`.
  With it off, no row is written and events are dispatched in-process after the save, without retry.
- **Walkthrough**
  - Static `SerializerOptions` is a bare `new()`: the System.Text.Json
    defaults, deliberately. Its doc gives the reasoning: an event is a contract another
    process deserializes by shape, so a reference cycle in it is a modelling error (in practice an
    entity graph put on the wire), and the default reference handling refuses it with a
    `JsonException` at write time, inside the save that raised the event. Ignoring the cycle instead
    would write the back-reference as `null`, so the row would look healthy and the consumer would
    silently receive an event with data missing. The `IntegrationEventPayloadsHoldNoEntities`
    architecture rule catches the usual cause when the architecture tests run, and rows written under cycle-ignoring
    options carry no reference metadata, so they still read back. The field is `internal`, not private, so the broker wire
    serializes with this same instance (`BrokerWire.JsonOptions`): one options object, so the outbox hop
    and the broker hop cannot drift. The same instance is reused on the read side, so the read and the write
    can never disagree about the payload's shape.
  - Static `EventTypeCache`, a `ConcurrentDictionary<string, Type?>` keyed
    ordinally by the **stored** name, memoizing the reflection that deserialization would otherwise
    run per row. Only a successful resolution is cached: an unresolvable name is
    re-scanned on its retry, so an assembly that loads late can still resolve it before the row
    dead-letters.
  - **Identity and payload**: `Id` (`Guid`, defaulted to `Guid.NewGuid()`); `EventType` (`required`, the stored identity); `Payload` (`required`, the JSON
    string); `OccurredOn` (the business timestamp copied from `IDomainEvent.DateOccurred`). All `init`-only. `EventType` is documented as the `EventNameAttribute` name when the event
    declares one and the assembly-qualified type name otherwise.
  - **Processing state**, deliberately *settable* because the processor
    mutates it: `ProcessedOn?` (null until dispatched); `RetryCount`; `LockedUntil?` and `LockToken?`; `LastError?`; `DeadLetteredOn?` and
    `DeadLetterReason?`.
  - **The claim lease** is the part worth slowing down for. `LockedUntil` is the UTC timestamp until
    which the row is leased to one processor replica, and its doc states the consequence plainly: rows
    with an unexpired lease are skipped by other replicas' polls, making scale-out safe by construction,
    since without the lease two replicas would drain the same rows and double-dispatch every event. `LockToken` is the claim token written together with the lease, so the claiming
    replica processes only rows carrying **its own** token, which is what stops a race between two claim
    updates from handing the same row to both. The lease has two more uses: an async save (for a local
    event) and [`InProcessEventBus`](#inprocesseventbus) insert the row already leased while this process
    dispatches it, and a failed delivery sets
    `LockedUntil` to the end of its retry backoff.
  - **The dead-letter state** is explicit. `DeadLetteredOn` is the UTC instant the processor abandoned
    the row, null while it is still pending or once it is processed; a dead-lettered row is never
    claimed again until an operator replays it through `IOutboxAdministration.ReplayDeadLettersAsync`,
    which clears this column and `DeadLetterReason`. The doc names why it is a column
    rather than a reading of `RetryCount` against `Outbox:MaxRetries`: with an implicit
    rule, raising the setting would silently replay every dead letter the old value had produced, and
    lowering it would silently abandon rows that were still pending. The setting only decides WHEN a
    failing row is abandoned, whether it IS abandoned is recorded on the row, and the dead-letter
    retention window runs from this stamp. `DeadLetterReason` carries the same value the
    `outbox.dead_letter.count` metric is tagged with (`retries_exhausted` or `type_unresolvable`), while
    the failure itself stays in `LastError`.
  - **Trace context**: `TraceId?`/`SpanId?`, W3C ids
    captured at write time and `init`-only, so a trace can be resumed across the asynchronous hop, plus
    `TraceFlags?` (`byte?`), the W3C trace flags of the activity current when the event was
    raised, which is the request's sampling decision. The processor rebuilds the parent context with
    those flags, so a parent-based sampler exports the delivery span only when the request itself was
    sampled, and a null (no ambient activity, or a row written before the column existed) reads as not
    sampled (consumed by the processor's `StartOutboxActivity`).
  - **Ordering key**: `OrderingKey?`, copied from an event implementing
    [`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey). Its doc gives the
    invariant the processor enforces: a row carrying a key is not claimed while an
    earlier unprocessed, non-dead-lettered row with the same key exists in the same data source, so
    events for one aggregate reach the bus in the order they were raised, across batches and across
    replicas, with the head-of-line blocking that implies.
  - **The ambient-context capture**: `TenantId?`, `UserId?`
    (`UserIdentifierType?`), `UserRoles?`, `UserPermissions?` (the raising user's
    permission claims as a JSON array, or as a JSON object when they carry view-as claims or a
    signature; restored as `permission` claims so a handler
    authorizing on a claim-only grant sees what the raising request saw; unbounded and never truncated)
    and `CorrelationId?`, all `init`-only, copied from an
    [`OutboxOrigin`](#outboxorigin) at write time and restored onto the delivery scope before a handler
    runs, so a poll-cycle-later dispatch sees the same tenant, principal, roles, permissions and
    correlation id the raising request did. Every one is null for a row written before these columns
    existed, and stays null for whatever the raising scope lacked (no user, no tenant), which matches
    the struct's own default. When origin signing is active,
    [`OriginSigningSaveChangesInterceptor`](group-07-persistence-ef-core.md#originsigningsavechangesinterceptor)
    adds the signature to `UserPermissions` during the save, and the restore side runs a row whose
    origin is refused with no user and none of the row's tenant.
  - **`FromDomainEvent(IDomainEvent, OutboxOrigin)`**, the static factory.
    It null-guards the event, captures `Activity.Current`, resolves the stored
    name through [`EventNameResolver.GetStorageName`](#eventnameresolver), serializes
    against the *runtime* type, copies the five [`OutboxOrigin`](#outboxorigin) fields onto
    the row, and copies the ordering key with
    `(domainEvent as IHasOrderingKey)?.OrderingKey`. `origin` defaults to `default(OutboxOrigin)`,
    so a caller with nothing to capture keeps the single-argument call and every capture column
    stores null. The comment above the ordering key cast is the subtle bit: the
    interface test cannot be replaced by a type-level flag, because an implementing event returning
    `null` opts *that one instance* out of ordered delivery.
  - **`DeserializeEvent()`** resolves the type, returns `null`
    rather than throwing when it cannot so the processor can dead-letter the row instead
    of crashing, and otherwise deserializes with the shared options.
  - **Type resolution.** The private `ResolveEventType()` is a one-line
    forward to `internal static ResolveStoredEventType(string)`, which exists so a
    caller deciding something about a stored name sees exactly the type the processor would deliver:
    the republish window in [`OutboxAdministration`](#outboxadministration) keeps only names that
    resolve to integration events. It checks the cache with `TryGetValue` first, then does a two-step lookup whose order the comment calls load-bearing: `Type.GetType` runs **first** so a row storing an assembly-qualified name resolves by a
    direct lookup, and the attribute scan
    ([`EventNameResolver.FindTypeByDeclaredName`](#eventnameresolver)) only runs for a stored name that
    is not a CLR name. Only an event type is a valid resolution: a stored
    name that resolves to no type, or to a type not assignable to [`IDomainEvent`](#idomainevent) (a
    tampered row, a restored foreign backup), returns `null`, so the payload is never materialized into
    an arbitrary type and the row dead-letters as `type_unresolvable`. The cache is written only after
    that check passes, so a failure is not cached and the one-shot retry the processor
    grants an unresolvable row (when `Outbox:MaxRetries` is above 1) really scans again. `IsEventTypeCached` is an
    `internal` test hook that exposes whether a stored name is in the cache.
- **Why it's built this way**: persisting events in the same transaction, not after it, is the only way
  to guarantee no event is lost. JSON keeps rows human-readable for debugging, and the default
  serializer options make a malformed payload fail loudly at the save rather than arrive incomplete;
  the stored identity enables polymorphic deserialization; the per-name type cache keeps the hot poll
  path off reflection; `TraceId`/`SpanId` let traces span the asynchronous hop; the
  [`OutboxOrigin`](#outboxorigin) capture columns let a delivered handler run authorization checks and
  stamp audit fields against the same principal a synchronous dispatch would have seen instead of
  running anonymously; the lease pair moves scale-out safety from a deployment convention
  (`minReplicas: 1`) into the data model; and the explicit dead-letter pair makes abandonment a fact
  about the row rather than a function of a setting that can change. The EF configuration completes the
  picture
  (`ConfigureOutbox` in `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs`):
  table `dbo.OutboxMessages`, bounded columns for `EventType` (500, non-Unicode),
  `LastError` (4000), `TraceId`/`SpanId` (64, non-Unicode), `DeadLetterReason`
  (256, non-Unicode), `OrderingKey` (200, non-Unicode) and the captured `TenantId`,
  `UserRoles` (512) and `CorrelationId` (64), with `UserPermissions` left unbounded on
  purpose because a truncated list would deny deferred work the inline request was allowed to run; and three **filtered** indexes, each with its reason written above it:
  `IX_OutboxMessages_Pending`, filtered to `ProcessedOn IS NULL`, whose included
  `DeadLetteredOn` and `LockedUntil` let the poll's filter columns ride along without a key lookup; `IX_OutboxMessages_Processed` so the six-hourly retention sweep does not
  scan the largest partition of the table; and `IX_OutboxMessages_Ordering` keyed on
  `(OrderingKey, OccurredOn)`, carrying `DeadLetteredOn` and filtered to keyed pending rows, so the claim's predecessor test is a seek and a host that never declares an ordering key
  carries an empty index. The engine argument only quotes the partial-index predicates and shapes the
  included-column annotation; columns, indexes and names are the same on every relational engine.
- **Where it's used**: written by the `SaveChanges` capture in
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  (which writes no row for an event that is not an integration event and has no handler in this host),
  by [`InProcessEventBus`](#inprocesseventbus) and by [`BrokerEventBus`](#brokereventbus);
  read, claimed and dispatched by the [`OutboxProcessor`](#outboxprocessor); dispatched in-process and
  handed back by [`InProcessDispatch`](#inprocessdispatch); marked processed in bulk by
  [`OutboxFinalizer`](#outboxfinalizer); listed, replayed and republished by
  [`OutboxAdministration`](#outboxadministration); purged by
  [`OutboxCleanupService`](#outboxcleanupservice).
- **Caveats / not-in-source**: an event that has **not** adopted
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) stores its
  assembly-qualified name, so a rename or assembly move makes `Type.GetType` return null for rows
  already written, the failure is not cached, and the row is dead-lettered
  with reason `type_unresolvable` after the processor's one retry, which re-scans the name (with
  `Outbox:MaxRetries` at 1 there is no retry). The same
  outcome applies to a stored name that resolves to a non-event type.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InboxConsumeScope
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxConsumeScope.cs` · Level 2 · class (internal static)

- **What it is**: the ambient marker of the broker consume currently running on this async flow:
  which message, and which handler. The broker consumers set it around each handler invocation and
  [`EfInboxRecorder`](#efinboxrecorder) reads it, so a row is staged only for the handler and message
  actually being consumed.
- **Depends on**: its nested [`Entry`](#entry) and [`Handle`](#handle), and BCL `AsyncLocal<T>`.
- **Concept introduced, guarding the handler-side inbox write to the delivery it deduplicates.**
  `[Rubric §6, CQRS & Event-Driven]` (idempotent consumers) and
  `[Rubric §15, Best Practices & Code Quality]`. The same handler classes also run outside a broker
  consume: the in-process `DomainEventDispatcher` delivers an integration event raised as a domain
  event to its `IIntegrationEventHandler`s, and a handler can raise further events whose handlers run
  nested inside it. A row staged there would record a message id no broker delivery ever checks, or,
  for a nested event, a different message under this one's consumer. Matching both the message id
  and the consumer name keeps staging to exactly the delivery the inbox is deduplicating.
- **Walkthrough**: `CurrentEntry` is a private static
  `AsyncLocal<Entry?>`, and `Current` reads it, `null` outside a consume.
  `Enter(messageId, consumer)` saves the current value, sets a new
  [`Entry`](#entry), and returns a [`Handle`](#handle) holding the saved value, which puts it back on
  dispose so a nested consume never leaks its marker into the outer one. `HasStaged(messageId, consumer)`
  answers whether the consume running right now is exactly this one and its handler staged its own
  inbox row: only then can the row already be committed by the handler's own save, so only then does
  recording read before it writes. The two nested types close the file.
- **Why it's built this way**: an `AsyncLocal` flows across every `await` into the handler's code
  without threading a message id and consumer name through the `IIntegrationEventHandler` signature
  or the handler base. Because the [`Entry`](#entry) object is shared by every scope on the flow, the
  marker also carries a signal back out: the recorder sets `Staged` inside the handler, and the store
  reads it after the handler returns, which spares a handler that never stages the extra read. The
  class is `internal static`, so the marker is not public API; its two readers,
  [`EfInboxRecorder`](#efinboxrecorder) and [`EfInboxStore`](#efinboxstore), live in the same
  assembly ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)).
- **Where it's used**: `Enter` wraps each handler invocation and its `RecordAsync` in
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop),
  the loop both [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) and
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  run; `Current` is read by `EfInboxRecorder.Stage` and `EfInboxRecorder.IsCurrentConsume`,
  and `HasStaged` by `EfInboxStore.RecordAsync`. Also referenced by `EfInboxStoreTests` and
  `IntegrationEventConsumerTests`.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InboxPosture
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxPosture.cs` · Level 2 · class (public sealed)

- **What it is**: the consumer inbox as this host actually runs it: whether it is wired at all and,
  if it is, how long its rows deduplicate. It turns two settings into one
  resolved answer.
- **Depends on**: [`InboxSettings`](#inboxsettings) (Level 0) for `RetentionDays` and
  [`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings) (Level 1) for
  `IsInboxEnabled`, both taken
  by the constructor; BCL `TimeSpan`.
- **Concept introduced, one rule for every reader of the dedup horizon.** `[Rubric §6, CQRS &
  Event-Driven]` and `[Rubric §29, Resilience & Business Continuity]`. Three places need the inbox
  horizon: the cleanup sweep (how old an inbox row may get), the republish guard (how far back a
  republish window may start) and the broker receive pipeline (how old an event may be and still run
  its handlers). If each read `Inbox:RetentionDays` directly, a host with no inbox would purge rows it
  does not have and refuse events against a horizon it does not enforce. The class doc states the
  rule: every reader resolves the horizon through this one type, so they
  cannot disagree, and a host with no inbox has no inbox rows to purge and no horizon to enforce,
  whatever `Inbox:RetentionDays` says.
- **Walkthrough**
  - The constructor null-guards both arguments, copies
    `messageBus.IsInboxEnabled` into `IsEnabled`, and sets `RetentionDays` to
    `inbox.RetentionDays` when enabled and `0` otherwise.
  - `IsEnabled`: whether this host wires the consumer inbox.
  - `RetentionDays`: the days inbox rows are kept, `0` meaning no inbox sweep
    runs.
  - `Horizon`: `TimeSpan.FromDays(RetentionDays)` when `RetentionDays > 0`,
    otherwise `null`. `null` covers both "no inbox" and "an inbox that keeps its rows forever"; an
    event older than a non-null horizon may have had its inbox rows purged, so it cannot be proven not
    to have run.
- **Why it's built this way**: computing the posture once, from immutable inputs, makes the three
  consumers agree by construction rather than by each re-deriving the same condition. Returning a
  nullable `TimeSpan` lets the republish guard and the receive pipeline express "no horizon" as a single
  pattern match on `_inboxHorizon` instead of two flag checks; the cleanup sweep reads `RetentionDays`
  and runs only when it is above zero.
- **Where it's used**: registered as a singleton by `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); taken by
  [`OutboxCleanupService`](#outboxcleanupservice), which reads `RetentionDays` into its inbox window,
  and by [`OutboxAdministration`](#outboxadministration), which reads
  `IsEnabled` and `Horizon` and refuses a republish window that
  starts before the horizon. `AddBrokerMessaging` builds its own
  instance from configuration and passes its `Horizon` to the
  [`BrokerReceivePipeline`](group-14-module-system-composition.md#brokerreceivepipeline)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`),
  which dead-letters an event older than the horizon with reason `past-inbox-horizon`, without running
  its handlers. Covered by `InboxPostureTests`.
- **Caveats / not-in-source**: the broker registration constructs a second, unregistered instance
  rather than resolving the singleton, so that a host wiring the broker without `AddInfrastructure`
  still honours the horizon; both instances apply the
  same constructor rule.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### EfInboxRecorder
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxRecorder.cs` · Level 11 · class (internal sealed)

- **What it is**: the EF-backed [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder), the
  handler-side half of the inbox. It adds the handler's [`InboxMessage`](#inboxmessage) row to the
  CURRENT scope's context for the inbox data source, unsaved, and can revoke that row after a
  failure.
- **Depends on**: [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver),
  `IOptions<`[`OutboxSettings`](#outboxsettings)`>` and a `TimeProvider`, all via primary constructor; the port [`IInboxRecorder`](group-05-cqrs-pipeline.md#iinboxrecorder)
  (G05); [`InboxMessage`](#inboxmessage); [`InboxConsumeScope`](#inboxconsumescope); resolves an
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext).
- **Concept introduced, staging the dedup row into the handler's transaction.**
  `[Rubric §6, CQRS & Event-Driven]` (idempotent consumers), `[Rubric §8, Data Architecture]`
  (transaction boundaries) and `[Rubric §29, Resilience & Business Continuity]`. A naive inbox writes
  its row *after* the handler commits, which leaves a window: crash in between and the handler repeats
  work it already committed. This recorder is resolved from the scope
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  opens per delivery, so the context it stages into is the one the handler's own repositories and
  unit of work resolve: the handler's `SaveChangesAsync` commits the row in the same transaction as its
  writes, a rollback discards it with them, and a scope that never saves discards it on disposal. The class comment states the limit:
  atomicity holds only when the handler writes to the **same physical source** the inbox lives in
  (the `Outbox:DataSource`/`Outbox:DatabaseName` pair, the single database of a monolith or of a
  service that owns one). A handler that also writes elsewhere has one transaction per source. The
  context holding the inbox row is then saved and committed last (`ScopedContextSet.SnapshotInWriteOrder`,
  next to `DbContextFactory`), so a crash before it leaves the message unmarked and it is delivered
  again. The order cannot cover a domain event raised by an aggregate in the inbox's own database whose
  handler writes to another database: the message is already marked by then, and only an enabled outbox
  recovers that event, provided its handler saves its own work before it returns.
- **Walkthrough**
  - `Stage(messageId, eventType, consumer)` null-guards its strings and returns without doing anything unless `InboxConsumeScope.Current` is set and its
    [`Entry`](#entry) `Matches` this message and this handler. Otherwise it first calls
    `current.MarkStaged()`, which tells the consumer's `RecordAsync` that this handler's
    save may already have committed the row, so it reads before it writes, while a handler that never
    stages is recorded with one insert. It then resolves the context and `Add`s
    an [`InboxMessage`](#inboxmessage) whose `ProcessedOn` comes from the injected clock,
    `timeProvider.GetUtcNow().UtcDateTime`, so a test can pin the stamp. The `Add` is
    synchronous on purpose, per the EF guidance comment. Nothing is saved here.
  - `RevokeAsync(messageId, consumer, cancellationToken)` applies the
    same guard through `IsCurrentConsume`, then issues a set-based `ExecuteDeleteAsync`
    for that message and that consumer only. The remarks explain both choices: the instance is resolved from a scope opened for the revoke alone, so
    its context holds nothing of the failed handler's (a rejected insert, an aborted transaction, a
    half-cleared tracker), and a legacy message-wide row is never removed.
  - `IsCurrentConsume` is the guard: `InboxConsumeScope.Current` must be
    set and `Entry.Matches` must hold, that is the same message id and an ordinally equal consumer
    name.
  - `ResolveContext` resolves `OutboxSettings.DataSource`/`DatabaseName`
    through [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver) and asks the
    factory for that context, the same routing [`EfInboxStore`](#efinboxstore) uses.
- **Why it's built this way**: splitting the inbox into a recorder on the handler's scope and a store
  on the consume scope is what lets the common case be atomic without the consumer knowing which
  context a handler writes through. The [`InboxConsumeScope`](#inboxconsumescope) guard keeps the
  in-process dispatch path, where the same handler classes also run, from staging rows no broker
  delivery will ever check (**[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)**).
- **Where it's used**: registered as the scoped `IInboxRecorder` only when the inbox is enabled
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`);
  `Stage` is called by
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  through an optional `GetService<IInboxRecorder>()`,
  and `RevokeAsync` from that base's `RevokeInboxRowAsync` after any failure of the handler, inside a
  fresh scope and under a 5-second budget. Exercised by `EfInboxStoreTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Inbox/EfInboxStoreTests.cs`).
- **Caveats / not-in-source**: whether a given handler's save lands on the same physical source as the
  resolved outbox data source is a per-host configuration question, not determinable from this file.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### EfInboxStore
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Inbox` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs` · Level 11 · class (public sealed partial)

- **What it is**: the EF-backed inbox store. It records, per handler, which messages this service has
  processed, in the consumer service's own database (the configured outbox data source), so a
  redelivered message skips the handlers that already succeeded.
- **Depends on**: [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver),
  `IOptions<`[`OutboxSettings`](#outboxsettings)`>` (to find the publish-target source),
  [`ICurrentUserService`](group-08-auth.md#icurrentuserservice) (the consume scope's user, used to
  stamp the save), `ILogger<EfInboxStore>` and a `TimeProvider` (the clock that stamps
  `ProcessedOn`), all via primary constructor; the
  [`InboxMessage`](#inboxmessage) entity; [`InboxConsumeScope`](#inboxconsumescope) (its `HasStaged`
  signal); resolves an
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext); EF Core's
  `EntityState` to detach a rejected row.
- **Concept reinforced, the consume-scope half of the inbox.** `[Rubric §6, CQRS & Event-Driven]`
  (idempotent consumers), `[Rubric §8, Data Architecture]` and `[Rubric §29, Resilience & Business
  Continuity]`. This store reads and writes on the CONSUME scope; the atomic half lives in
  [`EfInboxRecorder`](#efinboxrecorder), through which a
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  handler stages its own row and commits it with its writes. By the time `RecordAsync` runs for that
  handler the row is usually already there and the store writes nothing. For a handler that never
  saved on that scope, the store writes the row after the handler
  returned, and a crash between the two redelivers the message to that handler, which is why handlers
  must be idempotent. Concurrent duplicate deliveries are absorbed by the
  unique index on (`MessageId`, `Consumer`), whichever save hits it.
- **Walkthrough**
  - `LegacyConsumer` is the empty string: the consumer value of a row written
    before the inbox was keyed per handler, which answers "processed" for any consumer.
  - `GetProcessedConsumersAsync` is one `AsNoTracking` query over the
    (MessageId, Consumer) index, whatever the number of handlers: it selects the `Consumer`
    of every row with the message id and returns them as a `HashSet<string>` with
    `StringComparer.Ordinal`. A legacy row contributes `LegacyConsumer`, which the caller
    treats as "every handler ran".
  - `RecordAsync` null-guards its strings and resolves the
    context. It reads before it writes only when the handler staged its own row during this
    consume, `InboxConsumeScope.HasStaged(messageId, consumer)`: that is the one case where
    the handler's own save may already have committed the row, and checking first there avoids a
    rejected insert and a provider error log on every such consume; when `IsRecordedAsync` then finds
    the row it returns. Every other handler is recorded with a single insert, and a
    concurrent duplicate is still absorbed by the unique-index fallback (remarks). The
    insert `Add`s an [`InboxMessage`](#inboxmessage) stamped from the injected clock and
    saves with `context.SaveChangesAsync(currentUserService.UserId, ...)`: the publisher's
    origin is restored onto this scope before the inbox is touched, and anything a handler left
    pending on this scope's context is flushed by the same save and must carry that user rather than
    the system. Its `catch (DbUpdateException)` does three things in order.
    First it **detaches the rejected entry**, because the context is cached per data source
    for the whole scope and a surviving `Added` row would make every later save on it fail, the next
    handler's record included. Second it **re-queries** through `IsRecordedAsync` and
    rethrows when the row is still absent: only a concurrent duplicate delivery
    tripping the unique index is safe to absorb, re-querying holds for every engine where sniffing
    provider error codes would not, and swallowing any other failure would ack a message whose inbox
    row was never written. Third, and only then, it logs the absorbed duplicate at
    Debug (source-generated).
  - `IsRecordedAsync` is one `AsNoTracking` `AnyAsync` for a row with the
    message id whose `Consumer` is either the given consumer or `LegacyConsumer`, seeking
    the (MessageId, Consumer) index; it runs after a staged handler returns and after a rejected
    insert. The no-tracking read never adds an entry to the change tracker.
  - `ResolveContext` routes to the configured outbox data source by
    resolving `OutboxSettings.DataSource`/`DatabaseName` through
    [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver) and asking
    the factory for that context, so the inbox lands in the database an event published without an
    owner is written to.
- **Why it's built this way**: dedup by `MessageId` (the [`IDomainEvent`](#idomainevent) member
  introduced at Level 0) plus the handler's consumer name makes redelivery safe without distributed
  locks, and storing the row in the consumer's *own* database keeps it within the
  database-per-service boundary ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) while
  making the handler-side same-transaction commit possible at all. Relying on the unique index and
  confirming the violation by re-query avoids a read-then-write race between concurrent deliveries
  without hiding a genuine write failure: a handler's own save surfaces the `DbUpdateException` so its
  mutations roll back and the broker redelivers into the skip path.
  **[ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)** is the governing decision.
- **Where it's used**: registered as the scoped `IInboxStore` whenever
  `MessageBusSettings.IsInboxEnabled` resolves true, which for a broker transport is the default
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`); read once per message and recorded per handler by
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop) for both
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent) and
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent);
  its rows are purged by [`OutboxCleanupService`](#outboxcleanupservice). Exercised directly by `EfInboxStoreTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Inbox/EfInboxStoreTests.cs`).
- **Caveats / not-in-source**: the `eventType` recorded on each row is the event's inbox name,
  resolved by the calling consumer through [`EventNameResolver`](#eventnameresolver)`.GetInboxName`, not by
  this store. Whether a given handler's
  `SaveChangesAsync` actually lands on the same physical source as the resolved outbox data source is
  a per-host configuration question that is not determinable from this file alone.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IOutboxSignal
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/IOutboxSignal.cs` · Level 0 · interface

- **What it is**: a wake-up signal between the producer (the code that has just committed outbox rows)
  and the [`OutboxProcessor`](#outboxprocessor) background service, so the processor wakes the instant
  new rows exist instead of sleeping out a fixed polling interval.
- **Depends on**: nothing first-party (BCL `TimeSpan`/`Task`/`CancellationToken`). Implemented by
  [`OutboxSignal`](#outboxsignal), a thin wrapper over the semaphore-backed
  [`WakeUpSignal`](group-07-persistence-ef-core.md#wakeupsignal).
- **Concept introduced, event-driven wake versus fixed polling.** `[Rubric §12, Performance &
  Scalability]` assesses whether latency is bounded by design rather than by a timer, and
  `[Rubric §31, Cost Efficiency / FinOps]` assesses idle resource burn. Without a signal the processor
  would poll on a fixed schedule, and the framework deliberately lets deployed environments set that
  fallback high to cut idle database chatter (the default is 2 seconds, and the doc on
  `OutboxSettings.PollingIntervalSeconds` gives 300 as the example for a deployed host). The signal is what makes that safe:
  the producer calls `Signal()` right after committing outbox entries, and the processor, parked on
  `WaitAsync(timeout, ct)`, returns at once. Dispatch latency collapses from "up to the polling
  interval" to near zero in the common case, while the timeout stays as a safety net.
- **Walkthrough**: `Signal()` is synchronous and unblocks any waiter, so it is
  safe to call from the same thread that just finished `SaveChangesAsync`.
  `WaitAsync(TimeSpan timeout, CancellationToken cancellationToken)` is what
  the processor loop awaits after every cycle that left no more ready work, returning when either signalled or the
  timeout elapses; the doc names it as the replacement for polling delays.
- **Why it's built this way**: keeping the wake-up an interface lets a test inject a controllable
  signal and drive the processor deterministically without real timers, a `[Rubric §14, Testability]`
  injection point, and it keeps the `SemaphoreSlim` detail (including its one-permit cap) out of every
  call site.
- **Where it's used**: registered as a singleton by `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). `Signal()` is
  called by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  at four call sites in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`:
  the synchronous `SavedChanges` path when it wrote local or integration-event rows, and three times in
  `FlushStateAsync`: after releasing the lease on undelivered rows, when every local event was
  delivered and integration events were written, and in the catch path after a cancelled dispatch or a
  failed finalize;
  by [`BrokerEventBus`](#brokereventbus) after writing its outbox batch, or after the commit when the batch was written inside an open
  transaction (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs`), and by
  [`OutboxAdministration`](#outboxadministration) after a replay or a republish that reset at least one row
  (`SignalWhenReset` in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxAdministration.Visit.cs`).
  `WaitAsync` is handed by the [`OutboxProcessor`](#outboxprocessor) to the shared
  `PollingLoop.RunAsync` as its wait delegate
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
  which awaits it between cycles
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Polling/PollingLoop.cs`),
  with the duration computed from [`OutboxCycleResult`](#outboxcycleresult).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxCycleResult
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxCycleResult.cs` · Level 0 · record struct (internal readonly)

- **What it is**: the outcome of one outbox polling cycle, used by the
  [`OutboxProcessor`](#outboxprocessor) to decide how long to wait before the next one.
- **Depends on**: nothing first-party (BCL `bool` and `DateTime?`). Consumed by the processor, which
  feeds the computed wait to [`IOutboxSignal.WaitAsync`](#ioutboxsignal).
- **Concept introduced, the smart-wait input.** `[Rubric §12, Performance & Scalability]`,
  `[Rubric §29, Resilience & Business Continuity]`, and `[Rubric §31, Cost Efficiency]`. Two members
  drive two distinct wait policies, and the XML doc spells both out.
  `HasMoreEligibleWork` triggers an **immediate re-poll**: it is set only when at least one message
  made progress (dispatched or dead-lettered) **and** more eligible rows are probably waiting, because
  the batch of eligible messages was *full* or because rows that share an ordering key with a processed
  row are still pending behind it. The progress requirement is what stops a
  batch stuck in a permanent error from hot-spinning the loop. `EarliestPendingOccurredOn` enables
  **time-precise wake-up**: it carries the `OccurredOn` of the oldest row that is not yet eligible
  (younger than the processing delay), so the processor sleeps until just after that row becomes
  eligible instead of the full polling interval; `null` means no such row was fetched and the full
  interval applies.
- **Walkthrough**: declared as a `readonly record struct` with two positional members on a single line: `HasMoreEligibleWork` (`bool`) and `EarliestPendingOccurredOn`
  (`DateTime?`). As a value type the result itself costs no heap allocation, and `internal` keeps it out of the package's public API surface.
- **Why it's built this way**: a record struct is the cheapest way to return two related values from a
  loop that runs forever, and `internal` visibility keeps the outbox processing contract private to
  the Infrastructure layer, where its only user, the processor, lives.
- **Where it's used**: returned by `OutboxProcessor.ProcessPendingMessagesAsync` after aggregating the
  per-target results
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
  produced per source by `ProcessSourceAsync`, and consumed by `ExecuteAsync`, which projects it to a
  tuple for [`PollingLoop`](group-07-persistence-ef-core.md#pollingloop) so the loop either continues
  immediately or waits for the duration `ComputeWaitTime` derives from it.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxDisabledNoticeService
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Administration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxDisabledNoticeService.cs` · Level 0 · class (internal sealed partial, `IHostedService`)

- **What it is**: a hosted service whose entire job is to write one Information log line at startup
  when the host is running **without** the transactional outbox, so the changed delivery guarantee is
  stated out loud rather than inferred from an absent background service.
- **Depends on**: `ILogger<OutboxDisabledNoticeService>` via primary constructor and `IHostedService`; nothing else first-party.
- **Concept introduced, announcing a posture instead of leaving it to be discovered.**
  `[Rubric §13, Observability & Operability]` assesses whether an operator can tell what mode a host
  is in without reading its source, and `[Rubric §33, Developer Experience]` assesses whether the
  framework's defaults explain themselves. Outbox registration is a **transport** decision, not a
  persistence one: `MessageBusSettings.IsOutboxEnabled` resolves to `false` for the in-process
  provider unless `MessageBus:EnableOutbox` says otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), and in
  that mode neither [`OutboxProcessor`](#outboxprocessor) nor
  [`OutboxCleanupService`](#outboxcleanupservice) is registered
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). The delivery
  guarantee changes with it: events reach their handlers synchronously inside the raising process, and
  a crash between the commit and the dispatch loses them. The class doc states that this is the right
  trade for a single-process application and the wrong one to discover from an absent hosted service.
- **Walkthrough**: `StartAsync` calls the single generated log method and returns
  `Task.CompletedTask`; `StopAsync` is a no-op. The
  message itself is the type's real content: it names what
  is not happening (no `OutboxMessages` rows, neither background service running, a failed handler is
  not retried, a crash between commit and dispatch loses the event), names the fix
  (`MessageBus:EnableOutbox=true`), and closes the obvious follow-up question by noting that the
  `OutboxMessages` table is already part of the model, so flipping the flag is never a migration.
- **Why it's built this way**: the level choice is the interesting part and the doc argues it
  explicitly. This is Information, not the Warning that the
  inbox's [`InboxDisabledWarningService`](#inboxdisabledwarningservice) uses, because a missing outbox
  is the **default** posture of an in-process host rather than an opt-out of a safety feature, and a
  warning on every small application's startup would train operators to ignore the category.
- **Where it's used**: registered by `AddInfrastructure` in the `else` branch of the outbox gate
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so a host
  either gets the two outbox background services or gets this notice, never both and never neither.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxMetrics
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxMetrics.cs` · Level 1 · class (internal static)

- **What it is**: the single OpenTelemetry `Meter` and the five instruments that describe the health
  of the outbox pipeline: dead letters, successful dispatches, end-to-end delivery lag, observed
  backlog depth, and the age of the oldest row still waiting.
- **Depends on**: nothing first-party; BCL `System.Diagnostics.Metrics` (`Meter`, `Counter<long>`,
  `Histogram<double>`, `ObservableGauge<long>`, `ObservableGauge<double>`, `Measurement<double>`),
  `Interlocked`, and `ConcurrentDictionary`. Emitted exclusively by
  [`OutboxProcessor`](#outboxprocessor).
- **Concept introduced, instrumenting an asynchronous pipeline no request trace can cover.**
  `[Rubric §13, Observability & Operability]` assesses whether operators can answer "is it healthy,
  and how far behind is it" without attaching a debugger, and `[Rubric §29, Resilience]` assesses
  whether degradation is visible before it becomes an outage. The processor runs on its own background loop, outside
  the request that raised the event. A request's trace can carry the delivery span of its own event,
  but no trace shows a backlog building up or a message that is never delivered; these instruments do. A host exports them by registering the `MeterName` meter, and the Aspire service defaults
  (`ConfigureOpenTelemetry`) already do. The meter name is duplicated as a literal in
  MMCA.Common.Aspire because that package has no reference to Infrastructure, the same deliberate duplication used for the `OutboxPoll` activity name.
- **Walkthrough**
  - `MeterName` is the constant `"MMCA.Common.Outbox"`, and the single static
    `Meter` is created from it. The class doc is explicit that one meter serves every outbox
    instrument and that a second `Meter` with this name must never be created.
  - `DeadLetterCounter` (`outbox.dead_letter.count`) counts abandoned
    messages, tagged by `event_type` **and** by `reason`, which takes exactly two values,
    `type_unresolvable` or `retries_exhausted`. That second tag is what lets an operator
    tell a deployment mistake (a renamed event type) apart from a genuine downstream outage.
  - `ProcessedCounter` (`outbox.processed.count`) counts messages dispatched
    successfully and stamped processed, tagged by `event_type`.
  - `DispatchLagHistogram` (`outbox.dispatch.lag`, unit seconds) records the
    interval between `OccurredOn` and `ProcessedOn`. The doc calls it the number that answers "how far
    behind is eventual consistency right now".
  - `PendingDepthGauge` (`outbox.pending.depth`) is an `ObservableGauge`
    reading the `_pendingDepth` field through `Interlocked.Read`, published once per cycle by
    `SetPendingDepth` via `Interlocked.Exchange`. Its `remarks` carry the
    operational caveat that matters most: the gauge reports what **this** instance last observed, not a
    cluster-wide depth, so with several replicas each publishes its own view and the values must be
    read per instance and never summed into a fleet total. The count uses the same predicate as the
    poll (unprocessed, not dead-lettered, not under an unexpired lease), so rows another replica
    currently holds are excluded, and a source whose database is unreachable contributes zero for that
    cycle rather than holding a stale value.
  - `OldestPendingAgeGauge` (`outbox.oldest_pending.age`, unit seconds) is
    the alerting counterpart to the lag histogram, and the distinction in its doc is worth internalizing: `outbox.dispatch.lag` reports how late the messages that *did* get delivered were,
    while this one reports how late the backlog already is **while it is still stuck**, which is the
    number an alert on a wedged outbox fires on. It is tagged per `data_source`, backed by the
    `OldestPendingAgeSeconds` dictionary, published by `SetOldestPendingAge`, and projected into one `Measurement<double>` per source by
    `ObserveOldestPendingAge`. Its `remarks` note that it costs no extra
    query at all (the poll already fetches pending rows ordered by `OccurredOn`, so the first row *is*
    the minimum and no `MIN()` is ever issued), that it excludes leased and dead-lettered rows so it
    measures deliverable backlog rather than table age, and that a drained source reports `0` rather
    than dropping out of the series, so "drained" stays distinguishable from "host stopped". Unlike
    the depth gauge, a source whose database was unreachable keeps its previous age until its next
    successful cycle. The dead-letter counter's description names both reasons.
- **Why it's built this way**: static instruments on one shared meter is the idiomatic
  `System.Diagnostics.Metrics` shape and costs nothing when no listener is attached. `Interlocked` on
  the depth field and a `ConcurrentDictionary` for the per-source ages keep the observation callbacks
  lock-free while the processor writes them from its own loop. Making the depth a *gauge fed by the
  cycle* rather than an independent query means the steady state pays no extra database round-trip:
  see `CountPendingAsync`, which derives the depth from the fetch itself unless the batch came back
  saturated (`OutboxProcessor.Fetch.cs`).
- **Where it's used**: `DeadLetterCounter` on both dead-letter paths in `OutboxProcessor.Retry.cs`
  (`HandleUnresolvableType` for an unresolvable type, `ApplyDeliveryFailure` for exhausted retries); `ProcessedCounter` and
  `DispatchLagHistogram` on the success path (`OutboxProcessor.Outcomes.cs`); `SetOldestPendingAge`
  per source right after its fetch (`OutboxProcessor.Fetch.cs`); and `SetPendingDepth` once per
  cycle after every target has been drained.
- **Caveats / not-in-source**: the circuit-open signal the processor emits alongside these lives on a
  *different* meter,
  [`BrokerMetrics.CircuitOpenCounter`](group-14-module-system-composition.md#brokermetrics), not on
  `OutboxMetrics` (`OutboxProcessor.Retry.cs`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### EventNameResolver
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs` · Level 1 · class (internal static)

- **What it is**: the one cached lookup of the name an event is **stored** under, shared by the two
  places a stored identity is written: the outbox row and the inbox row. It is also the reverse
  lookup that turns a stored name back into a CLR type.
- **Depends on**:
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) (G02); BCL
  `System.Reflection` and `ConcurrentDictionary`. Consumed by [`OutboxMessage`](#outboxmessage),
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent),
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  and [`BrokerNaming`](group-14-module-system-composition.md#brokernaming).
- **Concept introduced, a serialization identity that outlives the CLR type name.**
  `[Rubric §9, API & Contract Design]` assesses whether a stored or on-the-wire contract can evolve
  without breaking what is already in flight, and `[Rubric §15, Best Practices & Code Quality]` assesses whether an
  ordinary refactoring (rename, namespace move, project split) is safe. The problem: an outbox row
  records the event's assembly-qualified CLR name, so renaming the class or moving it to another
  assembly orphans every row already written under the old name, and the processor eventually
  dead-letters them. `EventNameAttribute` declares a stable identity instead, and this resolver
  decides which of the two a given event uses. Crucially, adoption is **opt-in and
  backward-compatible**: an event without the attribute keeps the default identity, the
  assembly-qualified name in the outbox and the short type name in the inbox, so rows already in flight are unaffected.
- **Walkthrough**
  - `DeclaredNameCache` is a `ConcurrentDictionary<Type, string?>`. Caching
    `null` matters as much as caching a hit: the common unannotated case then pays one reflection lookup
    per type per process rather than one per event instance.
  - `GetDeclaredName(Type)` reads the attribute with
    `inherit: false`, so a derived event never silently borrows its base's identity.
  - `GetStorageName(Type)` is the outbox side: the declared name when
    present, otherwise `AssemblyQualifiedName`, falling back to `FullName` then `Name` for the exotic
    types that have neither.
  - `GetInboxName(Type)` is the inbox side: the declared name when
    present, otherwise the **short** type name, which is what every existing inbox row already holds.
  - `FindTypeByDeclaredName(string)` is the reverse lookup for a stored
    name that is not a CLR name: it scans the loaded, non-dynamic assemblies for the type declaring
    that name. Two performance details are deliberate: the LINQ query stays lazy so the
    scan stops at the first match instead of materializing every loaded type, and `Type.IsDefined` comes
    first in the predicate because it answers without constructing the attribute, so only the handful of
    annotated types pay for construction. It is reached once per stored name that resolves, because the
    caller caches only a successful result; a name that matches nothing is scanned again on its retry.
  - `GetLoadableTypes(Assembly)` catches `ReflectionTypeLoadException`
    and degrades to `ex.Types.OfType<Type>()`, the subset that did load, so one unloadable type cannot
    stop a scan whose answer may live in a later assembly.
- **Why it's built this way**: putting the decision in one static class keeps the outbox and the broker consumers
  from drifting into two different notions of "the event's name". One copy of the inbox rule exists
  outside it: [`InboxConsumer`](#inboxconsumer) restates it in the Application layer, which cannot
  reference Infrastructure, and `InboxEventNameParityTests` checks that the two agree. The name is
  informational on the inbox row: dedup keys on the message id and the consumer, not on it. The attribute is documented as a before-the-refactoring move
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Attributes/EventNameAttribute.cs`): it changes
  only what NEW rows store, so applying it while the outbox holds pending rows is a two-step operation,
  drain first, then rename.
- **Where it's used**: `GetStorageName` in `OutboxMessage.FromDomainEvent`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`);
  `FindTypeByDeclaredName` in `OutboxMessage.ResolveStoredEventType`, as the
  fallback after `Type.GetType` fails; `GetDeclaredName` in the broker entity naming
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerNaming.cs`);
  `GetInboxName` in
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs`) and
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs`).
- **Caveats / not-in-source**: `FindTypeByDeclaredName` searches only **loaded** assemblies, which is precisely why the processor treats the first unresolvable
  attempt as transient (see `HandleUnresolvableType` under [`OutboxProcessor`](#outboxprocessor)).
  Uniqueness of a declared name across a host's events is a documented requirement of the attribute, not something this resolver enforces.

### OutboxSignal
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxSignal.cs` · Level 1 · class (public sealed)

- **What it is**: the `SemaphoreSlim`-based [`IOutboxSignal`](#ioutboxsignal) that wakes the
  [`OutboxProcessor`](#outboxprocessor) the instant new outbox entries are written.
- **Depends on**: [`IOutboxSignal`](#ioutboxsignal) (the port it implements) and `IDisposable`; the internal
  [`WakeUpSignal`](group-07-persistence-ef-core.md#wakeupsignal)
  (`MMCA.Common.Infrastructure.Persistence.Polling`), the actual `SemaphoreSlim` wrapper it delegates to.
- **Concept reinforced, event-driven wake, plus a small cost lesson.** `[Rubric §12, Performance &
  Scalability]` (introduced at [`IOutboxSignal`](#ioutboxsignal)) and `[Rubric §31, Cost Efficiency /
  FinOps]`. The one-permit cap that makes surplus signals free lives on `WakeUpSignal` (a
  `SemaphoreSlim` built with an initial count of 0 and a maximum of 1), and its doc explains exactly
  why: each processor drains a whole batch per cycle, so one pending wake-up is all the information a
  burst of writes carries. An uncapped `SemaphoreSlim(0)` would accumulate one permit per `Signal()`
  call, so N writes in a burst would make `WaitAsync` return immediately N times, and each of those
  cycles would issue a candidate-fetch query per relational data source that returned nothing. Surplus
  signals are harmless for correctness but not for cost; with the cap, the surplus is absorbed.
  [`InternalCommandSignal`](group-07-persistence-ef-core.md#internalcommandsignal) (the
  internal-command queue's own wake-up) shares this exact cap-and-swallow behavior through the same
  `WakeUpSignal`.
- **Walkthrough**: `OutboxSignal` is three one-line forwards to a private `WakeUpSignal _signal = new()` field: `Signal()` calls `_signal.Signal()`, `WaitAsync` calls
  `_signal.WaitAsync(timeout, cancellationToken)`, and `Dispose()` calls
  `_signal.Dispose()`. `WakeUpSignal` holds the mechanics: `Signal()` calls `_semaphore.Release()` inside a `try` and swallows
  the `SemaphoreFullException` the cap makes routine, so repeated signals never throw and callers never
  need to coordinate; `WaitAsync` awaits
  `_semaphore.WaitAsync(timeout, cancellationToken)` and lets a cancellation propagate, so a shutdown
  ends the wait; `Dispose()` disposes the semaphore.
- **Why it's built this way**: a semaphore is a light primitive that both parks the processor loop and is
  releasable from the commit path. Keeping it in `WakeUpSignal` is what lets
  `InternalCommandSignal` reuse the identical cap-and-swallow behavior instead of duplicating it, keeping
  the "at-least-once is fine, duplicates are absorbed" instinct that runs through this whole group in one
  place rather than two.
- **Where it's used**: registered as the singleton `IOutboxSignal` by `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). Its callers are
  listed under [`IOutboxSignal`](#ioutboxsignal). Note the registration is unconditional, above the
  outbox gate, so the producers can signal without checking whether a processor exists.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxSettings
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Administration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs` · Level 2 · class (public sealed)

- **What it is**: the `Outbox` configuration section, tuning the outbox background processor and its
  cleanup companion. Every property carries a default, so the section is
  optional: a host whose transport turns the outbox on runs it with no `Outbox` configuration at all. Note the division of
  labour with [`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings): that
  class decides WHETHER the outbox runs, this one decides HOW.
- **Depends on**: [`DataSource`](group-07-persistence-ef-core.md#datasource) (the engine enum) and
  [`DataSourceKey`](group-07-persistence-ef-core.md#datasourcekey) (for its `DefaultName` constant),
  both imported through `MMCA.Common.Application.Interfaces.Infrastructure.Persistence`. Externals: `System.ComponentModel.DataAnnotations` for the `[Range]` attributes.
- **Concept introduced, options binding with a static `SectionName`.** Note the convention that most
  bound settings classes in the framework follow: a static `SectionName` (here `public static readonly string SectionName = "Outbox";`, a `const` in others) is the single source of truth for the section name, referenced at the bind
  call instead of duplicating the literal (`DependencyInjection.cs`). The properties are
  `init`-only, so once materialized from configuration they are immutable for the process lifetime.

  `[Rubric §6, CQRS & Event-Driven]` assesses how reliably state changes turn into dispatched events.
  This is the knob set for the at-least-once outbox
  (**[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)**): `MaxRetries` caps delivery attempts, and `ProcessingDelaySeconds` is the eligibility delay after
  message creation. It defaults to 0, so an integration event is published as soon as the post-save
  signal wakes the processor (tens of milliseconds) instead of several seconds later. The
  delay does not bound the duplicate-dispatch window: on the async save path, local domain-event rows
  are inserted under the `LeaseSeconds` lease, so the in-process pipeline (save, dispatch, mark
  processed) races the processor only once that lease expires, and sync-path rows never dispatch
  in-process. Handlers must be idempotent regardless, and the doc reserves a value above 0 for holding
  rows back deliberately, for example to give a failed in-process local dispatch a pause before the
  processor retries it.

  `[Rubric §29, Resilience & Business Continuity]` assesses behavior under replication and repeated
  failure. Four properties carry the weight. `MaxRetries` decides only WHEN a failing row is
  abandoned: the abandonment itself is recorded on the row (`OutboxMessage.DeadLetteredOn`), so
  changing the value neither replays existing dead letters nor abandons rows that are still pending. `LeaseSeconds` claims a batch for a replica so other replicas skip its
  rows while the lease holds, and expires so a dead replica's rows become claimable again. The lease is checked before each row is dispatched and renewed for the
  rows not yet dispatched only once less than half of it remains, so half the lease must comfortably
  exceed the time to dispatch one message, not a whole batch; local domain-event rows, and the rows
  [`InProcessEventBus`](#inprocesseventbus) publishes, are also inserted under it while their
  in-process dispatch runs. `RetryBackoffBaseSeconds` makes the retry cadence
  explicit: attempt `n` waits `base * 2^(n-1)`, multiplied by a jitter factor in [0.8, 1.2] so rows
  that failed together do not retry in lockstep, then capped at `LeaseSeconds` (`ComputeRetryBackoffSeconds` in `OutboxProcessor.Retry.cs`). The remark is worth reading as a design lesson:
  without this setting the claim would simply never be cleared on failure, so the real retry cadence
  would be an accident of the lease (300s) rather than a decision.

  `[Rubric §30, Compliance, Privacy & Data Governance]` assesses bounded retention. The two outbox
  retention windows have separate settings: `RetentionDays` set to `0` keeps processed rows forever.
  `DeadLetterRetentionDays` falls back to `RetentionDays` when it is `0`, its default, so on that default the dead-letter
  sweep is off too; a value above `0` is honoured even when `RetentionDays` is `0`. The inbox sweep never follows either one. The inbox window is not here at all: it is `Inbox:RetentionDays`, on
  [`InboxSettings`](#inboxsettings).

  `[Rubric §31, Cost & FinOps]` assesses cost-relevant defaults. `PollingIntervalSeconds` is a
  fallback, not a hot loop: with signal-based wakeup the processor wakes immediately on new
  entries and otherwise smart-waits until the earliest pending message becomes eligible, so deployed
  environments set it high (300 in the ADC and Store production templates) to cut idle SQL polling without adding latency for
  real traffic.

  `[Rubric §8, Data Architecture]` assesses how deliberately data is routed. The
  `DataSource` / `DatabaseName` pair names where integration events published via
  [`IEventBus.PublishAsync`](#ieventbus) are written, defaulting to the top-level connection strings so
  single-database behavior is preserved. `IEventBus.PublishForAsync<TOwner>` bypasses the pair and
  writes to the database that owns `TOwner`, and events raised on an aggregate are always written to
  the aggregate's own database. The pair is a write target, not a global switch: the doc is
  explicit that the PROCESSOR still drains the outbox table of every relational physical source in use
  (`OutboxProcessor.GetOutboxTargets`).
- **Walkthrough**: one static field then eleven `init` properties, nine of them `[Range]`-validated.
  - `SectionName`: static readonly `"Outbox"`, the bind key.
  - `BatchSize`: `[Range(1, 1000)]`, default `50`; messages per cycle, used both to size the
    fetch (`OutboxProcessor.Fetch.cs`, cut by `Take`) and to decide whether more eligible work
    remains (`ProcessSourceAsync`) or a backlog count is needed (`CountPendingAsync`).
  - `MaxRetries`: `[Range(1, 20)]`, default `5`; delivery attempts before a failing message
    is dead-lettered, which the processor does by stamping `DeadLetteredOn` when `RetryCount` reaches
    it (`OutboxProcessor.Retry.cs`); the poll then excludes the row by that stamp, not by comparing
    against this setting. The first unresolvable-type failure is only re-scheduled when
    `MaxRetries > 1`, so `1` is honored as "the host asked for no retries at all"
    (`OutboxProcessor.Retry.cs`).
  - `PollingIntervalSeconds`: `[Range(1, 3600)]`, default `2`; the fallback interval.
  - `ProcessingDelaySeconds`: `[Range(0, 600)]`, default `0` (no initializer, so the
    `int` default); the eligibility delay, applied as a cutoff on the message timestamp.
  - `DataSource`: default `DataSource.SQLServer`; must be a relational provider that supports
    the outbox table (SQL Server, PostgreSQL or SQLite), since the outbox is a table. A host that does
    not configure the named engine is served from the engine it does configure (`DataSourceResolver`).
  - `DatabaseName`: default `DataSourceKey.DefaultName`; the logical source name paired with
    `DataSource`.
  - `RetentionDays`: `[Range(0, 3650)]`, default `7`; days a PROCESSED message is kept
    before purge. `0` keeps processed rows forever, and dead letters too unless `DeadLetterRetentionDays` is set
    (`OutboxCleanupService.cs`, cutoff from `CutoffFor`).
  - `CleanupIntervalHours`: `[Range(1, 168)]`, default `6`; the cadence of all three purge
    sweeps. It is ignored only when every retention window is off
    (`RetentionDays`, the dead-letter window and, where the host has an inbox, `Inbox:RetentionDays`),
    because the service then does not run (its `IsEnabled` check).
  - `LeaseSeconds`: `[Range(10, 3600)]`, default `300`; the claim window, renewed for the
    remaining rows once less than half of it is left.
  - `RetryBackoffBaseSeconds`: `[Range(1, 3600)]`, default `10`; the exponential-backoff
    base described above.
  - `DeadLetterRetentionDays`: `[Range(0, 3650)]`, default `0`, which falls back to
    `RetentionDays`. Set it higher to keep failed payloads around for diagnosis and manual replay;
    the cleanup service resolves the fallback once, at construction.
    The window runs from the row's `DeadLetteredOn` stamp, which a replay clears and the next
    dead-lettering stamps again, and that is the column the sweep keys on.
- **Why it's built this way**: the defaults encode the framework's out-of-the-box posture
  (**[ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)** outbox,
  **[ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)**
  database-per-service): a host with no `Outbox` section that has the outbox switched on gets a working
  at-least-once processor over its single default database, while the ADC and Store production
  templates override `DatabaseName`, `PollingIntervalSeconds` and `DeadLetterRetentionDays` per service. A dead-letter
  window above `0` keeps that sweep running when the processed window is off, and the inbox window is separate from both.
  The `[Range]` guards give fail-fast validation at startup rather than a bad value surfacing
  mid-cycle
  (**[ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)**).
- **Where it's used**: bound with `.ValidateDataAnnotations().ValidateOnStart()` in `AddInfrastructure`
  (`DependencyInjection.cs`). Consumed by [`OutboxProcessor`](#outboxprocessor)
  and [`OutboxCleanupService`](#outboxcleanupservice) (its two outbox windows) for batching,
  retry pacing and retention; by [`OutboxAdministration`](#outboxadministration) for its target
  selection; by both event buses ([`InProcessEventBus`](#inprocesseventbus) and
  [`BrokerEventBus`](#brokereventbus)) to pick the write target when publishing an integration event
  without an owner; by `InProcessEventBus` and
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  for the `LeaseSeconds` their rows are inserted under; and by [`EfInboxStore`](#efinboxstore) and
  [`EfInboxRecorder`](#efinboxrecorder), which reuse the same `DataSource`/`DatabaseName` pair
  so the inbox lands in the consumer's own database.
- **Caveats**: `BrokerEventBus` throws when the resolved target does not support the outbox table,
  naming both configuration keys in the message (or the owner entity, when the publish named one), so an
  outbox pointed at Cosmos fails on first publish rather than at startup; the `[Range]` attributes cannot express
  "relational engines only". `CleanupIntervalHours` is one cadence for all three sweeps; there is no
  per-sweep interval.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### ClaimedBatch
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs` · Level 3 · class (private sealed, nested in `OutboxProcessor`)

- **What it is**: the per-batch state object [`OutboxProcessor`](#outboxprocessor) threads through
  dispatch. It holds one claimed batch's progress: the claimed rows in dispatch order, the lock token
  every renewal and stamp is guarded by, this replica's current lease expiry, the delivered rows
  waiting for their batched stamp, and the rows a lease renewal found under another token (type doc).
- **Depends on**: [`OutboxMessage`](#outboxmessage) (this group) only. It is a primary-constructor
  class `ClaimedBatch(List<OutboxMessage> messages, Guid lockToken, DateTime leaseUntil)` with no behavior of its own.
- **Concept introduced, batch state as one mutable carrier instead of loose locals.**
  `[Rubric §29, Resilience]` (lease-guarded, crash-tolerant delivery) and `[Rubric §12, Performance &
  Scalability]` (set-based stamping). Five members carry the whole protocol: `Messages` (get-only list
  of the claimed rows), `LockToken` (get-only), `LeaseUntil` (the only settable
  member, advanced each time a renewal succeeds), `PendingStamps` (the delivered rows
  buffered for one set-based `ProcessedOn` update) and `LostIds` (a `HashSet<Guid>` of rows
  a renewal found re-claimed by another replica, so they are skipped rather than
  dispatched twice).
- **Walkthrough**: `DispatchMessagesAsync` builds it from the claimed rows, the batch's `lockToken` and
  the `claimLeaseUntil` the claim wrote (`OutboxProcessor.Dispatch.cs`), then hands it to
  `DispatchRowsAsync` and `FlushDeliveredAsync`. `RenewLeaseIfDueAsync` reads `LeaseUntil` against the
  injected clock and reports a row lost when its id is in `LostIds` (`OutboxProcessor.Claim.cs`);
  `RecordOutcomeAsync` appends a delivered row to `PendingStamps` (`OutboxProcessor.Outcomes.cs`);
  `RenewRemainingLeasesAsync` writes the new `LeaseUntil` and unions into `LostIds` (`OutboxProcessor.Claim.cs`);
  `FlushDeliveredAsync` drains `PendingStamps` chunk by chunk (`OutboxProcessor.Outcomes.cs`).
- **Why it's built this way**: delivered rows are not stamped one UPDATE per row, so something
  has to remember them between the delivery and the flush, and the flush has to run from several
  places (end of batch, before a renewal, early exit). One object passed by reference keeps those
  paths reading the same buffer and the same lease expiry instead of each re-deriving them.
- **Where it's used**: only inside `OutboxProcessor`'s partial files (dispatch, claim and outcomes); it is private
  to the processor, so nothing else constructs one.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### InProcessDispatch
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs` · Level 9 · class (internal static partial)

- **What it is**: the shared helper both in-process dispatch paths call: after the save (or the open transaction)
  commits, or directly when [`InProcessEventBus`](#inprocesseventbus) publishes with no outbox row to save and no transaction open. It dispatches the events one at a time with per-event failure isolation, in two flavours (events
  an outbox row backs, and events none backs), and it hands undelivered rows back to the
  [`OutboxProcessor`](#outboxprocessor) early by releasing their lease.
- **Depends on**: [`IDomainEventDispatcher`](#idomaineventdispatcher), [`IDomainEvent`](#idomainevent),
  [`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey) (G02, read through
  `OutboxMessage.OrderingKey`), [`OutboxMessage`](#outboxmessage), [`OutboxOrigin`](#outboxorigin) and
  [`AmbientOrigin`](group-14-module-system-composition.md#ambientorigin) (the saver's context, published
  while the handlers run), `ApplicationDbContext` and
  [`OutboxFinalizer.ReleaseLeaseAsync`](#outboxfinalizer); `ILogger` through three source-generated
  `[LoggerMessage]` methods.
- **Concept introduced, per-event failure isolation after commit.** `[Rubric §6, CQRS &
  Event-Driven]` (in-process delivery that does not let one event's handler take the others down)
  and `[Rubric §29, Resilience & Business Continuity]` (a failure is handed to the durable retry path
  instead of being lost or re-running work that already succeeded). The doc on the backed path states the problem it avoids:
  dispatching the whole set in one call would stop at the first throwing event with nothing marked
  processed, so the outbox processor would re-run the handlers of every event BEFORE the failure, and
  the events after it would wait for a poll they do not need.
- **Walkthrough**
  - **The saver's origin.** Both dispatch methods take the `OutboxOrigin` of the scope that saved, read
    once for the batch, and wrap their loop in `AmbientOrigin.PublishSaver(saver)`. While the handlers
    run, that origin is published on the async flow, so a handler that opens its own scope from the
    root factory runs as the saver's tenant under its correlation id, as it does when the outbox
    processor delivers the event. The user is published only when the dispatch is itself inside a
    background hop; outside one, a handler's scope reads through to the HTTP principal. The previous
    origin is put back however the loop ends.
  - **`DispatchBackedAsync`** takes the events and their backing outbox
    rows as parallel lists, one row per event in the same order, and returns a `(Delivered, Undelivered)` tuple of rows so the caller finalizes exactly the events that
    succeeded. For each event it dispatches that one event alone and adds its row to
    `Delivered`. A failure is caught by an exception filter that lets a requested
    cancellation propagate, logs a Warning naming the event type (`LogLocalEventDispatchFailed`: "the outbox processor will retry it") and adds the row to
    `Undelivered`. Ordering is preserved: when the failed row carries an ordering key, the key
    joins an ordinal `failedKeys` set, and every later row with that key is handed over
    unattempted, behind its predecessor, because running it now would deliver the key out
    of order. Unkeyed events and other keys carry on.
  - **`DispatchUnbackedAsync`** is the path for events no outbox row
    backs (the outbox is off, or the engine is not relational). Nothing retries such an event, so each
    failure is logged at **Error** naming the event type (`LogUnbackedDispatchFailed`, whose message
    says the event is not retried) and the next event still dispatches; the catch-all carries an inline
    `CA1031` justification and has no cancellation filter, so a cancelled handler is logged the same way. The doc draws the boundary: the isolation is per event, not per handler, and a host whose handlers must all run,
    or run again, enables the outbox.
  - **`ReleaseLeaseAsync`** clears the lease on the given rows, guarded
    by the token they were inserted under, so the processor can take them once the processing delay has
    elapsed rather than after the full lease. It returns at once when the rows
    were inserted unleased or there are none, calls
    [`OutboxFinalizer.ReleaseLeaseAsync`](#outboxfinalizer) with `CancellationToken.None` on purpose,
    because a dispatch that failed by cancellation still has to hand its rows back, and
    treats a failure as best effort: logged as a Warning (`LogLeaseReleaseFailed`), never thrown, since the lease expires on its own and a failure here must not escape work
    that already committed.
- **Why it's built this way**: one dispatch per event is what makes a failure cost only that event (and
  its key-mates), so the rows of events that did succeed can be finalized and the processor does not
  deliver those events again. The failed event is retried whole, so its handlers that ran before the
  throwing one run again. Holding back a failed key's successors keeps the in-process path consistent
  with the ordered delivery the processor's claim enforces, and releasing the lease turns "retry after
  `LeaseSeconds`" into "retry on the processor's next cycle" (the interceptor also signals the
  processor; the bus leaves the retry to the polling interval). Sharing one helper keeps the two callers
  from drifting.
- **Where it's used**: by [`InProcessEventBus`](#inprocesseventbus)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`) and by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
  Each calls all three methods.
- **Caveats / not-in-source**: the isolation is per event, not per handler: the dispatcher runs one
  event's handlers in sequence, so a throwing handler still skips the handlers registered after it for
  that same event. The type is `internal`, so it is not a consumer
  extension point.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxFinalizer
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxFinalizer.cs` · Level 9 · class (internal static)

- **What it is**: the helper that marks a batch of just-dispatched [`OutboxMessage`](#outboxmessage)
  rows processed with a **single set-based SQL `UPDATE`**, then re-syncs the EF change tracker so a
  later save does not re-issue the same statement. It is the finalize step on the low-latency
  in-process happy path, not the background processor's path. A second method,
  `ReleaseLeaseAsync`, clears the lease on those same entries when the in-process dispatch fails.
- **Depends on**: [`OutboxMessage`](#outboxmessage) (this group) and
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) (G07); EF Core
  (`ExecuteUpdateAsync`) and BCL `TimeProvider`.
- **Concept introduced, set-based finalize off the hot write path.** `[Rubric §12, Performance &
  Scalability]` assesses keeping the hottest write path cheap, and `[Rubric §8, Data Architecture]`
  assesses efficient set-based mutation. With the outbox on, every
  command that raises a local event this host handles reaches this once its save is committed and its
  local events have been dispatched in-process. The naive approach, setting
  `ProcessedOn` on each tracked entity and calling `SaveChanges` again, would run a second full save
  (change detection, audit stamping, the whole interceptor pipeline) on the busiest write path in the
  system. Instead the doc states the design: one asynchronous
  `ExecuteUpdate` statement that bypasses the change tracker and the `SaveChanges` interceptor pipeline
  entirely.
- **Walkthrough**: `MarkProcessedAsync(ApplicationDbContext, IReadOnlyList<OutboxMessage>,
  TimeProvider, CancellationToken)` short-circuits on an empty batch, computes `now` once from the **injected** `timeProvider`, collects the row
  ids, and issues **one** `ExecuteUpdateAsync` that sets `ProcessedOn` over
  `Where(m => ids.Contains(m.Id))`. Because `ExecuteUpdate` does not touch tracked
  instances, it then loops the entries and, for each, sets the tracked `ProcessedOn`, writes the
  property's `OriginalValue`, and clears `IsModified`. The ordering inside that loop is
  load-bearing and the comment says why: clearing `IsModified` reverts the current value
  to the original, so the original must already hold the new value first. The `TimeProvider` is a
  parameter rather than a `TimeProvider.System` read so a test driving a
  `FakeTimeProvider` sees this stamp move with the same clock as the processor's lease, backoff and
  retention arithmetic, a `[Rubric §14, Testability]` point. `ReleaseLeaseAsync(ApplicationDbContext,
  IReadOnlyList<OutboxMessage>, Guid lockToken, CancellationToken)` is the
  failure-path twin: it short-circuits on an empty batch, then issues one
  `ExecuteUpdateAsync` that sets `LockedUntil` and `LockToken` to null over
  `ids.Contains(m.Id) && m.LockToken == lockToken`. The token guard means a row a
  processor has since claimed under its own token is left alone. It then re-syncs each tracked entry the
  same way `MarkProcessedAsync` does, nulling both properties, writing their `OriginalValue` and
  clearing `IsModified`.
- **Why it's built this way**: `ExecuteUpdate` is a single round-trip that never materializes entities,
  and re-syncing the tracker afterwards keeps a later `SaveChanges` from queueing a redundant `UPDATE`
  for rows that are already processed. This is how
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)'s in-process dispatch
  stays cheap; the durability net is the background [`OutboxProcessor`](#outboxprocessor), which
  does **not** use this helper (`OutboxProcessor.Outcomes.cs` has its own writes, guarded by the batch's
  lock token: `FlushDeliveredAsync` stamps delivered rows in batches and `StampAsync` writes a failed
  row's `RetryCount`, `LastError`, lease and dead-letter columns, and both drop an outcome whose lease another replica has
  taken).
- **Where it's used**: `MarkProcessedAsync` is called by
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  right after the local dispatch, and by [`InProcessEventBus`](#inprocesseventbus) after writing and
  dispatching an integration-event batch. `ReleaseLeaseAsync` is called by
  [`InProcessDispatch`](#inprocessdispatch)'s own `ReleaseLeaseAsync` helper, which passes
  `CancellationToken.None`; the interceptor and the bus both reach that helper on their failure paths.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxProcessor
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Processing` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Claim.cs` · Level 14 · class (public sealed partial, `BackgroundService`)

- **What it is**: the background service that drains every outbox table the host owns, claims rows under
  a lease, and dispatches the [`OutboxMessage`](#outboxmessage)s. It is the engine of at-least-once
  delivery ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)) and the most
  intricate type in this group. The class is split across seven partial files in the same folder, one
  per concern: the constructor, constants, loop and per-source drain in `OutboxProcessor.cs`, the fetch
  queries in `OutboxProcessor.Fetch.cs`, the claim
  and lease renewal in `OutboxProcessor.Claim.cs`, per-row delivery in `OutboxProcessor.Dispatch.cs`,
  outcome writes in `OutboxProcessor.Outcomes.cs`, failure and dead-letter handling in
  `OutboxProcessor.Retry.cs`, and the `[LoggerMessage]` declarations in `OutboxProcessor.Log.cs`.
- **Depends on**: `IServiceScopeFactory`, `ILogger<OutboxProcessor>`,
  `IOptions<`[`OutboxSettings`](group-04-events-outbox.md#outboxsettings)`>`,
  [`IOutboxSignal`](#ioutboxsignal),
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets) (registered once as a
  singleton by `AddInfrastructure`) and a required `TimeProvider` (resolved
  from the `TryAddSingleton(TimeProvider.System)` registration rather than defaulted in the
  constructor); the shared [`PollingLoop`](group-07-persistence-ef-core.md#pollingloop)
  (`MMCA.Common.Infrastructure.Persistence.Polling`), the loop, smart-wait and per-source drain engine
  that this processor, `InternalCommandProcessor` and `InternalCommandLaneProcessor` all run on; per
  cycle scope [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  and per row scope [`IMessageBus`](#imessagebus) or
  [`IDomainEventDispatcher`](#idomaineventdispatcher) (`OutboxProcessor.Dispatch.cs`),
  both scopes opened through `CreateTenantScope`
  ([`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets)); the [`OutboxMessage`](#outboxmessage) entity,
  [`OutboxMetrics`](#outboxmetrics), [`OutboxCycleResult`](#outboxcycleresult),
  its nested per-batch state [`ClaimedBatch`](#claimedbatch),
  [`TenantDataSourceTarget`](group-07-persistence-ef-core.md#tenantdatasourcetarget),
  [`ColumnWidth`](group-07-persistence-ef-core.md#columnwidth), `ExceptionChain`
  (`OutboxProcessor.Retry.cs`),
  [`BrokerResilienceDefaults`](group-16-aspire-orchestration.md#brokerresiliencedefaults),
  [`BrokerMetrics`](group-14-module-system-composition.md#brokermetrics) and
  [`AmbientOrigin`](group-14-module-system-composition.md#ambientorigin); externally Polly
  (`ResiliencePipeline`, `BrokenCircuitException`).
- **Concept introduced, the outbox drain loop: smart wait, claim leases, ordered delivery,
  explicit dead-lettering, a broker circuit breaker, jittered backoff and trace continuity.**
  `[Rubric §6, CQRS & Event-Driven]` (reliable delivery), `[Rubric §29, Resilience]`,
  `[Rubric §13, Observability & Operability]` and `[Rubric §31, Cost Efficiency]` (idle-poll
  suppression), plus `[Rubric §12, Performance & Scalability]` (batched stamping and the key-aware
  fetch). The class doc sets the delivery contract up front: delivery is
  at-least-once; a failed row's retry or dead-letter state is written as soon as the row is done, while
  delivered rows are buffered and stamped together by one set-based update per flush (end of batch,
  before a lease renewal, every early exit); every write is guarded on the lease token; and the lease
  is renewed for the rest of the batch, in one statement, once less than half of it remains. A
  delivered message not yet flushed after a crash is redelivered only once its claim lease expires
  (`Outbox:LeaseSeconds`, 300s by default), not immediately on restart, because the claim is persisted
  before dispatch and the poll skips leased rows. Take the rest a layer at a time.
- **Walkthrough**
  - **The loop, extracted.** `ExecuteAsync` contains no loop body: it is
    a one-expression call into `PollingLoop.RunAsync`
    (`Persistence/Polling/PollingLoop.cs`), passing `_timeProvider`,
    whether this host owns any target (`GetOutboxTargets().Count > 0`), `LogOutboxDisabled` for the
    no-target case, a cycle delegate that calls `ProcessPendingMessagesAsync` and projects its result to
    `(HasMoreWork, EarliestUpcoming)`, `LogProcessingError`, the configured delay and
    interval seconds, and `outboxSignal.WaitAsync` itself as the wait function. `PollingLoop.RunAsync` runs the mechanics: it waits `StartupDelay` (a shared 5-second
    constant, `PollingLoop.cs`, matching the internal command processor's own delay) so the
    application finishes initializing, returns immediately when `hasTargets()` is false, and otherwise
    loops until cancelled, treating a cancelled cycle as a clean stop and any other cycle exception as a
    reported, non-fatal error. A cycle with more work re-polls immediately;
    otherwise it awaits the injected `waitForSignal` for whichever comes first of a signal, the
    **smart wait**, or the fallback interval. The remark on `ExecuteAsync`
    says this in one line: the loop, startup delay and smart wait are the
    shared `PollingLoop`.
  - **The smart wait.** The processor keeps no wait computation of its own: it hands the loop the
    earliest upcoming timestamp from each cycle plus the delay and interval, and the wait is
    `PollingLoop.ComputeWaitTime`. It returns the full polling interval when
    nothing is upcoming; otherwise it waits until just after the earliest upcoming row becomes ready,
    its `OccurredOn` plus `ProcessingDelaySeconds` (default 0, `OutboxSettings.cs`) plus a
    50-millisecond `ReadinessMargin`, capped at the polling interval. The margin
    exists because eligibility is a strict `< cutoff` comparison and the signal wait truncates to whole
    milliseconds, so waking at the exact instant could still find the row ineligible. A row that is already due waits the `MinimumWait` of 1 second
    so it cannot hot-loop the processor, while a row not
    yet due is never pushed past its due instant by that floor. Its doc keeps the subtle rule: failed-but-already-ready rows never shorten the wait, which throttles a
    permanently failing message instead of letting it drive the loop. This is why a deployed host can
    set a long poll interval without adding latency: real messages wake it by signal or smart wait, and
    the slow fallback only cuts idle database chatter and telemetry cost.
  - **Which databases.** `GetOutboxTargets` asks the injected
    [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets) one question,
    `tableTargets.Relational(_settings.DataSource, _settings.DatabaseName)`, the overload that adds the
    caller's configured home source to every relational source in use and then expands per tenant. That
    type exists so the outbox processor, the internal-command
    processors, both cleanup services, both operator surfaces and the audit-trail sweep all share one
    answer rather than each re-deriving it from the registry, the resolver and the tenancy settings.
    The method's own doc states the contract: every relational source this host owns (every source backing a
    registered entity plus the configured publish target; Cosmos has no outbox table) against the shared
    database, plus one extra unit per tenant that keeps its own copy of a source, because a tenant
    database has its own `OutboxMessages` table that nothing else would drain
    ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html);
    [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)). A host therefore only
    touches *its own* databases, never racing another service for its rows.
  - **Aggregating a cycle.** `ProcessPendingMessagesAsync` delegates to
    `PollingLoop.DrainAllAsync`, passing `GetOutboxTargets()`, a delegate that
    calls `ProcessSourceAsync` per target and projects its tuple to
    `(HasMoreWork, EarliestUpcoming, PendingDepth)`, and `LogSourceProcessingError`. `DrainAllAsync` ORs
    the `HasMoreWork` flags, keeps the earliest upcoming timestamp across all targets, and sums the
    observed backlog; one unreachable database must not starve the others, so a per-target failure is
    reported and skipped while a real cancellation propagates. Back in
    `ProcessPendingMessagesAsync`, the summed depth is published through
    [`OutboxMetrics.SetPendingDepth`](#outboxmetrics), so a target that threw
    contributes zero and an outage reads as a drop rather than a stale plateau.
  - **Draining one target.** `ProcessSourceAsync` opens the cycle scope
    through `scopeFactory.CreateTenantScope(target)` (which sets the tenant before the context is asked
    for) and gets the context for that source. It
    resolves no dispatcher or message bus: delivery happens on a separate scope per row (see below). It
    asks `FetchWorkAsync` for the cycle's rows, whether that fetch was key-aware, and the backlog depth. Then it splits the ordered batch: the eligible prefix is everything with
    `OccurredOn` before the `ProcessingDelaySeconds` cutoff, and the first row past
    it becomes `earliestPending`. Nothing eligible means an early return carrying only the
    wait information. Otherwise it mints this batch's `lockToken`, computes
    the batch's `leaseUntil` as now plus `LeaseSeconds` (the caller owns the expiry so the
    claim and the dispatch share one value) and **claims** the prefix, receiving the claimed rows plus a
    `deferredKeyMates` flag, returns early if another replica claimed all of it between
    fetch and claim, and hands the batch to `DispatchMessagesAsync` together with the
    cycle context, the target, the token and that `leaseUntil`. There is no batch-end
    `SaveChangesAsync`: every outcome is persisted by
    `DispatchMessagesAsync` itself, failures per row and deliveries per flush, through guarded
    set-based updates, so a cancellation partway through still flushes the rows already delivered to
    the database rather than leaving them only in the change tracker. The re-poll decision
    requires progress plus one of three reasons: a full eligible batch, key-mates this cycle
    deferred behind their key's head row, or, after a key-aware fetch, a pending key-mate of a row just
    processed. Those successors become claimable the moment the head row is delivered, so waiting out
    the polling interval (300s deployed) per successor would serialize a key at one row per poll; a
    key-aware fetch never returns them, so there the table is asked instead. The progress requirement still stops a fully-failing batch from hot-spinning. It returns a
    `(OutboxCycleResult, long PendingDepth)` tuple so the caller can sum the depth.
  - **Fetching, plain then key-aware.** `FetchWorkAsync` (`OutboxProcessor.Fetch.cs`)
    runs the plain fetch, `FetchCandidatesAsync`, derives the backlog depth
    from it and publishes the oldest-pending age from the batch's own first row, which
    costs no extra query because the fetch is ordered by `OccurredOn` over exactly the pending
    predicate. The plain fetch is `PendingCandidates`: rows that are
    unprocessed, not dead-lettered (`DeadLetteredOn == null`), and not under another replica's
    unexpired lease, ordered by `OccurredOn` then `Id` and capped at `BatchSize` by the shared `Ordered`
    helper (default 50). Dead letters leave the poll by their own
    state, not by comparing `RetryCount` against `MaxRetries`, so changing the setting neither revives
    nor abandons a row. There is deliberately **no** `OccurredOn` cutoff in SQL: pending rows are fetched too so the caller can smart-wait, and ordering by `OccurredOn` guarantees
    eligible rows sort before pending ones, which is what stops a full batch from starving eligible
    work. When that window holds no keyed row, `FetchWorkAsync` returns it as-is, so a
    host that never declares an ordering key runs exactly one fetch statement. When it does, the window
    is fetched again by `FetchUnblockedCandidatesAsync` through
    `UnblockedCandidates`: the same predicate with the claim's ordering
    guard applied BEFORE the window is cut, so a keyed row whose key still has an earlier unprocessed,
    non-dead-lettered row (a head under backoff, a head another replica holds, or simply the head of a
    burst) cannot take one of the `BatchSize` slots. Each key contributes at most its head row, and
    unkeyed rows and other keys behind a large backlog are reached on the same poll. The doc is careful
    about what this does not do: ordering still rests on the claim, which re-checks the same guard
    atomically at update time, so this filter changes which rows are fetched, never which are delivered
    out of turn. Each fetch query runs inside an explicit `OutboxPoll` activity
    (the `PollActivityName` constant) that the Aspire
    [`OutboxPollFilterProcessor`](group-16-aspire-orchestration.md#outboxpollfilterprocessor) suppresses
    from telemetry export along with its SqlClient child span;
    the string is deliberately duplicated there because Aspire has no project reference back to
    Infrastructure. `HasPendingKeyMatesAsync` is the key-aware fetch's
    re-poll probe: one `AnyAsync` for a pending, non-dead-lettered row sharing a key with the rows just
    processed, and no query at all when none of them was keyed.
  - **Backlog depth almost for free.** `CountPendingAsync` (`OutboxProcessor.Fetch.cs`) returns
    the fetched count directly whenever the plain batch came back short, because a short batch *is* the
    whole backlog. Only a saturated batch, exactly the state an operator
    alerts on, pays for a `LongCountAsync`, and that query runs inside its own `OutboxPoll` activity so
    it is suppressed like the poll itself. The predicate mirrors the plain fetch, so the gauge counts the rows this processor considers workable, blocked key-mates
    included.
  - **Claiming: how scale-out is made safe.** `ClaimEligibleAsync` (`OutboxProcessor.Claim.cs`, a
    `static` method, since nothing it does reads the settings) takes both the batch's `leaseUntil` and
    its `lockToken` from the caller, because the same token later guards every renewal
    and outcome write and the same expiry seeds the batch's lease tracking. It narrows the prefix
    with `SelectOrderedCandidates` and records `deferredKeyMates` as `candidates.Count < eligibleCount`: whether
    any row was dropped to keep one row per key. It then issues one conditional
    `ExecuteUpdateAsync` setting `LockedUntil` (default lease 300s) and
    `LockToken`. A claim of zero rows means another replica took the whole prefix; a full claim returns the candidates as-is; a **partial** claim re-queries
    which ids carry *this* replica's token and processes only those. Every return is a
    `(Claimed, DeferredKeyMates)` tuple. The property this buys: while a lease holds, no second replica
    dispatches the same message, and a replica that dies mid-batch releases its rows
    implicitly when the lease expires. That is scale-out safety by construction rather than by a
    `minReplicas: 1` deployment convention.
  - **Ordered delivery, enforced inside the claim.** This is the piece that is easy to get wrong, and
    the doc explains why it lives here rather than after the fetch: enforcing it in the
    claim is what makes it survive batching *and* scale-out. Four pieces cooperate.
    `SelectOrderedCandidates` narrows the eligible prefix to every
    unkeyed row plus the **first** row of each ordering key, which is what stops one cycle from
    dispatching two events of a key in parallel. `FilterClaimable` is the shared
    predicate (these ids, still unprocessed, not dead-lettered, not leased). `WhereNotBlocked`
    (`OutboxProcessor.Fetch.cs`) is the ordering guard itself, shared by the claim
    and the key-aware fetch: a correlated `NOT EXISTS` that refuses a keyed row while any earlier
    unprocessed, non-dead-lettered (`DeadLetteredOn == null`) row shares its key, seekable on
    the `(OrderingKey, OccurredOn)` index. `FilterUnblocked`
    composes it over `FilterClaimable`, so it is evaluated by the database at the instant of the update
    and a second replica racing the same key loses on the row rather than on a check it made before the
    race started. Which claim runs is decided per batch: a batch with
    no keyed row runs the plain `FilterClaimable` claim, so hosts that never declare an ordering key pay
    nothing for the feature, not even a subquery the optimizer has to prove away. Two documented
    consequences: a predecessor still blocks while it is retrying, which is the head-of-line blocking
    [`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey) documents, but once it is
    dead-lettered it stops blocking, so a poison event cannot freeze its key forever;
    and the predecessor test is on `OccurredOn` alone, so two rows sharing a key and an exact timestamp
    are ordered by `Id` within a cycle but neither blocks the other in SQL, because `Guid` has no order
    that .NET and every provider agree on.
  - **A fresh scope per row, and the request's identity restored onto it.** `DispatchMessagesAsync`
    (`OutboxProcessor.Dispatch.cs`) wraps the claimed rows, the batch's `lockToken` and the
    claim's lease expiry in a [`ClaimedBatch`](#claimedbatch) and calls `DispatchRowsAsync`, which receives the cycle context, that batch and the batch's
    [`TenantDataSourceTarget`](group-07-persistence-ef-core.md#tenantdatasourcetarget). For each row it
    opens its own `rowScope` through `scopeFactory.CreateTenantScope(target)`: a tenant-owned
    target keeps its tenant, while the shared target starts unresolved so the restore can set this row's
    tenant or leave it unset. The scope only carries the delivery, so it is
    disposed before the outcome is recorded through the cycle context. The doc gives the reason: the tenant context refuses a change once resolved, so on one shared scope
    every later row of a shared-target batch would run under the first row's tenant. Before anything
    else reads the scope, `Context.AmbientOrigin.RestoreRow` restores that row's
    captured `UserId`, `UserRoles`, `UserPermissions`, `TenantId` and `CorrelationId` onto
    `rowScope.ServiceProvider`, passing the row's hop (`OriginHop.Outbox`), id, `EventType` and
    `Payload` as well, and tagging the rebuilt identity with the authentication type
    `OutboxPrincipalAuthenticationType` (`"Outbox"`) so it names the hop it
    came back from. `RestoreRow` first verifies the row's origin signature: under an enforced
    `MessageBus:OriginSigning` a refused origin runs with no user and none of the row's tenant (a scope
    opened for a tenant's own database keeps that database's tenant), and every other row
    restores as a plain restore does
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). The handle
    it returns is held for the row (`using var origin`), which keeps the origin published for scopes
    the handlers open themselves until this row is done.
    The message bus and the dispatcher are resolved from that row scope too (`DeliverAsync`), so `BrokerMessageBus` reads the restored values when it stamps its publish headers, and the
    in-process path (`InProcessMessageBus` to [`IDomainEventDispatcher`](#idomaineventdispatcher)) gets
    the right ambient context for free, without either transport reaching back into the row. Only
    delivery moves to the row scope: the cycle scope's context holds the claimed rows and writes the
    lease renewals and outcomes.
  - **Lease renewal for the whole batch when due, and guarded outcomes.** The claim lease covers the whole
    batch, so a slow batch could outlive it and let another replica claim a later row while this one is
    still busy. Renewal is not a statement per row.
    `RenewLeaseIfDueAsync` (`OutboxProcessor.Claim.cs`) runs before each row is dispatched, subtracts the clock from the batch's `LeaseUntil` and writes nothing while at least half of `LeaseSeconds` remains. Once less remains it flushes the buffered stamps and calls `RenewRemainingLeasesAsync`. That method pushes `LockedUntil` out to now plus `LeaseSeconds` for every not-yet-dispatched, not-known-lost row of the batch, in one
    `ExecuteUpdateAsync` per chunk of `MaxIdsPerStatement` ids (500, well under SQL Server's 2100-parameter limit), each filtered on `Id` and this batch's `LockToken`. When fewer rows renewed than asked for, one query finds the
    ids still carrying the token and the rest join `LostIds`, and the batch's
    `LeaseUntil` is advanced. A row found in `LostIds` is skipped with a Warning
    (`LogLeaseLostBeforeDispatch`), so a lease that lapsed
    during one long dispatch is caught by the next check before another row goes out. A failed row's
    outcome is written the same guarded way as soon as the row is done: `StampAsync`
    (`OutboxProcessor.Outcomes.cs`) runs the update against `Id == message.Id && LockToken ==
    lockToken`, so a replica that lost the row mid-dispatch matches nothing, logs
    `LogLeaseLost`, detaches the tracked row and drops its stale outcome instead of overwriting the new
    owner's. A match syncs the tracked row's original values to the current ones and
    marks it `Unchanged`, so nothing later writes the outcome through the change tracker without the
    guard. An expired lease nobody re-claimed still carries this token, so its outcome
    is stamped.
  - **Dispatching, and delivered rows stamped in batches.** `DispatchRowsAsync`
    (`OutboxProcessor.Dispatch.cs`) walks the claimed batch by index and opens a per-message
    activity. A row whose stored type resolves to no event type goes to `HandleUnresolvableType` (a
    payload the serializer rejects throws instead, and is charged as an ordinary failed attempt).
    Otherwise `DeliverAsync` publishes an
    [`IIntegrationEvent`](#iintegrationevent) through [`IMessageBus`](#imessagebus) and sends a pure
    domain event to [`IDomainEventDispatcher`](#idomaineventdispatcher). After each row,
    `RecordOutcomeAsync` (called outside the try on purpose, so a database
    failure while recording is not charged to the row as a retry) does one of two things. A failed row
    goes to `RecordFailureOutcomeAsync` and its retry state is written now. A delivered row only joins `batch.PendingStamps`.
    `FlushDeliveredAsync` later stamps the buffer: per chunk of `MaxIdsPerStatement`
    it takes one `ProcessedOn` value from the flush time and issues one guarded
    `ExecuteUpdateAsync` filtered on the ids and the batch's `LockToken`. When fewer
    rows were stamped than buffered, one query finds the rows that carry the token.
    `SyncDelivered` then handles each row: an unmatched row logs `LogLeaseLost` and is
    detached, while a stamped row is accepted as `Unchanged`,
    increments `ProcessedCounter`, records `DispatchLagHistogram` as the seconds between
    `OccurredOn` and `ProcessedOn`, clamped at zero because the two timestamps come from different hosts
    and clock skew must not publish a negative duration, and writes the success log.
    Each chunk leaves the buffer once synced, so a retried flush never stamps or counts a row
    twice. Flushes happen at three points: the end of the batch, before a lease renewal, and on
    any early exit (see Graceful shutdown). The per-message success log is deliberately Debug, not
    Information, and the comment prices the difference: it would otherwise be the single noisiest line
    in steady state, a real telemetry-ingestion cost, while failures stay loud
    (`OutboxProcessor.Log.cs`).
  - **Dead-lettering is an explicit state.** Both terminal paths go through `DeadLetter`
    (`OutboxProcessor.Retry.cs`), which stamps `DeadLetteredOn` from the processor's clock,
    records the reason, and clears `LockedUntil`, because a dead letter is excluded from the poll by its
    own state and has nothing left to wait out. The two reasons are
    `internal const` strings shared with the dead-letter metric's `reason` tag:
    `RetriesExhaustedReason` (`"retries_exhausted"`) and
    `TypeUnresolvableReason` (`"type_unresolvable"`). `RecordFailureAsync`
    (`OutboxProcessor.Outcomes.cs`) persists the failure handling's in-memory state,
    `RetryCount`, `LastError`, `LockedUntil`, `DeadLetteredOn` and `DeadLetterReason`, through the
    token-guarded `StampAsync` update.
  - **Dead-lettering an unresolvable type, with one grace attempt.** `HandleUnresolvableType`
    (`OutboxProcessor.Retry.cs`) records `LastError` and treats a failure
    to resolve on the row's **first** attempt (`RetryCount` still 0) as transient, retrying it through the normal backoff path, because the
    assembly declaring the type may simply not be loaded yet, a module assembly resolved lazily or a
    host still coming up, and a name that resolves one cycle later was never a dead letter. The next failure to
    resolve is terminal, which is also the point at which an operator has
    already had a Warning naming the row (`LogTypeUnresolvableRetry`, whose message names the fix: give the event an
    [`EventName`](group-02-domain-building-blocks.md#eventnameattribute)). A host that set `MaxRetries`
    to 1 asked for no retries at all, so the first attempt is already the terminal one. The terminal path counts the attempt like any other, so
    `RetryCount` stays the number of attempts actually made, then calls
    `DeadLetter(message, TypeUnresolvableReason)`, increments the dead-letter counter with
    that reason and logs at Error. The doc names the effect: the row
    leaves the poll but stays listed and replayable by the outbox administration and is kept for the
    dead-letter retention window, instead of being purged as delivered.
  - **The circuit breaker around the message-bus publish.** Only the integration-event publish is
    wrapped, and the doc states precisely what that hop is. `_brokerPublishPipeline` is a Polly `ResiliencePipeline` built by
    `BuildBrokerPublishPipeline(timeProvider)` from
    [`BrokerResilienceDefaults`](group-16-aspire-orchestration.md#brokerresiliencedefaults) (failure
    ratio, minimum throughput, sampling and break durations), on a
    `ResiliencePipelineBuilder` whose `TimeProvider` is the processor's own clock, so a test
    driving the clock drives the break duration too. The integration-event
    branch of `DeliverAsync` executes the publish through it.
    The guarded call is the `IMessageBus` publish: the broker hop on a host that registers broker
    messaging, but on a monolith the default `InProcessMessageBus` runs the integration-event handlers
    in-process inside the breaker, so failing handlers can open it too. Three deliberate
    choices sit in the doc comments. It never guards the database calls, because a breaker on those
    would open exactly when the processor most needs to persist retry state. It carries **no** retry strategy, because the outbox already owns
    retry through `RetryCount` and `ComputeRetryBackoffSeconds`. And it is an
    **instance** field rather than a static one, so breaker state cannot leak across the many
    processors a test assembly constructs in parallel. `OperationCanceledException` is
    excluded from the handled set, because a host shutdown cancelling a batch is not
    evidence that the broker is unhealthy. The pure domain-event branch is left
    unwrapped on purpose: it is a direct method call into this same process with no transport to be
    dead.
  - **Failure handling.** A cancellation during dispatch is rethrown rather than treated as a delivery
    failure, and the comment in `OutboxProcessor.Dispatch.cs` explains the bug that guard prevents:
    falling into the generic handler would increment `RetryCount` and stamp `LastError` on this message
    and, since every later `await` fails the same way, on the whole remainder of the batch, so a
    graceful restart could dead-letter messages that were never attempted. Any other exception is
    caught (with an inline `CA1031` justification) and handed to `ApplyDeliveryFailure`
    (`OutboxProcessor.Retry.cs`), which writes the retry state onto the row in memory
    and returns the batch's circuit-open log latch. A genuine failure bumps `RetryCount`,
    records `LastError` as `ExceptionChain.Describe(ex)` truncated to the 4000-character column width
    (`MaxErrorLength`, through
    [`ColumnWidth.Truncate`](group-07-persistence-ef-core.md#columnwidth)) and **re-leases** the row for an explicit backoff;
    the comment notes that simply keeping the original claim would make every retry wait the full
    `LeaseSeconds` no matter what the polling interval or a signal said, turning the retry cadence into
    an accident of the lease. A `BrokenCircuitException` is treated differently: an open
    circuit is a rejection, not a delivery attempt, so it does **not** consume a retry and cannot
    dead-letter the row, which would otherwise walk every undelivered row through its whole retry
    budget during a long outage without one real attempt; real publish failures, and the failure of the
    single half-open probe, keep counting. The rejected row is
    re-leased for the break instead of a count-keyed backoff, through
    `PollingLoop.ComputeCircuitOpenBackoffSeconds`: the break
    duration plus up to a quarter of it as jitter, capped at `LeaseSeconds`, so a whole batch does not
    become claimable in the same instant the circuit half-opens, and the lease keeps it from
    hot-spinning. It is counted on
    [`BrokerMetrics.CircuitOpenCounter`](group-14-module-system-composition.md#brokermetrics)
    and logged **once per batch** through a local latch (`circuitOpenLogged`), because an open circuit rejects every remaining row in the same
    instant, and "the broker refused 50 messages" and "we did not try, the broker is known-dead" are
    different operational facts; the method then returns before the exhaustion
    check. The log is a Warning because nothing is lost, only deferred. When a genuine failure brings
    `RetryCount` to `MaxRetries` (5 by default) the row is dead-lettered explicitly with
    `DeadLetter(message, RetriesExhaustedReason)`, the dead-letter
    counter is incremented with that reason and it logs at Error, otherwise it logs a
    retry Warning. The comment gives the consequence: from here the row
    leaves the poll through the `DeadLetteredOn` filter whatever `MaxRetries` is later changed to, and
    is eventually purged by [`OutboxCleanupService`](#outboxcleanupservice) once the dead-letter
    retention window has run from that stamp, unless an operator replays it first through
    [`OutboxAdministration`](#outboxadministration).
  - **Backoff.** `OutboxProcessor.ComputeRetryBackoffSeconds` (`OutboxProcessor.Retry.cs`) is a
    one-line forward to `PollingLoop.ComputeRetryBackoffSeconds`, passing
    `_settings.RetryBackoffBaseSeconds` and `_settings.LeaseSeconds` as the base and cap. The shared
    implementation is `RetryBackoffBaseSeconds * 2^(retryCount - 1)` (default base 10) with the exponent clamped to at most 16 before it reaches `Math.Pow`, multiplied by a random jitter factor in `[0.8, 1.2]` and capped at `LeaseSeconds`, the cap this processor passes in. Jitter is applied *before* the cap so a capped backoff sits exactly at the
    lease bound. The doc names the reason for the jitter: a batch that failed together, one dependency
    outage failing every row in the same instant, would otherwise retry in lockstep and re-hammer that dependency on a single
    shared schedule. The `CA5394` suppression on the shared `NextJitter` helper
    is justified inline: the randomness feeds no security, token, key or cryptographic decision.
  - **Graceful shutdown.** Delivered rows are buffered, so shutdown handling covers two writes: the
    failed row in flight and the buffered stamps. `DispatchMessagesAsync` tracks a `batchCompleted` flag
    (`OutboxProcessor.Dispatch.cs`) and, if the batch ends any way but normally, calls
    `FlushDeliveredOnExitAsync` from a `finally`. That method
    (`OutboxProcessor.Outcomes.cs`) flushes the buffer under its own 5-second budget
    (`ShutdownStampTimeout`; the `CancellationTokenSource` is built on the
    injected `TimeProvider`) rather than `CancellationToken.None`, so
    an uncancellable write against a dead connection cannot hold host shutdown open until the command
    timeout. A flush failure is logged, never thrown (`LogExitStampFailed`: delivered messages will be
    redelivered when their lease expires), so it cannot replace the exception already propagating, which the polling loop uses to
    recognize shutdown. For a failed row, `RecordFailureOutcomeAsync`
    (`OutboxProcessor.Outcomes.cs`) writes normally while the batch token is live; if the token is
    already cancelled, or the shutdown lands during the write itself (the guarded update is idempotent, so it is simply written again), it falls to `RecordFailureOnShutdownAsync`, which writes under the same budget, logs a failure as
    `LogShutdownStampFailed` and ends by rethrowing the cancellation. After each recorded row the loop
    also calls `cancellationToken.ThrowIfCancellationRequested()`, stopping the
    batch after the row's outcome is safe, so the `finally` stamps the rows already delivered. Without a
    shutdown, a database failure propagates and fails the source for the cycle.
  - **Trace continuity.** `StartOutboxActivity` (`OutboxProcessor.Dispatch.cs`) rebuilds the
    original request's `ActivityContext` from the row's `TraceId`/`SpanId`, carrying the **stored**
    trace flags (null reads as none) and marked remote, so a parent-based sampler
    records the delivery span exactly when the raising request was sampled instead of exporting an
    orphan span for a request the sampler dropped. It starts a `Consumer`-kind
    `OutboxProcess` activity tagged with the message id, event type and data source,
    returning null when no trace context was captured, so traces span the asynchronous
    hop.
- **Why it's built this way**:
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) makes the outbox the
  durability guarantee behind every integration event; the per-source design follows from
  [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) and the per-tenant
  expansion from [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html). The smart
  wait, the derived backlog count and the suppressed poll activity are all cost and latency work: an
  idle fleet polling around the clock would otherwise dominate telemetry ingestion. Dead-lettering
  unresolvable types stops one poison message from blocking the queue, and recording dead-lettering on
  the row keeps a later `MaxRetries` change from silently replaying or abandoning rows; the *progress*
  requirement on re-poll (see [`OutboxCycleResult`](#outboxcycleresult)) prevents a fully-failing batch
  from hot-spinning, the circuit breaker keeps a known-dead broker from being hammered once per row per
  cycle (and, by not charging its rejections as retries, keeps an outage from dead-lettering rows that
  were never attempted), the lease-plus-token pair is what makes running more than one replica safe,
  the ordering guard inside the claim is what makes ordered delivery survive both batching and
  scale-out, the same guard applied to the fetch keeps one blocked or bursty key from filling the whole
  fetch window, and the per-row scope is what lets one batch deliver rows belonging to different
  tenants.
- **Where it's used**: registered as a hosted service by `AddInfrastructure` whenever the transport
  enables the outbox
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so every
  broker-backed service host runs one per replica. The producer side is the two `IEventBus` implementations
  ([`InProcessEventBus`](#inprocesseventbus) and [`BrokerEventBus`](#brokereventbus)) plus the
  `SaveChanges` capture in
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor);
  rows whose in-process dispatch failed are handed to it early by
  [`InProcessDispatch`](#inprocessdispatch); its companion sweeper is
  [`OutboxCleanupService`](#outboxcleanupservice) and its operator surface is
  [`OutboxAdministration`](#outboxadministration).
- **Caveats / not-in-source**: the `outbox.pending.depth` gauge is per instance by design (see
  [`OutboxMetrics`](#outboxmetrics)); the lease makes multiple replicas *correct*, but the gauge still
  must not be summed across them. A host that declares ordering keys pays a second fetch query on every
  cycle whose plain window holds a keyed row, and one extra `AnyAsync` on a cycle that processed keyed
  rows without another re-poll reason.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxAdministration
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Administration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxAdministration.cs` · Level 14 · class (public sealed partial)

- **What it is**: the EF-backed operator surface over the outbox tables this host owns. It lists dead
  letters, replays them back into the pending pool, republishes processed integration events inside a
  window, and counts the pending backlog, over exactly the same targets the
  [`OutboxProcessor`](#outboxprocessor) drains and the [`OutboxCleanupService`](#outboxcleanupservice)
  sweeps.
- **Depends on**: `IServiceScopeFactory`, `ILogger<OutboxAdministration>`,
  `IOptions<`[`OutboxSettings`](group-04-events-outbox.md#outboxsettings)`>`,
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets),
  [`IOutboxSignal`](#ioutboxsignal), [`InboxPosture`](#inboxposture) (the resolved inbox posture: is
  the inbox on, and how far back its horizon reaches) and `TimeProvider` (the clock that horizon is
  measured against), all via primary constructor; implements
  [`IOutboxAdministration`](group-07-persistence-ef-core.md#ioutboxadministration) and projects
  [`OutboxDeadLetter`](group-07-persistence-ef-core.md#outboxdeadletter); resolves an
  [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory) and, for a tenant target, an
  [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) per visited target; returns
  [`Result`](group-01-result-error-handling.md#result) / [`Error`](group-01-result-error-handling.md#error).
- **Concept introduced, a supported way BACK into delivery for an abandoned event.**
  `[Rubric §13, Observability & Operability]` assesses whether operators have first-class tooling for
  the failure modes a system actually has, and `[Rubric §29, Resilience & Business Continuity]`
  assesses recovery, not just detection. The interface doc states the gap it closes: without it the
  only terminal states for an undelivered event are "eventually deleted by the retention sweep" and
  "edited by hand in production SQL"
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IOutboxAdministration.cs`).
  Every method returns a `Result`: an unknown source name, a paging bound out of range, a refused
  republish or a database that cannot be reached comes back as a failure an operator screen renders.
  The last one is `Outbox.DataSourceUnavailable`, an `ErrorType.Unavailable` error (HTTP 503) that
  names the source. Note also what
  [`OutboxDeadLetter`](group-07-persistence-ef-core.md#outboxdeadletter) does **not** carry: the event
  payload is deliberately not projected, because it can contain personal data
  ([ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)) and nothing an
  operator decides about a replay depends on reading it, a
  `[Rubric §30, Compliance, Privacy & Data Governance]` choice.
- **Walkthrough**
  - **Guards and paging.** `MaxPageSize` is 500, so an admin call cannot
    ask for the whole table at once, and `MaxSkip` is 10,000: paging is merged across every
    source, so each source returns up to `skip + take` rows into memory, and an unbounded skip would let
    one call materialize a whole dead-letter table (kept forever when retention is off) per source. The
    two paging validation errors are preallocated `Error.Validation` values.
  - `ListDeadLettersAsync` validates `skip` against `[0, MaxSkip]`
    and `take` against `[1, MaxPageSize]`, resolves its targets and fails with a
    `NotFound`-shaped error when a named source is not owned by this host,
    then queries each target for unprocessed rows whose `DeadLetteredOn` is set, ordered by
    `OccurredOn` then `Id`, projected straight into `OutboxDeadLetter` under `AsNoTracking`, the
    projection carrying the row's `DeadLetteredOn` and `DeadLetterReason`. The
    selection reads the row's own dead-letter state, not `RetryCount` against `MaxRetries`, so the list
    does not change when the setting does. Two details are commented in place: the source name is
    materialized *outside* the query because inside the projection it would be a method call EF has to
    translate, and each target returns at most `skip + take` rows because **paging is
    applied across the merged result**, so "skip 50" means the same thing whether the host owns one
    database or four. The per-target row cap is plain
    `perTarget = skip + take` (used in `.Take(perTarget)`): both bounds are capped
    above, so the sum is small and cannot wrap.
  - `ReplayDeadLettersAsync` is expressed as one set-based
    `ExecuteUpdateAsync` per target rather than as loaded entities, because an operator replaying a
    backlog is replaying thousands of rows and none of the values written depend on the row's current
    state. It selects unprocessed rows with `DeadLetteredOn` set, narrowed by an
    id filter when one is given (null or empty ids replay every dead letter in scope). The update clears `DeadLetteredOn` and `DeadLetterReason`, which is
    what returns the row to the poll's predicate, resets `RetryCount` to zero to give it the full retry
    budget again, and clears `LockedUntil` and `LockToken` so it is claimable on the very next cycle
    instead of after `LeaseSeconds`. `LastError` survives on purpose:
    the comment calls it the record of *why* this row needed replaying, and a replay that erased it
    would destroy the only evidence. Each non-empty target logs at Warning (`LogReplayed`), and
    when anything was replayed it calls
    [`IOutboxSignal.Signal()`](#ioutboxsignal) rather than leaving the work to a polling interval
    deployed environments set as high as 300 seconds.
  - `RepublishProcessedAsync` is the recovery for a broker-side
    loss after a successful publish, or a transport cutover where the old revision published to
    entities nothing consumes any more: it returns the INTEGRATION-event rows processed inside
    `[fromUtc, toUtc)` to the pending pool across every owned source. It is refused with the `Error.Conflict`
    `Outbox.RepublishRequiresInbox` before anything is touched unless the consumer inbox is enabled,
    read once at construction from the injected `InboxPosture`
    (`_inboxEnabled`), because the inbox is what turns a
    republished event into a harmless duplicate; the comment notes the in-process bus counts as no inbox
    whatever `MessageBus:EnableInbox` says. The window then passes two checks, chained. `ValidateRepublishWindow` bounds its shape: both bounds UTC, a
    non-empty range and a width of at most `MaxRepublishWindow`, seven days, each failure a
    preallocated `Error.Validation`. `ValidateRepublishAge`
    bounds its AGE: a window starting before now minus the inbox horizon (`_inboxHorizon`, this
    host's own `Inbox:RetentionDays`, 30 days by default) is refused with
    `Outbox.RepublishWindowPastInboxHorizon`, because consumers dead-letter an event older than their horizon without running its
    handlers, its inbox rows possibly already purged. No horizon (`0`, inbox rows kept forever) means no
    age bound, and a consumer with a shorter horizon still refuses the older events itself. The table
    stores no event kind, so each source is first asked for the DISTINCT stored names processed in the
    window, each name is resolved by `IsIntegrationEvent` through
    [`OutboxMessage.ResolveStoredEventType`](#outboxmessage), the same cache and lookup order the
    processor uses, and kept only when it is assignable to
    [`IIntegrationEvent`](#iintegrationevent). Domain-event rows are never reset,
    because their handlers run in-process with no inbox and already ran, and a name this host cannot
    resolve is left alone. One set-based `ExecuteUpdateAsync` per source then clears `ProcessedOn`,
    `RetryCount`, `LockedUntil` and `LockToken`, leaving `LastError` and `OccurredOn` untouched so
    ordering keys hold. Every source logs at Warning, a zero included, because the
    republish is an operator action whose record should show which sources had nothing
    (`LogRepublished`), and the processor is signalled when anything moved.
  - `CountPendingAsync` sums `LongCountAsync` over unprocessed rows
    that are not dead-lettered (`DeadLetteredOn == null`) across every selected target. Its
    interface doc draws the line against the gauge: this counts the
    tables at the moment of the call and **includes** rows currently under a claim lease, where
    `outbox.pending.depth` reports what the processor last observed.
  - **Target selection and scoping.** `SelectTargets` is a one-line
    call to the injected
    [`FrameworkTableTargets.Named`](group-07-persistence-ef-core.md#frameworktabletargets), passing the
    outbox's own `DataSource`/`DatabaseName` and the optional operator-supplied name. That shared type
    answers the target question once for every framework-table sweeper: every relational physical
    source in use (Cosmos skipped), plus the configured publish target when its engine is relational,
    expanded per tenant that keeps its own copy
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/FrameworkTableTargets.cs`),
    then optionally narrowed to one target matched case-insensitively against its display name. It is recomputed per call for the same reason the processor
    recomputes it per cycle: module assemblies can register entities after startup.
    `VisitAsync<T>` runs the work for one target in its **own** DI scope, created through
    the shared `scopeFactory.CreateTenantScope(target)` extension
    ([`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets)) that sets the
    tenant *before* the context is asked for, because the tenant is what routes the scoped factory to
    that tenant's database and is also what the query filter reads. It lives in
    `OutboxAdministration.Visit.cs`, the second file of this partial class.
  - **An unreachable database.** `VisitAsync<T>` returns a `Result<T>`. It catches a provider error
    (`DbException`) or EF's `RetryLimitExceededException`, logs it at Warning with the exception
    (`LogSourceUnavailable`) and returns the `Outbox.DataSourceUnavailable` failure. Cancellation and
    every other exception propagate. All four operations visit their targets in order and stop at the
    first failure, so a replay or a republish can leave rows already reset on an earlier source. Those
    rows stay reset, and `SignalWhenReset` wakes the processor for them before the failure is returned.
    Naming a source that answers still works, for the three operations that take a source name.
- **Why it's built this way**: reusing the processor's exact target expansion means an operator screen
  can never show a different set of databases than the one being drained, including per-tenant copies
  ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)). Keying the dead-letter and pending queries on
  the row's `DeadLetteredOn` rather than on `MaxRetries` means the dead-letter list, the replay scope
  and the pending count agree with the processor whatever the setting is changed to. Replay is
  intentionally *not* a delete-and-reinsert: `OccurredOn` is untouched, so a replayed row keeps its
  place in its ordering key, which is what makes replay safe for
  events that declare an [`IHasOrderingKey`](group-02-domain-building-blocks.md#ihasorderingkey). The
  republish refuses up front the two windows that would go wrong downstream: without an inbox the
  handlers would run again, and events older than the inbox horizon would only pile up as
  consumer-side dead letters. The operator learns of either from the call's `Result`.
- **Where it's used**: registered scoped as
  [`IOutboxAdministration`](group-07-persistence-ef-core.md#ioutboxadministration) by
  `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), with the
  comment explaining the lifetime: scoped, because it creates one child scope per data source it visits
  and holds no state of its own. Its `FrameworkTableTargets` and `InboxPosture` dependencies are singletons
  registered there too. The framework ships no endpoint for it; a host exposes it
  from an admin endpoint, a support command or a scheduled job.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### OutboxCleanupService
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Persistence.Outbox.Administration` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs` · Level 14 · class (public sealed partial, `PeriodicBackgroundService`)

- **What it is**: the periodic sweeper that purges spent outbox rows (both **processed** rows and
  **dead-lettered** rows) and, where the host has an inbox, inbox rows, past their retention windows,
  from every relational target the host owns, including each tenant database that keeps its own copy
  of a source. It runs three sweeps, each on its OWN window, but setting `RetentionDays` to 0 also
  turns the dead-letter sweep off unless `DeadLetterRetentionDays` is above 0.
- **Depends on**: `IServiceScopeFactory`, `ILogger<OutboxCleanupService>`,
  `IOptions<`[`OutboxSettings`](group-04-events-outbox.md#outboxsettings)`>` (the two outbox windows
  and the sweep interval), [`InboxPosture`](#inboxposture) (the inbox window),
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets) (which decides the
  databases, including per-tenant copies, that hold the tables it sweeps), a required
  `TimeProvider` (forwarded straight to the
  [`PeriodicBackgroundService`](group-14-module-system-composition.md#periodicbackgroundservice) base
  it extends) and an optional [`IDistributedLock`](group-05-cqrs-pipeline.md#idistributedlock)
  `cycleLock`; resolves an
  [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory) and, for a tenant target, an
  [`ITenantContext`](group-05-cqrs-pipeline.md#itenantcontext) per sweep, both through the shared
  `scopeFactory.CreateTenantScope(target)` helper
  ([`TenantDataSourceTargets`](group-07-persistence-ef-core.md#tenantdatasourcetargets)); its work list
  is a list of [`TenantDataSourceTarget`](group-07-persistence-ef-core.md#tenantdatasourcetarget)
  values; operates on
  the [`OutboxMessage`](#outboxmessage) and [`InboxMessage`](#inboxmessage) entities.
- **Concept introduced, retention as a privacy and storage control (plus a clock injection point).**
  `[Rubric §30, Compliance, Privacy & Data Governance]` assesses bounded retention of data that may
  contain PII, `[Rubric §8, Data Architecture]` assesses lifecycle management of operational tables,
  `[Rubric §31, Cost Efficiency]` assesses storage growth, and `[Rubric §14, Testability]` assesses
  whether time-driven code can be tested. The [`OutboxProcessor`](#outboxprocessor) only ever *sets*
  `ProcessedOn`, and a dead-lettered message keeps `ProcessedOn` null forever, so without this sweep
  the outbox, which stores serialized event payloads that may contain personal data, grows without
  bound and dead rows linger in the pending index every poll re-scans ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html),
  [ADR-005](https://ivanball.github.io/docs/adr/005-soft-delete-vs-erasure.html)). The three windows are captured once at construction: `_processedDays` from
  `RetentionDays`, `_deadLetterDays` from `DeadLetterRetentionDays` falling back to
  `RetentionDays` when it is 0, and `_inboxDays` from `InboxPosture.RetentionDays`,
  which is 0 when the host has no inbox or keeps its rows forever. The `TimeProvider` is a
  required constructor parameter, forwarded to the base
  [`PeriodicBackgroundService`](group-14-module-system-composition.md#periodicbackgroundservice), whose
  waits all go through it; a private `_timeProvider` field holds the same value
  under this type's own name only because capturing a parameter the base constructor also receives
  into this type's state would raise the compiler diagnostic CS9107. A test can
  drive the hour-scale sweep loop deterministically instead of waiting real hours, through the base's
  injected clock.
- **Walkthrough**
  - The fixed-interval loop itself (delay, cycle, retry-on-failure, log-and-continue) lives in the
    shared [`PeriodicBackgroundService`](group-14-module-system-composition.md#periodicbackgroundservice)
    base; this type supplies only the hooks the base calls. `CycleLock` returns the injected lock: the purge is idempotent, so with a lock the replicas share it runs on one of them per interval rather than once
    per replica. `AddInfrastructure` always registers a lock, but only the Redis one, used when a multiplexer is
    registered, is shared; with the process-local one every replica sweeps. `Interval` returns `CleanupIntervalHours` hours
    (default 6) and `StartupDelay` reuses it verbatim, so the first sweep waits one full interval before running, which
    keeps cleanup off the critical path of startup or migration work. `IsEnabled` is the
    off switch: it returns `false`, and logs (`LogCleanupDisabled`, whose message names all
    three settings), only when all three windows are `<= 0`. `ExecuteCycleAsync` delegates
    straight to `PurgeAsync`, and `LogCycleFailure` overrides the base's generic message
    with this service's own (`LogCleanupError`).
  - `PurgeAsync` reads the clock once per cycle, so the three
    windows are measured from the same instant, each cutoff being `now` minus
    the window's days (`CutoffFor`). It walks `GetRelationalTargets()`. For each
    target it opens a scope through the shared `scopeFactory.CreateTenantScope(target)` helper, which sets the tenant on the scope **before** the context is asked for, because the tenant is
    what routes the scoped factory to that tenant's database. It then runs each sweep whose window is
    above zero. The processed sweep, `PurgeProcessedAsync`, deletes
    processed rows older than the cutoff with
    [`BatchedDelete.DeleteAsync`](group-07-persistence-ef-core.md#batcheddelete) ordered by
    `ProcessedOn`, which reads ids and deletes by id at most 1000 rows (the helper's own
    `BatchedDelete.BatchSize` constant, unrelated to `Outbox:BatchSize`) per
    statement, so a first sweep over a long-neglected table is not one enormous delete with one lock
    footprint and one transaction, and observes cancellation between batches
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Retention/BatchedDelete.cs`).
    Its callback reports the rows actually removed exactly once, even when a later batch throws, and logs at Information when anything went (`LogPurged`). The
    dead-letter sweep and the inbox purge go through the same helper, and the per-target `catch`
    carries a scoped `CA1031` suppression.
  - **The dead-letter sweep** (`SweepDeadLettersAsync`) is the
    second, separate pass, and its doc is worth reading in full: dead-lettered rows keep
    `ProcessedOn` null forever, so the processor's poll excludes them (`DeadLetteredOn IS NULL`) but the
    processed sweep never reaches them either, and they accumulate *inside* the pending index. They are
    purged on their own window, `DeadLetterRetentionDays` falling back to `RetentionDays`
    when it is 0 (the default), so the sweep can run even when `RetentionDays` is
    0 and processed rows are kept forever. The window runs from the moment the
    row was dead-lettered: the filter keys on `ProcessedOn == null && DeadLetteredOn != null &&
    DeadLetteredOn < deadLetterCutoff` and orders the batches by `DeadLetteredOn`. The
    processor stamps `DeadLetteredOn` on both dead-letter paths (retries exhausted, unresolvable type),
    a replay clears it and the next dead-lettering re-stamps it, so a replayed row gets a full window
    again, and a row is never judged by a `MaxRetries` value that has since changed. This permanently abandons an undelivered event, which is why the deletion logs at
    **Warning** (`LogDeadLetterPurged`, whose message names both reasons) while the
    processed purge logs at Information, and why the doc points at
    [`OutboxAdministration`](#outboxadministration) as the thing to use before the window closes.
  - Inbox rows are purged on the inbox's own window, `Inbox:RetentionDays` taken from the
    [`InboxPosture`](#inboxposture), and only when it is above zero, which it
    never is on a host without an inbox. `PurgeInboxAsync` deletes
    [`InboxMessage`](#inboxmessage) rows with `ProcessedOn < cutoff` and logs at Information (`LogInboxPurged`).
  - A single unreachable database does not stop the others: the per-target `catch` logs and moves on
    (`LogSourcePurgeError`), while a real cancellation is rethrown. `GetRelationalTargets` is a one-line call to the injected
    [`FrameworkTableTargets.Relational`](group-07-persistence-ef-core.md#frameworktabletargets) with the
    outbox's own `DataSource`/`DatabaseName`: every relational source backing a registered entity plus
    the configured publish target, against the shared database, plus one extra unit per tenant that
    keeps its own copy
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/FrameworkTableTargets.cs`).
    That per-tenant expansion is the only reason a per-tenant database's outbox and inbox tables ever
    get swept ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)), and because
    the processor, both operator surfaces and the internal-command cleanup service ask the same type, the sweep
    cannot visit a different set of databases than the one being drained.
- **Why it's built this way**: bounded retention keeps both storage cost and PII exposure in check;
  doing it as a batched `DELETE` rather than load-then-remove is the efficient path; separate
  windows mean that keeping processed rows forever does not also keep inbox rows forever, nor dead
  letters once `DeadLetterRetentionDays` is above 0; per-target error isolation keeps one bad database from blocking the sweep; and the cycle
  lock keeps N replicas that share a Redis lock from running the same idempotent purge N times per
  interval.
  [ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html) has the inbox reuse
  this same sweep, on its own window, rather than adding a second housekeeping service.
- **Where it's used**: registered as a hosted service alongside the
  [`OutboxProcessor`](#outboxprocessor), inside the same `IsOutboxEnabled` gate
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so a host with
  the outbox disabled runs neither and gets
  [`OutboxDisabledNoticeService`](#outboxdisablednoticeservice) instead.
- **Caveats / not-in-source**: the inbox window is this host's own `Inbox:RetentionDays`; shortening it
  shortens the dedup memory the inbox gives this host's consumers. All three sweeps share one cadence,
  `CleanupIntervalHours`. Without a shared lock (no
  `IDistributedLock` registered, or only the process-local one) every replica sweeps; that is safe
  because the purge is idempotent, only wasteful. A lock store that cannot be reached also lets the
  cycle run.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### CreateWebhookSubscriptionRequest
> MMCA.Common.Shared · `MMCA.Common.Shared.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Webhooks/CreateWebhookSubscriptionRequest.cs` · Level 0 · record

- **What it is**: the wire body of "create a webhook subscription for the caller's tenant": a target
  `Url`, an optional `Description` and the list of `EventTypes` to subscribe to.
- **Depends on**: nothing first-party; `System.Diagnostics.CodeAnalysis` for the suppressions.
- **Concept**: a contract DTO in the Shared layer, so the API controller and any typed client share one
  shape. `[Rubric §9, API & Contract Design]` assesses whether request contracts are explicit and stable;
  this one documents its own limits in the XML doc rather than in a separate spec: the URL must be an
  absolute https target (http and local targets only in Development when the host allows them), the
  description is up to 200 characters, and the event list holds 1 to 20 registered types or `"*"` for
  every one.
- **Walkthrough**: a single positional `sealed record`. The two `SuppressMessage` attributes keep `Url` a `string`
  against CA1054/CA1056, with the justification that the URL is untrusted operator input validated as
  text before anything parses it, and that `System.Uri` would re-normalize it.
- **Why it's built this way**: carrying the raw string means the validator judges exactly what the
  operator sent; the address policy itself runs later in
  [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator). The design is recorded in
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: `IWebhookSubscriptionService.CreateAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionService.cs`, see [`IWebhookSubscriptionService`](#iwebhooksubscriptionservice)) and the `[FromBody]` parameter of
  `CreateAsync` on [`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`).
  The answer is a [`WebhookSubscriptionSecretResponse`](#webhooksubscriptionsecretresponse).

### IWebhookDnsResolver
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/IWebhookDnsResolver.cs` · Level 0 · interface

- **What it is**: the internal abstraction that resolves a webhook target's host name to its IP
  addresses, used both when a subscription is validated and when a delivery connects.
- **Depends on**: BCL `System.Net.IPAddress`. Implemented by
  [`SystemWebhookDnsResolver`](#systemwebhookdnsresolver).
- **Concept**: a test injection point over a static BCL call. `[Rubric §14, Testability]` assesses
  whether nondeterministic dependencies can be replaced; DNS is exactly that, and the doc says tests
  register a stub first, which works because the default registration is
  a `TryAddSingleton` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`).
- **Walkthrough**: one member, `ResolveAsync(string host, CancellationToken)` returning
  `Task<IPAddress[]>`, "possibly none". An empty array is a legal answer
  and both callers handle it explicitly.
- **Why it's built this way**: one resolver feeds both the early check and the authoritative connect-time
  check, so a test can model a DNS answer that changes between them (the rebinding case the connect
  callback exists for). The interface is `internal`: hosts do not replace DNS resolution.
- **Where it's used**: [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator)
  and [`WebhookConnectCallback`](#webhookconnectcallback); tests in
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Webhooks/` (`DnsWebhookTargetValidatorTests.cs`,
  `WebhookConnectCallbackTests.cs`, `AddWebhooksTests.cs`) supply stubs.

### UpdateWebhookSubscriptionRequest
> MMCA.Common.Shared · `MMCA.Common.Shared.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Webhooks/UpdateWebhookSubscriptionRequest.cs` · Level 0 · record

- **What it is**: the wire body that replaces an existing subscription's target URL, description and
  event types.
- **Depends on**: nothing first-party.
- **Concept**: same shape, limits and CA1054/CA1056 suppressions as
  [`CreateWebhookSubscriptionRequest`](#createwebhooksubscriptionrequest); see that section. It is a full replacement, not a patch:
  every field is required positionally, with only `Description` nullable.
- **Walkthrough**: `sealed record UpdateWebhookSubscriptionRequest(string Url, string? Description, IReadOnlyList<string> EventTypes)`.
- **Why it's built this way**: a separate type from the create request keeps the two operations free to
  diverge without a breaking change, while today they carry identical fields. The update does not issue
  a secret, which is why its answer is the plain [`WebhookSubscriptionResponse`](#webhooksubscriptionresponse).
- **Where it's used**: `IWebhookSubscriptionService.UpdateAsync(Guid id, UpdateWebhookSubscriptionRequest request, ...)`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionService.cs`)
  and the controller's `UpdateAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`).

### WebhookSubscriptionResponse
> MMCA.Common.Shared · `MMCA.Common.Shared.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Webhooks/WebhookSubscriptionResponse.cs` · Level 0 · record

- **What it is**: one subscription as the administration surface lists it, without its signing secret.
- **Depends on**: nothing first-party.
- **Concept**: a read model that deliberately omits a sensitive field. `[Rubric §11, Security]` assesses
  whether secrets leak through read paths; here the secret is simply not a member, and the doc points to
  [`WebhookSubscriptionSecretResponse`](#webhooksubscriptionsecretresponse) as the only carrier, at
  create or rotate time.
- **Walkthrough**: nine positional members: `Id`, `Url`,
  `Description`, `EventTypes` (ordinal-sorted, `"*"` for all), `IsEnabled`, `CreatedOn`, and
  the delivery health fields `LastDeliveredOn` and `LastFailedOn` (UTC instants, like `CreatedOn`) and
  `LastFailure` (the reason text of the last failure).
  The same CA1054/CA1056 suppressions as the request records apply.
- **Why it's built this way**: surfacing the last-success and last-failure stamps on the list lets an
  operator see a broken receiver without reading logs, a small `[Rubric §13, Observability &
  Operability]` touch.
- **Where it's used**: built by [`WebhookSubscriptionService`](#webhooksubscriptionservice), returned by
  `ListAsync`, `UpdateAsync`, `DisableAsync` and `EnableAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionService.cs`)
  and by the matching controller actions
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`);
  wrapped by [`WebhookSubscriptionSecretResponse`](#webhooksubscriptionsecretresponse).

### WebhookTargetRefusedException
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookTargetRefusedException.cs` · Level 0 · class

- **What it is**: the exception the webhook client's connect callback throws, before any socket opens,
  when a target host resolves to a non-public address; the sender maps it to `TargetRefused`.
- **Depends on**: BCL `HttpRequestException` (its base).
- **Concept**: a typed refusal distinct from a transport failure. `[Rubric §10, Messaging &
  Integration]` assesses whether delivery failures are classified so retries are spent sensibly; a
  generic socket error is retryable, while a refused target is a policy outcome, and this type is what
  lets [`HttpWebhookSender`](#httpwebhooksender) tell them apart.
- **Walkthrough**: the three conventional constructors (parameterless, message, message plus inner
  exception); no extra state.
- **Why it's built this way**: deriving from `HttpRequestException` means a throw from inside
  `SocketsHttpHandler.ConnectCallback` travels through `HttpClient` the way any connect failure does.
  The sender then catches it both directly and as the `InnerException` of a wrapping
  `HttpRequestException`, so the classification holds either way.
- **Where it's used**: thrown by [`WebhookConnectCallback`](#webhookconnectcallback), caught by
  [`HttpWebhookSender`](#httpwebhooksender); exercised by `HttpWebhookSenderTests.cs` and
  `WebhookConnectCallbackTests.cs`.
- **Caveats / not-in-source**: whether `HttpClient` surfaces the callback's exception wrapped or bare
  is runtime behavior of the BCL, not visible here; the double catch exists so the code does not depend
  on it.

### SystemWebhookDnsResolver
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/SystemWebhookDnsResolver.cs` · Level 1 · class

- **What it is**: the default [`IWebhookDnsResolver`](#iwebhookdnsresolver), a one-line pass-through to
  `Dns.GetHostAddressesAsync(host, cancellationToken)`.
- **Depends on**: [`IWebhookDnsResolver`](#iwebhookdnsresolver); BCL `System.Net.Dns`.
- **Concept**: see [`IWebhookDnsResolver`](#iwebhookdnsresolver) for why DNS sits behind an interface.
- **Walkthrough**: `ResolveAsync` is an expression-bodied forward;
  no caching, so every validation and every connect resolves afresh, which is what the connect-time
  check relies on.
- **Why it's built this way**: keeping the production implementation trivial leaves all policy in the
  callers ([`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator) and
  [`WebhookConnectCallback`](#webhookconnectcallback)).
- **Where it's used**: registered as a singleton by
  [`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions).

### WebhookConnectCallback
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookConnectCallback.cs` · Level 1 · class (static)

- **What it is**: the `SocketsHttpHandler.ConnectCallback` of the `MMCA.Webhooks` client. It resolves
  the host itself, refuses before opening a socket when any resolved address is not public (unless
  insecure targets are allowed), then dials only the addresses it resolved.
- **Depends on**: [`IWebhookDnsResolver`](#iwebhookdnsresolver),
  [`WebhookTargetRefusedException`](#webhooktargetrefusedexception),
  [`OutboundAddressPolicy`](group-12-api-hosting-mapping.md#outboundaddresspolicy); BCL
  `SocketsHttpHandler`, `Socket`, `NetworkStream`.
- **Concept introduced, connect-time SSRF defense.** `[Rubric §11, Security]` assesses whether
  server-side request forgery is closed, not just discouraged. A webhook target is operator-supplied, so
  a check at subscription time alone is defeated by DNS rebinding (the name resolves publicly when
  validated and privately when delivered) or by any handler that rewrites the request URI. Doing the
  resolution inside the connect callback means the address that is checked is the address that is
  dialled, each time the handler opens a connection.
- **Walkthrough**:
  - `Create(resolver, allowInsecure)` returns a closure over
    `context.DnsEndPoint`.
  - `ConnectAsync`: an IP literal is used as-is, otherwise the
    resolver is asked. An empty answer throws `SocketException(HostNotFound)`, commented
    as not a refusal because it may be transient and so is retried. Unless
    `allowInsecure`, the first address failing `OutboundAddressPolicy.IsPublicAddress` throws
    [`WebhookTargetRefusedException`](#webhooktargetrefusedexception) naming host and address. Then
    each resolved address is tried in resolver order; the first that connects wins, and when
    none does the last `SocketException` surfaces.
  - `ConnectToAsync` opens a `NoDelay` TCP socket, wraps it in a
    `NetworkStream` with `ownsSocket: true`, and nulls the local so the `finally` disposes only on
    failure.
- **Why it's built this way**: dialling the checked addresses itself, rather than letting the handler
  resolve again, removes the window between check and use. The refusal versus transport-failure split
  decides whether the internal-command queue retries. See
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: wired as the primary handler's `ConnectCallback` in
  [`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions); covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Webhooks/WebhookConnectCallbackTests.cs`.
- **Caveats / not-in-source**: `allowInsecure` is fixed when the primary handler is built, inside
  `AddWebhooks`; how long that handler lives is governed by
  `IHttpClientFactory` handler rotation, which is not configured in this code.

### WebhookInsecureTargets
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookInsecureTargets.cs` · Level 1 · class (static)

- **What it is**: the single decision behind `Webhooks:AllowInsecureTargetsInDevelopment`: the flag is
  honoured only when a registered `IHostEnvironment` reports Development.
- **Depends on**: [`WebhookSettings`](#webhooksettings); `Microsoft.Extensions.Hosting.IHostEnvironment`.
- **Concept introduced, a dev-only relaxation that fails closed.** `[Rubric §11, Security]` assesses
  whether convenience switches can leak into production. `AreAllowed` returns true only when the flag is
  set AND an environment is registered AND it is Development; a host
  with no registered environment reads as production, the rule of
  [ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html).
- **Walkthrough**: one method, `AreAllowed(WebhookSettings settings, IHostEnvironment? environment)`.
- **Why it's built this way**: four call sites must agree on the same switch (validator, sender,
  connect callback wiring, startup notice); one helper means a production host cannot accept an http
  target at validation while refusing it at send, or the reverse.
- **Where it's used**: [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator),
  [`HttpWebhookSender`](#httpwebhooksender),
  [`InsecureWebhookTargetsNoticeService`](#insecurewebhooktargetsnoticeservice) and the connect callback
  wiring in [`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions).

### WebhookSubscriptionSecretResponse
> MMCA.Common.Shared · `MMCA.Common.Shared.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Webhooks/WebhookSubscriptionSecretResponse.cs` · Level 1 · record

- **What it is**: a [`WebhookSubscriptionResponse`](#webhooksubscriptionresponse) plus the plaintext
  signing `Secret` just issued for it, the answer to a create or a rotate.
- **Depends on**: [`WebhookSubscriptionResponse`](#webhooksubscriptionresponse).
- **Concept**: show-once secret delivery. `[Rubric §11, Security]`: only the protected secret is stored,
  so this response is the only place the plaintext ever appears, and a receiver that loses it rotates.
  The secret is `whsec_` followed by the Base64 key, the format
  [`WebhookSignature`](#webhooksignature) decodes.
- **Walkthrough**: `sealed record WebhookSubscriptionSecretResponse(WebhookSubscriptionResponse Subscription, string Secret)`.
- **Why it's built this way**: composing the plain response instead of adding a nullable `Secret` to it
  keeps the secret out of every list and update payload by construction.
- **Where it's used**: `CreateAsync` and `RotateSecretAsync` on
  [`IWebhookSubscriptionService`](#iwebhooksubscriptionservice)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionService.cs`)
  and the controller actions
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`).

### InsecureWebhookTargetsNoticeService
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/InsecureWebhookTargetsNoticeService.cs` · Level 2 · class

- **What it is**: an `IHostedService` that logs one startup Warning when
  `Webhooks:AllowInsecureTargetsInDevelopment` is set in a host that is not Development, so the
  operator learns the flag is ignored at startup rather than from refused subscriptions.
- **Depends on**: [`WebhookSettings`](#webhooksettings), [`WebhookInsecureTargets`](#webhookinsecuretargets);
  `IOptions<T>`, `IHostedService`, `ILogger` with `[LoggerMessage]` source generation.
- **Concept**: the observable half of a fail-closed relaxation. `[Rubric §13, Observability &
  Operability]` assesses whether misconfiguration is surfaced; ignoring the flag silently would be safe
  but confusing, and this service makes the ignored state visible once
  ([ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html)).
- **Walkthrough**: `StartAsync` reads the optional
  environment through `IServiceProvider.GetService`, and logs when the flag is set but
  `WebhookInsecureTargets.AreAllowed` is false, naming the environment or
  `"(none registered)"`. `StopAsync` is a no-op. The Warning text states that targets must be https and resolve to public addresses only.
- **Why it's built this way**: resolving the environment optionally rather than as a constructor
  dependency lets the service run in a host that registers none, which is exactly the production case
  the rule must cover.
- **Where it's used**: registered with `TryAddEnumerable` as a singleton `IHostedService` by
  `AddWebhooks`; covered by `DnsWebhookTargetValidatorTests.cs` and
  `AddWebhooksTests.cs` in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Webhooks/`.

### DataProtectionWebhookSecretProtector
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DataProtectionWebhookSecretProtector.cs` · Level 4 · class

- **What it is**: the default [`IWebhookSecretProtector`](#iwebhooksecretprotector), encrypting signing
  secrets at rest with the host's ASP.NET Core data-protection key ring under the purpose
  `MMCA.Common.Webhooks.Secret.v1`.
- **Depends on**: [`IWebhookSecretProtector`](#iwebhooksecretprotector),
  [`Result`](group-01-result-error-handling.md#result), [`Error`](group-01-result-error-handling.md#error),
  [`WebhookErrorCodes`](#webhookerrorcodes); `Microsoft.AspNetCore.DataProtection`.
- **Concept**: secrets encrypted at rest, with an unreadable secret as a value rather than an exception.
  `[Rubric §11, Security]` assesses secret storage; `[Rubric §29, Resilience & Business Continuity]`
  assesses graceful degradation. A replica without the shared key ring
  ([ADR-069](https://ivanball.github.io/docs/adr/069-shared-data-protection-key-ring.html)) cannot read
  another replica's secret, and that surfaces as `Webhooks.SecretUnreadable`, never as a throw.
- **Walkthrough**: the `Purpose` constant is part of the stored format and never changes; the
  protector is created once from it. `Protect` rejects null or empty and forwards. `Unprotect` returns the failure for blank
  input, otherwise `Result.Success` of the plaintext, mapping
  `CryptographicException` and `FormatException` to the same failure. `Unreadable()` builds
  an `Error.Unexpected` (`ErrorType.Unexpected`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Abstractions/Error.cs`)
  with code `WebhookErrorCodes.SecretUnreadable`: a missing key ring is a host fault, not a
  caller mistake.
- **Why it's built this way**: returning [`Result`](group-01-result-error-handling.md#result) lets
  [`HttpWebhookSender`](#httpwebhooksender) refuse to send unsigned instead of crashing a delivery; see
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: registered as a singleton by `AddWebhooks`, which also calls
  `AddDataProtection()`. [`WebhookSubscriptionService`](#webhooksubscriptionservice) calls `Protect` at
  create and rotate; `HttpWebhookSender.ReadKeys` calls `Unprotect`; covered by `DataProtectionWebhookSecretProtectorTests.cs`.

### DnsWebhookTargetValidator
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DnsWebhookTargetValidator.cs` · Level 4 · class

- **What it is**: the default [`IWebhookTargetValidator`](#iwebhooktargetvalidator), the early answer to
  "may this URL be a webhook target?". The connect-time check stays authoritative; this one tells the
  operator at subscribe time.
- **Depends on**: [`IWebhookDnsResolver`](#iwebhookdnsresolver), [`WebhookSettings`](#webhooksettings),
  [`WebhookInsecureTargets`](#webhookinsecuretargets),
  [`OutboundAddressPolicy`](group-12-api-hosting-mapping.md#outboundaddresspolicy),
  [`Result`](group-01-result-error-handling.md#result), [`Error`](group-01-result-error-handling.md#error),
  [`WebhookErrorCodes`](#webhookerrorcodes).
- **Concept**: defense in depth against SSRF, the early layer in front of
  [`WebhookConnectCallback`](#webhookconnectcallback). `[Rubric §11, Security]`.
- **Walkthrough**: `ValidateAsync` computes `allowInsecure`, then refuses any URI failing
  `OutboundAddressPolicy.IsAcceptableTargetUri`. With insecure targets allowed, or an IP-literal host already judged by the policy, it succeeds without
  resolving. Otherwise it resolves the host; any non-cancellation exception becomes a
  refusal. It succeeds only when the answer is non-empty and every address is public. `Refused` is an
  `Error.Validation` with code `WebhookErrorCodes.TargetNotAllowed` on the `Url` field.
- **Why it's built this way**: a validation error tied to `Url` becomes a field-level 400 for the
  operator, where a connect-time refusal would only show later as a failed delivery. Requiring ALL
  addresses public matches the connect callback, which refuses on any non-public address. See
  [ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html) and
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: registered scoped by `AddWebhooks` and called from
  [`WebhookSubscriptionService`](#webhooksubscriptionservice) through its injected
  `IWebhookTargetValidator`; covered by `DnsWebhookTargetValidatorTests.cs`.

### HttpWebhookSender
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/HttpWebhookSender.cs` · Level 4 · class

- **What it is**: the default [`IWebhookSender`](#iwebhooksender): one Standard Webhooks POST through the
  `MMCA.Webhooks` client, signed once per readable secret, mapped to a
  [`WebhookSendOutcome`](#webhooksendoutcome) from the status code or the exception alone; the response
  body is never read.
- **Depends on**: [`IWebhookSender`](#iwebhooksender),
  [`IWebhookSecretProtector`](#iwebhooksecretprotector),
  [`WebhookSignature`](#webhooksignature), [`WebhookDeliveryRequest`](#webhookdeliveryrequest),
  [`WebhookSendOutcome`](#webhooksendoutcome), [`WebhookSendStatus`](#webhooksendstatus),
  [`WebhookSettings`](#webhooksettings), [`WebhookInsecureTargets`](#webhookinsecuretargets),
  [`WebhookTargetRefusedException`](#webhooktargetrefusedexception),
  [`OutboundAddressPolicy`](group-12-api-hosting-mapping.md#outboundaddresspolicy); `IHttpClientFactory`,
  `TimeProvider`.
- **Concept**: outcome classification for an at-least-once delivery. `[Rubric §10, Messaging &
  Integration]` assesses whether a sender tells retryable from terminal failures; this class turns every
  path into one of `Delivered`, `Gone`, `Rejected`, `TransportFailed`, `TargetRefused` or
  `SecretUnreadable`, and never throws for a receiver's behavior.
- **Walkthrough**:
  - Constants: `ClientName = "MMCA.Webhooks"`, `UserAgent = "MMCA-Webhooks/1"`, JSON media type.
  - `SendAsync`: re-applies the scheme rule with the same switch as the
    connect callback, so a stored `http://` row reaching a production host is refused, never sent in
    plaintext. Reads the keys; an empty key list means `SecretUnreadable`, because an unsigned
    delivery is never sent. Stamps a Unix timestamp from `TimeProvider` and joins one
    signature per key with spaces. Builds the POST with the id, timestamp and signature
    headers and the user agent, sends with `ResponseHeadersRead` and
    classifies. Catches map a refusal (bare or as inner exception) to `TargetRefused`, any other
    `HttpRequestException` to `TransportFailed`, and a client timeout (an `OperationCanceledException`
    while the caller's token is still live) to `TransportFailed`.
  - `Classify`: 410 is `Gone`, 2xx is `Delivered`, anything else,
    redirects included, is `Rejected`.
  - `ReadKeys`: current secret first, then any readable previous one;
    an unreadable current secret yields no keys, an unreadable previous one is dropped.
- **Why it's built this way**: signing with every readable secret lets a receiver verify across a secret
  rotation; never reading the body keeps a hostile receiver from streaming data into the host. The
  dev-only switch is shared with the validator and the callback
  ([ADR-122](https://ivanball.github.io/docs/adr/122-dev-only-relaxations-fail-closed.html),
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
- **Where it's used**: registered scoped by `AddWebhooks`, which also configures its named client;
  called by [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler); covered by
  `HttpWebhookSenderTests.cs`.

### WebhookDeliveryLane
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookDeliveryLane.cs` · Level 16 · class (static)

- **What it is**: the dedicated internal-command lane that drains webhook delivery rows
  ([`DeliverWebhookInternalCommand`](#deliverwebhookinternalcommand)) with its own
  [`InternalCommandLaneProcessor`](group-07-persistence-ef-core.md#internalcommandlaneprocessor), never
  the shared loop, so a slow or failing receiver cannot delay the other internal commands.
- **Depends on**: [`InternalCommandLane`](group-07-persistence-ef-core.md#internalcommandlane),
  [`InternalCommandLanes`](group-07-persistence-ef-core.md#internalcommandlanes),
  [`InternalCommandLaneProcessor`](group-07-persistence-ef-core.md#internalcommandlaneprocessor),
  [`InternalCommandProcessor`](group-07-persistence-ef-core.md#internalcommandprocessor),
  [`InternalCommandNameResolver`](group-07-persistence-ef-core.md#internalcommandnameresolver),
  [`InternalCommandsSettings`](group-07-persistence-ef-core.md#internalcommandssettings),
  [`IInternalCommandSignal`](group-07-persistence-ef-core.md#iinternalcommandsignal),
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets),
  [`WebhookSettings`](#webhooksettings).
- **Concept introduced, bulkhead lane over the durable job queue.** `[Rubric §29, Resilience & Business
  Continuity]` assesses failure isolation; webhook receivers are third-party and can be slow or down,
  so they get their own processor (a bulkhead) on top of the internal-command queue of
  [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html). Keying rows
  by subscription means that, within one replica, a failing subscription is cooled down on its own and two
  deliveries to one subscription never run at once. Both guards live in process memory, so two replicas
  can each run a delivery to the same subscription at the same time.
- **Walkthrough**:
  - `LaneName = "webhooks"`, the `lane` metric tag and log value;
    `CommandType` is the stored command name computed from the type.
  - `Create(settings)`: cooldown from `ReceiverCooldownSeconds`, receiver key = `SubscriptionId.ToString("N")`, `MaxConcurrency` from
    `DeliveryConcurrency`, and `BatchStartBudget` from `TimeoutSeconds`.
  - `Register(services, configuration)`: reads both settings sections
    straight from configuration and returns unless `Webhooks:Enabled` and
    `InternalCommands:Enabled` are both true; an existing `InternalCommandLanes` descriptor makes a
    second call a no-op. It registers the lane registry and the processor as a plain
    factory singleton `IHostedService`, commented as needed because `AddHostedService` uses
    `TryAddEnumerable`, which refuses a factory registration.
- **Why it's built this way**: reading configuration directly at registration mirrors how the queue reads
  its own flag, so a disabled feature registers no lane hosted service at all.
  See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: called from `AddWebhooks`; covered by `WebhookDeliveryLaneTests.cs`,
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.SQLServer.Tests/Webhooks/WebhookDeliveryLaneSqlServerTests.cs`
  and `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/InternalCommandLanePostgreSqlTests.cs`.

### WebhookServiceCollectionExtensions
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Webhooks` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs` · Level 17 · class (static, extension block)

- **What it is**: the public DI entry point `services.AddWebhooks(configuration)`, registering settings,
  the subscription store and service, the target validator, the signed sender and its client, the
  secret protector, the DNS resolver, the event catalog, the startup notices and the delivery lane.
- **Depends on**: [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator),
  [`HttpWebhookSender`](#httpwebhooksender),
  [`DataProtectionWebhookSecretProtector`](#dataprotectionwebhooksecretprotector),
  [`SystemWebhookDnsResolver`](#systemwebhookdnsresolver),
  [`WebhookConnectCallback`](#webhookconnectcallback),
  [`WebhookInsecureTargets`](#webhookinsecuretargets),
  [`InsecureWebhookTargetsNoticeService`](#insecurewebhooktargetsnoticeservice),
  [`WebhookDeliveryLane`](#webhookdeliverylane),
  [`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor),
  [`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore),
  [`WebhookSubscriptionService`](#webhooksubscriptionservice),
  [`WebhookEventCatalog`](#webhookeventcatalog), [`WebhookSettings`](#webhooksettings) and
  [`KeyRingPersistenceNoticeExtensions`](group-14-module-system-composition.md#keyringpersistencenoticeextensions);
  `IHttpClientFactory`, `SocketsHttpHandler`, `Microsoft.AspNetCore.DataProtection`.
- **Concept**: an `extension(IServiceCollection)` block as the public DI surface
  ([C# `extension(T)` types](00-primer.md#c-extensiont-types--read-this-once),
  [ADR-106](https://ivanball.github.io/docs/adr/106-extension-members-as-public-di-surface.html)).
  `[Rubric §11, Security]`: the client is locked down in one place. `[Rubric §33, Developer
  Experience]`: the remarks are an adoption checklist.
- **Walkthrough**:
  - Settings bound, data-annotation validated and validated on start ([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)).
  - The table's model contributor: [`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor)
    added as a singleton [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor) through
    `TryAddEnumerable`, inert until `Webhooks:Enabled` and then mapped only on the source
    `Webhooks:DataSourceName` names ([ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)).
  - `TryAdd` registrations, so a host or test can pre-register a replacement: scoped store, service,
    validator and sender; singleton protector, resolver, catalog and `TimeProvider.System`;
    `AddDataProtection()`.
  - `AddKeyRingPersistenceNotice("webhook signing secrets")`: records the signing secrets as
    data kept under the key ring and registers, once however many callers ask, a startup Warning for a
    host running outside Development with no key-ring persistence configured, except on Azure App
    Service, where the notice stays silent
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`).
  - The `MMCA.Webhooks` client: `Timeout` from `TimeoutSeconds`; a `SocketsHttpHandler`
    with no redirects, no proxy, no cookies, `ActivityHeadersPropagator = null` and the
    [`WebhookConnectCallback`](#webhookconnectcallback); every additional handler cleared and all loggers removed.
  - The insecure-targets notice hosted service and
    [`WebhookDeliveryLane.Register`](#webhookdeliverylane).
- **Why it's built this way**: the remarks give the reasons. Calling this alone turns nothing on: with `Webhooks:Enabled` false the fan-out is inert,
  every administration endpoint answers 404 and no context maps the `WebhookSubscriptions` table; turning
  it on also needs `pipeline.AddWebhookDelivery()`, one `AddWebhookEvent<TEvent>(name)` per event, the
  migration on the `Webhooks:DataSourceName` database (`DesignTimeDbContextOptions.EnableWebhooks`), and
  a controller deriving from
  [`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase) granted `webhooks:manage`.
  Clearing host-default handlers makes the internal-command queue the only retry and failure policy
  ([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html) still
  governs the host's other clients), removing loggers keeps target URLs (often carrying a receiver
  token) out of the client's logs, and no `traceparent`/`tracestate`/`baggage` reaches the receiver. A
  multi-replica host needs the shared key ring
  ([ADR-069](https://ivanball.github.io/docs/adr/069-shared-data-protection-key-ring.html));
  the key-ring persistence notice is what flags a non-Development host that has not set one up.
  The remarks also describe how the lane behaves, including `Webhooks:DeliveryConcurrency` (default 4)
  per replica ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
- **Where it's used**: called by the MMCA.Helpdesk web host
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), which turns webhooks on. Nothing in
  `MMCA.Common/Source` calls it, and neither `MMCA.ADC` nor `MMCA.Store` does; exercised by, among
  others, `AddWebhooksTests.cs` and `DependencyInjectionModelContributorTests.cs`.
- **Caveats / not-in-source**: the default of 4 stated in the remarks matches its declaration
  on [`WebhookSettings`](#webhooksettings). The remarks also say the HTTP client trace still records the
  URL path, so a host exporting traces to a shared backend must filter `MMCA.Webhooks` spans itself.

### IDomainEventDispatcher
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IDomainEventDispatcher.cs` · Level 1 · interface

- **What it is**: the dispatch port for in-process domain-event delivery. A single method,
  `DispatchAsync(IEnumerable<IDomainEvent>, CancellationToken)`, takes
  a batch of events and routes each to its registered handlers after an aggregate persists changes,
  and an [`IIntegrationEvent`](#iintegrationevent) also to the handlers of its terminal (upcasted)
  contract.
- **Depends on**: [`IDomainEvent`](#idomainevent) (Level 0).
- **Concept introduced, the dispatcher/handler split for domain events.** `[Rubric §6, CQRS &
  Event-Driven]` assesses whether events are dispatched *after* persistence rather than from inside
  aggregates, and whether handlers are discoverable. The dispatcher is the port half of the pair; the
  handler half is [`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent).
  `[Rubric §1, SOLID]`: the dispatcher depends only on the abstract handler contract (dependency
  inversion), so adding a reaction never edits the dispatcher.
- **Walkthrough**: a one-method port taking a batch rather than a single event. The implementation
  walks the batch in order and resolves each event's handlers as it reaches it, so one throwing
  handler stops the events after it; that is why the save interceptor, the in-process event bus and the
  outbox processor pass one event per call. The runtime implementation is
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) (Level 3), a
  singleton registered by `AddApplication()`, which fans each event out to every registered `IDomainEventHandler<T>` for its exact runtime type and, for integration events, additionally to every
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
  of the event's terminal contract: the integration branch first runs the event through the optional
  [`IEventUpcasterRegistry`](group-05-cqrs-pipeline.md#ieventupcasterregistry), so a retired contract
  reaches the handlers of its current successor; no registry means no upcasting
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`).
- **Why it's built this way**: keeping the contract in `Application` (a port) and the implementation
  behind it follows the Clean Architecture ports-and-adapters split, and the outbox
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)) reuses the *same*
  dispatcher for both the synchronous in-process copy and the background re-dispatch of persisted
  events, so the same handlers run whichever path delivered the event.
- **Where it's used**: the
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor)
  collects the events of the saved aggregates and, once the save (or the surrounding transaction) has
  committed, calls `DispatchAsync` for the local ones, one event at a time through the shared internal
  [`InProcessDispatch`](#inprocessdispatch) helper. With the outbox on, it first writes
  [`OutboxMessage`](#outboxmessage) rows and leaves integration events to the processor; a local event
  whose exact type has no handler in the host gets neither a row nor a dispatch. With the outbox
  off, it dispatches every captured event itself. Only the asynchronous save dispatches in-process: after
  a synchronous `SaveChanges` with the outbox on, the processor delivers the rows. The background
  [`OutboxProcessor`](#outboxprocessor) routes non-integration events through the dispatcher, and
  [`InProcessMessageBus`](#inprocessmessagebus) and [`InProcessEventBus`](#inprocesseventbus) route
  integration events through it, the event bus by way of the same `InProcessDispatch` helper.

### IDomainEventHandler<in TDomainEvent>
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IDomainEventHandler.cs` · Level 1 · interface

- **What it is**: the contract a domain-event reaction implements, with a single
  `HandleAsync(TDomainEvent, CancellationToken)`.
- **Depends on**: [`IDomainEvent`](#idomainevent) (Level 0).
- **Concept**: the handler half of the dispatcher/handler split introduced by
  [`IDomainEventDispatcher`](#idomaineventdispatcher). `IDomainEventHandler<in TDomainEvent>` is
  **contravariant** on `TDomainEvent` (the `in` keyword), constrained
  `where TDomainEvent : IDomainEvent`; contravariance means a handler written against a base
  event type is assignable where a handler for a more derived event is required. Dispatch does not use
  that: the dispatcher resolves handlers for the event's exact runtime type, so a handler registered for
  a base event type is never invoked for a derived one. Implementations are **auto-discovered by the
  module assembly scan** (`ScanModuleApplicationServices<T>`), registered as singletons, and resolved
  from DI during dispatch, so a handler that needs a scoped service opens its own scope.
  `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §5, Vertical Slice]`: a new reaction is a new file
  in the owning module, never an edit to shared dispatch code.
- **Walkthrough**: a one-method port. No handler is atomic with the save that raised its event:
  dispatch starts after the save, or after the commit when a transaction is open, and a handler's
  exception is logged by the dispatch loop rather than surfaced to the code that saved. With the outbox
  on, the event's row stays unprocessed and the processor redelivers it; with the outbox off, nothing
  retries it. Handlers that want their own failure context logged first extend
  [`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent), which logs and then
  lets the exception continue.
- **Where it's used**: resolved and invoked by [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher)
  (Level 3) for every dispatched event; the dispatcher closes this open generic over the concrete
  runtime event type to find the right handlers.

### BaseDomainEvent
> MMCA.Common.Domain · `MMCA.Common.Domain.DomainEvents` · `MMCA.Common.Domain/DomainEvents/BaseDomainEvent.cs` · Level 1 · record class (abstract)

- **What it is**: the abstract base record for every domain event, supplying default values for both
  [`IDomainEvent`](#idomainevent) properties so a concrete event type is a one-liner.
- **Depends on**: [`IDomainEvent`](#idomainevent) (Level 0). No externals beyond `DateTime` and
  `Guid`.
- **Concept introduced, record semantics for domain events.** `[Rubric §6, CQRS & Event-Driven]`
  assesses whether events carry enough context and whether consumers can stay idempotent. Declaring
  the base as a `record class` gives **structural equality** (see the trap in the walkthrough) and
  concise derived types. Two properties are initialized inline at construction.
  `DateOccurred = DateTime.UtcNow` captures *when the business action happened*, not when the event was
  dispatched, a distinction the summary comment draws explicitly. `MessageId = Guid.NewGuid()` mints a
  unique per-instance id at construction time. Because `MessageId` is serialized with the payload it survives
  the outbox to broker to consumer round trip, which is what makes consumer-side deduplication through
  the [`InboxMessage`](#inboxmessage) table reliable (property doc).
- **Walkthrough**: two `init` properties with inline defaults, and nothing else. The type is
  `abstract`, so a consumer must declare a concrete event; derived events add whatever domain payload
  they carry (entity id, state change, and so on) as positional or `init` members. The first
  `<remarks>` block exists to head off a trap: **structural equality is
  not a deduplication mechanism here.** Both `MessageId` and `DateOccurred` default to a fresh value
  per instance, so two logically identical events raised separately are never equal, and anything
  relying on that comparison to spot a duplicate would silently never match. Deduplication is the
  inbox's job ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html)),
  keyed on `MessageId`.
- **Why it's built this way**: inline defaults mean a concrete event record needs zero boilerplate,
  `public sealed record SessionCreated(SessionIdentifierType SessionId) : BaseDomainEvent;` is the
  complete type. Minting `MessageId` at construction rather than at serialization keeps the id stable
  even if the event is serialized more than once, which is the consumer-idempotency half of the
  at-least-once story in
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html). The creation-time
  default on `DateOccurred` is documented as a deliberate domain-modelling choice rather than an
  oversight (second `<remarks>` block): a domain event's occurrence
  instant is by definition the moment the aggregate raises it, so stamping it at construction is the
  correct event-sourcing and audit semantic, and it is intentionally distinct from *infrastructure*
  timestamps that must be deterministically testable (audit fields, notification read-time), which are
  stamped from an injected `TimeProvider`. `[Rubric §14, Testability]` is the tension being resolved
  here, and the comment records that resolving it the other way (threading a clock through every
  aggregate) would not improve the model.
- **Where it's used**: the base of every domain and integration event in MMCA.Common, MMCA.ADC and
  MMCA.Store; subclassed by [`BaseIntegrationEvent`](#baseintegrationevent) and by
  [`EntityChangedEvent<TIdentifierType>`](#entitychangedeventtidentifiertype); it is the generic
  constraint on [`SafeDomainEventHandler<TDomainEvent>`](#safedomaineventhandlertdomainevent)
  (`MMCA.Common.Application/DomainEvents/SafeDomainEventHandler.cs`); instances are captured into
  [`OutboxMessage`](#outboxmessage) rows when the outbox is on (except a local event that no handler in
  the host handles), and routed by
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher).

### IEventBus
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs` · Level 2 · interface

- **What it is**: the abstraction application code publishes [`IIntegrationEvent`](#iintegrationevent)s
  through. Two `PublishAsync` overloads (a single event and a batch), and two `PublishForAsync<TOwner>`
  overloads that also name the entity the event belongs with.
- **Depends on**: [`IIntegrationEvent`](#iintegrationevent) (Level 1).
- **Concept introduced, integration events versus domain events at the publish call site.**
  `[Rubric §6, CQRS & Event-Driven]` assesses reliable events, at-least-once delivery and idempotent
  consumers. A **domain event** is raised *inside* an aggregate, captured by the save-changes
  interceptor and dispatched after that save; an **integration event** is an *intentional signal to
  other bounded contexts* that may cross a service boundary. `IEventBus` is where that distinction
  shows up in a caller's code: you publish an `IIntegrationEvent` and the infrastructure decides how to
  route it. The doc comment is precise: the default [`InProcessEventBus`](#inprocesseventbus) dispatches
  in-process through [`IDomainEventDispatcher`](#idomaineventdispatcher), and persists outbox rows first,
  for at-least-once retry, only when `MessageBus:EnableOutbox` resolves to true, which it does not by
  default for the in-process provider. A broker `MessageBus:Provider` replaces it with
  [`BrokerEventBus`](#brokereventbus), which writes the outbox row for the processor to publish.
- **Walkthrough**: `PublishForAsync<TOwner>` answers a database-per-module problem. The owner-less
  `PublishAsync` writes its row to the one configured outbox source, which in a host with several
  databases needs a second commit. Naming the owner writes the row to the data source that owns
  `TOwner`, in the caller's transaction, so the entity change and its event commit or roll back
  together. Both owner overloads have default interface implementations that ignore the owner and call
  `PublishAsync`, so a hand-written test double keeps compiling; the two framework buses override them.
- **Why it's built this way**: a batch overload beside the single one keeps the batch case one save in
  the implementations, which is exactly the atomicity argument
  [`BrokerEventBus`](#brokereventbus) documents; a loop over the single-event overload would produce
  one save and, on the broker bus, one wake-up per event.
- **Where it's used**: implemented by [`InProcessEventBus`](#inprocesseventbus) (the monolith default)
  and [`BrokerEventBus`](#brokereventbus) (the extracted-service path), both Level 14. ADC and Store
  source calls only `PublishAsync`; MMCA.Helpdesk's `CreateTicketHandler` publishes with
  `PublishForAsync<Ticket>`. Contrast it with
  the transport-agnostic [`IMessageBus`](#imessagebus) that the
  [`OutboxProcessor`](#outboxprocessor) drains through: `IEventBus` is the *producer's* API and writes
  the outbox row when the outbox is on, `IMessageBus` is the *transport's* API and moves the row's
  payload onward.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IIntegrationEventHandler<in TIntegrationEvent>
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Events` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IIntegrationEventHandler.cs` · Level 2 · interface

- **What it is**: the handler contract for *receiving* integration events. One method,
  `HandleAsync(TIntegrationEvent, CancellationToken)`.
- **Depends on**: [`IIntegrationEvent`](#iintegrationevent) (Level 1).
- **Concept**: mirrors [`IDomainEventHandler<in TDomainEvent>`](#idomaineventhandlerin-tdomainevent)
  (Level 1) but for cross-module notifications, and the doc comment contrasts the two directly: a domain-event handler reacts to *intra-module* events, an
  integration-event handler reacts to *cross-module* ones, for example a Sales module handling
  `UserRegistered` from the Identity module. It is contravariant (`in`), constrained
  `where TIntegrationEvent : IIntegrationEvent`. Implementations are auto-discovered by the module
  assembly scan at **singleton** lifetime, and the doc states the consequence plainly: handlers create their
  own DI scopes internally, which is what
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  exists to do for you. `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §7, Microservices Readiness]`:
  a handler written against this contract does not know whether its event arrived in-process or off a
  broker.
- **Where it's used**: implemented by the framework's own
  [`OutputCacheEvictionHandler`](group-12-api-hosting-mapping.md#outputcacheevictionhandler) and
  [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent), and by application handlers in ADC,
  Store and Helpdesk; invoked in-process by
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) (Level 3) and, on the extracted-service path, by
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent), which resolves every
  registered handler for the delivered event and invokes them in order, skipping any handler the inbox
  already records for that message.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### BaseIntegrationEvent
> MMCA.Common.Domain · `MMCA.Common.Domain.DomainEvents` · `MMCA.Common.Domain/DomainEvents/BaseIntegrationEvent.cs` · Level 2 · record class (abstract)

- **What it is**: the abstract base for **integration events**, the events meant to cross module or
  service boundaries. It inherits [`BaseDomainEvent`](#basedomainevent) for outbox-pipeline
  compatibility and implements [`IIntegrationEvent`](#iintegrationevent) so the dispatcher additionally
  routes it to integration-event handlers.
- **Depends on**: [`BaseDomainEvent`](#basedomainevent) (Level 1),
  [`IIntegrationEvent`](#iintegrationevent) (Level 1).
- **Concept introduced, explicit integration-event schema versioning.** This base adds exactly one
  member beyond what it inherits: `public virtual int SchemaVersion => 1;`. `[Rubric §9, API & Contract Design]`
  assesses whether contracts evolve without silently breaking consumers, and an integration event *is*
  a wire contract the moment it crosses a service boundary. The version is serialized with the
  payload, so a consumer has an explicit signal to branch or upcast on. The doc comment states the
  discipline precisely: additive or optional field changes
  keep the same version, while a **breaking** change (a renamed, removed, or retyped field) requires a
  *new* event type (for example `FooV2`) plus a consumer-side upcaster, never a silent reshape of an
  existing type. Concrete events bump it by overriding (`public override int SchemaVersion => 2;`).
  `[Rubric §6, CQRS & Event-Driven]`: the dual inheritance is the routing mechanism.
  `BaseDomainEvent` supplies `DateOccurred` and `MessageId`, so the outbox and inbox machinery (which
  operates on `IDomainEvent`) treats integration events uniformly, while the `IIntegrationEvent`
  marker is what makes
  [`DomainEventDispatcher`](group-03-querying-specifications.md#domaineventdispatcher) fan the event out
  to `IIntegrationEventHandler<T>` as well.
- **Concept introduced, the upcaster is a registration, not a convention.** The second doc paragraph
  spells out the migration mechanics from [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html). The owning
  module registers `services.AddEventUpcaster<FooV1, FooV2, FooUpcaster>()`, and a host that also
  still receives the retired contract over a broker adds
  `x.RegisterUpcastedIntegrationEventConsumer<FooV1>()` beside its plain
  `x.RegisterIntegrationEventConsumer<FooV2>()`, both members of
  [`IBrokerConsumerBuilder`](group-14-module-system-composition.md#ibrokerconsumerbuilder). Handlers are then written once, against the newest
  contract only. The framework preserves `MessageId` and `DateOccurred` across every hop, so inbox
  deduplication is unaffected by an upcast, and a fitness function requires the upcast *target* to
  declare a strictly higher `SchemaVersion` than its source. That last rule is what keeps the version
  number from being decorative. `[Rubric §15, Best Practices & Code Quality]`: the handler set never has to grow a
  branch per historical contract shape.
- **Why it's built this way**: declaring `SchemaVersion` **virtual with a default** keeps *adding* the
  member a non-breaking change, so every pre-existing event implicitly stays v1 with no edits. See
  [ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html) for the
  versioning policy, [ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)
  for the upcaster registration contract, and
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) for why integration
  events ride the same outbox as ordinary domain events.
- **Where it's used**: base of the framework's own
  [`OutputCacheEvictionRequested`](#outputcacheevictionrequested) and of every cross-module event in
  the apps (for example ADC's `SpeakerLinkedToUser`, `SpeakerUnlinkedFromUser`, `UserRegistered`, and
  Store's `ProductVariantChanged`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### EntityChangedEvent<TIdentifierType>
> MMCA.Common.Domain · `MMCA.Common.Domain.DomainEvents` · `MMCA.Common.Domain/DomainEvents/EntityChangedEvent.cs` · Level 2 · record (abstract)

- **What it is**: the **standardized CRUD lifecycle event base**. Instead of separate `Created`,
  `Updated`, and `Deleted` events per entity, one event type carries the `State`
  ([`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate)) and the affected
  `EntityId`. Handlers filter on `State` to decide which transitions they care about.
- **Depends on**: [`BaseDomainEvent`](#basedomainevent) (Level 1),
  [`DomainEntityState`](group-02-domain-building-blocks.md#domainentitystate) (Level 0).
- **Concept introduced, consolidated lifecycle events.** `[Rubric §6, CQRS & Event-Driven]`: one
  event type per entity avoids a proliferation of near-identical event classes while still carrying
  enough context to act on. The doc comment
  draws the boundary clearly: derive **one** record per entity and raise it with
  `DomainEntityState.Added` from factory methods, `DomainEntityState.Updated` from mutation methods,
  and `DomainEntityState.Deleted` from `Delete()`; reserve a *named* event (for example `OrderPaid`,
  `ShoppingCartCheckedOut`), inheriting [`BaseDomainEvent`](#basedomainevent) directly, for business
  state-machine transitions with unique payloads.
  `[Rubric §15, Best Practices & Code Quality]` assesses change-amplification cost: collapsing three CRUD events into
  one keeps the event surface small, so adding an entity adds one record rather than three.
- **Walkthrough**: a primary-constructor record with two positional
  parameters, `State` of type `DomainEntityState` and `EntityId` of type
  `TIdentifierType`. The `where TIdentifierType : notnull` constraint keeps a nullable identifier type
  out of the event. The `abstract` modifier forces consumers to derive a concrete record (for example
  `CategoryChanged : EntityChangedEvent<ConferenceCategoryIdentifierType>`), which may add extra
  payload of its own (`CategoryChanged` adds the `Title`). The identifier types themselves come from the module-level `global using` alias
  convention (see the primer's conventions section).
- **Where it's used**: the base of the generic CRUD events in MMCA.ADC such as `CategoryChanged`,
  `EventChanged`, `QuestionChanged`, `SessionChanged`, and `SpeakerChanged`, and in MMCA.Store and
  MMCA.Helpdesk (for example `OrderChanged` and `TicketChanged`).

### IMessageBus
> MMCA.Common.Application · `MMCA.Common.Application.Messaging` · `MMCA.Common.Application/Messaging/IMessageBus.cs` · Level 2 · interface

- **What it is**: the **transport-agnostic** abstraction for publishing integration events across
  module or service boundaries. Two `PublishAsync` overloads, single event and batch.
- **Depends on**: [`IIntegrationEvent`](#iintegrationevent) (Level 1). Nothing else, which is the
  point: this file has one `using` and it is a Domain namespace.
- **Concept introduced, a transport-agnostic message bus for microservices readiness.**
  `[Rubric §7, Microservices Readiness]` assesses whether the transport is a swappable boundary and
  whether the business layers stay free of transport coupling. The doc comment
  enumerates both implementations explicitly: [`InProcessMessageBus`](#inprocessmessagebus) dispatches
  synchronously through the existing [`IDomainEventDispatcher`](#idomaineventdispatcher) path for the
  modular-monolith deployment, and [`BrokerMessageBus`](#brokermessagebus)
  publishes through the selected framework broker transport (an
  [`IBrokerTransport`](group-14-module-system-composition.md#ibrokertransport)): the built-in RabbitMQ and
  PostgreSQL transports, or one an adapter package registers such as Azure Service Bus or Amazon SQS,
  for the extracted-service mode. The same comment records why
  transactional-outbox semantics survive the swap: [`OutboxProcessor`](#outboxprocessor) drains
  [`OutboxMessage`](#outboxmessage) entries *through whichever bus is registered*, so with the
  broker bus they reach the broker. It is also explicit that the processor
  only drains persisted rows through it and never writes the outbox itself, so application code
  publishes through [`IEventBus`](#ieventbus) (which writes the outbox row whenever the outbox is
  enabled, always under a broker provider) rather than depending on `IMessageBus` or on a
  transport-specific client. `[Rubric §3, Clean Architecture]`: the interface
  lives in `Application` and both implementations live in `Infrastructure`, so the dependency arrow
  points inward.
- **Why it's built this way**: transport belongs at the edge
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html),
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). The *same*
  application code that published through [`IEventBus`](#ieventbus) in the monolith keeps working when
  the module is extracted and `BrokerMessageBus` is swapped in; what changes is the host, which calls
  `AddBrokerMessaging` with the events it consumes and sets `MessageBus:Provider`
  ([`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings)).
  `Application`, `Domain`, and `Shared` must never reference a broker client directly (RabbitMQ,
  Azure Service Bus, Amazon SQS and SNS, and MassTransit, which is banned outright) or the gRPC and
  Protobuf runtime, and the architecture transport-boundary rule enforces exactly that
  (`MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.Transport.cs`, run by
  `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`).
  The **MassTransit ban** is a separate constraint enforced by the dependency-version fitness test,
  which fails the build on any `MassTransit*` PackageVersion
  (`MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs`,
  [ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html)).
- **Where it's used**: implemented by [`InProcessMessageBus`](#inprocessmessagebus), the default
  scoped registration (`MMCA.Common.Infrastructure/DependencyInjection.cs`, with the rationale in a
  comment beside it), and by [`BrokerMessageBus`](#brokermessagebus), which
  `Replace`s that registration inside `AddBrokerMessaging`
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). At runtime the background
  [`OutboxProcessor`](#outboxprocessor) resolves it from each row's service scope and publishes every
  integration-event row it drains through it, inside the broker-publish resilience pipeline
  (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IWebhookSecretProtector
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Subscriptions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSecretProtector.cs` · Level 3 · interface

- **What it is**: the port that protects a webhook signing secret at rest and recovers it for
  signing. Two members: `string Protect(string secret)` and
  `Result<string> Unprotect(string protectedSecret)`.
- **Depends on**: [`Result`](group-01-result-error-handling.md#result) from
  `MMCA.Common.Shared.Abstractions`; nothing else.
- **Concept introduced, a secret that is stored protected and recovered without throwing.**
  `[Rubric §11, Security]` assesses how secrets are held at rest and whether a key failure degrades
  safely. Here the subscription row only ever stores the protected form, and the read side is a
  `Result`, not an exception: the doc on `Unprotect` says it "never throws" and answers
  `Webhooks.SecretUnreadable` instead. The interface doc names the operational consequence: the default
  sits on the host's data-protection key ring, so a multi-replica host needs the shared key ring of
  [ADR-069](https://ivanball.github.io/docs/adr/069-shared-data-protection-key-ring.html), or one
  replica cannot read a secret another replica wrote.
- **Walkthrough**: `Protect` is synchronous and returns the stored form. `Unprotect` returns the
  plaintext on success. The default
  [`DataProtectionWebhookSecretProtector`](#dataprotectionwebhooksecretprotector)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DataProtectionWebhookSecretProtector.cs`)
  creates one `IDataProtector` under the fixed purpose `MMCA.Common.Webhooks.Secret.v1`, which its
  comment marks as part of the stored format, so it never changes, and answers a blank input as
  unreadable before trying to decrypt.
- **Why it's built this way**: an unreadable secret is an expected runtime condition (a replica
  without the shared key ring, a key ring lost on redeploy), so modelling it as a `Result` lets the sender fail
  one delivery cleanly rather than crash the delivery pipeline.
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html) records
  the split: an unreadable current secret means nothing is sent, an unreadable previous secret is
  dropped from the signature set.
- **Where it's used**: registered as a singleton by `AddWebhooks(configuration)`
  ([`WebhookServiceCollectionExtensions`](#webhookservicecollectionextensions)); `Protect` is called by
  [`WebhookSubscriptionService`](#webhooksubscriptionservice) at create and rotate, and `Unprotect` by
  [`HttpWebhookSender`](#httpwebhooksender) for each stored secret it signs with.

### IWebhookSubscriptionService
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Subscriptions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionService.cs` · Level 3 · interface

- **What it is**: the administration API behind the webhook-subscription endpoints: two read-only
  properties and seven `Result`-returning operations, always scoped to the caller's tenant.
- **Depends on**: the Result pattern (`MMCA.Common.Shared.Abstractions`), and the wire contracts in
  `MMCA.Common.Shared.Webhooks`:
  [`CreateWebhookSubscriptionRequest`](#createwebhooksubscriptionrequest),
  [`UpdateWebhookSubscriptionRequest`](#updatewebhooksubscriptionrequest),
  [`WebhookSubscriptionResponse`](#webhooksubscriptionresponse), and
  [`WebhookSubscriptionSecretResponse`](#webhooksubscriptionsecretresponse).
- **Concept introduced, a show-once secret in the contract shape.** `[Rubric §9, API & Contract
  Design]` assesses whether a contract makes misuse hard. The return types do that here: only
  `CreateAsync` and `RotateSecretAsync` return a `WebhookSubscriptionSecretResponse`; every other
  operation that returns a subscription returns the secretless `WebhookSubscriptionResponse`, so no read
  path can leak the signing secret. `[Rubric §11, Security]`: the interface doc fixes the tenancy rule,
  an id belonging to another tenant or to a deleted row answers
  `Webhooks.NotFound`, so a caller cannot probe for another tenant's subscriptions.
- **Walkthrough**
  - `IsEnabled` reports whether outbound webhooks are on in this
    host; `EventTypes` lists the event types the host publishes.
  - `ListAsync` returns the caller's subscriptions without
    secrets.
  - `CreateAsync` and `UpdateAsync` take the request records; update replaces target,
    description and event types.
  - `RotateSecretAsync` issues a new secret while the previous one keeps signing for the configured
    grace period.
  - `DisableAsync`, `EnableAsync`, and `DeleteAsync`; delete is a soft delete and returns a bare `Result`.
- **Why it's built this way**: keeping the operations behind an Application port lets the API layer
  stay a thin adapter (`[Rubric §3, Clean Architecture]`), and the `IsEnabled` flag lets one
  controller base ship in every host and simply answer not-found where webhooks are off
  ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
- **Where it's used**: implemented by [`WebhookSubscriptionService`](#webhooksubscriptionservice),
  registered scoped
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`);
  consumed by [`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase), which
  resolves it optionally from the request services and treats it as absent unless `IsEnabled` is true
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`).

### IWebhookTargetValidator
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Subscriptions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookTargetValidator.cs` · Level 3 · interface

- **What it is**: the port that decides whether a webhook target URL may be stored. One method,
  `Task<Result> ValidateAsync(Uri target, CancellationToken)`, which answers success or
  `Webhooks.TargetNotAllowed`.
- **Depends on**: the Result pattern (`MMCA.Common.Shared.Abstractions`);
  `System.Uri`.
- **Concept introduced, save-time SSRF feedback versus the connect-time guarantee.**
  `[Rubric §11, Security]` assesses defences against server-side request forgery, where a stored URL
  makes the server call into its own network. The interface doc states the policy and its limit: https
  only, no local host, every address the host resolves to must be public (unless insecure targets are allowed in Development), and the connect-time check of
  the delivery client "stays authoritative". This validator is early feedback for the person
  registering the target; it cannot be the guarantee, because DNS can answer differently at delivery
  time. The connect-time half is [`WebhookConnectCallback`](#webhookconnectcallback).
- **Walkthrough**: a one-method async port. It is async because the default
  [`DnsWebhookTargetValidator`](#dnswebhooktargetvalidator)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DnsWebhookTargetValidator.cs`)
  resolves the host through [`IWebhookDnsResolver`](#iwebhookdnsresolver) before judging the
  addresses.
- **Why it's built this way**: putting the check behind a port keeps DNS out of the Application layer
  (`[Rubric §3, Clean Architecture]`) and lets tests substitute a fixed answer
  (`[Rubric §14, Testability]`). See
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html) for why
  the policy is checked where the socket opens as well.
- **Where it's used**: registered scoped
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`);
  called by [`WebhookSubscriptionService`](#webhooksubscriptionservice) on create and update
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/WebhookSubscriptionService.cs`).

### OutputCacheEvictionRequested
> MMCA.Common.Domain · `MMCA.Common.Domain.IntegrationEvents` · `MMCA.Common.Domain/IntegrationEvents/OutputCacheEvictionRequested.cs` · Level 3 · record class (public sealed)

- **What it is**: the framework's own integration event, a cross-service request to evict output-cache
  entries carrying the given tags. It is published by the service that owns the data, through the
  outbox like any other integration event, and consumed by every host that serves output-cached
  responses built from that data.
- **Depends on**: [`BaseIntegrationEvent`](#baseintegrationevent) (Level 2), and through it
  [`IIntegrationEvent`](#iintegrationevent) and [`IDomainEvent`](#idomainevent);
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) (Level 0). The only
  BCL type in its payload is `IReadOnlyList<string>`.
- **Concept introduced, a framework-shipped event contract, and why a per-host cache needs a
  fan-out.** `[Rubric §12, Performance & Scalability]` (cache correctness under scale-out),
  `[Rubric §9, API & Contract Design]` (wire contracts and their versioning), and
  `[Rubric §6, CQRS & Event-Driven]`. The doc comment states the problem precisely: ASP.NET Core's
  output cache is per host, because `IOutputCacheStore` is a local store, so a write in the owning service leaves a stale cached
  response sitting in front of every OTHER replica and every other service until its TTL expires.
  Broadcasting the eviction turns a per-process concern into a fan-out one message wide. The fan-out is per service: the replicas of one service share a queue, so one of them consumes each message, and the others see the eviction only when the output cache is backed by Redis (`UseRedisOutputCaching`). Note that
  this is a *framework* event, not an application one: the events fitness rule records that
  framework-shipped integration events are the framework's own contract, gated by its conventions and
  public API baseline, so consumer residency rules and frozen snapshots neither police nor churn on
  them
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Contracts/ArchitectureRules.Events.cs`).
- **Walkthrough**: the type carries one member and one attribute.
  `[EventName("Common.OutputCacheEvictionRequested.v1")]` pins the stable wire and storage identity,
  which is what the outbox writes and what [`EventNameResolver`](#eventnameresolver) reverse-resolves, so
  the CLR type can be renamed without orphaning outbox rows. `Tags` is an
  `IReadOnlyList<string>` defaulted to `[]`, holding the output-cache tags to evict exactly as the producing host spelled them in its
  `[OutputCache(Tags = ...)]` or policy registration. Defaulting rather than marking it `required` is
  deliberate and documented: a message that arrives without
  the field deserializes into a harmless no-op instead of faulting the consumer and dead-lettering.
  `SchemaVersion` is inherited at `1` from [`BaseIntegrationEvent`](#baseintegrationevent).
- **Why it's built this way**: the doc calls it a **frozen-contract candidate**. The wire shape is
  deliberately minimal, a tag list and nothing else, because every host that consumes it must be able to deserialize it forever. Any change
  is therefore a versioning decision
  ([ADR-010](https://ivanball.github.io/docs/adr/010-integration-event-schema-versioning.html)):
  additive optional fields keep `SchemaVersion` at 1, while a rename, removal, or retype requires a
  new event type plus a registered upcaster
  (`services.AddEventUpcaster<OutputCacheEvictionRequested, OutputCacheEvictionRequestedV2, ...>()`)
  and a `RegisterUpcastedIntegrationEventConsumer<OutputCacheEvictionRequested>()` on every host still
  receiving the old contract until the queues drain
  ([ADR-090](https://ivanball.github.io/docs/adr/090-event-upcaster-registration.html)). Riding the
  ordinary outbox path ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html))
  means the eviction inherits the same at-least-once guarantee as any business event, and a duplicate
  eviction is harmless by nature, which is why this event needs no special idempotency handling.
- **Where it's used**: consumed by
  [`OutputCacheEvictionHandler`](group-12-api-hosting-mapping.md#outputcacheevictionhandler)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionHandler.cs`),
  registered by `AddOutputCacheEvictionHandler`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Caching/OutputCacheEvictionExtensions.cs`); its
  broker consumer is wired by the named shorthand `RegisterOutputCacheEvictionConsumer` on
  [`IntegrationEventConsumerExtensions`](#integrationeventconsumerextensions)
  (`MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs`). It is
  published in ADC by
  [`BookmarkCacheEvictionProcessor`](group-22-engagement-module.md#bookmarkcacheevictionprocessor), which
  paces the evictions that
  [`UserSessionBookmarkCacheEvictionHandler`](group-22-engagement-module.md#usersessionbookmarkcacheevictionhandler)
  only flags, and by Conference's
  [`UserRegisteredHandler`](group-18-conference-application.md#userregisteredhandler) and
  [`UserDeletedSpeakerErasureHandler`](group-18-conference-application.md#userdeletedspeakererasurehandler)
  for the speakers tag; in Store, Catalog's `CustomerErasedHandler` publishes it for the products tag.

### IWebhookSubscriptionStore
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Subscriptions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/IWebhookSubscriptionStore.cs` · Level 5 · interface

- **What it is**: the persistence port for [`WebhookSubscription`](#webhooksubscription) rows, with
  four reads and three writes, every read filtered by tenant.
- **Depends on**: [`WebhookSubscription`](#webhooksubscription) (Level 4, `MMCA.Common.Domain.Webhooks`).
- **Concept introduced, an explicit tenant argument instead of an ambient filter.**
  `[Rubric §11, Security]` and `[Rubric §8, Data Architecture]` both look at how tenant isolation is
  enforced. Every read takes `string? tenantId`, and the interface doc fixes the semantics: reads filter
  by tenant, a `null` tenant matches only untenanted rows, and a soft-deleted row is never returned. Passing the tenant explicitly, rather than relying on
  the tenant-entity marker, is what lets webhooks work in a host that never resolves a tenant
  ([ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html)).
- **Walkthrough**
  - `ListAsync` lists the tenant's subscriptions for the admin API;
    `ListEnabledAsync` lists only enabled ones, for the fan-out.
  - `FindAsync` returns one row tracked for an update, or `null`.
  - `CountAsync` counts non-deleted rows, which backs the
    per-tenant limit.
  - `AddAsync` adds and saves; `SaveAsync` saves an administrative change to a row from `FindAsync`.
  - `RecordOutcomeAsync` saves a delivery's last-outcome columns
    and never throws on a concurrency conflict, because a concurrent admin change or another delivery
    outcome has already moved the row.
    `[Rubric §29, Resilience & Business Continuity]`: a lost last-outcome stamp is dropped, not allowed to
    fail a delivery that already happened. An outcome that disables the subscription (the endpoint
    answered `410 Gone`) is not dropped: the contract asks for it to be applied again to the row as the
    other writer left it, while that row still exists and still targets the same URL.
- **Why it's built this way**: separating `SaveAsync` from `RecordOutcomeAsync` gives the two writers
  different conflict policies: strict for an operator's change, best-effort for delivery bookkeeping,
  with the 410 disable retried.
- **Where it's used**: implemented by [`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Webhooks/EFWebhookSubscriptionStore.cs`),
  registered scoped
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`).
  Consumed by [`WebhookSubscriptionService`](#webhooksubscriptionservice), by
  [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) through `ListEnabledAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookFanOutHandler.cs`),
  and by [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler) through
  `FindAsync` and `RecordOutcomeAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs`).
  [`WebhookRegistrationValidator`](#webhookregistrationvalidator) fails startup when delivery is registered without a store
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs`),
  the fail-fast contract of
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html).

### WebhookSubscriptionService
> MMCA.Common.Application · `MMCA.Common.Application.Webhooks.Subscriptions` · `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/WebhookSubscriptionService.cs` · Level 6 · class (public sealed)

- **What it is**: the default [`IWebhookSubscriptionService`](#iwebhooksubscriptionservice). It
  validates a subscription definition, enforces the per-tenant limit, checks the target, generates and
  protects the signing secret, and drives the [`WebhookSubscription`](#webhooksubscription) entity's own
  methods for every change.
- **Depends on**: [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore),
  [`IWebhookTargetValidator`](#iwebhooktargetvalidator),
  [`IWebhookSecretProtector`](#iwebhooksecretprotector),
  [`WebhookEventCatalog`](#webhookeventcatalog), `ITenantContext`,
  `IOptions<`[`WebhookSettings`](#webhooksettings)`>`, and `TimeProvider`, all through the primary
  constructor; also [`WebhookSignature`](#webhooksignature)
  and [`WebhookErrorCodes`](#webhookerrorcodes).
- **Concept, cheap checks before expensive ones, domain rules in the aggregate.** The class doc lists
  the contract: caller's tenant only, event types are `"*"` or registered in the catalog, targets pass the validator, and a new secret is generated, stored
  only protected, and returned once. It adds that a definition is checked whole before the tenant's
  subscriptions are counted and before the host is resolved, so an invalid request is a validation
  failure (400) even at the limit, not a 409. `[Rubric §4, DDD]`: the service owns cross-cutting checks
  (catalog, tenant limit, DNS) while the aggregate's `Create`, `Update`, `RotateSecret`, `Disable`,
  `Enable`, and `Delete` own the entity invariants. `[Rubric §11, Security]`: the plaintext secret
  exists only in the returned response; the row receives `secretProtector.Protect(secret)`.
- **Walkthrough**
  - `IsEnabled` maps `settings.Value.Enabled`; `EventTypes` maps
    the catalog. `UtcNow` reads the injected `TimeProvider`, so disable and rotation instants are testable
    (`[Rubric §14, Testability]`).
  - `ListAsync` reads the tenant's rows and maps each through
    `ToResponse`, which never copies a secret.
  - `CreateAsync` runs in a fixed order. A missing `eventTypes` member binds `null` and is treated as
    empty so the domain answers `EventTypesRequired`. `CheckDefinition` runs first, then the tenant count against `MaxSubscriptionsPerTenant` with a `Webhooks.LimitReached` conflict
    (default 25, range 1 to 500), then the DNS target check. The secret comes from
    `WebhookSignature.GenerateSecret()`, and the aggregate's `Create` runs last, with the protected form;
    it runs the same definition rules again and adds the secret check. The row is then saved and returned
    with the plaintext once.
  - `UpdateAsync` finds the caller's own row, re-runs the
    definition and target checks, calls `subscription.Update` and saves. It does
    not re-check the limit, because an update does not add a row.
  - `RotateSecretAsync` protects a fresh secret and hands the
    aggregate the previous-secret expiry `UtcNow.AddHours(PreviousSecretGraceHours)`
    (default 24, range 0 to 168).
  - `DisableAsync` and `EnableAsync` go through the shared
    `ChangeAsync` helper; `DeleteAsync` returns the aggregate's own `Delete()` failure unchanged.
  - `FindOwnAsync` passes the caller's `TenantId` to the store and
    also drops a soft-deleted row, so every not-found case,
    including another tenant's id, collapses to the one `Webhooks.NotFound` error the private
    `NotFound` helper builds.
  - `CheckDefinition` collects errors rather than stopping at the
    first. It starts from the aggregate's own rules, through the internal
    `WebhookSubscription.ValidateDefinition` (URL shape and length, description length, missing or too
    many event types), then reports every event type that
    is neither `WebhookSubscription.AllEventTypes` nor in the catalog, de-duplicated, in
    one `EventTypeUnknown` error.
  - `ValidateTargetAsync` builds the absolute `Uri` only
    after `CheckDefinition` has proved it parses.
- **Why it's built this way**: running the database count and the DNS lookup only after
  `CheckDefinition` keeps an invalid definition from costing a count query or a network
  call, and collapsing every
  ownership miss into one error keeps tenant boundaries opaque.
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html) covers
  the rotation window and the show-once secret.
- **Where it's used**: registered scoped as `IWebhookSubscriptionService`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`)
  and reached through [`WebhookSubscriptionsControllerBase`](#webhooksubscriptionscontrollerbase).
- **Caveats / not-in-source**: the tenant limit is a count followed by an insert with no lock between
  them, so concurrent creates can exceed it; ADR-142
  records it as a soft limit.

### InProcessMessageBus
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Messaging` · `MMCA.Common.Infrastructure/Messaging/InProcessMessageBus.cs` · Level 3 · class (public sealed)

- **What it is**: the [`IMessageBus`](#imessagebus) implementation for the modular-monolith and
  integration-test case. It dispatches integration events synchronously through the in-process
  [`IDomainEventDispatcher`](#idomaineventdispatcher), and it is the default registration when no
  broker is configured.
- **Depends on**: [`IDomainEventDispatcher`](#idomaineventdispatcher) (Level 1),
  [`IMessageBus`](#imessagebus) (Level 2), [`IIntegrationEvent`](#iintegrationevent) (Level 1). No
  externals at all.
- **Concept reinforced, same interface, different transport.** `[Rubric §7, Microservices Readiness]`:
  the [`OutboxProcessor`](#outboxprocessor) publishes through [`IMessageBus`](#imessagebus) and never
  learns whether the events leave the process. Going distributed swaps two registrations on the publish
  path, both inside `AddBrokerMessaging`: this class for [`BrokerMessageBus`](#brokermessagebus), and
  [`InProcessEventBus`](#inprocesseventbus) for [`BrokerEventBus`](#brokereventbus).
- **Walkthrough**: both overloads
  null-guard and then forward straight to `domainEventDispatcher.DispatchAsync([integrationEvent], ...)`
  and `DispatchAsync(integrationEvents, ...)`. Neither is `async`; both return the dispatcher's task
  directly, so there is no extra state machine on this path. No outbox write happens here: the doc
  comment is explicit that this bus is the transport the
  [`OutboxProcessor`](#outboxprocessor) drains *already-persisted* entries through, not an application
  publish API. It is the in-process counterpart of [`BrokerMessageBus`](#brokermessagebus), not a
  "persist and dispatch" bus. Application code publishes integration events through
  [`IEventBus`](#ieventbus) instead.
- **Why it's built this way**: keeping the monolith path a single synchronous dispatcher call means
  integration tests need no broker container and the common (monolith) deployment pays no broker
  latency. When the outbox is enabled, the [`OutboxProcessor`](#outboxprocessor) still supplies the
  at-least-once safety net around this bus, because the processor is what invokes it.
- **Where it's used**: registered as the default scoped `IMessageBus` in `AddServices`
  (`MMCA.Common.Infrastructure/DependencyInjection.cs`), and therefore the bus resolved by
  [`OutboxProcessor`](#outboxprocessor) in monolith mode
  (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`). It is replaced by
  [`BrokerMessageBus`](#brokermessagebus) in broker-mode service hosts
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### IntegrationEventConsumerExtensions
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Messaging.Consumers` | `MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumerExtensions.cs` | Level 4 | class (public static)

- **What it is**: a C# `extension(IBrokerConsumerBuilder)` block that adds
  one named registration shorthand, `RegisterOutputCacheEvictionConsumer()`, to
  [`IBrokerConsumerBuilder`](group-14-module-system-composition.md#ibrokerconsumerbuilder), the builder
  the `configureConsumers` callback of `AddBrokerMessaging` receives (class doc). The generic `RegisterIntegrationEventConsumer<TEvent>()`
  and `RegisterUpcastedIntegrationEventConsumer<TEvent>()` are members of that interface itself, not of
  this class.
- **Depends on**: [`IBrokerConsumerBuilder`](group-14-module-system-composition.md#ibrokerconsumerbuilder),
  [`OutputCacheEvictionRequested`](#outputcacheevictionrequested). No external messaging library.
- **Concept reinforced, `extension(T)` members as registration sugar.** The `extension(T)` syntax is the
  workspace-wide DI-registration idiom (see the primer's conventions section). `[Rubric §7, Microservices
  Readiness]`: a host declares what it consumes by event type and never names the consumer class the
  receive pipeline resolves, so the registration call site stays decoupled from the concrete consumer.
- **Walkthrough**: `RegisterOutputCacheEvictionConsumer()`
  null-guards the builder and returns
  `builder.RegisterIntegrationEventConsumer<OutputCacheEvictionRequested>()`, so it chains like the interface members. It exists purely
  so the wiring reads as an intention rather than a type argument, and its doc pairs it with
  `services.AddOutputCacheEvictionHandler()` from MMCA.Common.API (see
  [`OutputCacheEvictionExtensions`](group-12-api-hosting-mapping.md#outputcacheevictionextensions)): subscribing without the handler is
  harmless but pointless, because the messages complete with a "no handler registered" log and nothing
  is evicted.
- **Why it's built this way**: there is one queue per host and no per-consumer endpoint configuration,
  and a consumer that exhausts its retries is dead-lettered, logged and counted (`broker.fault.count`)
  by the framework's receive pipeline, so no separate fault consumer and no fault opt-out parameter
  exist to register (the `IBrokerConsumerBuilder` doc). That leaves this class with nothing to hide but
  a type argument. The transport-boundary fitness rule keeps Domain, Application and Shared off the
  broker client libraries (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`; [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html), [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).
- **Where it's used**: inside a host's `configureConsumers` callback, which `AddBrokerMessaging` invokes
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). The ADC Conference service calls it in
  [`ConferenceBrokerConsumers`](group-20-conference-api-grpc.md#conferencebrokerconsumers)`.Register`,
  which its `Program.cs` passes to `AddBrokerMessaging`, and the MMCA.Store Catalog service calls it in
  its own `CatalogBrokerConsumers`. Both hosts also call `AddOutputCacheEvictionHandler()`.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### WebhookSubscription
> MMCA.Common.Domain | `MMCA.Common.Domain.Webhooks` | `MMCA.Common.Domain/Webhooks/WebhookSubscription.cs` | Level 4 | class (public sealed)

- **What it is**: one outbound webhook subscription, an auditable entity keyed by `Guid` that names a
  target URL receiving a signed POST for every published integration event whose webhook type it lists,
  or every type through the constant `AllEventTypes = "*"` (class doc).
- **Depends on**: [`AuditableBaseEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditablebaseentitytidentifiertype), [`Result`](group-01-result-error-handling.md#result) and
  [`Error`](group-01-result-error-handling.md#error) for the factory and update; BCL `Uri` for URL
  validation.
- **Concept reinforced, the entity factory returns `Result<T>` and guards its own invariants.** The
  Result pattern is taught in the primer. `[Rubric §4, DDD]` assesses whether invariants live on the
  entity: here every property it declares has a private setter, the constructor is
  private, and both `Create` and `Update` run the same
  `ValidateDefinition` so a subscription can never hold an invalid URL or event list.
  `[Rubric §11, Security]`: the signing secret is only ever held protected (`ProtectedSecret`); the plaintext is returned once, at create or rotate (class doc).
- **Walkthrough**
  - Column widths and limits as public constants: `UrlMaxLength` 2048,
    `DescriptionMaxLength` 200, `EventTypesMaxLength` 2048, `MaxEventTypes` 20,
    `ProtectedSecretMaxLength` 1024, `TenantIdMaxLength` 64, `LastFailureMaxLength` 500. The EF mapping
    reads these rather than repeating the numbers (see
    [`WebhookSubscriptionModelBuilderExtensions`](#webhooksubscriptionmodelbuilderextensions)).
  - `Create(url, description, eventTypes, tenantId, protectedSecret)`
    collects the definition errors, adds `Webhooks.SecretRequired` for a
    blank secret, returns every error at once, and otherwise builds the entity with `Id = Guid.NewGuid()`.
  - `Update(url, description, eventTypes)` re-validates and replaces only
    the URL, description and event types; a failure leaves the subscription unchanged, and secrets and
    outcome columns are kept.
  - `ValidateDefinition`: `Webhooks.UrlInvalid` unless `IsValidUrl` holds, which demands an absolute `https` or `http` URL of at most 2048
    characters with no user info and no fragment; the description is
    trimmed, blank becoming `null`, and over 200 characters yields `Webhooks.DescriptionTooLong`; an empty or blank-containing event list yields
    `Webhooks.EventTypesRequired`; the types are trimmed, de-duplicated
    and ordinal-sorted before joining with `,`, and more than 20 types
    or a joined string over 2048 characters yields `Webhooks.TooManyEventTypes`. The normalization makes the stored column canonical, so two
    subscriptions listing the same types store the same string. The method `Create` and `Update` call is
    private; a second, `internal` overload returns only the errors, so
    [`WebhookSubscriptionService`](#webhooksubscriptionservice) can refuse a bad request before its count
    and its name lookup.
  - Reads: `IsEnabled()` is `DisabledOn is null`; `GetEventTypes()` splits
    the column; `Subscribes(eventType)` matches the type or `"*"`
    ordinally.
  - Secret rotation: `RotateSecret` throws on a blank secret, then moves the current one to `PreviousProtectedSecret`, records its
    expiry and installs the new one; `GetSigningSecrets(utcNow)`
    returns the current secret first, then the previous one while `utcNow` is before its expiry, so a receiver can switch without dropping deliveries.
  - State and outcome: `Disable` keeps the first disable instant (`DisabledOn ??= utcNow`), `Enable` clears it, `RecordDelivered`
    stamps `LastDeliveredOn`, and `RecordFailed` stamps `LastFailedOn` and
    truncates the reason to 500 characters.
- **Why it's built this way**: the table is opt-in, mapped only where a host calls `AddWebhooks` with
  `Webhooks:Enabled`, and only in the data source `Webhooks:DataSourceName` names, so a host that never
  opts in builds an unchanged model (class doc). `TenantId` is a plain column stamped at create rather than
  `ITenantEntity`, and the store filters it explicitly, `null` matching only `null` (class doc). `Url` and the comma-joined `EventTypes` stay strings by design; the
  three suppressions say why: the URL is untrusted input validated as
  text and stored verbatim, and `EventTypes` is the mapped column while `GetEventTypes()` is its parsed
  view. See [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: persisted by [`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore) behind
  [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore), managed by
  [`WebhookSubscriptionService`](#webhooksubscriptionservice), matched against each published event by
  [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent), and read on delivery by
  [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler), which also stamps the
  outcome.

### WebhookSubscriptionModelBuilderExtensions
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Persistence.Webhooks` | `MMCA.Common.Infrastructure/Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs` | Level 5 | class (public static)

- **What it is**: the EF Core mapping for [`WebhookSubscription`](#webhooksubscription), exposed as one
  `ModelBuilder` extension method, `ApplyWebhookSubscriptionConfiguration`.
- **Depends on**: [`WebhookSubscription`](#webhooksubscription) for its width constants; externally EF
  Core's `ModelBuilder`.
- **Concept**: the opt-in table mapping. It is applied by
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) only to the one context
  whose source `Webhooks:DataSourceName` names and only while `Webhooks:Enabled` is true, so a host that
  never opts in keeps a byte-identical model (class doc). The call itself is made by the internal
  [`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor), which
  `AddWebhooks` registers and whose `AppliesTo` checks both settings; on a relational engine the context
  keeps only the contributors whose `AppliesTo` passes and runs them while building the model
  (`MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`).
  `[Rubric §8, Data Architecture]`: an optional feature adds no table, no migration and no model-cache
  churn to hosts that do not use it.
- **Walkthrough**: the public constants `TableName = "WebhookSubscriptions"` and
  `TenantIndexName = "IX_WebhookSubscriptions_TenantId_IsDeleted"`.
  The method null-guards, maps the table under
  `schema`, default `dbo`, keys on `Id` with `ValueGeneratedNever()` because
  the factory assigns the `Guid`, sets every
  column width from the entity's constants, with `EventTypes` and `TenantId` non-Unicode, and adds the composite `(TenantId, IsDeleted)`
  index every tenant-filtered read uses. It
  returns the builder for chaining.
- **Why it's built this way**: the doc asks for it to run BEFORE the soft-delete, tenant and
  concurrency-token passes, so the subscription is treated like any other auditable entity, which is also what gives
  [`EFWebhookSubscriptionStore`](#efwebhooksubscriptionstore) its soft-delete filter and the row version
  its concurrency catch relies on.
- **Where it's used**: called by
  [`WebhookSubscriptionModelContributor`](#webhooksubscriptionmodelcontributor), which
  `ApplicationDbContext` runs in the before-entity-passes phase; exercised by
  `WebhookSubscriptionModelGateTests`, `EFWebhookSubscriptionStoreTests` and the SQL Server
  `WebhookSubscriptionSqlServerTests`.

### WebhookSubscriptionsControllerBase
> MMCA.Common.API | `MMCA.Common.API.Controllers.Webhooks` | `MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs` | Level 6 | class (public abstract)

- **What it is**: the abstract base controller for the outbound webhook administration endpoints: list,
  list the publishable event types, create, update, rotate the secret, disable, enable and delete, each
  scoped to the caller's tenant (class doc). A derived
  controller supplies only the route and API version.
- **Depends on**: [`ApiControllerBase`](group-12-api-hosting-mapping.md#apicontrollerbase), [`IWebhookSubscriptionService`](#iwebhooksubscriptionservice),
  [`AdministrationPermissions`](group-08-auth.md#administrationpermissions) through [`HasPermissionAttribute`](group-08-auth.md#haspermissionattribute), [`IdempotentAttribute`](group-12-api-hosting-mapping.md#idempotentattribute)
  and [`NonIdempotentAttribute`](group-12-api-hosting-mapping.md#nonidempotentattribute), and the request
  and response records [`CreateWebhookSubscriptionRequest`](#createwebhooksubscriptionrequest),
  [`UpdateWebhookSubscriptionRequest`](#updatewebhooksubscriptionrequest),
  [`WebhookSubscriptionResponse`](#webhooksubscriptionresponse) and
  [`WebhookSubscriptionSecretResponse`](#webhooksubscriptionsecretresponse).
- **Concept introduced, "off means no routes".** Every action answers 404 unless the host called
  `AddWebhooks` AND set `Webhooks:Enabled` (class doc).
  The service is therefore resolved per action from `HttpContext.RequestServices` rather than injected,
  since a host without `AddWebhooks` has none to inject; the private `EnabledWebhooks` property returns
  it only when `IsEnabled` is true. `[Rubric §11,
  Security]`: the whole controller sits behind `[HasPermission(AdministrationPermissions.ManageWebhooks)]`,
  so a caller without the permission is refused first, and a caller who holds it gets a plain 404 while
  the feature is off.
  `[Rubric §9, API & Contract Design]`: the class doc lists the refusal codes a client must expect,
  400 for the validation codes, 404 `Webhooks.NotFound` (also for another tenant's id) and 409
  `Webhooks.LimitReached`.
- **Walkthrough**: every action follows one shape: return `NotFound()` when `EnabledWebhooks` is null,
  call the service, and map a failure through `HandleFailure` or the value through `Ok`.
  - `GetAllAsync` on `GET` lists subscriptions, disabled ones included, never their
    secrets; `GetEventTypes` on `GET event-types` is synchronous and returns the service's
    `EventTypes`.
  - `CreateAsync` on `POST` and `RotateSecretAsync` on `POST {id}/rotate-secret` are
    marked `[NonIdempotent]` because the response carries the only copy of the secret. After a
    rotation the previous secret keeps signing for `Webhooks:PreviousSecretGraceHours`.
  - `UpdateAsync` on `PUT {id}` replaces URL, description and event types.
  - `DisableAsync` and `EnableAsync` on `POST {id}/disable` and `POST {id}/enable` are `[Idempotent]`.
  - `DeleteAsync` on `DELETE {id}` soft-deletes and returns `NoContent()`; deliveries already queued complete without sending.
  - Every action is `public virtual`, so a derived controller can override one without copying the rest.
- **Why it's built this way**: the base-controller-plus-thin-derived shape lets each host mount the
  endpoints under its own route and version while Common owns the behavior; see
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: MMCA.Helpdesk mounts it as `WebhookSubscriptionsController` on
  `Admin/WebhookSubscriptions`, version 1.0
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/WebhookSubscriptionsController.cs`).
  That class re-declares the `[HasPermission]` attribute so the explicit-authorization fitness test sees
  a decision on the type itself. The base is exercised by `WebhookSubscriptionsControllerTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Webhooks/WebhookSubscriptionsControllerTests.cs`).
- **Caveats / not-in-source**: neither MMCA.ADC nor MMCA.Store derives a controller from it or calls
  `AddWebhooks`.

### BrokerMessageBus
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Messaging` | `MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs` | Level 9 | class (public sealed)

- **What it is**: the [`IMessageBus`](#imessagebus) implementation that publishes integration events
  to the broker `MessageBus:Provider` selects (RabbitMQ and PostgreSQL built in; an adapter such as
  MMCA.Common.Azure or MMCA.Common.Aws registers its own transport) through the transport's
  [`IBrokerPublisher`](group-14-module-system-composition.md#ibrokerpublisher). Extracted microservices
  use it in place of [`InProcessMessageBus`](#inprocessmessagebus).
- **Depends on**: [`IMessageBus`](#imessagebus) (Level 2), [`IIntegrationEvent`](#iintegrationevent)
  (Level 1), [`IBrokerPublisher`](group-14-module-system-composition.md#ibrokerpublisher) and
  [`BrokerTopology`](group-14-module-system-composition.md#brokertopology), taken through the primary
  constructor along with three optional context accessors, `ICurrentUserService?`, `ITenantContext?`
  and `ICorrelationContext?`, each defaulted to `null`, plus an optional
  [`OriginSigner`](group-14-module-system-composition.md#originsigner) held in the internal init-only
  `OriginSigner` property. It also uses
  [`OriginEnvelope`](group-14-module-system-composition.md#originenvelope),
  [`BrokerNaming`](group-14-module-system-composition.md#brokernaming),
  [`BrokerHeaders`](group-14-module-system-composition.md#brokerheaders),
  [`BrokerWire`](group-14-module-system-composition.md#brokerwire),
  [`OutgoingBrokerMessage`](group-14-module-system-composition.md#outgoingbrokermessage) and
  [`MessageHeaders`](group-08-auth.md#messageheaders); externally `System.Text.Json` and
  `System.Diagnostics.Activity`.
- **Concept introduced, the transport kept at the edge.**
  `[Rubric §7, Microservices Readiness]` assesses whether a module can be lifted out of the monolith
  without rewriting application code, and `[Rubric §6, CQRS & Event-Driven]` assesses at-least-once
  delivery of integration events. The [`IMessageBus`](#imessagebus) interface is defined up in
  `MMCA.Common.Application`, and **`Application`, `Domain`, and `Shared` must never reference a
  broker client library directly**, which the transport-boundary fitness rule enforces for the RabbitMQ,
  Azure Service Bus, Amazon SQS/SNS and MassTransit libraries, plus gRPC and Protobuf
  (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/MicroserviceExtractionTests.cs`).
  `BrokerMessageBus` lives in Infrastructure and talks only to the framework's own `IBrokerPublisher`,
  so the wire format, topic naming and header set are owned by Common and each transport adapter only
  moves bytes.
- **Concept introduced, everything a consumer needs travels as headers.** The doc comment lists them: the [`BrokerHeaders`](group-14-module-system-composition.md#brokerheaders)
  transport headers (event name, message id, content type), the W3C `traceparent`/`tracestate` of a
  Producer span on the `MMCA.Common.Messaging` source, and the request context as
  [`MessageHeaders`](group-08-auth.md#messageheaders) origin headers (who raised the event, their roles
  and permissions, the tenant, the correlation id), read back on the other side by
  [`IntegrationEventConsumer<TEvent>`](#integrationeventconsumertevent). The outbox processor restores
  each row's captured context onto this bus's scope before it publishes, so the headers describe the
  original request rather than the background poll. `[Rubric §29, Resilience & Business Continuity]`:
  this is what lets a request's identity, tenant and roles survive the hop between processes.
- **Walkthrough**
  - `PublishAsync(IIntegrationEvent, CancellationToken)`: null-guards, then derives everything from the **runtime type**, not
    `IIntegrationEvent`, because the topic, the wire name and the body all describe the concrete class
    consumers subscribe to: `eventType`, the wire name from
    `BrokerNaming.EventName`, the topic from `topology.TopicFor`, and the `MessageId`.
  - It calls `CaptureHeaders()` and adds the event-name, message-id (`"D"`
    format, invariant culture) and JSON content-type headers.
  - It starts a Producer activity named `"{topic} publish"` on `BrokerWire.ActivitySource` and, when a
    listener created one, tags it with the messaging system, operation `send`, destination and message
    id. `InjectTraceContext(activity ?? Activity.Current, headers)` falls back to the ambient activity (the outbox row's), so a publish with
    no listener still carries the trace,
    `[Rubric §13, Observability & Operability]`.
  - It serializes the event as its runtime type with `BrokerWire.JsonOptions`.
  - Last, over the final message id, event name, body and origin headers (not the trace headers), it signs the envelope: when an `OriginSigner` is set and
    `Sign(OriginEnvelope.ForBroker(headers, body))` returns a signature, that value is written under
    `MessageHeaders.OriginSignature`. The signer returns nothing when signing is inactive (mode off, or no
    current key) or when the message carries no origin. Signing comes after every other
    header so the consumer verifies the same envelope before it restores any of the identity those
    headers claim; the property doc ties it to the
    STRIDE-S-001/T-001 threats, spoofed or tampered origin headers.
  - It hands an `OutgoingBrokerMessage(topic, eventName, messageId, body, headers)` to
    `publisher.PublishAsync`.
  - `PublishAsync(IEnumerable<IIntegrationEvent>, CancellationToken)`:
    null-guards, then awaits each single publish in turn. There is no transactional grouping across the batch here; batch
    atomicity is the outbox's concern, not the publisher's.
  - `InjectTraceContext` writes `traceparent` only for a W3C id, and
    `tracestate` only when non-empty: a hierarchical id has no `traceparent` form (doc).
  - `CaptureHeaders()` builds an ordinal-keyed dictionary holding only the values actually present, each routed through
    `AddIfPresent`: `MessageHeaders.TenantId`, `MessageHeaders.UserId` formatted with the invariant culture, then, when a current-user service is present,
    `MessageHeaders.UserRoles` from `Context.AmbientOrigin.FlattenRoles` and
    `MessageHeaders.UserPermissions` from `Context.AmbientOrigin.FlattenPermissions`, and finally `MessageHeaders.CorrelationId`. The doc explains why absence is not
    written as an empty header: an absent header reads as "the publisher had nothing to say", and an
    empty one would turn a non-answer into a false answer.
- **Why it's built this way**: this bus does **not** itself write to the outbox. Transactional-outbox
  semantics are preserved by the [`OutboxProcessor`](#outboxprocessor): events are persisted to
  [`OutboxMessage`](#outboxmessage) in the *same* database transaction as the aggregate change, then
  the processor drains them by calling this bus
  ([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html); doc comment). Keeping `BrokerMessageBus` a thin publish adapter, with no outbox
  knowledge, is what lets one set of outbox machinery serve both monolith and broker modes
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html),
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)). The context
  accessors default to `null`, so a host or test that constructs this bus without them publishes no
  identity headers (parameter doc). The signer is likewise optional and
  set by property rather than constructor: a bus built without it publishes unsigned messages. See
  [ADR-150](https://ivanball.github.io/docs/adr/150-authenticated-origin-on-background-hops.html).
- **Where it's used**: swapped in for the default in-process registration by `AddBrokerMessaging`
  through `services.Replace` (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`),
  which sets `OriginSigner` from the signer the same method registers. A host that configures no signing
  key still gets that signer, but it is inactive, so the messages go out unsigned and
  [`OriginSigningNoticeService`](group-14-module-system-composition.md#originsigningnoticeservice) logs
  one startup Warning outside Development. `AddBrokerMessaging` returns early without
  touching the container when `MessageBus:Provider` is in-process (see
  [`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings)). The bus is driven at
  runtime by the [`OutboxProcessor`](#outboxprocessor), which resolves `IMessageBus` per row from the
  row's scope
  (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs`) and
  calls it inside a resilience pipeline that wraps only the `IMessageBus` publish.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### WebhookSubscriptionModelContributor
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Persistence.Webhooks` | `MMCA.Common.Infrastructure/Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs` | Level 10 | class (internal sealed)

- **What it is**: the [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor) that
  `AddWebhooks` registers to put the `WebhookSubscriptions` table into a model, and only into the
  right one (class doc).
  It lives in the same file as
  [`WebhookSubscriptionModelBuilderExtensions`](#webhooksubscriptionmodelbuilderextensions), whose
  mapping it applies.
- **Depends on**: [`IModelContributor`](group-07-persistence-ef-core.md#imodelcontributor),
  [`ModelContributorPhase`](group-07-persistence-ef-core.md#modelcontributorphase),
  [`PhysicalDataSource`](group-07-persistence-ef-core.md#physicaldatasource),
  [`DataSource`](group-07-persistence-ef-core.md#datasource),
  `IOptions<`[`WebhookSettings`](#webhooksettings)`>` through the primary constructor, and
  [`WebhookSubscriptionModelBuilderExtensions`](#webhooksubscriptionmodelbuilderextensions); externally
  EF Core's `ModelBuilder`.
- **Concept, an opt-in table gated per data source.** The table belongs in a model only while
  `Webhooks:Enabled` is true **and** the context targets the source `Webhooks:DataSourceName` names, so
  a host that never opts in sees no migration (class doc;
  [ADR-148](https://ivanball.github.io/docs/adr/148-model-contributors-for-optional-framework-tables.html)).
  `[Rubric §8, Data Architecture]`: an optional feature adds no table and no model churn to a host or a
  database that does not use it.
- **Walkthrough**: three members.
  - `Phase` returns `ModelContributorPhase.BeforeEntityPasses`, because a subscription is an auditable entity
    and the soft-delete filter and concurrency token passes must see it (class doc).
  - `AppliesTo(PhysicalDataSource)` is true only when `settings.Value.Enabled` and the source's
    `Key.Name` equals `settings.Value.DataSourceName` under an ordinal comparison.
  - `Configure(ModelBuilder, DataSource)` calls `modelBuilder.ApplyWebhookSubscriptionConfiguration()`
    and ignores the engine.
- **Why it's built this way**: expressing the gate as a contributor keeps the decision beside the
  mapping and the settings it reads, so turning the table on for a host is one `AddWebhooks`
  registration plus `Webhooks:Enabled` (and the migration that adds the table) rather than an edit to a
  context class.
- **Where it's used**: registered as a singleton `IModelContributor` with `TryAddEnumerable` by
  `AddWebhooks` (`MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`); added
  at design time when `DesignTimeDbContextOptions.EnableWebhooks` is set
  (`MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`); exercised
  by `WebhookSubscriptionModelGateTests`, `ModelCacheKeyGateTests` and
  `DependencyInjectionModelContributorTests`.

### IntegrationEventConsumer<TEvent>
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Messaging.Consumers` | `MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs` | Level 13 | class (public sealed partial)

- **What it is**: a single generic broker consumer that bridges a delivered event to the existing
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
  contract, invoking every handler registered in the per-attempt DI scope and adding
  **consumer-side inbox idempotency, keyed per handler,** through [`IInboxStore`](#iinboxstore)
  (class doc). It implements the framework's own
  [`IBrokerMessageConsumer`](group-14-module-system-composition.md#ibrokermessageconsumer); no external messaging library is involved.
- **Depends on**: [`IInboxStore`](#iinboxstore),
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent),
  [`IIntegrationEvent`](#iintegrationevent), [`EventNameResolver`](#eventnameresolver),
  [`InboxHandlerLoop`](group-14-module-system-composition.md#inboxhandlerloop),
  [`ConsumerOriginRestore`](group-14-module-system-composition.md#consumeroriginrestore); externally
  `ILogger<T>` with a source-generated `[LoggerMessage]` method and a required `IServiceProvider`. The
  four dependencies arrive through the primary constructor,
  constrained `where TEvent : class, IIntegrationEvent`. The provider
  has no default: a consumer built without it would run every
  handler anonymously, with no origin restored and nothing logged (parameter doc). It is taken as the provider rather than as the restore services
  themselves because one of them (`ScopedUserOverride`) is internal and this consumer is public (same
  parameter doc).
- **Concept introduced, the per-handler consumer-side inbox for broker idempotency.**
  `[Rubric §29, Resilience & Business Continuity]` assesses at-least-once delivery paired with
  *idempotent consumers*, and `[Rubric §6, CQRS & Event-Driven]` assesses idempotent
  integration-event handling. Broker delivery is at-least-*once*: the same message can arrive twice
  after a consumer crash or a redelivery. The inbox makes that safe, and it is keyed per **handler**,
  not per message. The consumer does not touch the inbox itself: it hands its handlers to
  `InboxHandlerLoop.RunAsync`, the loop it shares with
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  so the inbox rule lives once
  (`MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs`). When the first handler comes
  up, the loop reads the message's recorded consumers once with
  `inbox.GetProcessedConsumersAsync(messageId, ct)`; a message with no handler reads no inbox. Then, for
  each handler in registration order, it names the consumer with `InboxConsumer.NameOf(handler.GetType())`
  (see [`InboxConsumer`](#inboxconsumer)) and skips it when that set already holds the name, or holds the
  empty name of a legacy message-wide row. Otherwise it runs the handler inside an
  [`InboxConsumeScope`](#inboxconsumescope) marker so a
  [`ScopedIntegrationEventHandlerBase<TIntegrationEvent>`](#scopedintegrationeventhandlerbasetintegrationevent)
  handler can stage its own row atomically with its writes, and once it returns, still inside the marker,
  records it with `inbox.RecordAsync(messageId, eventTypeName, consumer, ct)`, which absorbs a
  row the handler's own save already committed. The store
  contract is that pair of methods, about k + 1 round trips for a message with k handlers
  (`MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs`). The payoff is in the loop's class doc: a throwing handler
  rethrows at once while the handlers before it stay recorded, so the retry or redelivery runs only the
  failed handler and the ones after it. A crash between a handler's return and its record redelivers
  the message to that handler, which is why handlers must still be idempotent.
- **Concept introduced, the recorded event name is the declared name when there is one.** It is
  computed by `EventNameResolver.GetInboxName(typeof(TEvent))`, which returns the event's
  [`EventNameAttribute`](group-02-domain-building-blocks.md#eventnameattribute) name when it declares
  one and its short type name otherwise
  (`MMCA.Common.Infrastructure/Persistence/Outbox/Processing/EventNameResolver.cs`). The comment is explicit that this name is only the event half of every row
  the consume writes, kept for diagnostics: the dedup key is the pair (message id, consumer).
  `[Rubric §9, API & Contract Design]`: for an event that declares the attribute, what an operator reads
  in the inbox is the stable wire identity, not a CLR name that a refactor can change.
- **Walkthrough**
  - Entry point: `ConsumeAsync(TEvent integrationEvent, IReadOnlyDictionary<string, string> headers,
    CancellationToken)` null-guards both the event and the headers. The explicit
    `IBrokerMessageConsumer.ConsumeAsync(IIntegrationEvent, ...)` implementation casts to `TEvent` and
    forwards, which is how the non-generic receive pipeline
    calls a generic consumer.
  - Context restore: on every consume,
    `ConsumerOriginRestore.Apply(headers, serviceProvider, PrincipalAuthenticationType)` runs **before** the inbox is touched, held in a
    `using var origin` so the handle stays open for the whole consume and a handler that opens its own
    scope from the root factory still runs as the publisher's origin
    (comment), because the inbox store
    resolves its context through the scoped factory, and under database-per-tenant that routing is
    decided by the tenant this restores ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).
    A message published with no origin headers restores nothing, and the scope keeps the defaults it
    already had (comment). The stamped
    `PrincipalAuthenticationType = "IntegrationEvent"` is what makes
    the rebuilt identity `IsAuthenticated` and names the hop it came back from.
  - Per-handler loop: passes the inbox, the event's
    `MessageId`, the inbox name, the resolved handlers and the invocation
    `(handler, ct) => handler.HandleAsync(integrationEvent, ct)` to
    `InboxHandlerLoop.RunAsync`. A handler the inbox already records is skipped with `LogHandlerSkipped`
    at Debug, so a full duplicate runs nothing and
    completes the message rather than dead-lettering it. On any exception other than
    `OperationCanceledException` the loop logs `LogHandlerFailure` at Error, naming the failing handler's
    full type name, and **rethrows** with nothing recorded for
    that handler, so the receive pipeline retries it in a fresh scope with exponential backoff
    (`MessageBusSettings.RetryLimit`, default 5, `MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), then redelivers or dead-letters.
    The loop returns how many handlers are registered, run or skipped.
  - No-handler case: if zero handlers were registered for the
    event in this process, `LogNoHandlers` fires at Information and the method returns normally, so the
    message completes with no retry storm while the misconfigured service host stays visible in
    telemetry.
  - The consumer declares one `[LoggerMessage]` partial, `LogNoHandlers`; the skip and failure partials live on the shared loop.
    All are source-generated log methods,
    `[Rubric §13, Observability & Operability]`.
- **Why it's built this way**: application code keeps writing plain
  [`IIntegrationEventHandler<in TIntegrationEvent>`](#iintegrationeventhandlerin-tintegrationevent)
  implementations, which the module scan already auto-discovers; there is **no broker-specific consumer
  class to write per event type** (class doc). The receive pipeline
  deserializes the message, opens a fresh scope per attempt, resolves this consumer from it and calls
  `ConsumeAsync`, and a throw from here drives its retry, redelivery and dead-letter decisions (class
  doc). That keeps the transport out of the handlers and out of the
  Application layer
  ([ADR-021](https://ivanball.github.io/docs/adr/021-consumer-inbox-idempotency.html) for the inbox
  guarantee, [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) for the
  outbox half, [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) for the
  extraction boundary).
- **Where it's used**: chosen per subscription by
  [`BrokerConsumerBuilder`](group-14-module-system-composition.md#brokerconsumerbuilder) for a current
  contract registered through `RegisterIntegrationEventConsumer<TEvent>()`
  (`ConsumerTypeFor` in `MMCA.Common.Infrastructure/Messaging/Consumers/BrokerConsumerBuilder.cs` closes
  the generic type), registered scoped once per subscription by `AddBrokerMessaging`
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`), and resolved per attempt by
  [`BrokerReceivePipeline`](group-14-module-system-composition.md#brokerreceivepipeline). A retired
  contract gets
  [`UpcastingIntegrationEventConsumer<TEvent>`](group-14-module-system-composition.md#upcastingintegrationeventconsumertevent)
  instead.
- **Caveats / not-in-source**: whether the inbox actually dedups depends on which
  [`IInboxStore`](#iinboxstore) is registered. `AddBrokerMessaging` registers
  [`EfInboxStore`](#efinboxstore) when `MessageBusSettings.IsInboxEnabled` resolves true, which it
  does by default for a broker transport
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, `MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`); an explicit
  `MessageBus:EnableInbox=false` opts down to [`NoOpInboxStore`](#noopinboxstore),
  which records nothing, so every redelivery re-runs the handlers, a posture announced once at startup by
  [`InboxDisabledWarningService`](#inboxdisabledwarningservice).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### BrokerEventBus
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Messaging` | `MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs` | Level 14 | class (public sealed)

- **What it is**: the [`IEventBus`](#ieventbus) implementation for **microservice (broker)
  deployments**. It persists integration events to the outbox and signals the
  [`OutboxProcessor`](#outboxprocessor) to drain them, but it deliberately does **not** dispatch
  in-process, because the consumers live in other processes.
- **Depends on**: [`IEventBus`](#ieventbus) (Level 2),
  [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  [`IOutboxSignal`](#ioutboxsignal),
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets), and
  `IOptions<`[`OutboxSettings`](group-04-events-outbox.md#outboxsettings)`>`, all through
  the primary constructor; it produces
  [`OutboxMessage`](#outboxmessage) rows from [`IIntegrationEvent`](#iintegrationevent) instances, and
  inside an open transaction it defers its wake-up through the internal
  `DeferUntilCommit` hook of
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor).
- **Concept introduced, the broker half of dual-mode event publishing.**
  `[Rubric §6, CQRS & Event-Driven]`, `[Rubric §8, Data Architecture]` (the transactional outbox), and
  `[Rubric §29, Resilience & Business Continuity]`. The doc comment is explicit that this class differs from
  [`InProcessEventBus`](#inprocesseventbus) in whether it dispatches in-process: in-process mode
  dispatches (with the outbox on: writes the outbox, dispatches, then marks processed), while broker mode
  writes the outbox, signals the processor, and returns. In broker mode an in-process dispatch would be
  *incorrect*, since the consumers live in other processes, so the processor's broker-publish path is the
  only correct delivery channel.
- **Walkthrough**
  - Four public overloads funnel into the private `PublishBatchAsync(events, owner, ct)`, and none is
    `async`: each returns the batch task directly. `PublishAsync` takes one event or a sequence and passes
    no owner; `PublishForAsync<TOwner>` takes the same two shapes and passes `typeof(TOwner)`. The
    single-event forms null-guard and wrap a one-element array; the sequence forms null-guard, coerce the
    sequence to an array exactly once, and return `Task.CompletedTask` early when it is empty.
  - Which database gets the rows: with no owner, `FrameworkTableTargets.Home` resolves the one configured
    outbox source (`Outbox:DataSource`, `Outbox:DatabaseName`). With an owner,
    `FrameworkTableTargets.OwnedBy` returns the database the entity registry maps that entity to, so
    inside the caller's transaction the rows commit with the change to it; an owner no entity configuration registers throws
    `InvalidOperationException`.
  - The outbox gate is the context's engine capability, `context.Engine.Capabilities.IsRelational`. When
    the engine is not relational (Cosmos for example) the method throws an `InvalidOperationException`
    rather than silently dropping the events. With an owner the message names the owner type and its data
    source; without one it names the misconfigured `Outbox:DataSource` and `Outbox:DatabaseName`, and
    tells the operator to configure SQL Server, PostgreSQL or SQLite, or fall back to `InProcessEventBus`.
  - It reads the scope's ambient [`OutboxOrigin`](#outboxorigin) **once** for the whole batch,
    `context.CurrentOutboxOrigin`, because the batch is one caller's work so one origin describes all of
    it, then builds one [`OutboxMessage`](#outboxmessage) per event through
    `FromDomainEvent(integrationEvent, origin)`, `AddRange`s them (EF's synchronous `AddRange` is
    intentional, since `AddRangeAsync` exists only for special value generators), and saves **once**.
  - It then wakes the processor so the broker publish does not wait for the next poll. Inside an open
    transaction (an `ITransactional` command), `context.Database.CurrentTransaction is not null`, the new
    rows are not visible to the processor until the commit, so the `outboxSignal.Signal()` call is queued
    on `DomainEventSaveChangesInterceptor.DeferUntilCommit`, the same post-commit hook the save
    interceptor uses, which runs it after a successful commit and drops it on rollback. With no
    transaction open it calls `outboxSignal.Signal()` directly. Either way the rows themselves are already
    saved: the deferral only stops a wake-up being spent on a query that cannot yet see them.
- **Why it's built this way**: the one-save shape is the load-bearing detail, and the method's own doc
  explains it. A save per event would cost a round trip per event and
  would not be atomic: a failure partway through a batch would leave the earlier events committed and
  the rest unwritten, so a caller that saw a failure could not tell what had already been published.
  One save makes the batch all-or-nothing, and one signal is all the processor can consume anyway,
  because [`IOutboxSignal`](#ioutboxsignal) caps at a single permit and discards the surplus (see
  [`OutboxSignal`](#outboxsignal)). Beyond that, it enforces the transactional-outbox invariant of
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html) (persist atomically,
  publish later), while [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) motivate keeping
  delivery entirely on the asynchronous broker path once a module is extracted. Throwing on a
  non-outbox data source makes the "broker mode needs an outbox-enabled store" constraint fail loudly
  at the first publish rather than lose events quietly. A related mistake is caught at registration:
  `EnsureOutboxAvailableForProvider` rejects `MessageBus:EnableOutbox=false` under a
  broker transport with a message that names this class as the reason
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Owner routing exists for a host that
  keeps a database per module in one process: there the owner-less form writes to the one configured
  source, which is a second commit beside the entity's
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)).
- **Where it's used**: registered as the scoped `IEventBus` when `AddBrokerMessaging` runs with a broker
  provider, replacing [`InProcessEventBus`](#inprocesseventbus)
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). Every `IEventBus` injection in
  application code resolves this implementation in broker mode.

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.

### EFWebhookSubscriptionStore
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Persistence.Webhooks` | `MMCA.Common.Infrastructure/Persistence/Webhooks/EFWebhookSubscriptionStore.cs` | Level 14 | class (internal sealed)

- **What it is**: the EF Core [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore) over the
  database `Webhooks:DataSourceName` names.
- **Depends on**: [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  [`IEntityDataSourceRegistry`](group-07-persistence-ef-core.md#ientitydatasourceregistry),
  [`IDataSourceResolver`](group-07-persistence-ef-core.md#idatasourceresolver),
  `IOptions<`[`WebhookSettings`](#webhooksettings)`>` and
  [`IConcurrencyConflictDetector`](group-07-persistence-ef-core.md#iconcurrencyconflictdetector), all
  through the primary constructor; it reads and writes
  [`WebhookSubscription`](#webhooksubscription) through
  [`ApplicationDbContext`](group-07-persistence-ef-core.md#applicationdbcontext) and
  [`DataSourceKey`](group-07-persistence-ef-core.md#datasourcekey), and locates its table through
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets).
- **Concept, explicit tenant filtering on a plain column.** `[Rubric §11, Security]` and
  `[Rubric §8, Data Architecture]`: the subscription is deliberately not an `ITenantEntity`, so this
  store filters `TenantId == tenantId` on every read, a `null` tenant matching only untenanted rows,
  while the soft-delete filter hides deleted rows (class doc).
  Writes save through `IDbContextFactory.SaveChangesAsync`, so the audit interceptor stamps who created
  or changed a subscription.
- **Walkthrough**
  - `Context` resolves the context for `ResolveDataSourceKey()` on each access, and `Subscriptions` is
    its `DbSet<WebhookSubscription>`.
  - `ListAsync` and `ListEnabledAsync` are `AsNoTracking`, tenant-filtered and ordered by `CreatedOn`
    then `Id`; the enabled variant adds `DisabledOn == null`.
  - `FindAsync(id, tenantId)` is tracked, matching on both id and tenant so another tenant's id is
    simply not found; `CountAsync` counts the tenant's rows.
  - `AddAsync` adds and saves through the factory; `SaveAsync`
    only saves, because the row came from the tracked `FindAsync` (comment).
  - `RecordOutcomeAsync` saves and does not throw on a concurrency conflict recognized by
    `IConcurrencyConflictDetector`: the delivery already
    happened, so a lost last-outcome stamp is dropped rather than failing the row into a retry (comment).
    An outcome that disables the subscription (a 410) is retried instead. After a conflict the method
    reloads the row and stops when `StillTargets` is false: the row is gone or deleted, is already
    disabled, or has another URL. Otherwise it applies the failure and the disable again and saves, which
    keeps the other writer's edits. `MaxDisableSaves` caps this at five saves; after that it gives up
    without throwing.
  - `ResolveDataSourceKey()` delegates to
    `FrameworkTableTargets.ResolveHome<WebhookSubscription>(registry, dataSourceResolver,
    settings.Value.DataSourceName)`, the one resolution every
    store and sweep over this table shares (comment). That helper
    takes the registry's key for `WebhookSubscription` when an entity configuration registered one, and
    otherwise the configured source name verbatim on the engine the resolver answers for the default
    source
    (`MMCA.Common.Infrastructure/Persistence/DataSources/FrameworkTableTargets.cs`).
- **Why it's built this way**: the store is `internal` so hosts depend on the
  [`IWebhookSubscriptionStore`](#iwebhooksubscriptionstore) abstraction, and the data-source resolution
  is not the store's own rule: every store and every sweep over an opt-in framework table with a
  configured home goes through `ResolveHome`, so a sweep can never visit a different database than its
  store reads. Only the engine goes through the resolver, so a host
  that configures no SQL Server connection string gets the engine it does configure rather than a
  context over an empty connection string (both from the `ResolveHome` doc). See
  [ADR-142](https://ivanball.github.io/docs/adr/142-outbound-webhooks-and-delivery-lane.html).
- **Where it's used**: registered as the scoped `IWebhookSubscriptionStore` by `AddWebhooks`
  (`MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`), consumed by
  [`WebhookSubscriptionService`](#webhooksubscriptionservice),
  [`WebhookFanOutHandler<TEvent>`](#webhookfanouthandlertevent) and
  [`DeliverWebhookInternalCommandHandler`](#deliverwebhookinternalcommandhandler).

### InProcessEventBus
> MMCA.Common.Infrastructure | `MMCA.Common.Infrastructure.Messaging` | `MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs` | Level 14 | class (public sealed partial)

- **What it is**: the **default** [`IEventBus`](#ieventbus) implementation. When the outbox is on it
  persists integration events to the outbox under a lease, dispatches them in-process one event at a
  time through [`IDomainEventDispatcher`](#idomaineventdispatcher), and settles each row on its event's
  outcome; when the outbox is off it dispatches only. Dispatch is synchronous, or,
  when the call runs inside an open transaction (an `ITransactional` command), right after that
  transaction commits and never if it rolls back.
- **Depends on**: [`IEventBus`](#ieventbus) (Level 2),
  [`IDbContextFactory`](group-07-persistence-ef-core.md#idbcontextfactory),
  [`IDomainEventDispatcher`](#idomaineventdispatcher),
  [`FrameworkTableTargets`](group-07-persistence-ef-core.md#frameworktabletargets),
  `IOptions<`[`OutboxSettings`](group-04-events-outbox.md#outboxsettings)`>`, a required
  `TimeProvider` (`AddServices` registers `TimeProvider.System`), an `ILogger<InProcessEventBus>`,
  and an optional
  `IOptions<`[`MessageBusSettings`](group-14-module-system-composition.md#messagebussettings)`>`, all
  through the primary constructor; it also uses
  [`OutboxMessage`](#outboxmessage), [`InProcessDispatch`](#inprocessdispatch),
  [`OutboxFinalizer`](#outboxfinalizer), [`OutboxOrigin`](#outboxorigin), and the internal `DeferUntilCommit` hook of
  [`DomainEventSaveChangesInterceptor`](group-07-persistence-ef-core.md#domaineventsavechangesinterceptor).
- **Concept, the monolith half of dual-mode event publishing, and an explicit outbox opt-out.**
  `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §8, Data Architecture]`: the "persist to the
  outbox, then dispatch, then settle" sequence is the dual dispatch of
  [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html). The rows are saved
  under a lease so no replica's [`OutboxProcessor`](#outboxprocessor) delivers them while this call is
  still dispatching; afterward delivered rows are marked processed in one set-based update and the rest
  have their lease released, so the processor's next poll retries them (method doc). The bus does not wake the processor for those rows: retrying a failed
  handler is not latency-critical, and the poll interval bounds the wait.
  A handler failure does **not** surface to the caller, exactly as it does not from the save that
  raised a local event; a failure to persist the rows still throws (class doc). The second paragraph of the method doc is the part to read carefully: with the outbox turned off
  (`MessageBus:EnableOutbox` resolving to false: set to false, or left unset, which is the in-process
  default) the direct-dispatch branch is taken instead, which means no rows,
  no save, and no processor to retry. That is the **in-process default**:
  `MessageBusSettings.IsOutboxEnabled` resolves an unset `EnableOutbox` from the provider, ON for a
  broker and OFF for `InProcess`
  (`MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), on the reasoning that a single-process application dispatches every
  event in the same process anyway. A monolith that wants at-least-once delivery across a crash sets
  `MessageBus:EnableOutbox=true` explicitly.
  `[Rubric §31, Cost/FinOps]` is the quiet counterpart here: store-and-forward that nothing needs
  still costs a save per publish, two background services and a poll loop. The third paragraph of the method doc adds the transactional rule: when the outbox target's context has an
  open transaction, **both** branches defer the dispatch until that transaction commits (the outbox
  branch still writes its rows now, inside the transaction), exactly as the save interceptor defers a
  transactional save's events, so handlers only ever see committed state and a rollback runs none of
  them.
- **Walkthrough**
  - Two readonly fields resolve the constructor's clock and posture: `_timeProvider` is assigned
    `timeProvider` directly with no fallback, so the caller (`AddServices`,
    or a test constructing this type directly) must supply one; `_outboxEnabled` falls back to `true`
    when no `MessageBusSettings` options are registered. The parameter's doc
    gives the reason for that default: a host that resolves no
    `MessageBusSettings` options keeps the outbox path. Once the options are bound, which
    `AddInfrastructure` always does, an unset `EnableOutbox` resolves to off on the in-process provider,
    so there the opt-out needs no explicit setting.
  - Four public overloads funnel into the private `PublishBatchAsync(events, owner, ct)` and
    are non-`async`, returning its task directly: `PublishAsync` passes no owner and
    `PublishForAsync<TOwner>` passes `typeof(TOwner)`. In each pair the single overload wraps one event,
    and the batch overload coerces the sequence to an array once and returns `Task.CompletedTask` early
    when empty.
  - `PublishBatchAsync` picks the database: the configured outbox source through
    `FrameworkTableTargets.Home` when there is no owner, or the database that holds the owner entity
    through `FrameworkTableTargets.OwnedBy`, so the rows, the open-transaction check and the deferral all
    run against the caller's database. An owner no entity configuration registers throws
    `InvalidOperationException` whether or not the outbox is on.
  - It then records once whether that context has an open transaction,
    `deferToCommit = context.Database.CurrentTransaction is not null`. The
    comment gives the reason: a rollback would leave the handlers'
    side effects behind for state that never committed, and a handler that opens its own scope could
    not even see the uncommitted rows. Next it reads the scope's ambient
    [`OutboxOrigin`](#outboxorigin) **once** for the whole batch, `context.CurrentOutboxOrigin`, because
    the batch is one caller's work. That origin goes onto the rows and into both dispatch paths, where
    [`InProcessDispatch`](#inprocessdispatch) publishes it while the handlers run, so a handler that opens
    its own scope still runs as the caller's tenant under its correlation id.
  - If the resolved engine is not relational or the outbox is
    off, `!context.Engine.Capabilities.IsRelational || !_outboxEnabled`, it
    dispatches through `InProcessDispatch.DispatchUnbackedAsync` with **no** outbox persistence: under
    `deferToCommit` that call is queued on `DomainEventSaveChangesInterceptor.DeferUntilCommit` and the
    method returns, otherwise it runs now and returns; nothing can retry an event on that path, so a failing
    event is logged at Error and the next one runs (class doc).
  - Otherwise it mints one lease token and a lease expiry of
    `OutboxSettings.LeaseSeconds` from now (default 300, `MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`), then builds one
    [`OutboxMessage`](#outboxmessage) per event through `FromDomainEvent(integrationEvent, origin)`
    stamped with `LockedUntil` and `LockToken`, `AddRange`s them
    (synchronously by intent), and saves the context once. Under `deferToCommit`
    it queues `DispatchAndSettleAsync` on `DeferUntilCommit` and returns: the rows are written inside the transaction and commit or roll back
    with the caller's change, and their lease keeps every processor off them until the deferred dispatch
    settles them, or until it expires if the flush never runs (comment).
    Otherwise it hands the saved batch to `DispatchAndSettleAsync` at once.
  - `DispatchAndSettleAsync` dispatches through
    `InProcessDispatch.DispatchBackedAsync`, which splits the rows into `delivered` and `undelivered`. The delivered rows are marked processed with a single set-based
    update through [`OutboxFinalizer.MarkProcessedAsync`](#outboxfinalizer), passing the injected `TimeProvider` so the `ProcessedOn` stamp is
    testable; any undelivered rows get their lease released through `InProcessDispatch.ReleaseLeaseAsync`. Any exception there, a cancellation or a failed finalize, is caught
    under a scoped `CA1031` suppression, logged by the source-generated
    `LogDispatchError` at Warning, and every
    row of the batch has its lease released: a row already stamped processed
    is unaffected by the release, and its handlers do not run again (method doc).
- **Why it's built this way**: a call made inside the caller's transaction, against the caller's own
  database, commits the outbox rows with the entity change, which closes the dual-write gap;
  `PublishForAsync<TOwner>` is what guarantees that database when a host keeps one per module.
  Dispatching right after the rows commit gives in-process reactions without giving up the durable retry
  path. Settling per event through the same
  loop the save interceptor uses means one failing event settles only itself (and the later events
  sharing its ordering key) instead of the whole batch (class doc), and
  the lease keeps another replica's processor from double-delivering the batch mid-dispatch. Finishing
  through [`OutboxFinalizer`](#outboxfinalizer) rather than a second full save keeps the hottest write
  path down to one extra statement, `[Rubric §12, Performance & Scalability]`. Deferring through the
  one post-commit hook the save interceptor also uses means a transactional unit's integration events
  and its local domain events both wait for the commit, so the two paths cannot disagree on when a
  transactional unit's events reach their handlers (hook doc). The non-relational
  (`Engine.Capabilities.IsRelational`) fast path keeps the framework usable on a store without an
  outbox table (dispatch-only) rather than
  failing, which is the deliberate opposite of the choice
  [`BrokerEventBus`](#brokereventbus) makes: with no local consumers, a silent dispatch-only fallback
  in broker mode would drop the event entirely, so that class throws instead.
- **Where it's used**: the default scoped `IEventBus` registration
  (`MMCA.Common.Infrastructure/DependencyInjection.cs`), superseded by
  [`BrokerEventBus`](#brokereventbus) once `AddBrokerMessaging` is called with a broker provider
  (`MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). MMCA.Helpdesk's `CreateTicketHandler`
  publishes through `PublishForAsync<Ticket>`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/UseCases/Create/CreateTicketHandler.cs`).

`[Rubric §10, Messaging & Integration Architecture]` applies: this type sits on the path a message takes once it leaves the process (outbox, bus, consumer, or broker plumbing), which is what section 10 scores.


---
[⬅ Querying: Specifications, Filtering & the Entity Query Service](group-03-querying-specifications.md)  •  [Index](00-index.md)  •  [CQRS: Commands, Queries & the Decorator Pipeline ➡](group-05-cqrs-pipeline.md)
