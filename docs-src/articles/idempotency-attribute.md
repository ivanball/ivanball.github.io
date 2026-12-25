# Idempotency in one attribute: safe retries for HTTP APIs

> Series: MMCA.Common · Article #18 (deep-dive) · Pillar P2 · Group G12 · Rubric §6,§9,§10,§29 · ADR-017 · ADR-021 · ADR-144 ·
> Status: grounded in `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`,
> `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs`,
> `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs`,
> `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs`,
> `MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs`,
> `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`,
> `Website/docs-src/adr/021-consumer-inbox-idempotency.md`,
> `Website/docs-src/adr/017-request-idempotency.md`, `Website/docs-src/adr/144-offline-writes-and-delta-reads.md`,
> `Website/docs-src/onboarding/group-12-api-hosting-mapping.md`,
> and `Website/docs-src/governance/common-ArchitectureScorecard.md` (§6, §9, §10, §29). No em dashes.

**Subtitle:** Clients retry, and not every client's retry policy knows which verbs are safe to resend. A `POST` that creates a resource must
survive being sent twice. Here is the whole thing in one `[Idempotent]` attribute, formalized in ADR-017,
plus the matching consumer-side inbox that handles the same problem on the broker.

---

A user taps "Place order." The request goes out. The phone's connection hiccups for two seconds, the
client sees no response, and it retries. Your server received both requests. It just created two orders.

This is not an exotic failure. It is the *default* behavior of every retrying client. A mobile app's retry
loop, or a partner integration whose Polly policy retries every verb, exists to resend a request that did
not visibly succeed. Neither can tell "the server never got it" from "the server got it and the response
got lost." So it resends, and if your `POST` is not idempotent, the retry that was supposed to save you
just double-charged a customer.

The fix is a contract: the client attaches a key that says "this is the same logical request," and the
server promises that the same key produces the same single effect. In MMCA.Common that contract is one
attribute.

## Why it matters

The non-idempotent `POST` is a quiet, expensive bug. It does not throw. It does not log an error. It
produces a second perfectly valid-looking row. You find out when finance reconciles, or when a customer
complains about a duplicate charge, and by then the originating request is long gone from the logs.

And the pressure toward retries only increases as systems get hardened. A stock resilience handler retries
every verb unless it is told otherwise, which is exactly why the default handler MMCA puts on every
outbound `HttpClient` switches the retry off for `POST` and `PATCH` (ADR-009), and why the framework's UI client retries a `POST` that may have
reached the server only when it carries an `Idempotency-Key` held constant across the attempts (a
connection that failed before the request was ever sent is the one case it resends without a key). A
server cannot assume every caller is that
careful, and the ones that are still need the server to honor the key. Resilience and idempotency are two halves
of the same coin: retries make the system robust to transient failure *only if* the operations being
retried are safe to repeat. Idempotency is what makes "just retry it" a safe instruction.

## The mechanism: one attribute, one header

You mark an action `[Idempotent]`:

```csharp
[Idempotent]
[HttpPost]
public Task<IActionResult> CreateAsync([FromBody] CreateOrderRequest request) => ...
```

The generic create and update actions in the framework's controller bases carry `[Idempotent]` by
default, so most write endpoints get it for free. The opt-in is not silent either: every `POST` action has
to declare its intent, `[Idempotent]` or `[NonIdempotent("why")]`, and an architecture fitness test fails
any that declares neither. The attribute is a `ServiceFilterAttribute`, which means the real work
happens in a filter resolved from DI (registered scoped, taking only a logger and reading the singleton
cache service from the request's services). The attribute itself is a one-line marker.

The runtime contract is:

1. The client supplies an `Idempotency-Key` header (a value it generates per logical request, the same
   value across its own retries).
2. On the **first** request with a given key, the action runs, and its response (status code, JSON body,
   and the `Location` and `ETag` headers a client may act on) is serialized into an `IdempotencyRecord`,
   together with SHA-256 hashes of the request body and of the concrete request target (path plus query
   string) that produced it, and cached.
3. On a subsequent request with the same key, **the same body and the same target**, within the
   retention window, the cached response is replayed verbatim, with an extra header
   `X-Idempotent-Replay: true`, and **the action does not run again**.
4. On a request that reuses the key with a **different** body, or against a **different** target,
   nothing is replayed and nothing runs: the caller gets a `422 Unprocessable Entity` `ProblemDetails`
   saying the key was already used with a different request body, or for a different request target.
5. No `Idempotency-Key` header means the action just runs normally. Idempotency is opt-in per request.

The cache window defaults to **24 hours** (bound from an `IdempotencySettings` section, range-guarded to a
one-week maximum, validated at startup). A first-call `201 Created` replays as a `201` that still points at
the created resource, not as a generic `200`, because the record captures the original status code and its
`Location` header as well as the body.

The same key is what makes an offline write safe to resend. The opt-in client write queue of ADR-144 stores
every queued write with an idempotency key (the caller's, or a GUID the queue mints), and its handler resends
the write with that same key on every replay, so a write that reached the server before the connection
dropped still runs once, while the queue's own age limit defaults to the same 24 hours as the replay window
(the connectivity service that triggers those replays is covered in
`Website/docs-src/articles/device-capability-abstraction.md`).

Binding the body to the key is why the filter runs at two pipeline stages rather than one. It is an
`IAsyncResourceFilter` as well as an `IAsyncActionFilter`: the resource stage runs before model binding,
which is the last point at which the request body can still be made re-readable, so that is where it calls
`EnableBuffering`, and only for requests that actually carry the key header, so ordinary traffic pays
nothing. The action stage then hashes the buffered body and binds the hash to the cached record. Replaying
a stored response to a request carrying a different payload would tell the client its new write succeeded
when nothing ran, which is the failure the hash exists to prevent. The answer is a `422` rather than a
`409` because the filter already spends 409 on "the original is still in flight", which is a
retry-with-the-same-key situation, while key reuse with a different body is not retryable at all until the
client picks a new key. Two details keep this honest: a body stream that cannot be rewound hashes as empty
rather than throwing (such a request stays exactly as idempotent as it was before), and every stored record
carries the hash of the body that produced it, so the compare on replay is ordinal and total: there is no
hash-less record and therefore no path that replays without checking the payload. The target hash is
checked the same way, after the body, and for a reason of its own: the cache key holds only the route
template, so `PUT /orders/1` and `PUT /orders/2` share a key, and replaying the first one's response to the
second would report a write to a resource that was never touched. The target field is nullable, and a
record that carries none is matched on its body alone.

One thing that contract does not say out loud: the client's key is not the cache key. The filter derives
`idempotency:{SHA-256(subject | method | route template | client key)}`, where the subject is the caller's
user id (the `sub` claim, falling back to the mapped name-identifier claim) or, for an unauthenticated call,
`anon:{remote address}` (`anon:unknown` when there is no address). The four parts are joined with a newline,
which an HTTP header value cannot carry, so the client's key cannot be crafted to spill into a neighboring
part and forge a different tuple. That is a security property before it is anything else. Keying on the bare client value makes the key space global: two callers who happen to
pick the same value share an entry, so one user's serialized response body gets replayed to another, and
because services can share a single cache instance the collision reaches across endpoints and across
services too. Hashing also keeps the stored key bounded no matter what the client sends.

## The concurrency detail that actually matters

The interesting part is not "cache the response." It is what happens when two duplicates arrive *at the
same time*, before the first has finished. A naive cache check would let both pass the empty-cache test
and both execute, which defeats the entire purpose precisely in the burst case that retries produce.

So the filter takes a lock, and the lock spans the whole execute-and-store window rather than just the
cache check. That span is the part people get wrong: if you release after the cache miss, a duplicate slips
in between the action finishing and its response reaching the cache, and you are back to two executions.
The lock it takes is an `IDistributedLock` resolved from DI:

```text
1. Hash the request body and target, then read the cache without a lock (fast path). A hit whose
   stored hashes match replays; a hit whose body or target hash differs answers 422. Either way, done.
2. Miss -> try to acquire the distributed lock on the cache key (30s time-to-live, 5s wait).
3. Acquired -> re-check the cache (the previous holder may have finished while we waited).
4. Still a miss -> run the action, store the response plus the body hash, release on dispose.
5. Not acquired within the wait -> re-check once. A hit replays; a miss returns 409 Conflict.
```

The fast-path read is lock-free, so the common case (a unique key, no contention) pays almost nothing. A
burst of concurrent duplicates collapses into a single execution rather than a race.

Why a *distributed* lock and not a semaphore: a per-process lock only serializes duplicates that land on
the same replica. Both deployed apps autoscale to more than one, so two duplicates arriving at different
replicas both miss the cache, both execute, and the second overwrites the first's stored response. That is exactly
the double write the filter exists to prevent, and no amount of in-memory cleverness fixes it.

`AddCaching()` (called by `AddInfrastructure`) registers the lock unconditionally, right next to the cache,
because the two are a pair: the lock guards the window that the cache entry closes. With an
`IConnectionMultiplexer` registered you get `RedisDistributedLock`, the standard `SET key token NX PX ttl`
acquire with a compare-and-delete Lua release so a handle can only ever release its own acquisition. With
no multiplexer you get `InProcessDistributedLock`, which warns once that locking is process-local and
therefore degraded. The contract itself is honest about what it is: best-effort, not reentrant, and not a
consensus protocol, so a section that outruns its time-to-live is no longer exclusive.

Step 5 is the interesting one. When the lock is held elsewhere, the 5 second wait expires and nothing is
cached, the original is still running somewhere (or its replica died mid-action). The only two options left
are to execute concurrently, which is the defect, or to tell the caller the request is in flight. It gets a
`409 Conflict` `ProblemDetails` saying to retry with the same key: retryable, honest, and not a duplicate
write. The wait is sized so the common case never reaches this, because a duplicate that arrives while the
original is still running usually waits it out and replays the stored response instead.

### When the cache or the lock is down

A lock that is *held* and a lock that *faults* are different cases, and the filter answers them
differently. A cache read that throws, a cache write that throws, and a lock acquisition that throws are
all caught, logged, counted on an `idempotency.degraded` metric, and swallowed: the action runs without the
idempotency guarantee instead of failing. The rationale is in the filter's own class docs. Deduplication is
an optimization over a client retry that was going to happen anyway, so a cache outage must not become an
outage of every write endpoint carrying the attribute. When the lock is held elsewhere there is a holder
executing this same key right now, so waiting and then answering 409 is meaningful; when the backend
faults there is no holder to wait for and no stored answer to replay, so refusing would turn a Redis blip
into a write outage. A store that faults is swallowed for the same reason from the other end: the action
already ran, and failing after it would hand the client an error it would retry, producing the exact
duplicate the filter exists to prevent. The honest cost is that duplicates can execute twice for the
duration of the outage, which is what the metric is for: alert on it, do not assume the guarantee held.

The striped lock table is the right shape for its job: it is
the fallback for a host that registers no `IDistributedLock` at all, which in practice means a
single-replica host or a test. There, duplicates of the same key hash to the same stripe and serialize
correctly. The striping is the deliberate part. The obvious shape, one `SemaphoreSlim` per key in a
`ConcurrentDictionary`, forces a choice between two defects, and the framework's own class docs say so:
remove the entry when the last holder releases and you open a window where one caller waits on a
semaphore that is no longer in the table while a second caller creates a fresh one (both then run
concurrently, which is exactly what the lock exists to prevent); never remove it and a caller-supplied
idempotency key grows the table without bound. A fixed 256 stripes has neither problem. The cost is that
two unrelated keys can share a stripe and briefly serialize against each other, which is harmless here
because every caller re-checks its own key's cache entry after acquiring.

(One detail worth knowing: what gets cached is a **2xx** result that a status code plus an optional JSON
body can represent. That is an `ObjectResult` (200/201/202 with a payload) or a body-less `StatusCodeResult`
such as the 204 from `NoContent()`, which stores an empty body and replays as a bare status code rather
than as JSON with no content. Non-2xx results are deliberately not stored, because replaying a transient
500 for the whole retention window is worse than letting the retry actually execute. Redirects and file
results are skipped: the record carries a status code, a JSON body, the `Location` and `ETag` headers, and
the hashes of the request body and target that produced them, and nothing else.)

## The same problem shows up on the broker, and the inbox is the matching mechanism

HTTP retries are one source of duplicates. The other is the message broker.

MMCA.Common's outbox gives **at-least-once** delivery: an event may be published twice (the publish
succeeded but the "mark processed" step did not), never zero times. At-least-once is the correct,
durable guarantee. But it has a direct consequence: **any consumer of a broker event can receive the same
event twice, and must be idempotent to be correct.**

The `[Idempotent]` attribute solves this *for the HTTP edge*: a retried `POST` is deduplicated by its
idempotency key. The broker side has its own answer, a durable **inbox**: the consumer-side
counterpart to the HTTP filter, documented in ADR-021 and credited on the scorecard's §6 row as a
genuinely idempotent inbox consumer (dedup by `MessageId` via `IInboxStore`):

- `IInboxStore` (`EfInboxStore` for the real EF implementation, `NoOpInboxStore` when it is turned off)
  records each handler that processed a message as one row in an `InboxMessages` table, keyed per
  handler on the pair (`MessageId`, consumer) with a unique index on that pair, so an at-least-once
  redelivery skips exactly the handlers that already succeeded.
- `IntegrationEventConsumer` hands the delivered event to one shared consume loop. The loop reads the
  handlers already recorded for the message once, then takes each handler in registration order: a
  recorded one is skipped, any other runs and is then recorded with `RecordAsync`. A handler that throws
  rethrows at once with nothing recorded for it; the handlers before it stay recorded, so the retry or
  redelivery runs only the failed handler and the ones after it. The framework's own handlers derive from
  `ScopedIntegrationEventHandlerBase`, which opens a DI scope of its own per delivery and, before the
  subclass runs, stages that handler's inbox row in that scope. A subclass that saves on the scope
  commits the row in the same transaction as its own writes, as long as those writes go to the same
  physical database as the inbox; a handler that also writes elsewhere has one transaction per database,
  and the one holding the inbox row commits last, so a crash in between redelivers the message. A subclass
  that never saves is recorded by the loop after it returns. The row rides the scope's first successful save, so when a
  subclass saves and then throws, the base revokes its row before the rethrow and the redelivery runs
  that handler again.
- The posture is resolved from the transport. `MessageBusSettings.EnableInbox` is a nullable bool left
  unset by default, and `IsInboxEnabled` reads that as on for a broker and off for the in-process
  provider, which has no redelivery to dedup. The setting only acts on a broker host, because the
  in-process provider wires no consumer-side messaging at all: a broker host that sets
  `MessageBus:EnableInbox=false` gets the no-op store plus one startup warning recording the opt-out,
  while `true` on an in-process host registers nothing.

The retry half is wired too: the framework's own receive pipeline, shared by every broker transport, runs
the consumer again after a failure, each attempt in a fresh DI scope with an exponentially growing delay,
up to `MessageBusSettings.RetryLimit` retries (default 5), then asks the transport for a second-level
redelivery and dead-letters a failing message only once those are spent too (one it does not recognize,
cannot read or cannot trust, or one older than the inbox keeps its rows, is dead-lettered at once). The consumer rethrows on handler
failure so that pipeline sees it. So the honest framing is: the HTTP write path is idempotent-by-attribute (the
scorecard credits the filter under §9 and §10, where the §10 row, scored Implementation 8, lists the
filter taking a distributed lock with the stripe as fallback among its evidence, while §29 covers the Polly
handlers and the outbox's graceful degradation), and the broker consumer path dedups each handler by
`MessageId` by default on any broker transport. That dedup is at-least-once-with-dedup, not
exactly-once: a crash after a handler's own commit and before its row is recorded redelivers the message
to that handler (only a base-class handler saving on the inbox's database closes that window, because its
row commits with its writes, and one that saves more than once must do it inside
`ExecuteInTransactionAsync`, since the first save commits the row and a crash between two saves would lose
the later one), so handlers must stay safe to repeat with the inbox on. The remaining discipline is treating the explicit opt-out as a decision with a
cost, and writing every handler to be safe to repeat.

## Trade-offs, honestly

- **Clients must send a stable key, from a stable identity.** Idempotency is a contract, not magic. If a
  client generates a fresh key per retry, every retry is a "new" request and the dedup never fires. And
  because the cache key includes the caller, a retry that arrives under a different identity (a token
  exchange between the attempts, a rotated anonymous address) misses and re-executes. That is the correct
  trade against replaying one caller's response to another.
- **A key reused with a different body or target is refused, not replayed.** The record stores hashes of
  the request body and target that produced it, so the same key arriving with a changed payload, or aimed
  at another resource behind the same route, gets a `422` instead of the earlier response. That is the
  safe answer (replaying would report success for a write that never ran), but it means a client that
  mutates its payload between attempts, adding a client-side timestamp to the body, say, has to mint a
  new key too, and so does a client that reuses one key across resources.
- **The window is bounded.** Replay works for the retention window (default 24h, max one week). A retry
  after the window expires re-executes. Size the window to your realistic retry horizon.
- **Only successful, JSON-shaped responses replay.** A 2xx `ObjectResult` or a body-less 2xx
  `StatusCodeResult` is cached. Failures are not, and neither are redirects or file results. Of the response
  headers, only `Location` and `ETag` travel with the record; any other header the original wrote is not
  replayed.
- **Cross-replica exclusivity is a deployment property, not a guarantee.** You get it where a Redis
  multiplexer is registered. A host without one falls back to the process-local lock or the stripe, and
  there two duplicates on different instances can both miss the cache and execute. Even with Redis the
  lock is best-effort by design (one instance, not Redlock), so a write worth protecting should still be
  naturally idempotent or guarded by a unique constraint.
- **A mid-flight duplicate can get a 409 instead of a replay.** If the original is still running after the
  5 second wait and nothing is cached yet, the duplicate is told to retry with the same key. A client that
  treats every non-2xx as fatal will read that as an error; it is the honest alternative to a double write.
- **The guard fails open, so the guarantee is best-effort by design.** A faulting cache or lock backend is
  counted on `idempotency.degraded` and the action runs unguarded rather than erroring. Availability wins
  deliberately, and the price is that duplicates can execute twice while the backend is down. Treat that
  metric as an alert, not a dashboard decoration.
- **The inbox narrows the consumer-side duplicate problem; it does not remove it.** The inbox above
  resolves on for a broker and off for the in-process provider, and a broker host can turn it off with
  `MessageBus:EnableInbox=false`. Wherever it resolves off, every duplicate reaches your handlers; wherever it
  resolves on, a crash between a handler's commit and its inbox record still redelivers the message to
  that handler, unless the row committed with the handler's own writes. Either way, every consumer's
  idempotency is code you own and test.
- **Partial failure across the handlers of one event re-runs only what failed, not what it wrote.** The
  inbox records each handler separately, so a redelivery skips the handlers that already succeeded and
  runs the failed one and those after it. Revoking a failed base-class handler's inbox row does not undo
  whatever that handler saved before it threw: that is its own idempotency concern. And if the revoke
  itself fails, it is logged at Error and the redelivery skips that handler for that message. Registration
  order decides which handlers a failure holds back, so ordering across the handlers of one event is still
  yours to reason about.

None of these are reasons to skip idempotent writes. They are the reasons to make the key contract
explicit and to write your broker consumers defensively.

## Apply this even without MMCA

The pattern ports to any HTTP stack:

1. Accept an **`Idempotency-Key` header** on write endpoints and require clients to keep it stable across
   retries.
2. **Cache the first response** (status, body, and the headers a client acts on, such as `Location`) for a
   bounded window and replay it verbatim for duplicates. Key the entry on a hash of caller identity plus
   method plus route plus the client's key, never on the bare client value: otherwise two callers who pick
   the same string read each other's responses. **Store a hash of the request body with the record** and
   compare it before replaying, so a key reused with a different payload is refused rather than answered
   with a success that never happened; if the key holds a route template rather than the concrete path,
   store and compare a hash of the path plus query as well.
3. **Hold a lock across execute-and-store**, not just across the cache check, and re-check after
   acquiring. Use a lock every replica can see (`SET NX PX` with a compare-and-delete release is enough),
   because a per-process lock only serializes duplicates that land on the same instance. Answer a
   duplicate you cannot serialize with a retryable `409` rather than executing it. If you do fall back to
   an in-process lock, prefer a fixed set of striped locks over a per-key dictionary: a client-supplied
   key is unbounded, and evicting entries races.
4. **Decide, in advance, what happens when the cache or lock is down.** Failing open (run the action
   unguarded, count the degradation on a metric) keeps writes available and accepts duplicates during the
   outage; failing closed keeps the guarantee and takes the endpoint down with the cache. Either is
   defensible; having no answer means you get whichever one your exception handling stumbles into.
5. Remember that **the broker has the same problem**: at-least-once delivery means consumers will see
   duplicates, so make them idempotent (an inbox keyed on message id is the durable form).

The takeaway: **a retry is only safe if the operation it retries is idempotent. Make your writes safe to
repeat at the edge with a key, and make your event consumers safe to repeat with an inbox, because
at-least-once delivery will eventually hand you a duplicate.**

---

**What we covered:** why a retrying client turns a non-idempotent `POST` into a double-write, how
the `[Idempotent]` attribute plus an `Idempotency-Key` header caches and replays the first response under a
distributed lock that spans execute-and-store, why the record is bound to hashes of the request body and
target so a reused key with a changed payload or a different resource is refused instead of replayed,
what the filter does when the cache or
lock itself is down, how this ties to the outbox's at-least-once delivery, and the consumer-side inbox
that handles the same duplicate problem on the broker, on by default for any broker transport.

**Next in the series:** the self-invalidating query cache a host can opt in to, where a write
evicts the reads it staled instead of leaving them stale.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the API-hosting chapter of the
onboarding guide, or `dotnet add package MMCA.Common.API` and try it.*
- Repo: `https://github.com/ivanball/MMCA.Common`

*Tags: .NET, C Sharp, Web API, Distributed Systems, Resilience*

*Notes: 2026-12-24: a handler writing to several databases has one transaction per database, inbox database last
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/ScopedContextSet.cs:55-61`,
`.../Persistence/Inbox/EfInboxRecorder.cs:17-23`); several saves need `ExecuteInTransactionAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:55-58`); unknown,
unreadable, origin-rejected and past-horizon messages are dead-lettered without a retry
(`.../Messaging/Consumers/BrokerReceivePipeline.cs:117-145`, `:170-206`); the next-in-series line names the query cache as a
host opt-in.
Re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:4,14`). **Corrected this
pass (2026-12-11):** (A) The inbox bullets describe the per-handler key. The row is keyed on (`MessageId`,
`Consumer`) with the unique `IX_InboxMessages_MessageId_Consumer`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:157-159`,
table `:141`, `Consumer` column `:148-152`, `ConfigureInbox` `:138`; `.../Persistence/Inbox/IInboxStore.cs:3-16`,
`GetProcessedConsumersAsync` `:28`, `RecordAsync` `:41`; ADR-021 Revision 2026-11-30,
`Website/docs-src/adr/021-consumer-inbox-idempotency.md:47`). No inbox `TryBeginAsync`, `CompleteAsync` or
`Abandon` exists in `Source/`: `IntegrationEventConsumer` delegates to `InboxHandlerLoop.RunAsync`
(`.../Messaging/Consumers/IntegrationEventConsumer.cs:83-90`), which reads the recorded consumers once
(`.../Messaging/Consumers/InboxHandlerLoop.cs:51-59`), skips a recorded handler (`:61-65`), otherwise invokes it
and calls `RecordAsync` (`:69-77`, crash comment `:73-76`), and rethrows a failure with nothing recorded for it
(`:97-104`; per-handler rationale `:11-18`). (B) `ScopedIntegrationEventHandlerBase` stages its own row through
`IInboxRecorder` before the subclass runs
(`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:36-43`, `Stage`
call `:79-84`); atomicity holds only when the handler writes to the inbox's physical source
(`.../Persistence/Inbox/EfInboxRecorder.cs:14-22`); the base revokes its row on any failure
(`ScopedIntegrationEventHandlerBase.cs:45-51`, `:96-103`), and a failed revoke is logged at Error, after which the
redelivery skips that handler (`:147-149`, log `:172-176`). The two inbox trade-off bullets and the "honest
framing" paragraph follow. (C) `IdempotencyRecord` carries a sixth field, the nullable `RequestTargetHash`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs:27-33`, doc `:21-26`), the
SHA-256 of path plus query (`.../Idempotency/IdempotencyFilter.cs:209-213`, fingerprint built `:143-145`). Replay
checks the body (`:412-418`) and then the target when one is stored (`:422-429`), answering `TargetMismatchResult`,
a 422 "already used for a different request target" (`:360-369`); ADR-017
(`Website/docs-src/adr/017-request-idempotency.md:75-84`); conflict kinds `body_mismatch` and `target_mismatch`
(`.../Idempotency/IdempotencyMetrics.cs:24`, `:29`). The contract list, the body-binding paragraph, the step-1
pseudo-code, the caching parenthetical, the trade-off bullet, step 2 of "Apply this" and the recap follow. (D) The
filter is not described as depending on scoped services: it takes only a logger (`IdempotencyFilter.cs:71`) and
reads `ICacheService`, a singleton (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:84`),
from the request's services (`IdempotencyFilter.cs:146`), and is registered scoped
(`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs:87-90`); the attribute is a
`ServiceFilterAttribute` (`.../Idempotency/IdempotentAttribute.cs:22`). (E) The header grounding adds
`InboxHandlerLoop.cs`, `ScopedIntegrationEventHandlerBase.cs` and the ADR-021 file; the ADR list is unchanged.
**Anchors re-read 2026-12-11.** `IdempotencyFilter.cs`: class `IAsyncActionFilter, IAsyncResourceFilter` `:71-72`;
`idempotency:` prefix `:79`; `KeyLocks` `:94`; 30s time-to-live `:101`; 5s wait `:108`; `EmptyBodyHash` `:114-115`;
`OnResourceExecutionAsync` `:123` (`EnableBuffering` `:126`); cache key built `:142`; fast path `:149`;
`IDistributedLock` from DI `:154`, stripe fallback `:157`; `ReadIdempotencyKey` `:169`; `ComputeRequestBodyHashAsync`
`:188` (hash `:195`); `ExecuteUnderProcessLockAsync` `:219`; distributed acquire `:270`; lock fault counted `:275`
and run unguarded `:277`; 409 path `:285-289`; `ExecuteAndStoreAsync` `:306`; `InFlightDuplicateResult` `:321`;
422-not-409 rationale `:338-340`; `BodyMismatchResult` `:342-351`; `TryReplayAsync` `:391`; cache read fault
`:402-407`; `X-Idempotent-Replay` `:434`; `Location` and `ETag` replay `:438-442`; store fault `:505`; `BuildRecord`
`:514` (`ResolveLocation` called `:537`, defined `:563`); `IsSuccess` `:586` (2xx range); `BuildCacheKey` `:600`
(subject `:602-603`, newline join `:610`, SHA-256 `:611`). Faults count on `idempotency.degraded`
(`IdempotencyMetrics.cs:52`). The generic create and update actions carry `[Idempotent]`
(`.../Controllers/AggregateRootEntityControllerBase.cs:76`, `.../Controllers/CrudEntityControllerBase.cs:90`). Lock
registration: `AddInfrastructure` calls `AddCaching`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:153`); `AddCaching`
(`.../DependencyInjection.Caching.cs:29`) registers `TryAddSingleton<IDistributedLock>` (`:118`; `RedisDistributedLock`
`:126`, `InProcessDistributedLock` `:131`). Inbox posture: `MessageBusSettings.EnableInbox` is `bool?`
(`.../Messaging/MessageBusSettings.cs:139`), `IsInboxEnabled` `:149`, `RetryLimit` default 5 `:95`; registration in
`.../DependencyInjection.Messaging.cs` (in-process early return `:75-77`, `EfInboxStore` `:162`, `NoOpInboxStore`
`:176`, `InboxDisabledWarningService` `:181`). POST and PATCH retry off in the global handler
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:99`). Scorecard: evidence as of 2026-12-08 at
v1.341.0 (`Website/docs-src/governance/common-ArchitectureScorecard.md:5`), Maturity 97.3% (319/328) `:9`,
Implementation 85.1% (698/820) `:10`; section 6 credits the inbox consumer `:70`, section 9 the filter `:73`, section 10 (Implementation
8) the filter's `IDistributedLock` `:74`, section 29 the Polly handlers plus outbox degradation `:93`.
**Carried from earlier passes, NOT re-read 2026-12-11** (the 2026-12-11 audit raised no finding on them; anchors
as last recorded on 2026-11-25 and may have shifted): the broker receive pipeline
(`.../Messaging/Consumers/BrokerReceivePipeline.cs:12-26`, attempts `:179-215`, redeliver `:162-167`, dead-letter
`:176`; `.../Messaging/Transports/BrokerTransportPolicies.cs:27`); the ADR-144 paragraph
(`Website/docs-src/adr/144-offline-writes-and-delta-reads.md:20`, `:23-25`, `:72`; the link target covers
`IConnectivityStatusService` only, `Website/docs-src/articles/device-capability-abstraction.md:30`); the UI client key
rule (`.../UI/Services/Api/AuthenticatedServiceBase.cs:126-192`; `.../Services/Api/EntityServiceBase.cs:18`, `:174`);
the gRPC retry limited to pre-send failures (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/DependencyInjection.cs:148-160`);
`NonIdempotentAttribute.cs:23` and `IdempotencyConventionTestsBase.cs:3-16`; `IdempotencySettings.cs:15-16` (24 hours,
`[Range(1, 168)]`); `RedisDistributedLock.cs:11`, `:20`, `:37`, `:67`; `InProcessDistributedLock.cs:52-54`;
`IDistributedLock.cs:20-30`; `KeyedSemaphoreStripe.cs:8-25`; replica counts in `MMCA.ADC/infra/main.bicep` and
`MMCA.Store/infra/main.bicep`; ADR-017 caller-scoped subject and fail-open sections. The newline-separator claim
stays narrowed to the client key, since nothing validates the subject claim or the decoded-path route fallback.
**History (ledger only):** the 2026-11-25 pass replaced a MassTransit retry policy with the framework's own receive
pipeline (MassTransit removed in v1.316.0, ADR-118). The 2026-12-11 pass replaced the message-wide inbox
description (`TryBeginAsync`, `Abandon`, `CompleteAsync`, unique index on `MessageId` alone in
`ApplicationDbContext.cs`), which ADR-021's 2026-11-30 Revision (v1.324.0) retired, and added the target hash from
ADR-017's 2026-12-03 Revision. **Flag (2026-11-25, not re-checked):** ADR-021 described MassTransit applying the
retry and dead-letter policy; outside this article's scope. Owner decision 2026-10-22: the header and the series
README mapping row carry Rubric sections 6, 9, 10 and 29, matching the four scorecard credits above.*

- Full series index: https://ivanball.github.io/writing.html
