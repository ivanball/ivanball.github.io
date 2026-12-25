# Ephemeral by design: sub-second live channels over one SignalR hub

> Series: MMCA.Common · Article #22 (deep-dive) · Pillar P2/P3 · Group G10,G26 · Rubric §5,§7 ·
> ADR-039, ADR-121, ADR-074 ·
> Status: grounded in `Website/docs-src/adr/039-live-channel-push.md`,
> `Website/docs-src/adr/074-recurring-job-scheduler.md` and the framework source
> (`ILiveChannelPublisher`, `NotificationHub`, `SignalRLiveChannelPublisher`,
> `NullLiveChannelPublisher`, `IScheduledJob`, `ScheduledJobRunner`) plus the ADC gRPC-ingress
> adoption. No em dashes.

**Subtitle:** Conference-day polls and Q&A need small events fanned out to whoever is watching the page
right now, and persisting them is wrong. Here is how MMCA.Common adds interest-group channels to its
single SignalR notification hub and splits durable from ephemeral at the publisher boundary, without a
second WebSocket.

---

You have a durable notification pipeline. It is careful and correct: it resolves recipients, writes one
inbox row per user, and fires a best-effort real-time push, with the inbox as the source of truth. It is
the pattern from Article 21 in this series, and it is the right shape when a user must be able to find
the message minutes later.

Now the conference floor opens a live poll. Two hundred phones are looking at the same question, votes
are landing several per second, and every one of them needs to light up the running tally on every other
screen in under a second. Reach for the durable pipeline here and you inherit all the wrong costs. Every
vote would take the outbox hop (ADR-003): a row written in the same transaction as the aggregate, then a
background processor, woken by the post-save signal, that publishes it on. That machinery exists so
delivery survives a crash, and a tally needs to survive nothing. You would write a per-user
inbox row for a tally that is worthless a second later and that nobody will ever open. You would persist
data whose entire value is that it is on screen right now.

The other instinct is to stand up a second SignalR hub for live traffic. That doubles the WebSocket
connection count per client and forces you to solve auth, reconnect, and the scale-out backplane twice,
then split the client-side connection management in two. You now maintain two of everything to carry one
more kind of message.

## Two message shapes, not two transports

The mistake in both approaches is treating "durable notification" and "live update" as if the difference
lives in the transport. It does not. Both are small messages pushed over a WebSocket. The difference is
the delivery contract:

- A **durable notification** is something a user must be able to find later. It is inbox-backed, it
  survives an offline user, and losing it is a bug.
- A **live channel event** is something that only matters while it is on screen. It is broadcast to an
  interest group rather than a user list, it is never persisted, and it carries no delivery guarantee.
  Losing it is fine, because the next fetch shows the truth anyway.

ADR-039 makes that the whole design: one realtime transport, and the durable-versus-ephemeral decision is
taken at the **publisher boundary**, not the transport. `IPushNotificationSender` for the first kind,
`ILiveChannelPublisher` for the second. Same hub, same connection, two contracts.

## The MMCA answer: one hub, two publisher paths

The single `NotificationHub` gains channel semantics. A channel is just a SignalR group named by a key
like `event:1` or `session:123`, and the hub gets its first client-invokable methods: `JoinChannelAsync`
and `LeaveChannelAsync` (surfaced as the `JoinChannel` and `LeaveChannel` hub-method-name constants) map
the calling connection into or out of that group. Alongside the existing `ReceiveNotification` method
name it now also declares `ReceiveChannelEvent`, the client-side method channel events arrive on. Four
method-name constants, one hub.

Publishing rides a new Application-layer port, `ILiveChannelPublisher`, that sits right beside
`IPushNotificationSender`:

```csharp
// The publisher interface. Application code depends only on the port, never on SignalR:
//   ILiveChannelPublisher.PublishAsync(channelKey, eventName, payloadJson, ct)   // ephemeral, no persistence
//   IPushNotificationSender.SendToUsersAsync(...)                                // durable, inbox-backed

// 1. The command handler commits the durable truth and returns the caller's fresh tallies.
//    It holds neither the publisher nor the queue: the aggregate raised LivePollVoteChanged,
//    and the broadcast hangs off that event instead.
await unitOfWork.SaveChangesAsync(ct);
var results = await resultsBuilder.BuildAsync(poll, command.UserId, ct);  // includes the caller's own vote
return Result.Success(results);

// 2. The domain-event handler runs after that save, inside the same request; only the drain
//    to the publisher runs off the request path. The handler rebuilds the
//    tallies with no caller identity, so MyVoteOptionId stays null and no per-user field can
//    ride the broadcast.
var results = await resultsBuilder.BuildAsync(poll, userId: null, ct);
var channelKey = poll.SessionId is { } sessionId
    ? LivePollChannel.ForSession(sessionId)                               // "session:123"
    : LivePollChannel.ForEvent(poll.EventId);                             // "event:1"

// Enqueue returns void, deliberately: the channel is DropOldest, so it evicts to make room
// rather than refusing the write, and there is nothing here for a caller to branch on. Drops
// surface through the channel's itemDropped callback: DroppedCount plus a warning per drop.
// The last two arguments coalesce tallies: one pending broadcast per poll, newest tally wins.
liveChannelPublishQueue.Enqueue(new LiveChannelPublishWorkItem(
    channelKey,
    LivePollChannel.PollResultsChanged,
    JsonSerializer.Serialize(results, JsonSerializerOptions.Web),
    LiveChannelPublishWorkItem.PollTallyKey(poll.Id),
    results.TalliedAtTicks));
```

Three things in that block are load-bearing. First, the broadcast is enqueued **after** the commit, and
it is the placement that guarantees it. The framework's domain-event interceptor runs in-process
handlers only after a save succeeds: straight after a plain `SaveChangesAsync`, which commits on its own,
and, inside a command that opts into the transactional decorator, deferred until the commit succeeds and
dropped on rollback. `CastVoteCommand` does not opt in, so its save commits by itself and the handler for
the `LivePollVoteChanged` domain event runs right after it. Hanging the enqueue off that handler makes
post-commit delivery a property of where the work is attached rather than of sequencing code, and it
keeps holding if the command is ever wrapped in a transaction, where an inline enqueue would run while
the transaction is still open and a rollback could leave clients told about a vote that never persisted.
The enqueue itself is a non-blocking write to a
bounded in-process queue, and a single-reader hosted drain worker forwards each item to the publisher
off the request path (BR-229), so a hub hiccup, a slow peer, or a down Notification service can neither
stall nor fail the command.

Second, the payload is a **pre-serialized JSON string**. There is exactly one serialization point,
at the enqueue edge, and the same opaque string rides every hop unchanged. The port's contract is
`PublishAsync(channelKey, eventName, payloadJson, ct)`, and no serializer type crosses it.

Third, a queue that evicts cannot report a drop through its return value. The channel is configured
`DropOldest`, so until the queue is completed at host shutdown the underlying `TryWrite` cannot fail: it
makes room rather than refusing the write.
A bool return would therefore be a promise the queue cannot break, and an "if the enqueue failed, log
it" branch written against it is dead code that makes every drop under backpressure look impossible. So
the port method is `void Enqueue(LiveChannelPublishWorkItem workItem)`, and its own contract says the
queue never rejects an item, leaving nothing for a caller to branch on. The one write it refuses is a
late one after shutdown has completed it, and that refusal is silent by design, because the host is
stopping and the broadcast was best effort anyway. Drops go through the channel's
`itemDropped` callback instead: each one increments a `DroppedCount` and logs a warning with the running
total, so a drain falling behind is visible rather than inferred from missing client updates.

The implementation is chosen at the composition root, the same null-object discipline the durable sender
uses. Infrastructure registers a no-op `NullLiveChannelPublisher` as the default, so the port resolves in
every host whether or not real-time transport is configured. `AddPushNotifications(configuration)` then
replaces it with `SignalRLiveChannelPublisher`, which is an eight-line class: it group-sends
`ReceiveChannelEvent` through `IHubContext<NotificationHub>`. It never holds a hub connection itself, so a
host that never calls `AddPushNotifications` keeps the no-op and the publishing code still resolves and
runs with nothing on the wire.

## Joining a channel, and why the key is validated

Channel membership is a property of the one existing connection, which is the point of not adding a second
hub. On the browser side, `NotificationHubService` carries both traffic kinds on that connection.
`JoinChannelAsync` and `LeaveChannelAsync` track membership, and `OnChannelEvent` registers **multicast**
subscriptions, so an invisible layout listener and the page in front of you can observe the same channel
concurrently without fighting over one callback. Every tracked channel is re-joined automatically on
`Reconnected`, because SignalR group membership does not survive an automatic reconnect: the server starts
the new connection with no groups, so the client has to rejoin or it goes silent after the first blip.

The join is not a free-for-all. `JoinChannelAsync` on the hub validates the requested key against
`PushNotificationSettings.ChannelKeyPattern` (default `NotificationScopeKey.Pattern`, which is
`^(event|session):[0-9]+\z`, anchored with `\z` rather than `$` so a trailing newline cannot slip
through) and throws a `HubException` on a miss, so a client cannot subscribe itself to
`admin:secrets` by inventing a group name. The pattern is a configurable regex (compiled once and cached,
with a one-second match timeout), so the framework closes the obvious abuse vector without hardcoding any
app's channel vocabulary.

Shape is not entitlement, though, and the hub says so in its own comment: a well-formed key does not
get anyone into a channel by itself. The hub asks `IChannelJoinAuthorizer` after the pattern check and
before the group membership exists, so a caller who is not entitled to a channel never receives a single
payload published to it. Joins fail closed: with no `IChannelJoinAuthorizer` registered the hub refuses
every join and logs a warning, so a host that uses channels must register one. The connection itself is bounded on the same hub:
`PushNotificationSettings.MaxConnectionsPerUser` (default 20) caps live connections per user identifier
per replica, and a refused connection hands its slot straight back, so aborted connections draining out
cannot lock an account out of its own tab.

## Crossing a service boundary: the gRPC ingress

Here is where the publisher abstraction earns its keep. In ADC the module that raises live events (Engagement, running the
poll and Q&A handlers) is **not** the host that maps the hub. The Notification service maps it, because it
is the only process whose `IHubContext` can reach the connected clients. So Engagement cannot call
`SignalRLiveChannelPublisher` directly, there is no hub in its process.

ADR-039 anticipated exactly this: "a host that does not map the hub can replace the registration with its
own transport." ADC does that with a gRPC adapter. Engagement calls `AddNotificationLiveChannelClient()`,
which registers a typed gRPC client and `Replace`s (not `TryAdd`s) the `ILiveChannelPublisher`
registration with `LiveChannelPublisherGrpcAdapter`. The publishing handlers do not resolve that port at
all: the vote and upvote domain-event handlers enqueue the pre-serialized payload onto the in-process
publish queue and return. The single-reader drain worker resolves `ILiveChannelPublisher` per item, which in this process
is the gRPC adapter, and it forwards the payload over `PushToChannel` under a tight two-second deadline.
The adapter itself swallows nothing: a transport, resolution or broken-circuit failure propagates out of
it to the drain, whose `BestEffort.ExecuteAsync` wrapper logs one Warning and counts it on the
`besteffort.dispatch.failed` meter. Swallowing in the adapter as well would hide every push failure from
that meter. The best-effort boundary is the drain, and because the forwarding runs off the request path,
neither a slow nor a down Notification service can add a millisecond to an Engagement vote.

The queue is applied everywhere, not just on the two hot paths. The four lower-frequency command handlers
(closing a poll, opening one, submitting a question, moderating one) publish one broadcast per operator
action, which is little enough to argue for awaiting `PublishAsync` inline. They enqueue anyway, and the
argument for that is not latency: an inline await also makes every one of those commands hostage to a
peer it has no reason to depend on. All four inject the queue and enqueue after the save, so not one
command handler in the module awaits a gRPC publish, and none of them wraps a publish in a hand-rolled
`try`/`catch`. The two question handlers do carry a guard, the framework's `BestEffort.ExecuteAsync`
helper rather than a local catch: one Warning plus one increment of a `besteffort.dispatch.failed` meter
tagged by operation name. It covers the serialization and the enqueue, which must never fail a question
that has already committed. Nothing is read first: the payloads carry ids only, and moderators reload
their queue on the signal. A broadcast path that has quietly stopped working is then a number an operator
can alert on instead of a log line nobody reads.

On the Notification side, `LiveChannelGrpcService` receives the RPC, checks its shape, and delegates to
its own `ILiveChannelPublisher`, which in that host is the real `SignalRLiveChannelPublisher`. The edge
writes to every connected client, so it is not left to internal-only reach: Notification maps it under
the service-only `ServiceCaller` policy, and Engagement's live-channel client attaches its own service
token, because the drain runs with no HttpContext and has no user bearer to forward. A signed-in user's
bearer is refused. The shape check then runs on every admitted call and bounds the payload: a channel
key or event name that is blank, longer than its cap (200 and 100 characters) or outside `[a-z0-9:.-]`, or a payload over 64 KiB of
UTF-8, is refused with `InvalidArgument` before it reaches the publisher. The payload's opacity is still
what makes the relay trivial: the service counts its bytes and never deserializes it, and neither does
any other hop, so no shared payload type has to cross the wire.

The one piece of real infrastructure this needs is the transport profile from ADR-012. Notification's
default Kestrel endpoint stays `Http1AndHttp2` so the SignalR WebSocket upgrade handshake still works,
and its cleartext gRPC ingress lives on a **dedicated `Http2`-only endpoint** named `grpc` alongside it.
That mixed-endpoint profile is what lets one service serve both a WebSocket to browsers and an h2c gRPC
ingress to peers.

## The queue is where you say what the work is worth

The publish queue in this article is one instance of a general contract (ADR-121): ephemeral work that
outlives a request goes on a bounded `Channel<T>` singleton, drained by a `SingleReader` hosted worker.
The field that says what the work is worth is `FullMode`, and it is a per-job choice rather than a
rule.

The live-channel queue chooses `DropOldest`:

```csharp
private const int Capacity = 1024;

_channel = Channel.CreateBounded<LiveChannelPublishWorkItem>(
    new BoundedChannelOptions(Capacity)
    {
        FullMode = BoundedChannelFullMode.DropOldest,
        SingleReader = true,
        SingleWriter = false,
    },
    itemDropped: OnItemDropped);
```

`DropOldest` is the right answer here precisely because the payload is ephemeral: a page that misses a
broadcast still finds the truth on its next fetch. Tallies barely compete for room at all. They coalesce
to one pending broadcast per poll or question, where a newer tally replaces the pending one, so a burst
of votes takes one slot and `DropOldest` only bites when the drain stalls. A consequence worth knowing:
under `DropOldest`, `TryWrite` on an open channel always succeeds, because the channel evicts to make
room rather than refusing. A caller checking the return value learns nothing, so a drop is observable
only through the `itemDropped` callback and the discarded-broadcast counter it feeds.

The contract's other mode is a capacity-one channel with `DropWrite`, for a job whose requests
coalesce: any number of requests made while one is pending collapse into it, and the drop is the
intent. What the contract does not carry is `BoundedChannelFullMode.Wait`, the mode that would make a
full queue refuse a request instead of discarding one. Work where silently dropping a request is a bug
rather than backpressure is the wrong fit for an in-process queue at all, whatever its full mode, and
that is a question about durability rather than capacity.

There is a prior question, though, and it decides whether a channel is the right home at all. An
in-process queue is exactly as durable as the replica holding it. A graceful stop drains rather than
drops: the drain worker completes the queue, cancels its in-flight publish (that one item is lost),
then publishes what remains in FIFO order inside a single five-second budget and logs a count of
whatever it has to abandon. A crash takes every pending item with it, and so does a stop whose budget
runs out. That is the correct trade for a poll tally, whose value expires in a second anyway, and it
is why both ADR-121 work queues across MMCA.Common, MMCA.Store and MMCA.ADC sit in ADC's Engagement
module and both carry best-effort signals: the live-publish queue, and a capacity-one `DropWrite` flag
(`BookmarkCacheEvictionSignal`) that coalesces any burst of bookmark changes into one pending cache
eviction. (The framework's PostgreSQL broker receiver holds the one other bounded channel, a
capacity-one `DropWrite` wake flag that carries no work: the messages it wakes for live in the
database.) Work that a restart must not lose goes
in a row instead. ADC's AI scoring pass over an event's sessions is that kind of work, so the
organizer's request writes one durable internal command row and returns, and the framework's processor
claims it, restores the requesting organizer's principal and runs the pass through the ordinary CQRS
pipeline under a per-event distributed-lock claim taken with a zero wait, so a duplicate trigger skips
rather than queues behind the run in flight. That mechanism, and how it sits beside channels and cron,
is Article 51 in this series, "Four Ways to Do Work Later: Channels, Cron, the Outbox and Durable
Internal Commands".

The reusable idea is that "put it on a queue" is not a design decision, it is the start of one. The
decisions are what happens when the queue is full, and whether losing the item on restart is
acceptable at all, and the honest answers differ for a presence ping and for a job someone is waiting
on.

## The sibling contract: work a clock owns

The queue above and the durable row beside it answer the same question: a request started work and must
not wait for it. Neither can answer the other one. Nothing starts a nightly retention purge except the calendar, and an
in-process bounded queue is exactly the wrong home for it. It is empty at boot, it belongs to one
replica, and it is gone on restart.

The first instinct is a periodic hosted service with a 24-hour interval, and it fails twice. An
interval is not a time of day, so "every 24 hours" lands at whatever hour the last deploy happened to
be and drifts with every restart after. And an interval-driven hosted service runs on **every**
replica, so scaling a service to three instances silently triples the purge. The second instinct is
Hangfire or Quartz.NET: a schema, a storage abstraction, a dashboard to authorize and host, and an
upgrade obligation that every extracted service host inherits. ADR-074 declines both, on the grounds
that the framework already ran a durable, multi-replica-safe polling loop in production. The outbox
claims a batch of rows with one `ExecuteUpdateAsync` that stamps a lease and a token, and each row
matches the still-unleased predicate for exactly one racing replica: a replica that wins only part of a
batch processes just the rows carrying its own token. The missing piece was a cron expression, not a product.

So the scheduler is that same claim-lease idiom pointed at a calendar:

```csharp
// A job is a name, a schedule and a body. Nothing else.
public interface IScheduledJob
{
    string Name { get; }              // primary key of the persisted row: renaming it strands the old schedule
    string CronExpression { get; }    // five-field, UTC, parsed by Cronos; Scheduler:Jobs:{Name}:Cron overrides it
    Task ExecuteAsync(CancellationToken cancellationToken);
}

// The claim is what makes scale-out safe: two replicas racing on the same row both issue this
// update, and exactly one of them matches the still-unleased predicate.
var claimed = await context.Set<ScheduledJobEntry>()
    .Where(e => e.JobName == jobName
        && e.NextRunOn <= now
        && (e.LockedUntil == null || e.LockedUntil < now))
    .ExecuteUpdateAsync(
        s => s.SetProperty(e => e.LockedUntil, leaseUntil)
              .SetProperty(e => e.LockToken, lockToken),
        cancellationToken);
```

Three members, and the third one is ordinary application code. Jobs are resolved **scoped, in a fresh
DI scope per execution**, the same way a request handler is, so a job body can take a unit of work, a
repository or a command handler and nothing about it knows it is on a schedule. It also means the
long-lived runner never captures a scoped dependency, which is the failure mode a hand-rolled timer
usually ships with.

The state is one row per job (`JobName` as the primary key, plus the cron expression, `NextRunOn`,
`LastRunOn`, the last outcome, error and duration, and the lease pair), and it lives in the **Default** data
source only. That is a deliberate split from the outbox, which exists once per physical database
because an outbox row has to be written in the same transaction as the aggregate that produced it. A
schedule has no such tie: a job belongs to the host that registered it, so a four-database host gets
one schedule rather than four copies of it contending for one occurrence. The token that won the
claim also guards the outcome stamp, so a replica whose lease expired mid-run writes nothing and
drops its stale result instead of overwriting the current holder's.

The runner is a plain `BackgroundService` rather than a fixed-period one, for the same reason the
outbox is: after each cycle it sleeps until the **earliest** `NextRunOn` among the jobs this host registered, read
through `TimeProvider`, capped at the polling interval (30 seconds by default) and floored at one
second so an overdue row another replica already holds cannot spin the loop. The cap means the wait
shortens a sleep but never removes a wake: a host whose only job is nightly still runs a cycle every 30
seconds. What the earliest-due read buys is punctuality, a job that starts on time rather than up to
one interval late. And because every timestamp comes from `TimeProvider`, a test can drive months of
schedule in microseconds. Cronos (MIT, zero dependencies)
is the one piece bought rather than built: it turns a string into the next occurrence and has no
opinion about storage or hosting.

Two consequences worth stating plainly. A missed schedule runs **once** and then advances: the next
occurrence is computed from the instant the run finished, not from the occurrence that was missed, so
a host that was down for six hours fires one purge instead of six. That is right for a purge and
wrong for a job that must produce an artifact per window, which has to make the window explicit in
its own state rather than infer it from the schedule. And the lease is renewed, but it is not a fence.
While a job runs, the runner pushes `LockedUntil` out by a full lease every half lease, guarded by the
claim token, so a long but healthy run keeps its row, and a renewal that finds the row under another
token cancels the run. A replica that stops renewing (it dies, or its renewals keep failing) loses the
row when the lease runs out, another replica can claim and run it, and the first run, if still going,
is cancelled only when a renewal next reaches the row. So job bodies carry the same idempotency
obligation the outbox already puts on event handlers.

The capability is opt-in, and the proof is a test rather than a promise: build the real model for a
host that never called `AddScheduledJobs` and the job entity is simply absent, so a consumer that
wants none of this gains no table in its next migration. In the adoption sweep all three Store
services, three ADC services and the Helpdesk web host turned it on, each running its own runner
against its own database. Engagement is the neat one for this article: the same composition root that
swaps in the gRPC live-channel adapter registers the cron runner earlier in the same file. One host,
three kinds of background work, and the thing that tells them apart is not the mechanism but who owns
the work: a request, a clock, or a committed transaction.

## Trade-offs, honestly

The ADR names the sharp edges, and they are all consequences of the ephemeral contract, not accidents:

- **Ephemeral means lossy.** A client that connects after an event was published never sees it. This is
  the defining constraint, and it shapes every consumer: features must treat a channel event as a
  cache-invalidation hint over fetchable state, not as the state itself. The high-frequency tally events
  carry the fresh counts in their payload so a page can patch in place, but the safety net is always that
  the next fetch shows the truth.
- **Type safety is by convention.** Handlers receive raw JSON and deserialize themselves. There is no
  compile-time contract on the payload; the discipline is a shared payload record in the consuming app's
  Shared project, referenced by both the publisher and the subscriber.
- **Durable notifications are still single-subscriber.** Only channel events are multicast. The single
  settable `NotificationCallback` for durable notifications remains one subscriber. Unifying the two is
  deliberate future work, not something this decision blocks.
- **Multi-replica needs the backplane.** If a hub-hosting service runs more than one replica, group sends
  only reach connections on other replicas through the Redis backplane that `AddPushNotifications` wires
  when a `redis` connection string is present. Single-replica deployments need nothing extra.
- **Best-effort is not delivery.** A publish can be discarded at five points: the producing handler's own
  `BestEffort` guard swallows a failure ahead of the enqueue (above all the vote and upvote handlers'
  reload of the poll or question), the queue evicts its oldest item when the drain stalls, the drain's `BestEffort` wrapper swallows a publish failure
  (including every transport failure the gRPC adapter propagates to it), a graceful stop aborts the
  in-flight publish and abandons whatever the five-second drain budget cannot reach, and an enqueue that
  lands after shutdown has completed the queue is refused. Most of these are observable (the eviction is
  counted on `DroppedCount` and logged with a running total, each swallow is logged and counted on the
  `besteffort.dispatch.failed` meter, and an abandoned shutdown drain logs how many it dropped), but the
  aborted in-flight item and a post-shutdown enqueue leave no trace, and observability is not delivery in
  any case. It is the correct posture for a hint over durable state, and it still means
  "the event fired" is never a guarantee. If you ever need one, you are describing a durable notification,
  which is the other publisher path.

## Apply this even without MMCA

The idea ports to any real-time stack:

1. **Split on the delivery contract, not the transport.** "Must survive an offline user" and "only matters
   on screen" are different guarantees. Give each its own publisher abstraction and let one connection
   carry both, rather than standing up a second hub.
2. **Attach the broadcast where post-commit is structural, not where it reads well.** The durable write is
   the truth; the broadcast is an optimization over it. If your framework already defers domain-event
   dispatch until after the transaction commits, hang the broadcast off the event rather than writing it
   inline in the command handler, where inside a transaction a later rollback can leave clients told about
   state that never landed. Then hand it to a background drain (or at least wrap and swallow), log the failure, move on.
3. **Serialize once, at the edge, and keep the payload opaque across hops.** A pre-serialized string makes
   a cross-service relay trivial: no hop in the middle needs the payload type.
4. **Validate client-supplied group names against a pattern.** The moment a client can name the group it
   joins, an unconstrained join is a subscription to anyone's data. A configurable regex bounds the names
   without hardcoding your channel vocabulary, and an authorizer that refuses by default decides who may
   join one.
5. **If a queue cannot meaningfully reject, do not give it a return value to ignore.** An evict-on-full
   queue accepts every write by design, so a caller's "if the enqueue failed, log it" branch is dead code
   and every drop is invisible. Deleting the branch is the small fix. The honest one is to take the return
   value off the method, so the next caller cannot write the branch again. Then count and log the drop
   where the eviction actually happens, and carry a running total so a drain falling behind shows up in
   logs rather than in confused users.
6. **Ask who owns the work before you pick the mechanism.** Work a request started and can afford to
   lose belongs on an in-process queue. Work a request started and cannot afford to lose belongs in a
   row, because an in-memory queue is only as durable as the replica holding it. Work a clock owns and
   a restart must not skip belongs in a row too, with a claim lease so three replicas do not run it
   three times. If you already have a durable polling loop (an outbox, usually), the gap between it and
   a scheduler is a cron parser, not a scheduling product.

The takeaway: real-time features do not need a second WebSocket, they need a second contract. Decide
durable-versus-ephemeral at the publisher boundary and one hub carries both.

---

**What we covered:** why the durable notification pipeline is the wrong shape for high-frequency live
updates, how ADR-039 keeps one SignalR hub and splits durable from ephemeral at the `ILiveChannelPublisher`
boundary (with a no-op default, a SignalR group-send implementation, and channel join/leave with validated
keys), why the hot-path enqueue belongs on a post-commit domain-event handler rather than inline in the
command, how an evict-on-full queue has to report its own drops, how a remote module enqueues into the
hub's channels through a best-effort, off-request-path gRPC ingress on the ADR-012 mixed-endpoint profile,
why an ephemeral event must be treated as a hint over fetchable state, and how the sibling contract for
clock-owned work (ADR-074) gets durable, multi-replica-safe cron out of the outbox's claim lease plus a
cron parser, with no scheduling product.

**Next in the series:** explicit, compile-time DTO mapping that retires reflection-based AutoMapper and
keeps a bad request a 400, not a 500.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-039 behind this
pattern, or `dotnet add package MMCA.Common.Infrastructure` and try it.*
- ⭐ Repo: https://github.com/ivanball/MMCA.Common
- 📚 Full series index: https://ivanball.github.io/writing.html
- 📄 ADR-039 (live channel push): `Website/docs-src/adr/039-live-channel-push.md` in the docs site.

*Tags: .NET, C Sharp, SignalR, Real Time, Software Architecture*

*Notes: 2026-12-24: four corrections. Joins fail closed with no `IChannelJoinAuthorizer`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs:235-244`). The question
handlers read nothing before they enqueue, and their payloads carry ids only (paths under
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/`:
`SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs:149-166`,
`SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs:216-244`). The work item carries a coalesce key and
order (`LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs:81-86`), and the queue keeps one pending
tally per key (`Live/LiveChannelPublishQueue.cs:86-117`).
2026-12-11 refresh (MMCA.Common v1.344.0), audit run wf_8bed0277-173. Body change, read in
source this run: the channel-key pattern is quoted as `^(event|session):[0-9]+\z`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs:36`, the `\z`-not-`$`
rationale `:33-34`), still the `ChannelKeyPattern` default (`PushNotificationSettings.cs:37`). Ledger
anchors re-pinned this run (values unchanged): `LiveChannelPublishQueue.cs` `Capacity = 1024` `:35`,
`CreateBounded` `:57` (options `:58-64`, comment `:55-56`); `LiveChannelPublishProcessor.cs`
`ShutdownDrainBudget` `:52`; Notification `Program.cs` `MapGrpcService<LiveChannelGrpcService>` with
`ServiceCallerPolicy` `:167` (rationale `:159-166`), `MapNotificationHub` `:157`,
`AddServiceTokenAuthentication` `:139`; `ScheduledJobRunner.cs` `MinimumWait` `:74`,
`RenewLeaseWhileRunningAsync` defined `:669` and started `:523`; `NotificationHub.cs` method-name
constants `:42,45,48,51`; `OutboxSettings.cs` `ProcessingDelaySeconds` `:50` (no initializer, so 0).
The Engagement composition-root claim is re-proven: `AddScheduledJobs` at
`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:125` (in the services callback) sits
earlier in the file than `.Register(s => s.AddNotificationLiveChannelClient())` at `:229` (in
`ConfigurePipeline`), registration comment item 4 `:163-174`, `AddServiceTokenClient` `:239`. The
sub-anchors in the older entries below that were not named here (for example the processor's
`StopAsync` range, the queue's remarks and `OnItemDropped`, the runner's renewal internals) are carried,
not re-pinned.
2026-11-25 refresh, re-verified 2026-11-25 against MMCA.Common v1.319.0. Body changes, each
read in source this run: (1) the cold open no longer prices the outbox as a 5 s hold:
`Outbox:ProcessingDelaySeconds` defaults to 0 (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:50`, re-pinned 2026-12-11,
doc `:33-43`, the post-save signal wake `:35-36`; ADR-003 Revision (2026-11-18),
`Website/docs-src/adr/003-outbox-dual-dispatch.md:708`, item 1 `:714-723`), so the cost is restated as the
durable hop plus the per-user inbox row. (2) The gRPC edge is authenticated: Notification maps
`LiveChannelGrpcService` with `RequireAuthorization(ServiceTokenDefaults.ServiceCallerPolicy)`
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:167`, rationale `:159-166`,
`AddServiceTokenAuthentication` `:139`, all re-pinned 2026-12-11), Engagement's client attaches a service token
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs:51`), and the
validation still runs on every admitted call (`.../Notification.Service/Grpc/LiveChannelGrpcService.cs:54-56`,
caps `:34-36`, charset `:43-44`, doc `:25-28`). (3) The bounded-channel census is narrowed to the two
ADR-121 work queues: Grep for `CreateBounded` this run finds `LiveChannelPublishQueue.cs:57` (re-pinned 2026-12-11) and
`BookmarkCacheEvictionSignal.cs:27` in ADC, one in MMCA.Common
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlReceiver.cs:41`,
a `Channel<bool>` of capacity 1 with `DropWrite`) and none in MMCA.Store; none is `Wait` mode. (4) The
scheduler lease is renewed while a job runs: `RenewLeaseWhileRunningAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`, defined `:669` and
started `:523` as re-pinned 2026-12-11; the sub-anchors that follow are as read 2026-11-25: half-lease interval `:575`, token-guarded renewal `:586-589`, cancel on a lost row `:591-595`,
retry sooner on a failed renewal `:605-612`), and the lost-lease cancellation is caught without a stamp
(`:495-499`). Source-prose notes, reported and not edited: `LiveChannelGrpcService.cs:17` and
`Notification.Contracts/DependencyInjection.cs:43` name the `InternalCaller` policy while `Program.cs:167`
maps `ServiceCaller` (the body follows the mapping); per the 2026-11-25 audit (not re-read here), ADR-039
Context (`039-live-channel-push.md:30`) still speaks of seconds of outbox latency and ADR-074
(`074-recurring-job-scheduler.md:187-190`) still describes the lease without renewal.
Flag (2026-11-25): only the anchors marked re-read 2026-11-25 below were re-pinned this run; the rest
(`NotificationHub`, `PushNotificationSettings`, `NotificationScopeKey`, `NotificationHubService`, the
Engagement handler, `LiveChannelPublishQueue` and `LiveChannelPublishProcessor` line numbers, the ADR-039,
ADR-074 and ADR-121 section anchors, `ApplicationDbContext`, `SchedulerSettings`, the adoption greps
and the Notification Kestrel comment) are carried, and the audit reports that many have moved. The body
claims they back were confirmed by the 2026-11-25 audit, not re-pinned here.
2026-10-29 refresh. Body changes: the queue section cites ADR-121, not
ADR-052, which is Superseded by ADR-121 (`Website/docs-src/adr/052-background-job-execution.md:4-7`;
`Website/docs-src/adr/121-ephemeral-in-process-work-queue.md:4`); the header ADR list swaps 052 for 121
to match. The "two opposite correctness decisions in `FullMode`" framing is restated around ADR-121's two
modes, `DropOldest` (`121-ephemeral-in-process-work-queue.md:73-76`) and capacity-one `DropWrite`
(`:88`, `BookmarkCacheEvictionSignal.cs:27-30`), with `Wait` named only as the mode the contract does not
carry; ADR-121 records it as the expensive half of ADR-052 that moved to durable internal commands
(`:13-20`, ADR-114). No `Wait`-mode channel exists in the three repos (the two ADC `CreateBounded` calls
are `DropOldest` and `DropWrite`). Re-anchored in place per the audit's list (sampled in source this run:
`PushNotificationSettings.cs:37`/`:50`, `NotificationHubService.cs:227`/`:320`/`:353`/`:699`,
`DependencyInjection.Notifications.cs:47-59`/`:56`, Engagement `Program.cs:204`/`:303`, Notification
`Program.cs:73`/`:295`/`:304`, ADC Identity `:253` and Conference `:358`, ADR-039 status `:3-13` and
Revision headings `:151`/`:166`); the live-poll and question-handler line moves are carried from the
2026-10-29 audit without a per-line re-read.*

*Notes: 2026-10-22 refresh (MMCA.Common v1.250.0): pass re-verified 2026-10-22 against MMCA.Common v1.250.0.
Body changes, each re-read from source this run: (1) the post-commit paragraph no longer says the vote
command runs under the transactional decorator: `CastVoteCommand` does not implement `ITransactional`
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteCommand.cs:11-14`;
no `ITransactional` anywhere under `MMCA.ADC/Source/Modules/Engagement` by Grep this run), the decorator
passes such commands through (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs:30-31`),
and the interceptor dispatches straight after a non-transactional save and defers inside a transaction
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:343-362`,
deferral `:353-359`, immediate flush `:362`, class doc `:32-37`); the inline-enqueue rollback risk is
stated as conditional on a transaction, there and in Apply-this item 2. (2) `SignalRLiveChannelPublisher`
is an eight-line class (`:11-18`). (3) The outbox claim sentence is per row: a partial claim keeps only
the rows carrying the replica's token (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:372-391`,
`ExecuteUpdateAsync` `:373`, partial-claim comment `:384`). (4) The runner's earliest-due read covers this
host's registered job names only (`ScheduledJobRunner.cs:229-235`). (5) The job row names `LastError`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobEntry.cs:57`). (6) The
Trade-offs best-effort bullet lists five discard points, adding the producing handler's own `BestEffort`
guard ahead of the enqueue (`LivePollVoteChangedHandler.cs:51`, reload `:58-62`;
`SessionQuestionUpvoteChangedHandler.cs:54`, reads `:60`, `:78`; `SubmitQuestionHandler.cs:208`;
`ModerateQuestionHandler.cs:146`). Source-prose note, reported and not edited: `CastVoteHandler.cs:83-85`,
`LivePollVoteChangedHandler.cs:19-23` and ADR-039 Revision (2026-07-24) item 1
(`Website/docs-src/adr/039-live-channel-push.md:83-91`) describe the vote command as running under the
transactional decorator, which its command record does not opt into. Anchors confirmed this run are
marked 2026-10-22 below; an anchor still marked 2026-10-08 or older is carried.
2026-10-08 refresh (MMCA.Common v1.233.0). Body changes, each re-read from source this run:
(1) the scheduler smart wait no longer claims a nightly-only host avoids 2,880 wakes a day; the polling
interval caps `ComputeWaitTime` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs:146-160`,
doc `:137-141`), matching ADR-074's own retraction (`Website/docs-src/adr/074-recurring-job-scheduler.md:84-85`,
Revision 2026-10-06 `:218-219`). (2) Two bounded channels, not one: `CreateBounded` appears in
`.../Engagement.Application/Live/LiveChannelPublishQueue.cs:33` and
`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/UserSessionBookmarks/Services/BookmarkCacheEvictionSignal.cs:27`
(capacity 1, `DropWrite`, `SingleReader`, `:27-33`; singleton at `.../Engagement.Application/DependencyInjection.cs:58`,
drained by `BookmarkCacheEvictionProcessor` registered at `.../Engagement.Infrastructure/DependencyInjection.cs:24`);
zero in `MMCA.Common/Source` and `MMCA.Store/Source` by Grep this run. Neither is `Wait` mode, so the
ledger's "no `Wait`-mode channel" statement below still holds. (3) Graceful shutdown drains rather than
drops: `LiveChannelPublishProcessor.StopAsync` (`:53`) completes the queue (`:57`), cancels and awaits
the worker (`:67`, in-flight publish aborted per doc `:34-35`), drains FIFO (`:72-75`, `DrainRemainingAsync`
`:109`) inside one `ShutdownDrainBudget` of 5s (`:50`, `:59`), and logs the abandoned count (`:77-81`,
message `:142`); class doc `:30-38`. (4) The gRPC adapter no longer swallows: failures propagate
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs:14-21`),
only caller cancellation is converted to `OperationCanceledException` (`:51-54`); the swallow is the
drain's `BestEffort.ExecuteAsync` (`LiveChannelPublishProcessor.cs:124-138`); Engagement's composition
root says the same (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:249-251`).
(5) `LiveChannelGrpcService` validates before delegating: caps 200/100/64 KiB (`.../Notification.Service/Grpc/LiveChannelGrpcService.cs:34-36`),
charset `[a-z0-9:.-]` (`:43-44`), checks `:54-56`, `ValidateName` `:65-81`, `ValidatePayload` byte count
only `:83-89`, `InvalidArgument` `:91-92`, delegation `:58-60`, doc `:24-29`. (6) The queue's never-fails
statement is scoped to an open channel: `TryWrite` cannot fail "until Complete runs at host shutdown",
and a later write is refused silently (`LiveChannelPublishQueue.cs:51-54`, `Complete` `:66`); the port
contract still says the queue never rejects an item (`.../Engagement.Application/Live/ILiveChannelPublishQueue.cs:24`,
`void Enqueue` `:30`). (7) The outbox sentence drops "so an in-process handler can run first": on the
async save path local rows are inserted already leased, so the delay is not what keeps the processor off
them (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:33-38`,
default 5 at `:41`; ADR-003 Processing delay bullet, `Website/docs-src/adr/003-outbox-dual-dispatch.md:59`). (8) The
Trade-offs best-effort bullet lists four discard points and says which are traceless (the aborted
in-flight item is rethrown as caller cancellation and not counted, `LiveChannelPublishProcessor.cs:100-105`).
(9) Article 51's title is quoted as published (`Website/docs-src/articles/durable-internal-commands.md:1`).
Correction to the 2026-10-02 entry below: its "audit confirmed every body claim" did not hold for items
(1) to (5); this run re-pinned every anchor it cites against source read today and marks the rest as
carried. ADR-039 gained a third revision (2026-10-06, `Website/docs-src/adr/039-live-channel-push.md:136-147`,
anchor-only: cap default now `PushNotificationSettings.cs:50`, cap read in `NotificationHub.OnConnectedAsync`
`:61`/`:63`).
2026-10-02 audit pass (MMCA.Common v1.221.0): body prose unchanged that pass; drift was re-pinned in
this ledger's anchors. Change history: the
2026-09-19 pass re-based the "expensive work" example onto the durable internal command
`ScoreEventSessionsInternalCommand` (ADR-114, Article 51), re-pinned the framework notification files
into `Notifications/`, `Notifications/Live/` and `Notifications/Push/`, and added the channel-join
authorizer and per-user cap to the body; the 2026-08-20 pass moved every Engagement swallow onto the
shared `BestEffort.ExecuteAsync` helper (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/BestEffort.cs`,
one Warning plus `besteffort.dispatch.failed` on the `MMCA.Common.BestEffort` meter, not re-pinned this
run). The 2026-10-02 pass: `AddPushNotifications` moved out of `DependencyInjection.cs` into the
`DependencyInjection.Notifications.cs` partial; `OutboxSettings` moved to
`Persistence/Outbox/Administration/`; `SchedulerSettings` moved to `Scheduling/`; ADR-039 gained a second
revision (2026-09-07) and a re-anchor note (2026-09-25); `CastVoteHandler`'s constructor grew two
dependencies, still with no queue and no publisher.
Framework (MMCA.Common). `NotificationHub` anchors, re-pinned 2026-10-22:
method-name constants (`Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs:42,45,48,51`, re-pinned 2026-12-11; the other hub anchors in this sentence are carried),
optional `IChannelJoinAuthorizer` constructor parameter (`:27`), 1s match timeout (`:44`) and regex cache (`:47`),
per-user cap read in `OnConnectedAsync` (`:63`, method `:61`), `JoinChannelAsync`/`LeaveChannelAsync` (`:128`, `:145`),
`EnsureValidChannelKey` (`:174`) throwing `HubException` on a miss (`:182`).
`PushNotificationSettings.ChannelKeyPattern` defaults to `NotificationScopeKey.Pattern`
(`Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs:37`), which is
`^(event|session):[0-9]+\z` (`Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs:36`, re-pinned 2026-12-11);
`MaxConnectionsPerUser` defaults to 20 (`PushNotificationSettings.cs:50`). `SignalRLiveChannelPublisher`
(`Source/Core/MMCA.Common.Infrastructure/Notifications/Live/SignalRLiveChannelPublisher.cs:11-18`, eight lines).
DI, re-read 2026-10-22: `NullLiveChannelPublisher` is the `TryAddTransient` default
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:347`); `AddPushNotifications` is declared in
the partial `Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs:38`, wires the
Redis backplane only when a `redis` connection string is present (`:47-59`) with the SEC-Common-53
per-application channel prefix (`:50-58`, `ApplicationNamespace.Resolve` `:56`), and swaps in
`SignalRLiveChannelPublisher` with a plain `AddTransient` (`:63`).
UI `NotificationHubService` (`Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`),
re-read 2026-10-22: single-subscriber `NotificationCallback` (`:77`), `Reconnected` re-joins via
`RejoinChannelsAsync` (`:227`, method `:699`), `JoinChannelAsync` (`:320`), `LeaveChannelAsync` (`:353`),
multicast `OnChannelEvent` (`:383`).
Outbox delay, re-read 2026-12-11: `Outbox:ProcessingDelaySeconds` defaults to 0 at
`Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs:50` (no initializer; doc range `:33-43` carried); ADR-039
names the setting without a value (`Website/docs-src/adr/039-live-channel-push.md:20`).
ADR-039 (status and section headings re-read 2026-10-22; the sub-item anchors inside each revision
move with their headings and are not individually re-read): status `:3-13` (Accepted 2026-07-09, revised
2026-09-07, 2026-09-25 and 2026-10-21; the status block does not list the anchor-only Revision (2026-10-06)
at `:136-147`); Context `:12`, Decision `:25`, Rationale `:54`, Trade-offs `:66-78` (lossy, type safety by convention,
single-subscriber callback, backplane for multi-replica). **Revision (2026-07-24)** `:80-101`: (1)
post-commit enqueue via domain-event handlers on `LivePollVoteChanged`/`SessionQuestionUpvoteChanged`
(`:83-95`), (2) `DropOldest` makes `TryWrite` always true, so drops surface via
`itemDropped`/`DroppedCount` (`:97-101`). **Revision (2026-09-07)** `:103-134`: optional
`IChannelJoinAuthorizer` (`:108-115`), per-user connection cap default 20 (`:116-120`), per-application
backplane prefix (`:121-124`), and ADC's live-poll read scope (`:125-134`, ADC-side, outside this
article's scope). **Revision (2026-10-21)** `:151-165`: anchor-only; **Revision (2026-10-26)** `:166` links ADR-135 for the backplane namespace.
ADC Engagement live path. Queue `.../Engagement.Application/Live/LiveChannelPublishQueue.cs`, re-read
2026-10-22 (the first two anchors re-pinned 2026-12-11, the rest carried): `Capacity = 1024` (`:35`), the
TryWrite comment (`:55-56`), `CreateBounded` with `DropOldest`,
`SingleReader = true`, `SingleWriter = false`, `itemDropped: OnItemDropped` (`:57-64`), `DroppedCount`
(`:47`), the never-fails-until-`Complete` remarks (`:51-54`), the private `_channel.Writer.TryWrite` (`:59`),
`Complete` (`:66`), `OnItemDropped` (`:68`). `CreateBounded` (Grep 2026-11-25) appears in two ADC files
(this one at `:57`, re-pinned 2026-12-11, and `BookmarkCacheEvictionSignal.cs:27`), once in MMCA.Common (`PostgreSqlReceiver.cs:41`)
and nowhere in MMCA.Store.
The queue is registered as one concrete singleton exposed through the interface
(`.../Engagement.Application/DependencyInjection.cs:53-54`). Handler anchors in the next block are
re-read 2026-10-22.
`CastVoteHandler` (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/CastVote/CastVoteHandler.cs`)
takes `(IUnitOfWork, IEventLiveValidationService, LivePollResultsBuilder, TimeProvider,
IUniqueConstraintViolationDetector, IConcurrencyConflictDetector, ILogger)` (`:21-28`), no queue and no
publisher; it saves at `:63` inside a `try` whose unique-constraint and concurrency-conflict catches run
`:65-79`, states the post-commit broadcast rule at `:83-85`, and builds the caller's results at `:86`.
Its command record does not implement `ITransactional` (`CastVoteCommand.cs:11-14`).
`LivePollVoteChangedHandler` (`.../LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`): queue
parameter `:40`, operation constant `"livepoll-results-broadcast"` `:44`, `BestEffort.ExecuteAsync` `:51`,
`BuildAsync(poll, userId: null, ...)` `:73`, channel key `:75-77`, `Enqueue` `:79`; reload `:58-62`, silent return when the poll is gone `:64-68`.
`SessionQuestionUpvoteChangedHandler` (`.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`):
queue `:42`, operation constant `:47`, `BestEffort.ExecuteAsync` `:54`, question read `:60`, upvote count `:78`, `Enqueue` `:87`.
`CloseLivePollHandler` queue `:22`, `Enqueue` `:92`; `OpenLivePollHandler` queue `:23`, `Enqueue` `:108`.
`SubmitQuestionHandler` (`.../SessionQuestions/UseCases/Submit/SubmitQuestionHandler.cs`): queue `:37`,
save `:186`, rationale (the count read is what the guard covers; the caller's token is deliberately not
passed) `:191-206`, `EnqueueSubmittedAsync` `:207` with `BestEffort.ExecuteAsync` `:208`, approved enqueue
`:219`, Pending count read `:226-228`, count enqueue `:234`. `ModerateQuestionHandler`
(`.../SessionQuestions/UseCases/Moderate/ModerateQuestionHandler.cs`): queue `:26`, rationale `:99-113`,
payload switch built OUTSIDE the guard so an unknown action faults loudly (`:126-144`),
`BestEffort.ExecuteAsync` `:146`, enqueue `:148`, count read `:154-156`, count enqueue `:162`.
Drain worker `LiveChannelPublishProcessor` (`.../Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`):
re-read 2026-10-22: class `:41-44` (a `BackgroundService`), BestEffort rationale `:22-27`, shutdown
rationale `:30-38`, operation prefix `"live-channel-publish:"` `:47`, `ShutdownDrainBudget` `:52` (re-pinned 2026-12-11; the other processor anchors here are carried),
`StopAsync` `:53-82`, shutdown-only `OperationCanceledException` catch `:100`, `BestEffort.ExecuteAsync`
`:125`, per-item `ILiveChannelPublisher` resolution `:131`; registered `AddHostedService`
(`.../Engagement.Infrastructure/DependencyInjection.cs:23`).
Engagement's composition root states the no-await rule in a comment
(`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`, item 4 of the registration comment
`:163-174`, service-token note `:172-174`) and registers `AddNotificationLiveChannelClient()` at `:229`
(in `ConfigurePipeline`), after `AddScheduledJobs` at `:125` (in the services callback), with
`AddServiceTokenClient` at `:239` (all re-read 2026-12-11).
gRPC ingress, re-read 2026-11-25: `AddNotificationLiveChannelClient` defaults to `_grpc.notification`
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs:49`), attaches the
service token (`WithServiceToken()` `:51`) and `Replace`s the port with the adapter (`:55`); `LiveChannelPublisherGrpcAdapter` (`.../Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs:29`,
2s `PushDeadline` `:34` applied `:48`, propagate-not-swallow doc `:14-21`); `LiveChannelGrpcService` takes
the host's `ILiveChannelPublisher` (`.../Notification.Service/Grpc/LiveChannelGrpcService.cs:31`) and
delegates at `:58-60` after validation (re-read 2026-11-25). Notification maps it under
`ServiceTokenDefaults.ServiceCallerPolicy` (`.../Notification.Service/Program.cs:167`, re-pinned 2026-12-11). Notification's Kestrel profile: mixed-endpoint comment
`.../Notification.Service/Program.cs:57-67` (the dedicated Http2-only endpoint named `grpc` is declared in
the `Kestrel:Endpoints` config section, `:61-64`) and default `Http1AndHttp2` endpoint `:73`;
`MapGrpcService<LiveChannelGrpcService>` `:167` (`MapNotificationHub` `:157`), both re-read 2026-12-11; the
Kestrel comment and endpoint lines above are carried, not re-pinned.
Recurring job scheduler, grounded in `Website/docs-src/adr/074-recurring-job-scheduler.md` (smart-wait
section heading `:79`, job-store field list naming `LastError` `:66`, and the revision headings
(2026-10-01) `:207`, (2026-10-06) `:218`, (2026-10-07) `:231` and (2026-10-21) `:255` re-read 2026-10-22; its anchors `:17-20`,
`:30-35`, `:37-42`, `:67-71`, `:164-167`, `:177-180` are carried from 2026-09-19) plus MMCA.Common
source. `ScheduledJobRunner` (`Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobRunner.cs`),
re-read 2026-10-22: Cronos alias `:12`, class `:39-44` (a `BackgroundService` taking an optional
`TimeProvider`, `:44`), `MinimumWait` 1s `:74` (re-read 2026-12-11), cycle loop feeding `earliestNextRun` into
`ComputeWaitTime` `:102-134`, `ComputeWaitTime` `:146-160` (doc `:137-141`; returns the lesser of the
time until due and the polling interval, `:159`), `GetNextOccurrence(afterUtc, inclusive: false)` `:195`,
`RunCycleAsync` `:213` (its earliest-due read covers only this host's registered job names, `:229-235`), the claim's `ExecuteUpdateAsync` `:444` (block quoted from `:438-447`, re-read 2026-11-25, comment
and statement, `.ConfigureAwait(false)` dropped). Re-read 2026-11-25: missed-run policy comment
`:517-519`, token-guarded outcome stamp `:530-545`, `InvokeJobAsync` `:621` opening a fresh scope per run
`:625`, lease renewal `RenewLeaseWhileRunningAsync` defined `:669` (started `:523`; both re-pinned 2026-12-11, the
neighboring runner anchors in this block are carried and have likely moved too). Carried from 2026-10-02, not re-read: due-row read
`:417-424`. `SchedulerSettings.PollingIntervalSeconds`
defaults to 30 and `LeaseSeconds` to 300 (`Source/Core/MMCA.Common.Infrastructure/Scheduling/SchedulerSettings.cs:34`,
`:43`, re-read 2026-10-22). `ScheduledJobEntry` columns re-read 2026-10-22 (`.../Scheduling/ScheduledJobEntry.cs:26-74`, `LastError` `:57`),
mapped only for the Default source (`.../Persistence/DbContexts/ApplicationDbContext.cs:327-329`,
`ConfigureScheduler` `:809`). `IScheduledJob` members, `SchedulerModelGateTests`
and the Cronos package pin are carried from the 2026-09-19 pass. Adoption by grep for
`AddScheduledJobs(` 2026-10-22: Store Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:240`),
Sales (`.../MMCA.Store.Sales.Service/Program.cs:216`), Identity (`.../MMCA.Store.Identity.Service/Program.cs:210`);
ADC Identity (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:253`), Engagement
(`.../MMCA.ADC.Engagement.Service/Program.cs:204`), Conference (`.../MMCA.ADC.Conference.Service/Program.cs:358`);
Helpdesk web host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:89`).
Illustrative-of-documented-shape: the scheduler code block pairs the three `IScheduledJob` member
signatures (inline comments replace the XML docs) with the claim from `ScheduledJobRunner.cs:438-447`.
The live-channel code block condenses `CastVoteHandler.cs:63-88` (commit, build results for the caller,
return) and `LivePollVoteChangedHandler.cs:73-82` (rebuild with `userId: null`, channel key, `Enqueue`),
eliding the scope creation, the enclosing `BestEffort.ExecuteAsync` call, the unique-constraint and concurrency-conflict catches (`:65-79`), the log call and
the vote-resolution branches. `BoundedChannelFullMode.Wait` appears in prose only, as the mode the
ADR-121 contract does not carry (its expensive half lives in durable internal commands,
`Website/docs-src/adr/121-ephemeral-in-process-work-queue.md:13-20`,
`Website/docs-src/adr/052-background-job-execution.md:4-7`), and no `Wait`-mode channel exists in
MMCA.Common, MMCA.Store or MMCA.ADC. The onboarding chapter
`Website/docs-src/onboarding/group-23-engagement-live-layer.md` was not re-read this run.*
