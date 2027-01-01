# ADR-024: Two-Channel User Notifications (Transient SignalR Push + Durable Inbox)

## Status
Accepted (2026-06-27, amended 2026-07-15). Revised 2026-08-07 (transactional email recorded as an
app-level concern outside the channel model; see Revision below). Revised 2026-08-14 (the opt-in
dedup short-circuit and the scope key recorded; the `Enabled` gate narrowed to the hub endpoint).
Revised 2026-08-31 (email adoption re-stated: `IEmailSender` is now consumed inside the framework
itself by the password-reset workflow, so it is no longer an app-level-only primitive).
Revised 2026-09-07 (a per-user cap on concurrent hub connections, and the notification backplane
channel is namespaced per application).
Revised 2026-09-11 (the Store order-email call sites moved onto ADR-114 durable internal commands, so
those paths now retry and dead-letter; `IEmailSender` itself is unchanged).
Revised 2026-10-01 (the opt-in dedup key is scoped to the sender; see Revision below).
Revised 2026-10-06: the dedup race is recorded as propagate-and-roll-back under the `ITransactional` send, not catch-and-requery.
Revised 2026-10-07: the hub client connects WebSockets-only with negotiation skipped, in both connection modes, so a multi-replica hub needs no session affinity and there is no SSE or long-polling fallback.
Revised 2026-10-21: the ADC Notification scale block is read correctly (its two preconditions make more than one replica safe, and `maxReplicas: 2` is right-sizing for measured load, not a backplane limit); anchors refreshed.
Revised 2026-10-26: the per-user hub connection cap is recorded as per replica, `AddPushNotifications` is recorded as also replacing the SignalR `IUserIdProvider`, the Store payment-failed saga handler is recorded as also re-arming the payment deadline when unpaid-order expiry is enabled (the default), ADR-135 is linked, and anchors refreshed.
Revised 2026-10-28: the Store guest order-received email is recorded as an inline best-effort send outside ADR-114 (so not every order email retries and dead-letters), the three further durable Store order-email call sites are named, and anchors refreshed.
Revised 2026-11-23: the native-push leg is recorded as also storing its per-platform outcome on the `PushNotification` audit row, `AddPushNotifications` as also registering a startup warning when no `IChannelJoinAuthorizer` is registered, and anchors refreshed.
Revised 2026-12-06: delivery is recorded as an asynchronous keyset-paged internal-command walk (the send request saves the audit row, queues the first page and returns `Pending`; each page is its own transaction), the recipient provider as required with no null default, channel joins as failing closed without an `IChannelJoinAuthorizer`, a dead-lettered page as truncating the walk and marking the notification `Failed`, the native outcome as accumulated per page through `AddNativePushOutcome`, and anchors refreshed.
Revised 2026-12-08: the framework password-reset and email-confirmation workflows are recorded as only scheduling an ADR-114 internal command inline and sending in the scheduled run, where a failed send propagates and the row is retried and dead-lettered (password reset no longer swallows a failed send), the Store guest order-received notifier as the one remaining swallow-on-failure email call site and as skipping a send its hourly per-recipient throttle refuses, and anchors refreshed.
Revised 2026-12-18: inbox durability is recorded as bounded by a retention sweep (90 days by default), the send command as requiring the `notifications:manage` permission in the handler pipeline, hub connections as optionally closing when their access token expires (on in ADC), the ADC ticket-invitation email as an app-level durable send, and anchors refreshed.
Revised 2026-12-24 (MMCA.Common v1.354.0): a host serves the framework's notification controllers only when it registered the services they take; see Revision (2026-12-24).
Revised 2027-01-01: live sends are recorded as tenant-addressed when tenancy is on and a tenant is resolved (a broadcast then reaches only that tenant's connections), the Rationale as no longer claiming that a crash can never leave a pushed notification without an inbox row, and two email call sites outside ADR-114 as added: the framework second-factor removal notice, which swallows a failed send, and the Store staff alerts, which send again on the next run.
## Context
The framework needs to deliver user-facing notifications (an organizer broadcasting a schedule change,
a per-user alert). Two delivery models each fail on their own. A pure real-time push over a WebSocket
reaches only users who are connected at that instant: anyone offline, on a flaky network, or who simply
has the app closed never sees it. A pure stored inbox is reliable but not live: the user only learns of
the notification the next time they poll or reload. A correct notification feature needs both at once,
and it must stay inert in deployments that do not use it (the monolith, a service with no UI) without
the calling code branching on whether notifications are wired. Separately, "who should receive this"
is domain-specific (all attendees of an event, the assignees of a ticket) and cannot live in the
framework.

## Decision
Deliver notifications over two channels from one application use case, with the transport and the
recipient policy both behind abstractions.

- **A durable per-user inbox plus a transient real-time push, written in that order, page by page.**
  `SendPushNotificationHandler` (`MMCA.Common.Application`) does not deliver in the request. It counts
  the recipients (`CountRecipientsAsync`, `SendPushNotificationHandler.cs`), creates a
  `PushNotification` aggregate (`MMCA.Common.Domain.Notifications.PushNotifications`, the audit record of
  what was sent, carrying the caller's optional `ScopeKey` alongside the title, body, sender and
  recipient count), saves it, schedules the first
  `DeliverPushNotificationPageInternalCommand` as an ADR-114 internal command and returns
  the notification as `Pending`. The fan-out is a durable keyset-paged walk: each page handler reads the next
  `NotificationSettings.DeliveryPageSize` recipients after its cursor (default 500, `[Range(1, 10000)]`,
  `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`), persists one
  `UserNotification` inbox row per recipient (`MMCA.Common.Domain.Notifications.UserNotifications`, carrying
  `IsRead` / `ReadOn` with an idempotent `MarkAsRead`) and saves them
  (`DeliverPushNotificationPageInternalCommandHandler.cs`), and only then dispatches the live push for that
  page. The last page (shorter than a full page) moves a still-pending notification to `Sent`; otherwise the
  page schedules the next one. The inbox is the durable source of truth, kept for a bounded retention window
  (below); the push is the best-effort live layer over it. There are two transactional units.
  `SendPushNotificationCommand` is `ITransactional` (`SendPushNotificationCommand.cs`) and holds only the
  audit row and the first page's queue row, so a committed notification always has its delivery queued; no
  sender call runs inside it (`SendPushNotificationHandler.cs`). Each page is its own `ITransactional`
  internal command (`DeliverPushNotificationPageInternalCommand.cs`): its inbox rows, its outcome on the
  notification row and the next page's schedule commit together (page save at
  `DeliverPushNotificationPageInternalCommandHandler.cs`). A re-run of an already committed page finds an
  inbox row past its cursor and does nothing, so per page the live and native legs are at-least-once and the
  inbox rows exactly-once.
- **Inbox rows are kept for a retention window, not forever.** `NotificationCleanupService`
  soft-deletes every inbox row, read or unread, created more than `Notifications:RetentionDays` ago
  (default 90), then every sent notification past the same cutoff that no live inbox row still points
  at (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs`; `NotificationSettings.cs`). `AddNotificationInfrastructure` registers it unless
  `Notifications:RetentionEnabled` is false (`DependencyInjection.Notifications.cs`; default true, `NotificationSettings.cs`), and it runs every `CleanupIntervalHours` (default 24).
- **Sending requires a permission in the pipeline as well as at the endpoint.**
  `SendPushNotificationCommand` implements `IRequiresPermission` with `NotificationPermissions.Manage`
  (`SendPushNotificationCommand.cs`), the capability the notifications controller already
  requires (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`),
  so the ADR-014 authorization decorator checks it whichever transport the command arrives through.
  The delivery page command is marked `[AuthorizationNotRequired]`
  (`DeliverPushNotificationPageInternalCommand.cs`): it is system work, scheduled only by the send
  and by the page before it.
- **Only a host with notifications has the routes.** The three framework controllers (inbox, send and
  history, devices) come with the API package, so MVC finds them in every host.
  `NotificationControllerFeatureProvider` keeps each one only when the host registered every service its
  constructor takes
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/NotificationControllerFeatureProvider.cs`, added by `AddAPI` at `MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`):
  `AddNotificationApplicationServices` for the inbox and the sender's side, an `IPushDeviceRegistrar` for the
  devices, which `AddInfrastructure` registers. Any other host answers 404 and leaves the paths out of its
  OpenAPI document. `ICurrentUserService` does not decide
  (`NotificationControllerFeatureProvider.cs`), so a host that forgot it fails loudly.
- **A send is idempotent only when the caller opts in.** The command may carry a `DedupKey`; when it is
  present and not whitespace the handler scopes it to the sender (the stored key is the hex SHA-256 of
  `{sentByUserId}:{clientKey}`, `SendPushNotificationHandler.cs`, whitespace treated as absent), so another caller reusing the
  same client key neither suppresses this send nor is handed this sender's notification. It looks that
  scoped key up before doing anything else and, on a hit, returns the already-sent notification without
  counting recipients or scheduling delivery (`SendPushNotificationHandler.cs`, lookup
  in `FindByDedupKeyAsync`). That lookup is a check-then-act, so two concurrent retries
  of the same send both pass it and the loser fails its first save on the filtered unique index on
  `DedupKey` (`PushNotificationConfiguration.cs`). The handler does not recover in place: the
  failure propagates (`SendPushNotificationHandler.cs`) as the persistence exception, surfaced
  as a 409 through `DbUpdateExceptionHandler`, the transactional decorator rolls the attempt back, and
  the client's retry is then answered by the dedup lookup with the winner's notification
  (`SendPushNotificationHandler.cs`, which also records why a requery is not possible: the failed
  insert stays tracked, and on PostgreSQL the violation has already aborted the transaction). With no
  key the path is unchanged: nothing is deduplicated by default.
- **Transient delivery is an abstraction with a no-op default.** `IPushNotificationSender`
  (`MMCA.Common.Application`) is registered by default as `NullPushNotificationSender` (no-op), so a host
  that never calls the opt-in does nothing on send. `AddPushNotifications(configuration)`
  (`MMCA.Common.Infrastructure`) swaps in `SignalRPushNotificationSender`, which fans messages out
  through `IHubContext<NotificationHub>` to a user, a batched list of users (100 per batch), or all
  clients. With tenancy on and a tenant resolved in the sending scope, it addresses each user by tenant and
  user id, and a broadcast goes to that tenant's group, which the hub joins each connection to from
  the tenant claim of its principal (`OnConnectedAsync` in `NotificationHub.cs`); `Clients.All` is the target
  only when there is no tenant. ADR-073 owns the tenant-and-user address; ADR-039 owns the tenant group
  and the broadcast to it. The hub (`NotificationHub`) is `[Authorize]` and is mapped with `MapNotificationHub()`
  (`MMCA.Common.API`); the Blazor client wraps it in `NotificationHubService` (`MMCA.Common.UI`). The
  hub is no longer notification-only: it also carries an ephemeral live-channel role, exposing
  `JoinChannel` / `LeaveChannel` group management (`JoinChannelAsync` at `NotificationHub.cs`, `LeaveChannelAsync`, the hub-method names declared) and a `ReceiveChannelEvent`
  push that backs `ILiveChannelPublisher` / `SignalRLiveChannelPublisher` for transient live-channel
  events, a path distinct from the durable notification delivery this ADR governs. A channel join
  fails closed: with no `IChannelJoinAuthorizer` registered every join is refused
  (`EnsureAuthorizedForChannelAsync`, constructor doc), and joins are
  bounded per connection by a join budget spent before any other check and a channel cap.
- **Recipient selection is the consumer's policy, and it is required.** `INotificationRecipientProvider`
  (`MMCA.Common.Application`) has no default: the host registers its own provider that knows its
  domain's audience, and startup fails, naming the registration, when none is registered
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`, `NotificationRecipientProviderValidator.cs`). The contract is a count
  (`CountRecipientsAsync`) plus a keyset page read in ascending id order (`GetRecipientPageAsync`, `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INotificationRecipientProvider.cs`). The framework ships the delivery machinery, not the address book.
- **Delivery failure is non-fatal per page, but a dead-lettered page truncates the walk.** If the
  live push throws, the page handler records `MarkAsFailed` on the `PushNotification`
  (`DeliverPushNotificationPageInternalCommandHandler.cs`) and carries on: the page's
  inbox rows are already saved in the same unit and commit with the failed status, so those
  recipients still get the notification on next load, and later pages still run. A page is never
  rolled back because the WebSocket fan-out failed. A page that fails outright and is dead-lettered
  ends the walk: no later page is scheduled, so recipients after its cursor get no inbox row, and
  `DeliverPushNotificationPageDeadLetterHandler` marks the notification `Failed`
  (`DeliverPushNotificationPageDeadLetterHandler.cs`). Requeuing that page resumes the
  walk from its cursor, and the status stays `Failed`. The send request itself returns
  `Pending` before any live attempt, so its success says nothing about delivery.
- **An optional third, native-push leg (ADR-044).** After each page's inbox write and SignalR push,
  the page handler also dispatches through `INativePushSender`
  (`DeliverPushNotificationPageInternalCommandHandler.cs`, implemented in `SendNativeAsync`), an OS-level
  native-push channel that reaches devices the SignalR hub cannot (the app backgrounded or killed). It
  is best-effort by the same logic as the live push (a throw is logged, never fatal, and
  the SignalR leg decides the audit status). It does record what it did: the per-platform outcome
  (the delivery unit and the Android and Apple sent and failed counts) is added onto the
  `PushNotification` row through `AddNativePushOutcome` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`, which accumulates the counts across pages) and saved with each page
  (`DeliverPushNotificationPageInternalCommandHandler.cs`), and an outcome with no counts and no
  failure leaves the row unchanged (`DeliverPushNotificationPageInternalCommandHandler.cs`).
  It defaults to `NullNativePushSender` (`MMCA.Common.Infrastructure`, `DependencyInjection.cs`),
  so it stays inert until a native hub is configured. The design of that channel is ADR-044's scope; this ADR
  keeps its own on the inbox and SignalR channels, so the "Two-Channel" title names the durable and
  transient channels this record governs, not a hard cap on the number of delivery legs.
- **Horizontal scale-out is configuration, not code.** When a Redis connection string is present,
  `AddPushNotifications` adds a Redis backplane to SignalR (`AddStackExchangeRedis`) so a push reaches a
  user whose WebSocket is pinned to a different replica. `PushNotificationSettings.Enabled` (config
  section `"PushNotifications"`, `PushNotificationSettings.cs`) gates the hub endpoint only:
  `MapNotificationHub()` maps `NotificationHub` at the configured `HubPath` just when it is true
  (`SignalRExtensions.cs`). `AddPushNotifications` binds the section but registers SignalR,
  `SignalRPushNotificationSender` and `SignalRLiveChannelPublisher` unconditionally
  (`DependencyInjection.Notifications.cs`, `AddSignalR()` and the two transient
  registrations), so the opt-in registration, not the flag, is what decides whether
  a send goes through SignalR; with `Enabled: false` the sender is still wired and simply has no hub
  endpoint for clients to connect to. The same method also replaces SignalR's default
  `IUserIdProvider` with `ClaimBasedUserIdProvider`, which is what maps a user-targeted push
  to that user's connections, and registers `ChannelJoinAuthorizerMissingWarningService`,
  which logs one startup Warning when no `IChannelJoinAuthorizer` is registered, since the hub then
  refuses every channel join
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/ChannelJoinAuthorizerMissingWarningService.cs`; the per-join refusal is logged at `NotificationHub.cs`).
- **A hub connection can be made to end with its access token.** A connection is authenticated once,
  when it opens, so by default a user who is locked or revoked keeps receiving pushes until it drops.
  With `PushNotifications:CloseConnectionsOnTokenExpiry` on (default false, `PushNotificationSettings.cs`), `MapNotificationHub()` sets `CloseOnAuthenticationExpiration` on
  the hub endpoint (`SignalRExtensions.cs`) and the cut-off is bounded by the access-token
  lifetime, not immediate. Each replica enforces it on its own connections, so it needs no session
  affinity, and the shipped client reconnects with a fresh token. ADC turns it on
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json`).
- **The hub client connects WebSockets-only, with no negotiate request.** `NotificationHubService`
  sets `SkipNegotiation = true` and `Transports = HttpTransportType.WebSockets` before branching on
  the connection mode (`NotificationHubService.cs`, method, the same-origin-proxy
  early return), so every mode opens the connection as a single WebSocket request: the
  browser path through the same-origin proxy, a browser connecting to the gateway directly (token
  from `AccessTokenProvider`), and a direct non-browser connection (server-side Blazor, MAUI),
  which also gets its own socket factory. Negotiate and
  connect are otherwise two requests, and behind a non-sticky ingress the connect can land on a
  replica that never issued the connection id and be refused with a 404; with no negotiate there is
  nothing to pin, so the hub scales out without session affinity, consistent with the no-affinity
  posture ADR-069 records for the Identity service. Delivery across replicas is then the
  backplane's job (above). There is no Server-Sent Events or long-polling fallback (`NotificationHubService.cs`).

## Rationale
- **Each channel covers the other's failure mode.** The inbox holds each delivered row for offline
  users until the retention window closes; the push gives connected users immediacy. Saving a page's
  inbox rows before pushing, inside
  that page's transactional unit, means a failed inbox write stops the page before anything is pushed,
  and a failed push never takes the inbox rows with it. It does not make the two atomic: the push
  leaves before the page commits, so a crash in between rolls the rows back after connected users have
  seen the notification. The retry writes the rows and pushes again; if the page is dead-lettered
  instead, those users have no inbox row until it is requeued. Keeping the sender calls out of the request's transaction means a large audience neither
  holds one long transaction open nor makes the caller wait for the fan-out.
- **Null-default transport keeps it transport-at-the-edge.** Defaulting `IPushNotificationSender` to a
  no-op means application code calls the same handler whether or not a host wires SignalR, matching
  the framework's "depend on abstractions, choose transport at the edge" invariant (the same shape as
  the `IMessageBus` in-process/broker split). The recipient provider is deliberately not defaulted: a
  missing one would make every send fail with no recipients, so startup refuses it instead.
- **Best-effort live layer.** Treating the push as advisory (record the failure, keep the commit) avoids
  coupling a business action's success to a transport that is inherently lossy; the inbox is the contract.
- **Recipients belong to the app.** Audience rules are domain logic; a framework provider would either be
  wrong or force every consumer into one model.

## Trade-offs
- **Fan-out write amplification.** One `UserNotification` row is written per recipient, so a broadcast to
  a large audience is a large insert, spread over pages of `DeliveryPageSize` rows (default 500), each
  in its own transaction. Paging bounds the transaction, not the total: a very large broadcast list is
  still that many rows, and a pull model would be the different shape for it. A recipient added or
  removed while the walk runs is delivered or skipped when the walk reaches it, while
  `PushNotification.RecipientCount` stays the count taken at send time
  (`DeliverPushNotificationPageInternalCommandHandler.cs`).
- **The inbox is not an archive.** A user who stays away longer than `Notifications:RetentionDays`
  never sees a notification the sweep has retired, and it also leaves the unread count and the send
  history. The rows are soft-deleted, not erased (`NotificationCleanupService.cs`), so audit
  still has them while the tables keep growing.
- **Silent no-op by default.** Because `NullPushNotificationSender` is the default, a host that forgets
  `AddPushNotifications` sends nothing live and shows no error. The behavior is intentional (inert until
  opted in) but is a discoverability foot-gun.
- **WebSocket auth is a special case, and it differs by connection mode.** A browser cannot add headers
  to the WebSocket upgrade. Through the same-origin proxy the connection carries no token at all and the
  proxy authenticates from the HttpOnly session cookie (`NotificationHubService.cs`, early
  return). A direct non-browser connection (server-side Blazor, MAUI) builds its own
  `ClientWebSocket` and sets `Authorization: Bearer <token>` on the upgrade
  (`NotificationHubService.cs`, `ConnectWebSocketAsync`, the header). Only a
  browser connecting to the gateway directly still relies on the `access_token` query string on
  `/hubs` (ADR-004), which the server extracts for hub paths
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`, the query read, the hub-path match; the forwarded-bearer path wires the same
  events); that path has to be kept exempt from other edge controls.
- **Read state is per-user, not on the aggregate.** `IsRead`/`ReadOn` live on each `UserNotification`,
  not on the `PushNotification`, so "how many recipients have read this" is a query across the inbox
  rows rather than a property of the sent notification.
- **Backplane is a deployment dependency for multi-replica correctness.** Without Redis, a push only
  reaches users connected to the same replica that handled the send; the inbox masks this for correctness
  but not for immediacy.
- **WebSockets are required; there is no transport fallback.** Because the client pins the transport
  to WebSockets and skips negotiation (`NotificationHubService.cs`), a client or an
  intermediate proxy that cannot carry a WebSocket gets no live push at all rather than degrading to
  Server-Sent Events or long polling. The inbox still delivers on next load, so this costs immediacy,
  not correctness.

## Revision (2026-09-07)
Two bounds were added under the delivery model, from the 2026-09-07 security review.

1. **A connection cap per user.** `NotificationHub` refuses a connection once the caller already
   holds `PushNotifications:MaxConnectionsPerUser` open ones (default 20, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`, read at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`). The
   default is generous on purpose: one person legitimately runs several tabs and a phone, and a
   reconnecting browser briefly holds two. It bounds the one resource an authenticated caller could
   otherwise take without limit, since a hub connection is long-lived state on the server rather than
   a request the rate limiter counts.
2. **The backplane channel is per application.** The SignalR Redis backplane's channel prefix now
   defaults to the resolved application namespace
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, resolver at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs`), so
   two applications sharing one Redis instance no longer publish notifications onto each other's
   channel. Adopting it moves the channel, so a rolling deploy has a window where old and new
   replicas do not see each other's broadcasts.

## Related
ADR-003 (the outbox dual-dispatch path, which is distinct: that carries service-to-service integration
events, this carries user-facing notifications), ADR-004 (the `/hubs` `access_token` query-string auth
a browser client connecting to the gateway directly relies on), ADR-008 (extraction: ADC runs a dedicated `MMCA.ADC.Notification.Service` built on
these boundaries), ADR-014 (the pipeline whose authorization decorator enforces the send command's
permission), ADR-015 (the fitness rule behind the delivery page command's
`[AuthorizationNotRequired]` declaration), ADR-073 (the tenancy model that owns how a live send is
addressed by tenant and user), ADR-039 (the live-channel record, which owns the hub's tenant group, the
broadcast to it and its reserved group prefix), ADR-012 (that Notification service is now a mixed-endpoint host: its default endpoint
stays Profile-B `Http1AndHttp2` for the SignalR WebSocket/HTTP/1.1 path, and since 2026-07-09 it also
serves an inbound `Http2`-only h2c gRPC edge on a dedicated named endpoint per ADR-039), ADR-022 (the
browser-edge auth context the UI client runs in), ADR-044 (the optional OS-level native-push channel
each delivery page fires after its inbox and SignalR legs, defaulting to `NullNativePushSender`),
ADR-069 (the record of the Identity service running with no session affinity; the WebSockets-only,
negotiate-free hub client gives the hub the same posture), ADR-114 (the durable internal-command
processor the Store order emails other than the inline guest order-received mail, the ADC
ticket-invitation email, and the framework password-reset, email-confirmation and sign-in-link
emails, are scheduled through, which is where
their retry and dead-letter posture comes from),
ADR-135 (One Application Namespace Isolates Shared
Infrastructure Keyspaces: the record that owns the application-namespace decision behind the
per-application backplane channel prefix).

## Revision (2026-08-07)
Records transactional email, a delivery path the channel model above never mentions. The decision is
unchanged: this closes a documentation gap so the asymmetry reads as deliberate rather than unnoticed.

1. **Email is a framework-registered primitive, not a channel of this ADR.** `IEmailSender`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Mail/IEmailSender.cs`) has a
   single implementation, `SmtpEmailSender`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`), and it is
   TryAdd-registered in the same block as the push-sender defaults
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, beside
   `IPushNotificationSender`, `ILiveChannelPublisher`, `INativePushSender` and `IPushDeviceRegistrar`). That block is `AddServices()`, which
   `AddInfrastructure` always calls, so every host gets it. Unlike the two push
   abstractions it has no null default and no opt-in `Add*` counterpart: the real SMTP sender is always
   the registration, and the framework's own password-reset workflow resolves it (item 3).
2. **It sits outside the inbox / SignalR / native model.** An email creates no `PushNotification` audit
   record, writes no `UserNotification` inbox row, and is never dispatched by
   `SendPushNotificationHandler`. Callers take `IEmailSender` as a dependency (or resolve it from their
   own scope) and send directly, so none of the guarantees this ADR makes (durable-first ordering,
   best-effort live layer, recorded send status) apply to it.
3. **Adoption spans the framework's own user workflows and the Store order emails.** The framework's
   password-reset workflow sends through the abstraction: `ForgotPasswordHandlerBase`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`)
   takes `IEmailSender` as a primary-constructor dependency and dispatches the reset mail, swallowing
   and logging a send failure so a delivery problem is never reported back to the caller (which would turn the response into an account-existence oracle). The email-confirmation workflow
   takes the same dependency on the same base-class shape (`SendEmailConfirmationHandlerBase.cs`)
   and swallows a send failure the same way on the HTTP path, except when it runs as a
   scheduled internal command: there `InternalCommandExecution.IsActive` is true (the ambient marker
   `InternalCommandProcessor` opens around every dispatch, `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/InternalCommandExecution.cs`; opened at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.cs`),
   so a send failure propagates and a throttle refusal returns its failure
   (`SendEmailConfirmationHandlerBase.cs`) and the row is retried instead of acked. Two Identity modules in two repos inherit those bases and pass their own sender through
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`, `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`).
   The app-level call sites are the Store Sales order emails, and they no longer send from a domain
   event handler. `OrderPaidHandler`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/DomainEventHandlers/OrderPaidHandler.cs`)
   and `OrderPaymentFailedSagaHandler`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Saga/OrderPaymentFailedSagaHandler.cs`)
   only schedule a durable internal command through `IInternalCommandScheduler` (ADR-114) and log a
   scheduling failure. The `IEmailSender` call, the inline HTML body and the failure policy live in the
   internal-command handlers under
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands`:
   `SendOrderPaidEmailInternalCommandHandler` (`IEmailSender`, `BuildEmailBody`, the send), `SendOrderPaymentFailedEmailInternalCommandHandler` and
   `SendOrderShippedEmailInternalCommandHandler`, the third of which this record did
   not previously name.
4. **The primitive has no templating, retry, or bounce posture; the caller supplies what it needs.**
   The contract is two `SendAsync` overloads over plain `subject` / `body` strings with an `isHtml`
   flag (`IEmailSender.cs`); bodies are concatenated at the call site. `SmtpEmailSender`
   constructs a fresh `SmtpClient` per call and awaits `SendMailAsync` once
   (`SmtpEmailSender.cs`, client, send): no retry, no dead-letter, no bounce
   or delivery-status handling, and no persisted send record equivalent to the `PushNotification`
   aggregate. Durability is a property of the call site instead. The Store order-email handlers
   deliberately leave the SMTP call unwrapped
   (`SendOrderPaidEmailInternalCommandHandler.cs`), so an exception fails the
   `InternalCommands` row and the ADR-114 processor retries it with backoff and eventually
   dead-letters it, while a missing order or customer returns success because redelivery would reach
   the same conclusion forever. The password-reset path keeps the opposite policy by
   design: it swallows the failure rather than retrying it. The email-confirmation path splits by
   caller: its HTTP request swallows like password reset, and its scheduled internal-command run
   propagates like the order emails (`SendEmailConfirmationHandlerBase.cs`).
5. **Accepted as-is.** Email stays a direct-send primitive outside this ADR's channel model, used by
   the framework's user workflows and by app code. Pulling it under this ADR's model (durable record,
   null default, opt-in registration, one dispatching handler) is not justified by the call sites
   there are: each wants a direct send rather than an audited per-recipient fan-out, the
   password-reset one deliberately treats a failed send as silent, and the order emails already get
   durability, retry and dead-lettering from ADR-114 without this ADR's machinery. The point of
   recording it
   here is only that a reader of ADR-024 or ADR-044 should not conclude the inbox, SignalR and native
   legs are the only delivery paths in the platform. Wider adoption, or a requirement that email
   delivery be auditable or retried, is the trigger to give it its own record instead of this
   amendment.

## Revision (2026-10-01)
The opt-in deduplication key is now scoped to the sender. `SendPushNotificationHandler` no longer
stores or looks up the client-supplied `DedupKey` as-is: it derives the persisted key as the hex
SHA-256 of `{sentByUserId}:{clientKey}`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`),
so a second caller reusing the same client key can neither suppress this sender's send nor be returned this
sender's notification, and the stored key is always 64 characters whatever the client sent. The check-then-act
lookup, the filtered unique index and the catch-and-requery race handling are otherwise unchanged. The
Decision text above is corrected to say so. `AddPushNotifications` now lives in the partial file
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs` (`AddSignalR()` and
the two transient registrations, still unconditional).

## Revision (2026-10-06)
- **The dedup race is not caught in place.** `SendPushNotificationHandler` no longer catches the losing
  insert and requeries: the first save propagates the unique-index failure (a 409 through
  `DbUpdateExceptionHandler`), the transactional decorator rolls the attempt back, and the client's
  retry is answered by the dedup lookup
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`). The 2026-10-01 statement that catch-and-requery handling was "unchanged" is superseded;
  the Decision text is corrected.
- **The send is one transactional unit.** `SendPushNotificationCommand` is `ITransactional`
  (`SendPushNotificationCommand.cs`), so the audit, inbox and status saves
  commit together and the live legs run inside the unit (`SendPushNotificationHandler.cs`). The
  Decision and Rationale wording about the inbox being "already committed" before the push is corrected.
- The code references in this ADR were re-checked against the source. `MaxConnectionsPerUser` defaults to 20
  (`PushNotificationSettings.cs`, read in `OnConnectedAsync` in `NotificationHub.cs`); the backplane channel
  prefix is now set in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`; and
  `OrderShippedHandler.cs` is a scheduling site the 2026-08-07 record did not name.
- All `path:line` anchors in the live sections (Status through Trade-offs) were re-verified against
  current source.

## Revision (2026-10-07)
Re-verified against current source. The two-channel model, the dedup and transactional posture, and
the backplane are unchanged; what moved is the hub client's transport, released in v1.233.0.

1. **The hub client is WebSockets-only and skips negotiation in both connection modes.**
   `NotificationHubService.ConfigureConnection` sets `SkipNegotiation = true` and
   `Transports = HttpTransportType.WebSockets` before it branches on the same-origin proxy
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`, method, early return). The reason is replica placement: negotiate and
   connect are two requests, and behind a non-sticky ingress the connect can reach a replica that
   never issued the connection id and is refused with a 404. Without negotiation the connection is a
   single WebSocket request that lands on one replica and stays there, so a multi-replica hub needs no
   session affinity, the same no-affinity posture ADR-069 records for the Identity service. The doc
   comment states the same contract and that there is no Server-Sent Events or long-polling fallback. The Decision gains a bullet and the Trade-offs record the lost fallback.
2. **ADC relies on this to run the Notification hub at more than one replica.** The Notification
   container app's scale block names the negotiate-free client as one of two preconditions for
   `maxReplicas: 2` (`MMCA.ADC/infra/main.bicep`, scale), the other being the
   Redis backplane fan-out proven by a two-replica cross-service test. A broken backplane link is
   surfaced by the `signalr-backplane-errors` scheduled-query alert
   (`MMCA.ADC/infra/main.bicep`), since it would otherwise split the hub into per-replica
   islands, which is the multi-replica trade-off this ADR already records.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The two-channel model, the dedup and transactional posture, the
WebSockets-only hub client and the backplane are unchanged; what moved is the reading of the ADC Notification
scale block recorded on 2026-10-07.

1. **The ADC scale block's preconditions gate scale-out, not the value 2.** The Notification container
   app's comment says the negotiate-free client and the two-replica backplane proof together make
   "more than one replica" safe, and that if the proof is removed or the client negotiates again the
   cap goes back to 1 (`MMCA.ADC/infra/main.bicep`). It separately states that
   `maxReplicas: 2` is right-sizing for the measured peak concurrency, not a backplane limit, with the scale rule. The 2026-10-07 phrasing that the two preconditions are
   for `maxReplicas: 2` is read in that sense. The backplane proof is `TwoReplicaHubFanOutTests`
   (`MMCA.ADC/Tests/Integration/MMCA.ADC.CrossService.IntegrationTests/CrossService/TwoReplicaHubFanOutTests.cs`),
   and the `signalr-backplane-errors` alert entry is at `MMCA.ADC/infra/main.bicep`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The two-channel model, the dedup and transactional posture, the
WebSockets-only hub client, the backplane and the ADC scale block are unchanged; what moved is the
scope of the connection cap, and two facts the record did not carry.

1. **The per-user connection cap is per replica.** `NotificationHub` counts live connections in a
   static `ConcurrentDictionary` held by each replica
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`, the
   per-replica scope stated, the cap read), and the setting documents the same scope
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`, default 20, `[Range(0, 10_000)]`). The 2026-09-07 wording ("refuses a connection
   once the caller already holds" the cap) is read as per replica: across a multi-replica hub the
   effective per-user ceiling is the cap times the replica count, which on ADC is up to 2 replicas
   (`MMCA.ADC/infra/main.bicep`). That is consistent with what the cap protects, since the
   exhausted resource is the replica.
2. **`AddPushNotifications` also replaces the user-id provider.** Besides SignalR and the two
   transient registrations, it calls `Replace` to register `ClaimBasedUserIdProvider` as the
   `IUserIdProvider` singleton, over the `DefaultUserIdProvider` that `AddSignalR()` registered
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).
   The Decision now says so.
3. **The Store payment-failed saga handler does more than schedule the email.**
   `OrderPaymentFailedSagaHandler` schedules the email internal command and logs a scheduling failure
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Saga/OrderPaymentFailedSagaHandler.cs`),
   then re-arms the unpaid-order deadline by scheduling `ExpireUnpaidOrderInternalCommand`, but only when `UnpaidOrderExpirySettings.Enabled` is true (the early return; the default is `true` at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UnpaidOrderExpirySettings.cs`).
   A failure to schedule that deadline is logged, not thrown. The 2026-08-07 statement that it "only" schedules the email is read with that
   addition; the email path it describes is unchanged.
4. **ADR-135 is linked under Related** as the record that owns the application-namespace decision
   behind the per-application backplane channel prefix
   (`DependencyInjection.Notifications.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The two-channel model, the dedup and transactional posture, the
WebSockets-only hub client, the backplane, the ADC scale block and the email primitive are
unchanged; what moved is the set of Store order-email call sites, one of which does not go through ADR-114.

1. **Not every Store order email is an ADR-114 internal command.** The guest order-received email
   is sent inline by `GuestOrderPlacedNotifier`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestCheckout/GuestOrderPlacedNotifier.cs`, `IEmailSender`, the send), called by `GuestCheckOutHandler` after the order
   commits (`GuestCheckOutHandler.cs`). The remarks state why: the mail carries the
   guest's plaintext access token, of which only the hash is stored, so a command row would put the
   token back at rest. Its failure policy is the password-reset one, not the durable one: a send
   failure is caught, logged and swallowed, with no retry, because the order is already
   committed and the checkout response hands the guest the same token. The 2026-08-07 statement (and
   the 2026-09-11 Status sentence) that the order emails get durability, retry and dead-lettering
   from ADR-114 is read as covering every order email except this one, and the password-reset path is
   not the only swallow-on-failure call site. The Related entry for ADR-114 is narrowed to match.
2. **The durable call sites are six, not three.** Besides the three internal-command handlers the
   2026-08-07 record names, the Sales module sends from
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/LifecycleEmails/SendOrderCancelledEmailInternalCommandHandler.cs`
   (scheduled from `OrderCancelledHandler.cs`),
   `LifecycleEmails/SendOrderDeliveredEmailInternalCommandHandler.cs` (scheduled from
   `OrderDeliveredHandler.cs`) and `InternalCommands/SendGuestOrderLinkInternalCommandHandler.cs` (scheduled
   from `RequestGuestOrderLinkHandler.cs`). All three keep the durable shape: the SMTP call is not wrapped, so
   a transport fault fails the row and ADR-114 retries it. The guest-link handler mints a fresh token per
   attempt and saves its hash only after a successful send (`SendGuestOrderLinkInternalCommandHandler.cs`).
   With item 1 that is seven `IEmailSender` call sites in Sales.
3. The code references in this ADR were re-checked against the source. The ADC Notification scale rule in
   `MMCA.ADC/infra/main.bicep` has `maxReplicas: 2`.

## Revision (2026-11-23)
Re-verified against current source. The two-channel model, the dedup and transactional posture, the
WebSockets-only hub client, the backplane, the ADC scale block and the email primitive are
unchanged; what moved is two facts the record did not carry.

1. **The native-push leg records its outcome on the audit row.** `SendNativeAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`, called) writes the delivery unit and the Android and Apple sent and failed counts onto
   the `PushNotification` through `RecordNativePushOutcome`, and the terminal save persists them with the status. An outcome with no per-platform counts and no failure
   leaves the row unrecorded. The leg stays best-effort: a failure is logged with the
   exception and never thrown. The Decision bullet on the native leg now says so.
2. **`AddPushNotifications` also registers a startup warning for open channel joins.** It adds
   `ChannelJoinAuthorizerMissingWarningService` as a hosted service
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
   which logs one Warning naming `IChannelJoinAuthorizer` when none is registered, because a live-channel
   join is then open to any authenticated caller with a well-formed key
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`). The method also post-configures the Redis backplane
   options through every registered `IRedisConfigurationOptionsConfigurator`. The Decision
   bullet on scale-out now names the hosted service.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The two-channel decision, the transport abstraction, the
opt-in sender-scoped dedup, the WebSockets-only hub client, the backplane, the ADC scale block and
the email primitive are unchanged. What moved is how delivery runs: it is now a durable paged walk
outside the send request, which changes the transactional scope, the failure posture and the
recipient contract (the provider is now required and paged, item 4). Separately, channel joins
changed since 2026-11-23: the hub then let any authenticated caller join when no authorizer was
registered, as that Revision recorded, and it now fails closed (item 5). The live sections are
rewritten to match; the earlier Revisions are left as recorded, and their statements about one
send-wide unit and open channel joins are superseded by this one.

1. **Delivery is an asynchronous keyset-paged walk.** `SendPushNotificationHandler` counts the
   recipients
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`),
   creates and saves the audit row, schedules the first
   `DeliverPushNotificationPageInternalCommand` and returns it `Pending`. Each
   page (`DeliverPushNotificationPageInternalCommandHandler.cs`) reads up to
   `NotificationSettings.DeliveryPageSize` recipients after its cursor (default 500, `[Range(1, 10000)]`, `NotificationSettings.cs`), saves their inbox rows, runs
   the live leg and the native leg, and either schedules the next page
   or, as the last page, moves a still-pending notification to `Sent`. Inbox before
   push still holds within a page, and the SignalR batch is still 100
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`).
2. **The transactional scope narrowed to the send plus one unit per page.**
   `SendPushNotificationCommand` is still `ITransactional` (`SendPushNotificationCommand.cs`) but
   holds only the audit row and the first page's queue row; no sender call runs inside it.
   Each page is its own `ITransactional` internal command
   (`DeliverPushNotificationPageInternalCommand.cs`), and the at-least-once live and
   exactly-once inbox guarantee holds per page (handler remarks).
3. **A dead-lettered page truncates delivery.** A live-leg throw is still non-fatal per page
   (`MarkAsFailed` at `DeliverPushNotificationPageInternalCommandHandler.cs`, persisted with the
   page save). A page that is dead-lettered ends the walk, so recipients after its cursor
   get no inbox row, and `DeliverPushNotificationPageDeadLetterHandler` marks the notification
   `Failed` (`DeliverPushNotificationPageDeadLetterHandler.cs`); requeuing the page
   resumes the walk and leaves the status `Failed`. "The recipient still gets it on next
   load" therefore holds for every recipient a committed page reached, not for every recipient.
4. **The recipient provider has no default.** `NullNotificationRecipientProvider` no longer exists in
   source; startup fails, naming the registration, when no `INotificationRecipientProvider` is
   registered (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`, `NotificationRecipientProviderValidator.cs`). The interface is `CountRecipientsAsync`
   (`INotificationRecipientProvider.cs`) plus the keyset `GetRecipientPageAsync`. The
   Rationale no longer cites a no-op recipient default.
5. **Channel joins fail closed.** With no `IChannelJoinAuthorizer` the hub refuses every join
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`, constructor doc, refusal logged, log message declared), and the
   startup warning says so (`ChannelJoinAuthorizerMissingWarningService.cs`). The 2026-11-23 item
   2 reading that a join is then open to any authenticated caller matched the code of that date and
   is superseded by this change. Joins are also bounded per connection by a
   join budget spent first and a channel cap, which the record did not carry.
6. **The native outcome accumulates per page.** The method is `AddNativePushOutcome`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`),
   which adds each page's counts to the recorded ones. The page handler dispatches the
   native leg (`DeliverPushNotificationPageInternalCommandHandler.cs`, `SendNativeAsync`, with the outcome call behind the no-count guard and a throw logged) and the outcome is saved with each page. The 2026-11-23 item 1 names
   (`RecordNativePushOutcome`, one terminal save) are superseded.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The two-channel decision, the paged delivery walk, the
transport abstraction, the opt-in sender-scoped dedup, the WebSockets-only hub client, the
backplane, the ADC scale block and the email primitive itself are unchanged. What moved is the
failure policy of the two framework user-email workflows the record names, password reset and email
confirmation (both now send only from an ADR-114 internal command, the same shape as the framework
sign-in link workflow the record does not carry:
`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`,
scheduled, sent with no catch), and one guest-email behavior the record did not carry. The earlier Revisions
are left as recorded; their statements about which email paths swallow a failed send are superseded by this
one.

1. **Password reset no longer swallows a failed send.** `ForgotPasswordHandlerBase` branches on
   `InternalCommandExecution.IsActive`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`).
   The inline dispatch (the anonymous endpoint) only schedules the command as an ADR-114 internal
   command and answers success, returning a scheduling failure as a failure. The
   scheduled run resolves the account, issues the token and sends with no
   catch, so a
   failed send propagates and the row is retried with backoff (a retry issues a fresh token) and
   dead-lettered if it never clears; a malformed address, an address with no
   account and a throttled request complete the row without an email. The 2026-08-07
   items 3 to 5, the 2026-10-26 item 5 anchors and the 2026-10-28 item 1 reading that password reset
   swallows a failed send are superseded: password reset now has the durable posture of the Store
   order emails.
2. **Email confirmation has no send on the HTTP path.** `SendEmailConfirmationHandlerBase` has the
   same shape
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs`): the inline dispatch only schedules and answers success, so nothing
   on the HTTP path sends or swallows a send failure. The scheduled run propagates a failed send and
   returns a throttle refusal as a failure, so the row is retried instead of acked. The 2026-08-07 items 3 and 4 reading that its HTTP request swallows like password reset
   is superseded.
3. **The guest order-received notifier is the one remaining swallow site, and it is throttled.**
   `GuestOrderPlacedNotifier`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/GuestCheckout/GuestOrderPlacedNotifier.cs`, `IEmailSender`) still sends inline and catches, logs and swallows a
   non-cancellation send failure. It also skips the email when
   `GuestCheckoutThrottle` refuses the recipient's hourly share of guest order mail, which the record did not carry; the checkout response carries the token either
   way. The 2026-10-28 item 1 wording that its failure policy is "the password-reset one" no longer
   holds, since password reset no longer swallows (item 1). The count of seven `IEmailSender` call
   sites in Sales holds.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The two-channel decision, the paged delivery walk, the transport
abstraction, the opt-in sender-scoped dedup, the WebSockets-only hub client, the backplane and the
ADC scale block's behavior are unchanged. What moved is three behaviors the record did not carry (a
retention bound on the inbox, a permission on the send command, and an optional token-expiry cut-off
on hub connections) and one app-level email call site it did not name.

1. **The inbox is retained for a bounded window.** `NotificationCleanupService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs`)
   soft-deletes inbox rows created before the cutoff, whether read or not, then the sent notifications
   past it that no live inbox row points at, in batches of 1000. Its settings are
   `RetentionEnabled` (default true), `RetentionDays` (default 90, `[Range(1, 3650)]`) and
   `CleanupIntervalHours` (default 24)
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`). `AddNotificationInfrastructure` registers it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
   which ADC calls
   (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs`). The
   Rationale no longer says the inbox guarantees eventual delivery without a bound, and the Trade-offs
   record the cost.
2. **The send command requires a permission in the handler pipeline.** `SendPushNotificationCommand`
   implements `IRequiresPermission` and returns `NotificationPermissions.Manage`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationCommand.cs`; the value is `notifications:manage`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationPermissions.cs`), the same
   capability the endpoint requires. The page command carries `[AuthorizationNotRequired]` with its
   reason (`DeliverPushNotificationPageInternalCommand.cs`). ADR-014 owns the permission check in the
   pipeline; ADR-015 owns the fitness rule that makes every command and query declare one or the
   other, and it is now linked under Related.
3. **Hub connections can close when their access token expires.** `MapNotificationHub` sets
   `CloseOnAuthenticationExpiration` from `CloseConnectionsOnTokenExpiry`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/SignalRExtensions.cs`), which is off
   by default
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`) and on in ADC
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/appsettings.json`).
4. **ADC has an app-level direct send too.** The 2026-08-07 item 3 reading that the app-level
   `IEmailSender` call sites are the Store Sales order emails is extended:
   `SendSignInLinkInternalCommandHandler` sends the ADC ticket invitation
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/SendSignInLink/SendSignInLinkInternalCommandHandler.cs`, `IEmailSender`, the send). It has the durable ADR-114 posture: the send is
   not wrapped, so a relay fault propagates and the row is retried. A sent marker
   written to the shared cache after the send makes a repeat execution complete without a second email, and a
   crash between the two re-sends. It is scheduled from `TicketHolderInvitedHandler.cs` and, for a re-issued
   invitation, `SendSignInLinkHandler.cs`. The count of seven `IEmailSender` call sites in Store Sales holds.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)
MMCA.Common v1.354.0. Delivery, the inbox and the hub are unchanged. A host built with `AddAPI` but without the
notification services used to map the inbox and sender routes, answer 500 on them (401 to an anonymous caller),
and promise them in its OpenAPI document. The routes now exist only where they can be served
(Decision). The registrations are read once the host is built, so `AddNotificationApplicationServices` may come
before or after `AddAPI`. A host that does serve notifications sees no change.

## Revision (2027-01-01)
Re-verified against current source. The two-channel decision, the paged delivery walk, the
transport abstraction, the opt-in sender-scoped dedup, the WebSockets-only hub client, the backplane
and the email primitive itself are unchanged. What moved is one behavior the record did not carry
(tenant addressing of live sends), one Rationale claim that was too strong, and two email call
sites added on 2026-12-28.

1. **Live sends are addressed by tenant.** With tenancy on and a tenant resolved in its scope,
   `SignalRPushNotificationSender` qualifies every user address with the tenant and sends a broadcast
   to the tenant's group instead of `Clients.All`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`,
   `BroadcastTarget`; addresses built by `TenantDeliveryAddress`). `NotificationHub` adds each connection to
   that group when it opens, from the tenant claim of its principal
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`, `OnConnectedAsync`).
   On a multi-tenant host a user send with no resolved tenant uses the bare user id, which matches
   no tenant's connection. A single-tenant host sees no change. The Decision now says so, and
   Related names ADR-073 for the user address and ADR-039 for the tenant group and broadcast.
2. **The inbox-before-push order does not survive every crash.** The page command is
   `ITransactional`, so the inbox save in `DeliverAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`)
   is still uncommitted when the live leg runs. A crash between the push and the commit therefore
   leaves a pushed notification with no inbox row until a retry commits, and the retry pushes again.
   The Rationale is corrected; the per-page guarantee in the Decision (live at-least-once, inbox
   exactly-once) already matched.
3. **The framework has a swallow-on-failure email site.** `TwoFactorRemovalServiceBase` tells a person that an
   administrator removed their second factor
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/TwoFactorRemovalServiceBase.cs`, `NotifyAsync`).
   It sends inline after the removal commits, without the caller's cancellation token, and on any
   failure logs the exception type only and returns false, which the response to the administrator
   carries: the removal has happened and must not be reported as failed. There is no retry. Store derives
   from it
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Administration/TwoFactorRemovalService.cs`).
   The 2026-12-08 item 3 reading that the Store guest order-received notifier is the one remaining
   swallow site is superseded; that notifier itself is unchanged.
4. **Store Sales also emails its staff, outside ADR-114.** `StaffAlertMailer`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/StaffAlerts/StaffAlertMailer.cs`) sends the
   overdue-order and low-stock alerts (`OverdueOrderAlert`, `LowStockAlert`) for the hourly
   `StaffAlertsJob`, which is off by default (`StaffAlertsSettings.Enabled`) and on in production
   (`MMCA.Store/infra/main.bicep`, `StaffAlerts__Enabled`). Its failure policy is a third
   one: the send is not caught, so the job fails, and the orders or items are marked as reported only
   after every recipient's mail is accepted. The next run therefore sends the alert again to all
   recipients: a repeated alert is accepted, a lost one is not. The earlier count of seven
   `IEmailSender` call sites in Sales is superseded by this addition.
