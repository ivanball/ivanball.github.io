# Notifications as a vertical slice: in-app inbox, real-time push, native push, and email

> Series: MMCA.Common · Article #21 (deep-dive) · Pillar P2 · Group G10 · Rubric §5 · ADR-024 + ADR-044 ·
> Status: grounded in `MMCA.Common/AGENTS.md` ("Native push and file storage", under Other Framework Pieces),
> `Website/docs-src/adr/024-push-notifications.md`,
> `Website/docs-src/adr/044-native-push-delivery.md`, and
> `Website/docs-src/onboarding/group-10-notifications.md`. The durable-inbox plus transient-push pattern is
> recorded in ADR-024; the OS-level native push leg that reaches backgrounded devices is added in
> ADR-044. No em dashes.

**Subtitle:** A framework is mostly horizontal layers and abstract base classes. Notifications is the
one complete, ready-to-serve feature MMCA.Common ships, and it is built as a textbook vertical slice: domain,
application ports, infrastructure adapters, and API, all owned by one feature.

---

Open most "Clean Architecture" frameworks and you find a great deal of horizontal plumbing and very
little vertical feature. There is a `Domain` project, an `Application` project, an `Infrastructure`
project, and they are full of base classes and interfaces. That is fine, and it is necessary, but it
leaves a question unanswered for anyone trying to learn the framework: what does a complete feature
built on this thing actually look like, top to bottom?

MMCA.Common answers that by shipping one complete, ready-to-serve feature: Notifications. It is the
worked example. And the way it is organized is the point of this article, because it is built as a
vertical slice rather than smeared across the horizontal layers.

## Horizontal layer cut vs. vertical slice

The horizontal instinct is to organize by technical role. All the controllers in one folder, all the
handlers in another, all the EF configurations in a third. The cost shows up later: to change one
behavior of one feature, you touch four folders, and nothing about the folder structure tells you which
files belong together. Cohesion is low; the things that change together do not live together.

A vertical slice flips that. You organize by feature, and within the feature you keep the domain, the
use cases, the adapters, and the API surface together. Adding a capability to the feature means working
in one place. Notifications is that, and it touches every layer on purpose so it doubles as a complete
port-and-adapter reference:

- **Domain** owns two small aggregates (`PushNotification` and `UserNotification`) and the
  `PushNotificationStatus` enum. It raises no domain event: nothing consumes one, and the
  notification's id is not known until its first save.
- **Application** defines the ports (`IPushNotificationSender`, `INativePushSender`,
  `IPushDeviceRegistrar`, `IEmailSender`, `INotificationRecipientProvider`), the CQRS slices that
  orchestrate them, and the internal command that delivers a send page by page.
- **Infrastructure** supplies the adapters (`SignalRPushNotificationSender`, `SmtpEmailSender`,
  `NotificationHub`) plus the no-op fallbacks, including the inert native push pair. The real native
  push implementations ship in the vendor adapter packages (`AzureNotificationHubNativePushSender` and
  `AzureNotificationHubDeviceRegistrar` in MMCA.Common.Azure, with AWS and Google siblings).
- **API** exposes three REST controllers, split by who is allowed to call them.

Four loosely coupled channels share one set of application ports: an in-app inbox (durable per-user
record), a SignalR real-time push (best-effort delivery to connected clients), an OS-level native push
(FCM and APNs to backgrounded or killed devices, the third leg of a send, added in ADR-044), and email
(system mail). The first three are the legs of a send and sit behind one feature flag; email is wired
separately and no flag gates it.

## Sending a push notification, end to end

The send flow is the most instructive because it touches distinct consistency concerns: a
deduplication check, a durable audit record, a per-user inbox, and two best-effort delivery legs
(real-time SignalR and OS-level native push). It runs in two stages. `SendPushNotificationHandler`,
reached by POSTing to `NotificationsController`, accepts the send and queues its delivery. The
fan-out itself runs page by page in durable internal commands (ADR-114), never inside the request.

The request does four things, in order:

1. **Deduplicate, if the caller opted in.** The command carries an optional `DedupKey`. A blank or
   whitespace-only value is normalized to null, so an empty header cannot claim the single "empty"
   key. A present key is scoped to the sender before it is used: the handler stores and looks up the
   hex SHA-256 of `{sentByUserId}:{clientKey}`, so another caller reusing the same client key can
   neither suppress this send nor be handed this sender's notification. The handler looks that scoped
   key up first, and a hit returns the existing DTO without sending anything at all. No key means no
   lookup, which is the default path: every send creates a new notification.
2. **Count the recipients.** The handler does not know who the audience is. It asks the injected
   `INotificationRecipientProvider`, and this is the key swap point: the consuming app implements it,
   and there is no default. A host that registers the notification services without a provider fails
   at startup with a message naming the registration, instead of failing every send. ADC registers
   `AttendeeNotificationRecipientProvider`, which means "every attendee." The request asks only for
   `CountRecipientsAsync`, the snapshot the audit row records; a count of zero short-circuits to a
   `Validation` failure before anything is written, so the framework stays domain-agnostic while the
   app decides scope.
3. **Persist the audit aggregate.**
   `PushNotification.Create(title, body, sentByUserId, recipientCount, dedupKey, scopeKey)` validates
   title and body via `PushNotificationInvariants`, checks that the dedup key and the optional scope
   key each stay within 128 characters (the 64-character hash the handler passes always fits, so in
   practice only the scope key can trip it), and returns a `Result<PushNotification>`. It is saved with
   `Status = Pending` and the recipient count. A lost race on the dedup key fails right there, on the
   first save, and propagates (next section).
4. **Queue the first delivery page and return.** The handler schedules a
   `DeliverPushNotificationPageInternalCommand` for the notification with no cursor, maps the row and
   returns `201 Created` with the status still `Pending`.

Each delivery page then handles one slice of the audience:

5. **Read one page of recipients.** The page asks `GetRecipientPageAsync(afterUserId, take)` for the
   next `DeliveryPageSize` ids (500 by default) after the last id the previous page delivered. It is a
   keyset walk in ascending id order, so no page ever loads the whole audience, a recipient added after
   the send is delivered when the walk reaches them, and one removed meanwhile is skipped. The
   provider's contract is strict: a page holds exactly `take` ids unless the walk has reached the end,
   because the handler reads a short page as the last one. A provider that filters rows after reading
   them must keep reading until the page is full, and its count applies the same filter.
6. **Write the page's inbox rows first.** For every recipient on the page the handler creates a
   `UserNotification` row, the durable per-user inbox entry that survives a missed real-time delivery,
   and saves them before any transport is touched. Storage first, delivery second.
7. **Deliver in real time, best-effort.** The handler calls `IPushNotificationSender.SendToUsersAsync`
   for the page. That call is wrapped in a try/catch that swallows any exception by design: a SignalR
   or broker hiccup must not lose the inbox rows. A failure calls `notification.MarkAsFailed()`, and the
   walk carries on with the next page. Of the two delivery legs, only this one touches the audit status.
8. **Deliver OS-level native push, best-effort (ADR-044).** The handler then calls
   `INativePushSender.SendToUsersAsync` for the page inside its own non-fatal try/catch, reaching
   devices the hub cannot (app backgrounded or killed). The sender answers with a `NativePushOutcome`:
   sent and failed counts per platform (Android and Apple) where the provider can attribute a send to
   a platform, the unit the provider counts in, and the first failure. The FCM adapter cannot attribute
   one (an installation registers the same way on Android and iOS), so it reports only the unit and the
   first failure. When the outcome carries a platform count or a failure, the handler adds it to the
   audit row through `notification.AddNativePushOutcome(...)`, summed across pages, where a null pair
   means that platform was not attempted; an outcome with neither (nothing attempted, or an FCM send
   that fully succeeded) leaves the row as it is. A failure, whether reported in the outcome or thrown,
   is logged as a Warning via `LogNativePushFailed`. None of this touches the audit status. The default
   `NullNativePushSender` keeps the leg a no-op until a delivery adapter is registered and configured.
9. **Continue or complete.** A full page schedules the next page, with its last id as the cursor; a
   short page ends the walk and moves a still-`Pending` notification to `Sent`, while one a page marked
   `Failed` stays `Failed`. A page that exhausts its retries is dead-lettered, and a dead-letter
   callback marks the notification `Failed`, so a broken walk is visible to the organizer rather than
   `Pending` forever. Requeuing that page resumes the walk from its cursor, and the status stays
   `Failed`.

Each stage is one unit of work. `SendPushNotificationCommand` declares `ITransactional`, and the
scheduler writes on the request's own unit of work, so the audit row and the first page's queue row
commit together or not at all. The dedup key is the reason: a committed row always has its delivery
queued, so answering a retry of that key with the existing row never hides a send that nothing will
deliver, and a failed schedule fails the command and rolls the audit row back with it. A page is its
own transaction too: its inbox rows, its status change, its native counts and the schedule of the
next page commit together. Execution is at-least-once, so a page can run again after a host dies
between its commit and its completion stamp. It checks first whether an inbox row already exists past
its cursor, which can only mean it committed with its continuation queued, and then completes without
writing, sending or scheduling anything. The live and native legs are therefore at-least-once, while
the inbox rows are written exactly once.

```csharp
// SendPushNotificationHandler (ITransactional): dedup, count, audit row, first page queued.
var dedupKey = string.IsNullOrWhiteSpace(command.DedupKey)
    ? null
    : SenderScopedDedupKey(sentByUserId, command.DedupKey);         // hex SHA-256 of "{sender}:{key}"
if (dedupKey is not null)
{
    var alreadySent = await FindByDedupKeyAsync(dedupKey, ct);
    if (alreadySent is not null) { return Result.Success(_mapper.MapToDTO(alreadySent)); } // no second send
}

var recipientCount = await _recipients.CountRecipientsAsync(ct);   // app decides "who"
if (recipientCount == 0) { return Result.Failure(...Validation...); }

var notification = PushNotification.Create(
    title, body, sentByUserId, recipientCount, dedupKey, scopeKey);  // Pending; scopeKey: view filter
await _repository.AddAsync(notification, ct);
await _unitOfWork.SaveChangesAsync(ct);                            // a lost dedup race throws here
await _scheduler.ScheduleAsync(
    new DeliverPushNotificationPageInternalCommand(notification.Id, AfterUserId: null), ct);
return Result.Success(_mapper.MapToDTO(notification));             // row and first page commit together

// DeliverPushNotificationPageInternalCommandHandler: one page, one transaction.
if (await PageAlreadyCommittedAsync(command, ct)) { return Result.Success(); } // a safe re-run
var page = await _recipients.GetRecipientPageAsync(command.AfterUserId, pageSize, ct); // keyset page
foreach (var userId in page) { /* create a UserNotification inbox row */ }
await _unitOfWork.SaveChangesAsync(ct);                            // inbox rows before any delivery

// LiveMetadata: { "scopeKey": scopeKey } for a scoped send, null for an unscoped one
try { await _push.SendToUsersAsync(page, title, body, LiveMetadata(scopeKey), ct); }
catch { notification.MarkAsFailed(); }                            // CA1031: the only leg that sets status

try                                                               // ADR-044: OS-level leg
{
    var outcome = await _nativePush.SendToUsersAsync(page, title, body, ct);
    if (outcome.Android is not null || outcome.Apple is not null || outcome.HasFailures)
        notification.AddNativePushOutcome(                        // per-platform counts, summed per page
            unit, androidSent, androidFailed, appleSent, appleFailed);
    if (outcome.FirstFailure is { } failure) { /* LogNativePushFailed */ }
}
catch { /* LogNativePushFailed; native delivery is best-effort, audit status untouched */ } // CA1031

if (page.Count < pageSize) { if (notification.Status == Pending) notification.MarkAsSent(); } // the end
else { await _scheduler.ScheduleAsync(new DeliverPushNotificationPageInternalCommand(notification.Id, page[^1]), ct); }
await _unitOfWork.SaveChangesAsync(ct);         // status, native counts and the next page commit together
```

Notice what this ordering buys you. `PushNotificationStatus` is an observed-delivery audit field, not a
gate. Three things set it, and the native leg is not one of them: a failed SignalR call marks it
`Failed`, the end of the walk moves a still-`Pending` row to `Sent`, and a dead-lettered page marks it
`Failed`. The answer to "what if the user is offline?" is built
in: they read it later from the inbox, the native leg tries their pocket, and the organizer sees a
Pending, Sent or Failed history. Durability lives in the database, not in any transport: the inbox row
is what a missed delivery falls back to, and it commits with its page rather than on a transport
acknowledging anything. This shape, a durable per-user inbox plus two transient best-effort delivery
legs (the SignalR real-time push recorded in ADR-024 and the OS-level native push added in ADR-044)
written in that order, keeps the inbox as the single source of truth.

The send carries a second optional key alongside `DedupKey`: an opaque `ScopeKey` (for example
`"event:2"`), stamped by the sending application and stored on the audit aggregate. The live SignalR
leg forwards it as metadata under `NotificationScopeKey.MetadataKey` (`"scopeKey"`), so a connected
client viewing another scope can leave the notification out of its toast and badge; an unscoped send
carries no metadata at all. Common ships a canonical format for it (`NotificationScopeKey.ForEvent`
and `ForSession`, matching `^(event|session):[0-9]+\z`, anchored so a trailing newline does not
match). The send validator rejects a present key of any other shape, so a malformed key is a
validation error rather than a notification no scoped reader ever sees; reads compare it as an opaque
string. An app whose notifications belong to one edition of something sets it, and
every caller that omits it sends an unscoped notification. ADC resolves the current published event
and scopes to `event:{id}`. When no event resolves it fails narrow rather than wide: it answers with
the last key it resolved or, on an instance that has never resolved one, with `event:0`, a
well-formed key no row carries, so the reader sees an empty inbox instead of every event's
notifications. Scope is a view filter, not a security boundary, and the column is deliberately
unindexed: the filter runs after the primary-key join from the inbox, over a table that holds one row
per send, so an index would cost writes without buying a read.

## Retry safety on two levels: the idempotency filter and the dedup key

A broadcast is exactly the operation you never want to run twice, and the two ways it gets run twice
are different problems. The client retries the HTTP call; or two retries arrive close enough together
that both pass the same check. The slice answers both, at two different levels.

At the edge, the send endpoint carries `[Idempotent]`. The framework's idempotency filter caches the
first response against the caller's `Idempotency-Key` and replays it for a repeat, which is the cheap
answer to a retried HTTP call. Then the controller reads that same `Idempotency-Key` header itself
and passes it into the command as `DedupKey` (absent or whitespace-only stays null, which leaves the
send on the default undeduplicated path), and the handler scopes that key to the sender as described
above. The division of labor is the point: **the filter protects
the response, the dedup key protects the delivery.** When the filter's cache is cold, evicted, or
degraded (a restarted host, an expired entry, an unreachable distributed cache) the response replay is
gone, but the domain still refuses to send a second time.

Underneath, `DedupKey` is a real column on the `PushNotification` aggregate holding the
sender-scoped hash (the column allows 128 characters, validated in the factory, and the hash is
always 64), with a filtered unique index over it. That matters because the handler's
up-front lookup is a check-then-act: two concurrent retries of the same send can both pass it, and
the loser only discovers the conflict when it tries to insert. That insert is the audit save, its
own `SaveChangesAsync` with nothing wrapped around it, so the loser fails there on the unique index
and the persistence exception propagates. `DbUpdateExceptionHandler` answers it with a 409 Conflict,
and `TransactionalCommandDecorator` rolls the attempt back whole. The client's retry then reaches the
dedup lookup, which finds the winner's row and returns that notification without sending anything.
The database, not the application, arbitrates the race.

The handler does not try to recover in place, and the reason is a layer rule plus an engine quirk
rather than laziness. Application has no EF Core dependency, so nothing in its contract can detach
the failed insert: it stays tracked, and the commit would throw on it anyway. And on PostgreSQL the
unique violation has already aborted the transaction a requery would have to run in. Rolling back
and letting the retry find the winner is the shape that holds on every engine.

## The push channel: an adapter chosen at composition, not branched at runtime

The real-time channel is two cooperating types. `NotificationHub` is an `[Authorize]`d SignalR `Hub`.
For this durable-push slice it contributes a `ReceiveNotification` method-name constant, the client-side
listener that `SignalRPushNotificationSender` targets. Connection-to-user mapping is handled by SignalR's
`IUserIdProvider` (a `ClaimBasedUserIdProvider`). `SignalRPushNotificationSender` then pushes out of band
through `IHubContext<NotificationHub>`. It never holds a hub connection itself; it addresses
`Clients.User(id)`, `Clients.Users(batch)`, or `Clients.All`. With tenancy on, the user ids are
tenant-qualified and a broadcast goes to the tenant's own group instead of `Clients.All`, so every send
stays inside the sending tenant. Large audiences are chunked into batches of
100 user IDs so a single send does not overwhelm the connection manager.

The hub is not method-less, though. Per ADR-039 the same hub also hosts a live-channel layer on the one
connection: `JoinChannel` and `LeaveChannel` methods that map a connection into SignalR groups for
ephemeral broadcasts (live polls, session Q&A, live counters) that are deliberately never persisted. That
layer is out of scope for this durable-notification slice; the next article in the series is the
deep-dive on it.

The important design decision is that **which sender is live is a registration decision, not a runtime
branch.** Infrastructure registers the safe default: `AddInfrastructure` calls `AddServices`, which
does `TryAddTransient<IPushNotificationSender, NullPushNotificationSender>()` (the no-op lives in
`MMCA.Common.Infrastructure.Notifications.Push`, so it is an Infrastructure registration, not an
Application one).
Infrastructure's `AddPushNotifications(configuration)` then replaces `IPushNotificationSender` with the
SignalR implementation, wires `AddSignalR()`, and, if a `redis` connection string is present, adds a
Redis backplane for SignalR scale-out across replicas, with a per-application channel prefix so two
applications sharing one Redis never receive each other's pushes. A host that never calls
`AddPushNotifications`
keeps that no-op `NullPushNotificationSender`, so the send pipeline still resolves and runs (audit and
inbox rows are written) with no real-time transport at all.

```csharp
// The null-object discipline: the handler depends on the port; the adapter is chosen at the root.
// Infrastructure default (AddServices): IPushNotificationSender -> NullPushNotificationSender  (no-op)
// AddPushNotifications(configuration):  IPushNotificationSender -> SignalRPushNotificationSender
//                                       (+ AddSignalR, + Redis backplane if "redis" is configured)
```

This is dependency inversion done properly. The handler depends on `IPushNotificationSender`. There is
no `if (signalRConfigured)` anywhere in the handler. The choice between real and no-op lives at the
composition root. Recipients are the one port with no default registration at all (email has no null
object either, but it defaults to the real SMTP sender): a no-op audience would fail every send, so a host that registers notifications without an `INotificationRecipientProvider` fails at
startup instead. The handler is genuinely transport-agnostic.

## The native push channel: reaching devices the hub cannot

The SignalR leg stops at the edge of a connected client. A phone with the app backgrounded, killed, or
offline hears nothing until the next launch, and conference announcements ("lunch is served", "room
change") are exactly the messages that must reach pockets, not open tabs. ADR-044 adds a third leg to
the send for that: OS-level native push to Firebase Cloud Messaging (Android) and APNs (iOS) devices,
fanned out by one of three delivery adapters: Azure Notification Hubs, AWS SNS mobile push, or Google
FCM HTTP v1. ADC uses the Azure one.

It follows the same abstraction discipline as the SignalR channel, with two new Application ports.
`INativePushSender` does the user-targeted send, and `IPushDeviceRegistrar` upserts and deletes the
per-device installations that sends target. Infrastructure `TryAdd`s inert defaults
(`NullNativePushSender` and `NullPushDeviceRegistrar`), and each adapter package carries one
registration call that swaps in its implementations only when `NativePush:Enabled` is true and its own
section is complete. For Azure that call is `AddAzureNotificationHubsPush(configuration)` from
MMCA.Common.Azure, which registers `AzureNotificationHubNativePushSender` and
`AzureNotificationHubDeviceRegistrar` once `ConnectionString` and `HubName` are present; the siblings are
`AddAmazonSnsPush` (MMCA.Common.Aws) and `AddFirebaseCloudMessagingPush` (MMCA.Common.Gcp), and
[the adapter pattern has its own article](cloud-neutral-vendor-adapters.md). Hosts call the adapter
unconditionally, so a deployment flips the channel on by configuration alone, and a build without push
credentials is wired but inert end to end. The reverse mistake fails loudly: a host that sets
`NativePush:Enabled` while `INativePushSender` is still the no-op stops at startup with a message naming
the three calls. Installations are tagged `user:{id}`, so a send targets a user (never a raw token) and
reaches every device that user registered.

The registration surface is `DevicesController`, the third REST controller. Any authenticated user
manages their own device installations: `PUT /Notifications/Devices` upserts (called after sign-in and
on token rotation), `DELETE /Notifications/Devices/{installationId}` removes one (called before
sign-out) and is idempotent. Ownership is stamped server-side from the current user, and installation
ids are client-generated GUIDs, so they are not enumerable. The server checks only their shape: both
verbs refuse an id that is not 1 to 128 letters, digits, `-` or `_` with a 400 before any registrar
call, because every vendor adapter builds an address from it. Because the id comes from the client,
both verbs also check it against the owner. Installation ids are per device, so a second user signing in on the
same phone presents an id the previous user owns: when the PUT also carries that installation's current
push channel, the caller holds the device and the installation is handed over and re-tagged, so the
previous owner's pushes stop. A PUT naming another user's installation without its push channel answers
409 Conflict, and the client mints a new installation id and retries. A DELETE reads the
installation's owner tag first, and an id that does not exist or belongs to another user answers 204
without deleting anything, so the response cannot be used to probe for other users' installation ids.

## The in-app inbox: pure CQRS read/write, scoped to the caller

The inbox is the durable channel, exposed by `InboxController` to any authenticated user (unlike the
send and history endpoints, which need the notification-management capability). Four slices back it:

- `GetMyNotificationsHandler` joins `UserNotification` to `PushNotification` (title and body live on the
  push aggregate, read state lives on the per-user row) and projects a `UserNotificationDTO`, newest
  first, paginated and capped at 500 rows per page. This cross-aggregate read is done in the query, not
  via a navigation populator, because the two aggregates reference each other by ID only. The single
  query works because both aggregates map to the same `Notification` logical data source, so the join
  never spans two databases.
- `GetUnreadNotificationCountHandler` counts unread rows for the bell badge.
- `MarkNotificationReadHandler` verifies the row belongs to the requesting user before flipping it. The
  domain method `UserNotification.MarkAsRead(DateTime readOnUtc)` takes the read instant as a parameter
  (the handler supplies it from an injected `TimeProvider`, keeping the domain clock-agnostic) and is
  itself idempotent: a second call preserves the original read timestamp.
- `MarkAllNotificationsReadHandler` bulk-marks the caller's unread rows.

Three of those four slices accept the optional scope key, read from a `scope` query-string parameter
on the controller: the list, the unread count (so the badge and the list agree), and the bulk
mark-read (so a scoped client never marks rows it cannot see). A supplied scope narrows the read to
the notifications carrying that scope plus every unscoped one; omitting it returns everything,
which keeps callers that never pass a scope working.

Both the per-row read and the mark-read scope by the caller's `UserId` from `ICurrentUserService`, so
one user cannot read or mutate another's inbox. Security is part of the slice, not a cross-cutting
afterthought.

## The email channel, and the feature gate over all of it

Email is the smallest channel: one port `IEmailSender` and one SMTP adapter `SmtpEmailSender`, which
constructs and disposes a fresh `SmtpClient` per send. It is independent of the push and inbox flow;
nothing in the send handler calls it, and it is wired separately. Locally it points at an Aspire MailDev
container for visual inspection. Unlike push, email has no null-object default and is not opt-in:
Infrastructure's `AddServices` does `TryAddTransient<IEmailSender, SmtpEmailSender>()` unconditionally,
and `AddInfrastructure` always calls it, so every host that registers infrastructure gets the SMTP
sender. There is no `NullEmailSender` analogue.

The entire push, inbox, and device surface sits behind one feature flag,
`NotificationFeatures.PushNotifications`. All three controllers carry
`[FeatureGate(NotificationFeatures.PushNotifications)]`, so the whole channel can be switched off
per-environment with no code change. Authorization splits along the three controllers:
`NotificationsController` (send plus history) requires a capability, not a role:
`[HasPermission(NotificationPermissions.Manage)]`, the `notifications:manage` permission, which the
host grants to whichever roles it chooses (ADC grants it to the Organizer role alone). `InboxController`
and `DevicesController` require only an authenticated caller. That asymmetry encodes the rule "anyone
reads their own inbox and registers their own devices, only holders of the send capability
broadcast."

## Identifier aliases keep the IDs honest

A small but consistent detail: the notification entities do not type their keys as bare `int`. The slice
uses solution-wide identifier aliases, each declared once and linked into every project:
`PushNotificationIdentifierType` and `UserNotificationIdentifierType` in
`MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs`, and `UserIdentifierType` in
`MMCA.Common.Domain/GlobalUsings.IdentifierType.cs`. A
`UserNotification` has an `Id` of `UserNotificationIdentifierType` and a foreign key
`PushNotificationId` of `PushNotificationIdentifierType`; a `MarkNotificationReadCommand` carries a
`UserNotificationIdentifierType NotificationId` and a `UserIdentifierType UserId`. They are `global using
... = int;` aliases today, but typing the keys distinctly makes a "passed the wrong id" mistake visible
at the call site and gives you a single place to change the underlying type later.

## Trade-offs, honestly

- **Best-effort real-time, durable record.** The deliberate swallow of delivery exceptions means a push
  can fail silently as far as the WebSocket is concerned. That is the right call (the inbox row commits
  with its delivery page either way), but it means real-time delivery is not a guarantee, it is an optimization.
  The status field is your audit trail, not a delivery receipt.
- **Each delivery page is one transaction, so the sender calls run inside it.** The page's inbox rows,
  its status, its native counts and the next page's schedule commit together, which is what keeps the
  walk from skipping or repeating an inbox row. The price is that the SignalR and native calls for the
  page happen with the transaction still open: a transaction held across an out-of-process call. And
  because those calls run inside the unit, a page that runs again after a fault before its commit sends
  again: real-time and native delivery are at-least-once, while the inbox rows are written exactly once.
- **Delivery finishes after the request returns.** The send answers `201 Created` with the status
  `Pending`; the walk moves it to `Sent` or `Failed` as the pages run. A sender that needs the outcome reads the history, not the send response.
- **Inbox fan-out cost.** Each page writes one `UserNotification` row per recipient on it, 500 by
  default. A large broadcast is many such saves rather than one huge one, but it is still the price of
  a durable per-user inbox with per-user read state: bounded by the recipient count, and real write
  amplification.
- **The recipient provider must honor the page contract.** A page shorter than requested ends the walk,
  so a provider that filters rows after reading them and returns a thinned page silently skips everyone
  after it. The count and the pages must also apply the same filter, or the recorded recipient count
  disagrees with who was reached.
- **Deduplication is opt-in, and it is check-then-act plus a database index.** A send that carries no
  key gets no protection at all. When a key is present, the up-front
  lookup is a race the handler cannot win on its own, so correctness rests on the filtered unique
  index plus the rollback. The losing concurrent caller gets a 409 rather than the winner's
  notification and has to retry; only that retry, answered by the dedup lookup, returns the result.
  That is a real cost pushed onto the client, paid to keep Application free of an EF Core dependency
  and the behavior identical on every engine.
- **The scope key is a view filter, not a security boundary.** It narrows what a scoped read returns,
  but a read that supplies no scope still sees every notification, scoped ones included. It organizes
  an inbox by edition; it does not isolate anything. Authorization remains the caller-scoped `UserId`
  check, and a real isolation requirement needs a real boundary, not this column.
- **Scale-out needs the backplane.** SignalR across multiple replicas only works correctly with the
  Redis backplane wired. Forget the `redis` connection string in a multi-replica deployment and pushes
  reach only the users connected to the replica that handled the send.
- **Native push is inert until provisioned, and counted rather than tracked once live.** The native leg
  stays a no-op until the host calls a delivery adapter, the provider behind it holds the platform
  credentials (on Azure, a notification hub carrying a Firebase service account and an APNs key), and
  the `NativePush` section is enabled. Once live the audit row carries per-platform sent and failed
  counts only where the provider can attribute a send to a platform, in whatever unit it reports. The
  FCM adapter cannot, so an FCM send records a failure and its unit, and a fully successful one leaves
  the counts empty. Nothing is per device: which phone missed a push is the provider's telemetry, and
  the inbox remains the recovery path.
- **It is one example, not a notification platform.** This is a reference vertical slice, not a
  full-featured notification product. There is no retry queue for failed real-time delivery, no template
  engine, no per-channel user preferences. The slice is shaped to teach the pattern and to be extended,
  not to be a drop-in SaaS.

## Apply this even without MMCA

The vertical-slice discipline ports to any stack:

1. **Organize by feature, not by technical role.** Keep a feature's domain, use cases, adapters, and
   endpoints together so the things that change together live together.
2. **Write the durable record before attempting best-effort delivery,** make delivery failure update a
   status rather than abort the operation, and commit the writes as one unit so a fault partway through
   cannot leave a record nothing delivered. Offline users are a normal case, not an error.
3. **Choose adapters at the composition root, never branch on configuration in the handler.** Ship a
   null-object default so the pipeline resolves and runs even when the real transport is absent.
4. **Scope every read and mutation to the caller** inside the slice, rather than relying on a
   cross-cutting filter to remember.
5. **Let the database arbitrate a deduplication race.** An application-level "does it already exist?"
   check is check-then-act and two retries will both pass it. Back it with a unique index, let the
   losing insert fail and roll its whole attempt back, and let the retry get its answer from the
   lookup, which then finds the winner.

The takeaway: a framework earns trust by showing one complete feature built on its own rules. Build that
feature as a cohesive vertical slice, and it teaches the patterns better than any amount of base-class
documentation.

---

**What we covered:** why MMCA.Common ships notifications as its one complete, ready-to-serve feature, how a
vertical slice beats a horizontal layer cut for cohesion, the end-to-end send flow (deduplicate, count
recipients, then persist the audit row and queue the first delivery page in one `ITransactional`
transaction, followed by a keyset walk over the recipients in durable internal commands, each page
writing its inbox rows before best-effort delivery over SignalR and OS-level native push), the two levels of retry safety (the `[Idempotent]` filter replaying the response, the
sender-scoped `DedupKey` plus its filtered unique index protecting the delivery), the optional `ScopeKey` that
narrows a read without isolating anything, why each
sender is a composition-root choice with a null-object fallback, the ADR-044 native push channel and its
`DevicesController` registration surface, the CQRS inbox scoped to the caller, the email channel and the
single feature gate over all three controllers, and the notification identifier aliases.

**Next in the series:** live channel push, the other half of this hub. Ephemeral events (live polls,
session Q&A, live counters) fan out through the same `NotificationHub` via channel groups without ever
being persisted, and the durable-vs-ephemeral decision is made at the publisher boundary
(`IPushNotificationSender` versus `ILiveChannelPublisher`).

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the notifications slice as a worked
example, or `dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: https://github.com/ivanball/MMCA.Common
- 📚 Full series index: https://ivanball.github.io/writing.html

*Tags: .NET, C Sharp, Software Architecture, SignalR, Vertical Slice*

*Notes: 2026-12-24: "one concrete bounded context" became "one complete, ready-to-serve feature", because
the Domain package also ships `WebhookSubscription`, `MachineClient` and `FeatureFlagOverride`, whose
controllers are abstract bases (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs:40`,
`.../MachineClients/MachineClientsControllerBase.cs:45`, `.../Administration/FeatureFlagsControllerBase.cs:38`);
tenant-scoped sends added (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs:35-81`).
**2026-12-11 run (v1.344.0; paths under `MMCA.Common/`):** five claims restated. (1) Native
counts are per platform only where the provider can attribute them: the FCM adapter returns no Android
or Apple counts, only `Unit = Message` and `FirstFailure`
(`Source/Hosting/MMCA.Common.Gcp/Notifications/FcmNativePushSender.cs:86`-`:88`; contract
`INativePushSender.cs:14`-`:17`, `:26`; `NativePushOutcome.cs` doc `:4`-`:7`, `Android` `:18`-`:21`,
`Apple` `:24`-`:27`, `HasFailures` `:40`), and the handler adds an outcome only when `Android`, `Apple`
or `HasFailures` is set (`DeliverPushNotificationPageInternalCommandHandler.cs:195`-`:207`, so a fully
successful FCM send leaves the counts null); step 8, the code block and the native trade-off follow.
(2) The status has three writers, not one: live-leg `MarkAsFailed` (`...InternalCommandHandler.cs:175`),
`Complete()` moving a `Pending` row to `Sent` (`:223`-`:228`) and the dead-letter callback
(`DeliverPushNotificationPageDeadLetterHandler.cs:51`); step 7, the code comment and the paragraph after
the code block follow (the aggregate's own doc still calls the status "the SignalR leg's",
`PushNotification.cs:173`-`:174`, true in that the native leg never sets it). (3) Recipients are the one
port with no default registration; `IEmailSender` has no null object either but defaults to SMTP
(`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:427`). (4) The Shared alias file declares
only `PushNotificationIdentifierType` and `UserNotificationIdentifierType`
(`Source/Core/MMCA.Common.Shared/GlobalUsings.NotificationIdentifierType.cs:1`-`:2`);
`UserIdentifierType = int` is `Source/Core/MMCA.Common.Domain/GlobalUsings.IdentifierType.cs:1`. (5) The
device paragraph gains the shape check: both verbs return 400 for an id failing
`DeviceInstallationId.IsValid` before any registrar call
(`Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs:19`-`:20`, `:50`-`:53`,
`:80`-`:83`, message `:89`-`:93`; rule `Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationId.cs:16`,
`:24`-`:25`). Stale anchors in the blocks below are re-pointed in place this run (DI, hub, devices
controller, Azure, Gcp, tripwire, native port and outcome, aggregate constants,
`DbUpdateExceptionHandler`, ADC recipients, ADR-044); the deleted `NullNotificationRecipientProvider`
anchor is dropped. The section sign in the header blockquote and the two CTA emoji are template
punctuation, left as they stand.
**2026-12-03 run (v1.331.0 carrier 981ecf18; paths under `MMCA.Common/`):** the send flow is
rewritten as two stages, and the anchors below this entry that name the single-request send
(`GetRecipientUserIdsAsync`, `RecordNativePushOutcome`, `NullNotificationRecipientProvider`, the
`SendPushNotificationHandler` SignalR and native legs) are superseded by it. Request stage:
`Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs` class `:47`, atomicity remarks `:22`,
`CountRecipientsAsync` `:81`, zero-recipient `Validation` `:83`, `PushNotification.Create` `:91`, save
`:108`, first page scheduled `:111`, schedule failure fails the command `:113`. Page stage:
`DeliverPushNotificationPageInternalCommandHandler.cs` class `:47`, re-run remarks `:24`, already-committed
check `:73`, page size `:79` (`DeliveryPageSize = 500`
`Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs:22`), short page completes `:86`,
next page scheduled `:93`, page save `:102`, keyset read `GetRecipientPageAsync` `:128`, inbox rows
`:141`-`:143`, live leg `:164`, `MarkAsFailed` `:175`, native leg `:189`, `AddNativePushOutcome` `:201`,
`MarkAsSent` only when still `Pending` `:227`. Dead-lettered page marks the notification failed
(`DeliverPushNotificationPageDeadLetterHandler.cs:51`, requeue keeps it failed, remarks `:20`). Provider
contract: `Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INotificationRecipientProvider.cs`
page contract remarks `:16`-`:22`, `GetRecipientPageAsync` `:35`, `CountRecipientsAsync` `:46`; no default
provider, startup failure `Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs`
and `Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs` (remarks `:40`-`:43`,
registration `:96`-`:99`). Domain: no event
raised (`Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs:106`),
`MarkAsSent` `:162`, `MarkAsFailed` `:167`, `AddNativePushOutcome` sums per page `:185`, `:192`-`:198`.
Scope key: `Pattern` anchored with `\z` (`Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs:36`,
`IsValid` `:62`), shape enforced by the send validator (`Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationRequestValidator.cs:34`-`:35`).
`201 Created` (`Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs:45`, `:74`).
Trade-offs: the single-transaction bullet is restated per page; delivery-after-return and the page
contract are new bullets.
**2026-11-25 run:** re-verified against MMCA.Common v1.319.0 (paths below are under `MMCA.Common/` unless
stated). Changes this run: the native leg is restated as recording its outcome on the audit row.
`SendPushNotificationHandler` runs the native leg in a private `SendNativeAsync`
(`Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs:142`,
body `:153`-`:190`); `INativePushSender.SendToUsersAsync` returns a `NativePushOutcome` (`:161`; contract
`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INativePushSender.cs:27`, record
`NativePushOutcome.cs:9`, `Unit` `:30`, `NativePushDeliveryUnit.cs:4`); the handler calls
`notification.RecordNativePushOutcome(unit, androidSent, androidFailed, appleSent, appleFailed)` (`:172`-`:177`)
and logs `outcome.FirstFailure` through `LogNativePushFailed` (`:179`-`:181`), the thrown case still caught
(CA1031 pragma `:184`, log `:188`). `PushNotification.RecordNativePushOutcome`
(`Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs:185`, doc "the overall
Status is the SignalR leg's and is left as it is" `:173`-`:174`) sets `AndroidSent`, `AndroidFailed`,
`AppleSent`, `AppleFailed` (`:63`-`:72`) and `NativeDeliveryUnit` (`:79`); the DTO carries them
(`Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/PushNotificationDTO.cs:32`-`:47`). Step 6,
step 7, the code block (its native leg inlines `SendNativeAsync`) and the native trade-off ("counted rather
than tracked") follow from that. Re-anchored this run: `AddAzureNotificationHubsPush`
`Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:97` (enabled-and-complete guard
`:105`-`:107` on `ConnectionString` and `HubName`, `AzureNotificationHubNativePushSender` `:135`,
`AzureNotificationHubDeviceRegistrar` `:136`; ADC calls it at
`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs:39`), siblings
`AddAmazonSnsPush` (`Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:174`) and
`AddFirebaseCloudMessagingPush` (`Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:157`);
startup tripwire `Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:37` (key),
`:89`-`:93` (check and message).
Flag (2026-11-25): not re-read this run (budget), article text kept as it stood: the
`SendPushNotificationCommand` and `TransactionalCommandDecorator` anchors, `PushNotificationConfiguration`
(index, column lengths), `SendPushNotificationRequest` and its validator, `NotificationScopeKey`,
`DbUpdateExceptionHandler`, `DbContextFactory` rollback lines, the inner lines of the three controllers and the
four inbox handlers, the hub's channel methods, `SignalRPushNotificationSender` `:20`/`:23`, the
`DevicesController` and `AzureNotificationHubDeviceRegistrar` ownership and handover lines, `SmtpEmailSender`,
`UserNotification.MarkAsRead`, the `MMCA.Common/AGENTS.md` line numbers, and the ADR-024 and ADR-044 line
anchors. Their last-read anchors are in the history below.
Previous refresh 2026-10-29: the Azure native push types and their registration left Infrastructure for the
MMCA.Common.Azure adapter package (ADR-134), so the layer bullet, the native-channel section and the
trade-off were restated; the 409 was restated with its push-channel condition and the same-device handover;
header grounding moved to AGENTS.md "Native push and file storage" (under Other Framework Pieces).
Previous refresh 2026-10-22 (v1.250.0): the channel paragraph no longer puts email under the feature flag (the flag
sits on the three controllers only, `NotificationsController.cs:28`, `NotificationInboxController.cs:27`,
`DevicesController.cs:25`, while `IEmailSender` is registered unconditionally,
`DependencyInjection.cs:427`) and counts native push as the third leg of a send, as ADR-044 and the
handler do ("Third channel (ADR-044)" `SendPushNotificationHandler.cs:136`; ADR-044 title `:1`, "The
paged delivery command carries the third leg" `:127`, "The third leg is best-effort" `:200`); the decorator sentence is restated as commit-on-success (a failure result rolls
back, `Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs:641`-`:647`;
an exception rolls back best-effort, catch `:673`, `RollbackBestEffort` call `:679`, declared `:689`); the no-op's namespace
is corrected to `MMCA.Common.Infrastructure.Notifications.Push`
(`Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullPushNotificationSender.cs:3`); the
device paragraph gains the owner checks (PUT 409 doc `DevicesController.cs:32`-`:34`, `409` response
type `:39`; DELETE owner-tag doc `:59`-`:64`; registrar conflict
`Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubDeviceRegistrar.cs:56`-`:59`,
owner-tag read-then-delete `:80`-`:93`, push-channel handover condition `:130`); every anchor below is re-read and re-pointed.
Previous refresh 2026-10-08 (v1.233.0): the handler was rewritten in Common #498 (2026-10-04) and #516
(2026-10-06), so the audit-save catch and requery are gone; step 3, the code block, the retry-safety
section (both paragraphs), the dedup trade-off and Apply #5 are re-grounded on propagate-and-roll-back
(the lost race fails the bare audit save, surfaces as a 409 through
`Source/Presentation/MMCA.Common.API/Middleware/DbUpdateExceptionHandler.cs` (class `:29`, 409
`:59`), the `ITransactional` decorator rolls back, and the retry hits the dedup lookup; class doc
"Deduplication race" `SendPushNotificationHandler.cs:33`-`:41`, recover-in-place rationale
`:37`-`:40`); the send gate is restated as a capability, not an organizer role
(`NotificationsController.cs:29`; `Source/Core/MMCA.Common.Shared/Notifications/NotificationPermissions.cs`
`Manage = "notifications:manage"` `:10`, host-grants doc `:4`-`:5`; ADC grant
`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/Authorization/NotificationPermissionGrants.cs:38`),
in the inbox section and the feature-gate section; the scope key is restated as forwarded on the live
leg (`LiveMetadata(notification.ScopeKey)` `SendPushNotificationHandler.cs:122`, `LiveMetadata`
`:177`-`:180`; `Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs` class `:20`,
`Pattern` `:32`, `MetadataKey = "scopeKey"` `:39`, `ForEvent` `:44`, `ForSession` `:50`; send
validator length-only `SendPushNotificationRequestValidator.cs:27`-`:29`) and the code block's
SignalR call carries that metadata; the inbox "own database" sentence is corrected (both
configurations carry `[UseDatabase("Notification")]`,
`.../EntityTypeConfiguration/Notifications/UserNotificationConfiguration.cs:14` and
`PushNotificationConfiguration.cs:15`; join `GetMyNotificationsHandler.cs:48`-`:51`); the header
cites `MMCA.Common/AGENTS.md` (Other Framework Pieces), since `MMCA.Common/CLAUDE.md` is only an
`@AGENTS.md` import; every handler, DI and hub anchor below is re-pointed.
Previous refresh 2026-10-02 (v1.221.0): the opt-in dedup key is sender-scoped and hashed (step 1, step 3, the code
block and the retry-safety section restated); the at-least-once consequence of running the live legs
inside the transaction is added to the transaction trade-off; ADC's scope fallback is restated (it
fails narrow to the last resolved key or an `event:0` sentinel, never to null); the Redis backplane's
per-application channel prefix is added; three "as it always did / as before" phrasings are removed;
every DI anchor is re-pointed (the push registrations live in `DependencyInjection.Notifications.cs`).
Handler, every anchor re-read 2026-11-25:
`Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`.
"Atomicity" XML doc `:21`-`:31` (live legs re-run under the execution strategy on a transient fault of
the final save, at-least-once for SignalR and native, exactly-once for inbox rows, `:28`-`:30`);
"Deduplication race" XML doc `:33`-`:41`; `INativePushSender nativePushSender` injected `:47`. Dedup:
whitespace to null, otherwise `SenderScopedDedupKey(command.SentByUserId, command.DedupKey)`
(`:60`-`:62`), which is `Convert.ToHexString(SHA256.HashData(...$"{sentByUserId}:{clientKey}"))`
(`:199`-`:201`; its XML doc `:193`-`:194` states the result is always 64 characters); lookup and hit
`:63`-`:71` (`LogDedupHit` `:68`); `FindByDedupKeyAsync` `:219`-`:228` via
`unitOfWork.GetReadRepository<...>` `:221`. Recipients `:74`-`:75`, empty-set `Validation` failure
`:77`-`:83`. `PushNotification.Create(...)` called `:86`-`:92` with the hashed `dedupKey` and
`command.Request.ScopeKey`. Repositories via `unitOfWork.GetRepository<...>` `:98` and `:105`. Audit
save alone, bare and uncaught, `:102` (propagate comment `:101`). Inbox rows `:106`-`:110`, second
save `:112`. SignalR leg `:116`-`:134` (metadata `LiveMetadata(notification.ScopeKey)` `:122`,
`MarkAsSent` `:125`, CA1031 pragma `:128`, `MarkAsFailed` `:132`); "Third channel (ADR-044)" comment
`:136`-`:141`, `SendNativeAsync` call `:142` (body `:153`-`:190`, outcome `:161`, record `:172`-`:177`,
first failure `:179`-`:181`, CA1031 pragma `:184`); final save `:144`; DTO returned `:146`; `LiveMetadata`
`:209`-`:212`; `[LoggerMessage]` block `:230`-`:240` (`LogNativePushFailed` at Warning `:236`-`:237`). The
only CA1031 suppressions are the two delivery legs (`:128`, `:184`).
Aggregate: `Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`,
`DedupKeyMaxLength = 128` `:18`, `ScopeKeyMaxLength = 128` `:21`, `NativeDeliveryUnitMaxLength = 20` `:24`,
`ScopeKey` `:55`, whitespace normalization in the private constructor `:100`-`:101`,
`Create(string title, string body, UserIdentifierType sentByUserId, int recipientCount, string? dedupKey = null, string? scopeKey = null)`
`:121`-`:127`, title and body via `PushNotificationInvariants` `:130`-`:131`
(`.../PushNotifications/Invariants/PushNotificationInvariants.cs` `EnsureTitleIsValid` `:18`,
`EnsureBodyIsValid` `:23`), both length checks `:132`-`:145`, `MarkAsSent` `:162`, `MarkAsFailed` `:167`.
Controllers (`Source/Presentation/MMCA.Common.API/Controllers/Notifications/`), re-read this run:
`NotificationsController.cs` `[FeatureGate]` `:28`, `[HasPermission(NotificationPermissions.Manage)]`
`:29`, class `:30`, `[Idempotent]` `:44`; `NotificationInboxController.cs` `[FeatureGate]` `:27`,
`InboxController` `:29`; `DevicesController.cs` `[FeatureGate]` `:25`, class `:27`.
Inbox: `Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsHandler.cs`
`MaxPageSize = 500` `:21`.
DI: `Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs` `AddInfrastructure` `:60` calls
`AddServices()` `:322` (declared `:395`), which does `TryAddTransient` for `IEmailSender` ->
`SmtpEmailSender` `:427`, `IPushNotificationSender` -> `NullPushNotificationSender` `:428`,
`ILiveChannelPublisher` -> `NullLiveChannelPublisher` `:429`, `INativePushSender` ->
`NullNativePushSender` `:435`, `IPushDeviceRegistrar` -> `NullPushDeviceRegistrar` `:436`.
`Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`: `AddPushNotifications`
`:62`, `AddSignalR()` `:69`, `redis` connection string `:71`, `AddStackExchangeRedis` with the
per-application `ChannelPrefix` `:81`-`:82`, `SignalRPushNotificationSender` `:97`,
`SignalRLiveChannelPublisher` `:98`, `ClaimBasedUserIdProvider` `:102`. No recipient-provider default
exists (see the 2026-12-03 block).
Hub and sender: `Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs` class `:35`,
`ReceiveNotificationMethod = "ReceiveNotification"` `:42`;
`Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs` `BatchSize = 100` `:14`.
ADC recipients: `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/AttendeeNotificationRecipientProvider.cs:15`
bridges the Identity module's `IAttendeeQueryService` (doc cref `:8`, constructor `:16`), registered with
`TryAddScoped` at
`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs:22`.
ADC scope: `MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/Notifications/CurrentEventNotificationScopeProvider.cs`
resolves `NotificationScopeKey.ForEvent(currentEvent.EventId)` `:67`, caches a resolved key five
minutes `:41`, and on no event or a failure (`catch` `:75`) answers from `LastResolvedOrSentinel`
(call `:85`, declared `:128`-`:134`): the last resolved key or `UnresolvedScopeKey` = `event:0` `:39`, a key
no row carries; the "never answers unscoped" reasoning is its own remarks `:20`-`:24`.
The `SendPushNotificationHandler` code block is an illustrative reconstruction of the step order, not
a verbatim copy: it simplifies variable names, inlines the `LiveMetadata` dictionary as a comment and the
private `SendNativeAsync` body (with the outcome's per-platform fields shown as plain names), and drops the
`Result<PushNotification>` unwrap. Next article: Article 22, live channel push.*
