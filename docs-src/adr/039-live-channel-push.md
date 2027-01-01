# ADR-039: Live channel push (ephemeral events over the notification hub)

## Status

Accepted (2026-07-09).
Revised 2026-09-07 (channel subscription can be gated by an app-supplied authorizer, connections
are capped per user, the backplane channel is namespaced per application, and ADC scopes live poll
reads to the audience-visible states).
Revised 2026-09-25 (re-anchored the backplane-prefix citation, which now lives in the
`DependencyInjection.Notifications.cs` partial, and the ADC poll manage endpoint).
Revised 2026-10-21: anchors refreshed after the ADC live poll manage endpoint moved.
Revised 2026-10-26: linked ADR-135 as the owner of the application namespace behind the backplane
prefix; anchors refreshed after the connection-cap, backplane-prefix and poll-read-scope code moved.
Revised 2026-11-23: anchors refreshed after the backplane-prefix registration, the application
namespace resolver and the ADC live poll manage endpoint moved.
Revised 2026-12-06: a channel join now fails closed when no `IChannelJoinAuthorizer` is registered,
the hub bounds channels per connection and join attempts per connection, and the default channel-key
pattern ends in `\z`.
Revised 2026-12-21 (v1.349.0): with tenancy on, the hub adds each connection to its tenant's group on
connect, a broadcast stays inside the sender's tenant, and the tenant group prefix is reserved against
channel joins; see the Revision (2026-12-21).
Revised 2027-01-01: no delivery order is promised for channel events (clients drop a stale tally by its
marker), ADC's publish queue coalesces tallies latest-wins under ADR-121, and the Context no longer
attributes seconds of latency to the outbox path.
## Context

Conference-day features (live polls, session Q&A, live result counters) need sub-second fan-out of
small events to whoever is looking at a page right now. The existing notification pipeline
(ADR-024) is deliberately durable: one use case writes a per-user inbox row and fires a transient
SignalR push, with the inbox as the source of truth. Live updates are the opposite shape: high
frequency, broadcast to an interest group rather than a user list, worthless seconds later, and
wrong to persist. Routing them through the outbox/broker path (ADR-003) would write a durable row per
event and carry it through at-least-once delivery, a guarantee a live update has no use for; routing
them through the ADR-024 inbox would add per-user rows nobody will read.

A second WebSocket/hub for live traffic would double the connection count per client, need its own
auth, reconnect, and backplane story, and split the client-side connection management in two.

## Decision

One realtime transport, two publisher boundaries:

- `NotificationHub` stays the single hub and gains its first client-invokable methods:
  `JoinChannel` / `LeaveChannel` map the calling connection into a SignalR group named by a channel
  key (`event:1`, `session:123`). Keys are validated against
  `PushNotificationSettings.ChannelKeyPattern` (default `NotificationScopeKey.Pattern`,
  `^(event|session):[0-9]+\z`); invalid keys throw `HubException`, so clients cannot join arbitrary
  group names.
- A valid key shape is not entitlement. A join is allowed only when the host's
  `IChannelJoinAuthorizer` says so; with no authorizer registered the hub refuses every join (fail
  closed) and a startup Warning names the missing interface. By default each connection also holds a
  bounded number of channels and spends a per-connection join budget before any other check (a
  setting of `0` turns either bound off).
- A new `ILiveChannelPublisher` abstraction in Application
  (`PublishAsync(channelKey, eventName, payloadJson)`) sits beside `IPushNotificationSender`.
  Payloads are pre-serialized JSON strings: one serialization point at the publishing edge, and the
  same payload shape rides any transport hop unchanged.
- Infrastructure ships `SignalRLiveChannelPublisher` (group send of `ReceiveChannelEvent` via
  `IHubContext<NotificationHub>`) and a no-op `NullLiveChannelPublisher` default, swapped in by
  `AddPushNotifications()` exactly like the ADR-024 sender pair. A host that does not map the hub
  can replace the registration with its own transport (for example a gRPC adapter that forwards to
  the service that does map the hub).
- `NotificationHubService` (UI) carries both traffic kinds on its existing connection:
  `JoinChannelAsync` / `LeaveChannelAsync` track membership, `OnChannelEvent` registers multicast
  subscriptions (an invisible layout listener and a page can observe the same channel
  concurrently), and every tracked channel is re-joined on `Reconnected`, because SignalR group
  membership does not survive an automatic reconnect.

The durable-vs-ephemeral split is decided at the publisher boundary, not the transport:
`IPushNotificationSender` for anything a user must be able to find later (inbox-backed),
`ILiveChannelPublisher` for anything that only matters while it is on screen (no persistence, no
delivery guarantee).

## Rationale

- One WebSocket per client keeps connection management, token refresh, reconnect, and backplane
  behavior in one place; channel membership is a property of the existing connection.
- An Application-layer abstraction keeps application code transport-free (the same rule as
  `IMessageBus`, enforced by the architecture tests), and the Null default preserves the
  "resolvable everywhere, active only where configured" convention.
- String-JSON payloads avoid a serializer dependency in the contract and make cross-service
  ingress trivial (the payload is opaque to every hop).
- Group-name validation by configurable pattern closes the obvious abuse vector of client-supplied
  group names without hardcoding app-specific channel vocabularies into the framework.

## Trade-offs

- Ephemeral means lossy: a client that connects after an event was published never sees it.
  The state must stay fetchable, and a channel event is by default a hint to reload it. ADC's
  high-frequency tallies (poll results, upvote counts) are the exception: the payload carries the
  fresh count and the page patches it in place, reloading only when the patch cannot be applied.
- No delivery order is promised, so an older event can arrive after a newer one. A payload that
  replaces displayed state needs its own monotonic marker: ADC's poll tallies and upvote counts carry
  `TalliedAtTicks`, and the client ignores a tally older than the last one it applied. For upvote
  counts that memory lasts only as long as the loaded question list: a reload starts clean, so the
  first upvote payload after it is applied whatever its age.
- Handlers receive raw JSON and deserialize themselves; type safety is by convention (shared
  payload records in the consuming app's Shared project).
- The single settable `NotificationCallback` for durable notifications remains single-subscriber;
  only channel events are multicast. Unifying them is deliberate future work, not blocked by this
  decision.
- If a hub-hosting service ever runs more than one replica, the already-detected Redis backplane
  (ADR-024) is required for group sends to reach connections on other replicas; single-replica
  deployments need nothing.
- Since the ADR-003 revision of 2026-12-01, a local domain event that no handler in the host
  subscribes to writes no outbox row. `LivePollVoteChanged` and `SessionQuestionUpvoteChanged` each
  have a post-commit handler
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/DomainEventHandlers/LivePollVoteChangedHandler.cs`, `.../SessionQuestions/DomainEventHandlers/SessionQuestionUpvoteChangedHandler.cs`), so each
  vote and each upvote still costs one row. Removing that row needs an ephemeral-event marker, which
  does not exist.

## Revision (2026-07-24)
Two corrections from a code review; the best-effort, per-session-ordered decision is unchanged.

1. **Broadcasts are enqueued after commit, not during the command.** `CastVoteHandler` and
   `ToggleUpvoteHandler` both emitted their broadcast inside the handler, while the ADR-014
   transactional decorator still had the transaction open, so a rollback left clients already told
   about a vote or upvote that never persisted. Both moved to domain-event handlers on
   `LivePollVoteChanged` / `SessionQuestionUpvoteChanged`, events the aggregates already raised but
   nothing consumed. In-process dispatch inside a transactional command is deferred until after
   commit and dropped on rollback (ADR-003 Revision 2026-07-19), so post-commit delivery follows from
   where the work is attached rather than from extra sequencing code.

   `ToggleUpvoteHandler` additionally **awaited the gRPC publish on the request thread**, so a slow
   Notification peer added its latency to every upvote: precisely what the queue exists to prevent.
   The upvote path now uses the same off-request-path queue as the poll path.

2. **Drops under backpressure are observable.** The queue uses
   `BoundedChannelFullMode.DropOldest`, under which `TryWrite` **always** returns true because it
   evicts to make room. The caller's "if the enqueue failed, log it" branch was therefore unreachable
   and every drop was silent. Drops now go through the channel's `itemDropped` callback: counted on
   `DroppedCount` and logged with a running total, so a drain falling behind is visible rather than
   inferred from missing client updates.

## Revision (2026-09-07)
The channel model is unchanged: a client subscribes to a channel key and the server pushes to it.
What a signed-in client is allowed to subscribe to, and how much it may hold open, is now bounded
(SEC-Common-18 / SEC-ADC-25 / SEC-ADC-27).

1. **Subscription can be authorized per channel.** `NotificationHub` takes an optional
   `IChannelJoinAuthorizer`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`; contract
   at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IChannelJoinAuthorizer.cs`)
   and consults it after the channel-key shape check. It stays optional because the framework cannot
   know what a channel key means: a host publishing anything that is not public to every signed-in
   user registers one, and a host whose channels are event-wide announcements does not.
2. **Connections are capped per user.** A connection past
   `PushNotifications:MaxConnectionsPerUser` (default 20, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`)
   is refused (`NotificationHub.cs`). A hub connection is long-lived server state that the request
   rate limiter never sees, so it needs its own bound.
3. **The backplane is namespaced per application.** The Redis backplane channel prefix defaults to
   the resolved application namespace
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`, resolver at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`).
4. **ADC scopes what a live poll read returns.** `GetPollResultsHandler` treats a poll as
   audience-readable only when it has reached `Open` or `Closed` **and** its event or session is
   published
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs`, applied). A `Draft` poll carries the question and every option an organizer
   has staged, so reading one by id was a preview of unannounced content to any authenticated
   caller. The authoring rights in BR-236 are unchanged: this is a read-scope rule, and the manage
   surface (`GET /api/livepolls/manage`, `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`)
   still returns every state to a caller who passes that check.

## Revision (2026-10-06)
No content change: the channel model, the per-user connection cap and its default are as recorded on
2026-09-07. In the current source:

- The `MaxConnectionsPerUser` default of 20 is now declared at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`
  (its `Range(0, 10_000)` bound).
- The refusal of a connection past the cap is now in `NotificationHub.OnConnectedAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`), which
  reads the cap, compares and throws `HubException`.

Anchors were re-verified against current source.

## Revision (2026-10-21)
Re-verified against current source. No content change: the channel model, the per-user connection cap, its
default and the ADC live poll read scope are as recorded on 2026-09-07 and 2026-10-06.

1. Anchors re-verified against current source:
   - The ADC poll manage endpoint (`GET /api/livepolls/manage`) is now declared at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`.
   - The `MaxConnectionsPerUser` default of 20 is in
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`
     (`Range(0, 10_000)`), and `NotificationHub.OnConnectedAsync`
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`) reads the cap,
     compares and throws `HubException`.

## Revision (2026-10-26)
Re-verified against current source. No change to the channel model, the per-user connection cap, its default
of 20, the per-application backplane prefix or the ADC live poll read scope recorded on 2026-09-07. The record
now links the ADR that owns the application-namespace decision.

1. **Related record added.** The backplane prefix in item 3 of the 2026-09-07 revision is one use
   of the application namespace; ADR-135 owns that decision for every shared keyspace and is listed
   under Related below.
2. Anchors re-verified against current source:
   - The `MaxConnectionsPerUser` default of 20 is declared at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`
     (`Range(0, 10_000)`).
   - The refusal of a connection past the cap is in `NotificationHub.OnConnectedAsync`
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`),
     which reads the cap, compares and throws `HubException`.
   - The Redis backplane prefix is resolved through `ApplicationNamespace.Resolve` at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`
     and applied as the channel prefix; the resolver is still at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`.
   - `GetPollResultsHandler` still defines audience-readable at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs`
     and applies it.
   - The manage endpoint (`GET /api/livepolls/manage`) is still declared at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`.

## Revision (2026-11-23)
Re-verified against current source. No change to the channel model, the per-application backplane prefix or
the ADC live poll manage surface recorded on 2026-09-07.

1. Anchors re-verified against current source:
   - The Redis backplane prefix is resolved through `ApplicationNamespace.Resolve` at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`
     and applied as the channel prefix.
   - The resolver `ApplicationNamespace.Resolve(IConfiguration?, IHostEnvironment?)` is declared at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`.
   - The manage endpoint (`GET /api/livepolls/manage`) carries its route attribute at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`,
     with `GetSessionManagePollsAsync` declared.

## Revision (2026-12-06)
Re-verified against current source. The channel model, the per-user connection cap and its default
of 20, the per-application backplane prefix and the ADC live poll read scope are unchanged. What
moved is the join path: the authorizer recorded as optional on 2026-09-07 is now required for any
join to succeed, and two further per-connection bounds sit in front of it.

1. **Joins fail closed without an authorizer.** The `IChannelJoinAuthorizer` constructor parameter
   is still optional
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`), but
   with none registered `EnsureAuthorizedForChannelAsync` refuses the join with
   `HubException("Not authorized for this channel.")` (`NotificationHub.cs`). A host whose
   channels are event-wide announcements therefore registers an authorizer too (ADC registers
   `LiveChannelJoinAuthorizer`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). `AddPushNotifications`
   adds `ChannelJoinAuthorizerMissingWarningService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
   which logs one startup Warning when no authorizer is registered
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/ChannelJoinAuthorizerMissingWarningService.cs`).
   This supersedes the "a host whose channels are event-wide announcements does not" sentence in
   item 1 of the 2026-09-07 revision.
2. **Channels per connection and join attempts are bounded.** `JoinChannelAsync` spends a
   per-connection token bucket first (`NotificationHub.cs`), so a refused join costs the same as
   an accepted one, then validates the key, then reserves a slot against
   `MaxChannelsPerConnection` before the authorizer runs. Defaults in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`:
   `MaxChannelsPerConnection` 32, `ChannelJoinsPerMinute` 60, `ChannelJoinBurst` 32.
3. **Default channel-key pattern.** `ChannelKeyPattern` defaults to `NotificationScopeKey.Pattern`
   (`PushNotificationSettings.cs`), declared as `^(event|session):[0-9]+\z`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs`); `\z`
   rejects a trailing newline that `$` would accept. The Decision text now states it.
4. Anchors re-verified against current source:
   - The refusal of a connection past the cap is in `NotificationHub.OnConnectedAsync`
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`),
     which reads the cap, compares and throws `HubException`; the
     `MaxConnectionsPerUser` default of 20 is at `PushNotificationSettings.cs`.
   - The Redis backplane prefix is resolved through `ApplicationNamespace.Resolve` at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`
     and applied as the channel prefix.
   - The resolver `ApplicationNamespace.Resolve(IConfiguration?, IHostEnvironment?)` is declared at
     `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`.
   - `GetPollResultsHandler` defines audience-readable at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs`
     and applies it to the session and to the event.
   - The manage endpoint (`GET /LivePolls/manage`: controller route `[Route("[controller]")]` at
     `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.API/Controllers/LivePollsController.cs`, no `/api` prefix) carries its action route attribute, with
     `GetSessionManagePollsAsync` declared.

## Revision (2026-12-21)
MMCA.Common v1.349.0. With `Tenancy:Enabled` and a tenant claim on the connection,
`NotificationHub.OnConnectedAsync` adds the connection to its tenant's group
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`), and
`SignalRPushNotificationSender.BroadcastAsync` targets that group when a tenant is resolved in the
sending scope, so a broadcast stays inside the sender's tenant; with no tenant it reaches every
connection, as before
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`). The per-user connection cap counts the connection's user identifier
(`NotificationHub.cs`), which `ClaimBasedUserIdProvider` qualifies with the tenant, so it counts
per tenant and user (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/ClaimBasedUserIdProvider.cs`).
The tenant group prefix `mmca.tenant:` is reserved: a channel key that starts with it is refused
whatever `ChannelKeyPattern` allows (`NotificationHub.cs`, prefix at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/TenantDeliveryAddress.cs`).
Channel groups themselves are not qualified by tenant; the Revision (2026-12-21) of
[ADR-073](073-multi-tenancy-model.md) states the addressing rules and their limits.

## Revision (2027-01-01)
Re-verified against current source. The single hub, the two publisher boundaries and the best-effort
delivery are unchanged. Two statements in the 2026-07-24 revision no longer describe ADC's publish
queue, and the Context gave a latency reason that the outbox defaults do not support.

1. **No delivery order is promised.** This supersedes "per-session-ordered" in the lead of the
   2026-07-24 revision. Each Engagement replica drains its own queue first in, first out, but handlers
   enqueue after their own commits in no fixed order
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/ILiveChannelPublishQueue.cs`).
   Poll tallies and upvote counts carry `TalliedAtTicks`, and `LiveBroadcastPatch.TryApplyPollResults`
   and `TryApplyUpvoteCount` ignore a payload older than the last one applied
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/SessionLive/LiveBroadcastPatch.cs`).
   The poll marker is on the list entry itself; the upvote markers (`AppliedUpvoteMarkers`) are kept per
   question list instance, so a reload, which replaces the list, starts clean. Trade-offs now states
   this, and names these tallies as the exception to treating a channel event as a reload hint.
2. **Tallies are coalesced before `DropOldest` applies.** This extends item 2 of the 2026-07-24
   revision. A work item with a `CoalesceKey` holds one slot per key in `LiveChannelPublishQueue`, and a
   newer tally replaces the pending one
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/Live/LiveChannelPublishQueue.cs`).
   `DropOldest` is the last resort when the drain falls behind; drops are still counted on
   `DroppedCount` and logged. `TryWrite` returns true only until `Complete` runs at host shutdown; a
   later write is refused silently. ADR-121 owns the queue design and is listed under Related.
3. **The outbox is ruled out by durability, not by a built-in delay.** `Outbox:ProcessingDelaySeconds`
   defaults to 0, so an integration-event row is eligible at once and the post-save signal wakes the
   processor
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxSettings.cs`).
   A local domain-event row is different: on the async save path it is inserted under the
   `Outbox:LeaseSeconds` lease while its handlers run in-process, and the processor does not claim it
   until that lease expires
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`).
   The Context now names the durable row per event and the at-least-once delivery, and attributes the
   per-user rows to the ADR-024 inbox.

## Related

- [ADR-024](024-push-notifications.md): the durable push notification pipeline and hub this ADR extends.
- [ADR-135](135-application-namespace-keyspace-isolation.md): One Application Namespace Isolates
  Shared Infrastructure Keyspaces (owns the namespace the backplane prefix derives from).
- [ADR-121](121-ephemeral-in-process-work-queue.md): the bounded in-process queue and hosted drain that
  carry ADC's live broadcasts off the request path.
