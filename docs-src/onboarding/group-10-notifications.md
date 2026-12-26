# 10. Notifications (Push + In-App Inbox + Email)

**What this group covers.** This is the notification subsystem, the machinery that turns "an
organizer wants to tell every attendee something" into messages that actually reach people across
several transports at once. It spans all five layers and both repositories: the framework
(`MMCA.Common`) owns the aggregates, the transport abstractions, the SignalR hub, the REST
controllers, and the CQRS handlers, while `MMCA.ADC` supplies the thin
[`NotificationModule`](#notificationmodule) host, the app-specific recipient rule, and the gRPC
edges that let an extracted service still deliver over the one WebSocket. The design principle is
the same one that runs through the whole codebase: application and domain code talk to
**abstractions** ([`IPushNotificationSender`](#ipushnotificationsender),
[`ILiveChannelPublisher`](#ilivechannelpublisher),
[`INotificationRecipientProvider`](#inotificationrecipientprovider),
[`IEmailSender`](#iemailsender)); the concrete transport (SignalR, SMTP, a native push hub, a gRPC
forwarder) is chosen at the composition root, and every transport has a registered default so
nothing has to be configured for DI to resolve.
[`NullPushNotificationSender`](#nullpushnotificationsender) and
[`NullLiveChannelPublisher`](#nulllivechannelpublisher) are no-ops, and
`IEmailSender` defaults to the real [`SmtpEmailSender`](#smtpemailsender)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). The one deliberate
exception is `INotificationRecipientProvider`: there is no default, and a host that registers the
notification services without a provider fails at startup instead of failing every send
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).

There are really **four delivery channels** here, and it is worth separating them up front because
they have different durability guarantees:

1. **The durable in-app inbox.** Every send writes one [`UserNotification`](#usernotification) row
   per recipient, page by page, so a user who was offline at send time still sees the message when
   they next open their inbox
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`).
   This is the persistent half of the two-channel model ([ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)).
2. **The transient SignalR push.** [`IPushNotificationSender`](#ipushnotificationsender) fans the
   same message out to any connections the recipient has open right now via the
   [`NotificationHub`](#notificationhub); clients not connected at send time simply never see this
   copy (the inbox is their catch-up). This is the real-time half of [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html).
3. **The OS-level native push ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).** A separate best-effort channel reaches devices the
   SignalR hub cannot (app backgrounded or killed), through
   [`INativePushSender`](group-07-persistence-ef-core.md#inativepushsender) and the device
   registrations managed by [`DevicesController`](#devicescontroller). The sender contract is
   in [Group 07](group-07-persistence-ef-core.md#inativepushsender) and its Azure Notification Hubs
   implementation in
   [Group 28](group-28-common-cloud-provider-adapters.md#azurenotificationhubnativepushsender); this
   chapter covers only the request record, the installation-id rule and the registration endpoint.
4. **Ephemeral live-channel events ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).** A distinct, never-persisted fan-out to a *group*
   of subscribed connections (for example `event:1` or `session:123`), used by the ADC Engagement
   live layer for poll and question updates. This rides the same hub but through
   [`ILiveChannelPublisher`](#ilivechannelpublisher) and the hub's `JoinChannel`/`LeaveChannel`
   group membership rather than per-user targeting
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`).

A fifth transport, plain **email**, is present as [`IEmailSender`](#iemailsender) /
[`SmtpEmailSender`](#smtpemailsender) (MailDev locally, real SMTP in production) but is a
lower-traffic, fire-one-message helper rather than part of the broadcast pipeline: it builds and
disposes an `SmtpClient` per call and offers a "send to the configured default recipient" overload
for system mail
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`). Two safety
decisions ride on that per-call client: TLS is resolved once at construction by
`SmtpTransportSecurity` from the `Smtp:EnableSsl` configuration key or, when that key is unset, from
the host environment (on everywhere except Development), rather than left to a caller, and the client's timeout is set explicitly from
`SmtpSettings.TimeoutSeconds` instead of inheriting `SmtpClient`'s 100-second default, which is
longer than the callers sitting in front of it
([ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html)). The same
client uses `SmtpDeliveryFormat.International`, so an address with a non-ASCII local part can be sent
when the relay advertises SMTPUTF8 instead of throwing under the 7-bit default.

## The layering, and why the pieces sit where they do

The dependency flow of the group mirrors the framework's Clean Architecture story
([Rubric §3, Clean Architecture]). The **Domain** layer holds the two aggregates,
[`PushNotification`](#pushnotification) (the audit record of a broadcast: title, body, sender, recipient count, an optional deduplication key, an optional scope key, and a
[`PushNotificationStatus`](#pushnotificationstatus) of `Pending`/`Sent`/`Failed`, plus the
per-platform native-push counts and the provider's delivery unit, all null when that leg recorded
nothing, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`)
and [`UserNotification`](#usernotification) (one per-recipient inbox row with read/unread state),
plus the [`PushNotificationInvariants`](#pushnotificationinvariants) guards. `PushNotification.Create`
raises no domain event: nothing consumes one, and the id is not known until the first save
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`).
(The invariants: title max 200 chars, body max
2000, both non-empty:
`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs`).
Both aggregates are `[IdValueGenerated]`, so the database assigns their ids
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/UserNotifications/UserNotification.cs`).
The **Application** layer defines the group's four contracts (three transports and the recipient
rule), the CQRS use cases, and
[`NotificationSettings`](#notificationsettings), the optional `Notifications` configuration section
whose every property has a default: 500 recipients per delivery page, the retention sweep on, rows
kept 90 days, a sweep every 24 hours
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`).
`AddNotificationInfrastructure(configuration)` binds it with data-annotation validation on start and
registers the retention sweep,
[`NotificationCleanupService`](group-14-module-system-composition.md#notificationcleanupservice),
unless `RetentionEnabled` is false
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`). The
**Shared** layer carries the wire types ([`PushNotificationDTO`](#pushnotificationdto),
[`UserNotificationDTO`](#usernotificationdto),
[`SendPushNotificationRequest`](#sendpushnotificationrequest),
[`DeviceInstallationRequest`](#deviceinstallationrequest)) and three constant holders:
[`NotificationFeatures`](#notificationfeatures) (the `Notification.PushNotifications` flag, declared
`[FeatureFlag(FeatureFlagLifetime.Permanent, Owner = "MMCA.Common")]` so the flag inventory knows it
is a permanent capability switch and not a cleanup candidate, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationFeatures.cs`),
[`NotificationPermissions`](#notificationpermissions) (the single `notifications:manage` capability, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationPermissions.cs`), and
[`NotificationScopeKey`](#notificationscopekey) (the `event:{id}` / `session:{id}` formatter and its
guard pattern, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs`). The
**Infrastructure** layer supplies the SignalR-backed implementations
([`SignalRPushNotificationSender`](#signalrpushnotificationsender),
[`SignalRLiveChannelPublisher`](#signalrlivechannelpublisher)), the SMTP email sender, and the
[`NotificationHub`](#notificationhub) itself, plus the no-op fallbacks
([`NullPushNotificationSender`](#nullpushnotificationsender),
[`NullLiveChannelPublisher`](#nulllivechannelpublisher)). The **API** layer exposes
three controllers ([`NotificationsController`](#notificationscontroller),
[`InboxController`](#inboxcontroller), [`DevicesController`](#devicescontroller)), each served only by a
host that registered the services it takes.

The critical placement decision is that those four interfaces live in **Application**
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IPushNotificationSender.cs`, `ILiveChannelPublisher.cs`, `INotificationRecipientProvider.cs`, one folder over, `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Mail/IEmailSender.cs`), not
Infrastructure. That keeps the delivery-page handler and the Engagement live layer depending on an
abstraction the way `IMessageBus` and the gRPC service interfaces do (the microservices-extraction
discipline in [ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) and
[ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)): the same
application code runs unchanged whether the concrete sender is an in-process SignalR call or a gRPC
forward to another service.

## The broadcast send flow, end to end

Sending a notification is a command-side vertical slice ([Rubric §5, Vertical Slice],
[Rubric §6, CQRS & Event-Driven]). An organizer POSTs to
[`NotificationsController`](#notificationscontroller), which is gated three ways at the class level
(API versioning, `[FeatureGate(NotificationFeatures.PushNotifications)]`, and
[`[HasPermission(NotificationPermissions.Manage)]`](group-08-auth.md#haspermissionattribute)) and a
fourth on the POST action itself,
[`[Idempotent]`](group-12-api-hosting-mapping.md#idempotentattribute)
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`).
The authorization is stated as a **capability, never a role**: the endpoint asks for
`notifications:manage`, and the consuming host decides who holds it. ADC declares that binding once,
in [`NotificationPermissionGrants`](#notificationpermissiongrants), whose single `Apply` grants
`NotificationPermissions.Manage` to the Organizer role and to no other
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/Authorization/NotificationPermissionGrants.cs`),
and the module registration applies it as `AddPermissions(NotificationPermissionGrants.Apply)`
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs`). The map
is a named type rather than a lambda inside that registration because **two** hosts apply it: the
Notification host gates the framework's endpoints with it, and the token-minting Identity host
applies the same map so the issued access token carries the `permission` claim, which is what the
framework's push-notifications navigation entry is gated on
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Authorization/TokenPermissionGrants.cs`, `NotificationPermissionGrants.cs`). It sits in the module's Shared (contracts) project, and the
`RoleNames` members it names are `const`, so they leave no reference in the compiled contract
assembly and the Shared-layer fitness test stays green.
That is what lets an attendee never broadcast and an administrator hold no notification capability it
was not explicitly given ([Rubric §11, Security]). The capability is checked a second time inside
the CQRS pipeline: [`SendPushNotificationCommand`](#sendpushnotificationcommand) and
[`GetNotificationHistoryQuery`](#getnotificationhistoryquery) both implement
[`IRequiresPermission`](group-05-cqrs-pipeline.md#irequirespermission) with
`Permission => NotificationPermissions.Manage`, so the authorization decorators deny a caller who
holds neither a granting role nor a `permission` claim for it, whichever path reaches the handler
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationCommand.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/GetHistory/GetNotificationHistoryQuery.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/IRequiresPermission.cs`).
The controller then reads the authenticated id from
`ICurrentUserService` and refuses the call with an `Error.Unauthorized` when there is none, reads the raw
`Idempotency-Key` header and carries it into the
domain as the command's `DedupKey`, treating a whitespace-only header as absent. Header binding is done
by hand rather than with `[FromHeader]`
precisely so the key stays protocol plumbing and does not leak into the generated OpenAPI contract. The
request is wrapped in a
[`SendPushNotificationCommand`](#sendpushnotificationcommand) and handed to
[`SendPushNotificationHandler`](#sendpushnotificationhandler).

Those two idempotency mechanisms are deliberately stacked ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)). The filter replays the
original HTTP *response* for a repeated key; the `DedupKey` protects *delivery* even when the
filter's cache is cold, evicted, or degraded. The key the
handler stores is not the client's raw header: it is a hex SHA-256 of `{SentByUserId}:{key}`, so two
senders reusing one client key never collide and the stored value is always 64 characters, inside
the column
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationCommand.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`).
The command is also [`ITransactional`](group-05-cqrs-pipeline.md#itransactional), which is what keeps the
dedup short-circuit honest: the
handler writes the audit row and schedules the first delivery page on the same unit of work, so
without a transaction a fault between the two would leave a committed row carrying the key that
nothing ever delivers, and every retry of that key would then report success forever. No sender call runs
inside this request at all. The
handler runs a deliberate ordering:

- **Dedup lookup first**. A whitespace-only key counts as absent; otherwise the
  handler derives the sender-scoped key, requeries for an existing
  [`PushNotification`](#pushnotification) carrying it and, on a hit, returns it mapped to a DTO
  without sending anything again. The lookup goes through
  `unitOfWork.GetReadRepository<...>()` rather than an injected repository, so it reads the same
  data source the write below targets.
- **Count recipients** through [`INotificationRecipientProvider`](#inotificationrecipientprovider)`.CountRecipientsAsync`,
  failing early with a `PushNotification.NoRecipients` validation error when the count is zero, before
  anything is written. The count feeds the audit row and that answer only; the delivery
  pages read the recipients again, one keyset page at a time.
- **Create and save the audit aggregate**, stamping the dedup key and the caller's
  optional scope key onto it. Because the dedup lookup is a check-then-act, two
  concurrent sends of one key can both pass it, and the loser fails this first save against the
  filtered unique index on `DedupKey`. The handler does not try to recover in place: the failure
  propagates as the persistence exception (a 409 through `DbUpdateExceptionHandler`), the
  transactional decorator rolls the attempt back, and the client's retry is answered by the dedup
  lookup with the winner's notification. In-place recovery is impossible from the Application layer,
  because the failed insert stays tracked and on PostgreSQL the unique violation has already aborted
  the transaction a requery would run in. The index itself is the arbiter:
  unique, filtered to a non-null `DedupKey` and to live rows, so the many keyless sends coexist and a
  soft-deleted row does not occupy a key slot forever
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`).
- **Schedule the first delivery page**, a
  [`DeliverPushNotificationPageInternalCommand`](#deliverpushnotificationpageinternalcommand) with no
  cursor, through
  [`IInternalCommandScheduler`](group-14-module-system-composition.md#iinternalcommandscheduler) on
  this request's own unit of work
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)). A
  failed schedule fails the command, so the audit row rolls back with it and the client's retry
  re-runs the whole send.
- **Map and return** the aggregate, still `Pending`, as a
  [`PushNotificationDTO`](#pushnotificationdto) via
  [`PushNotificationDTOMapper`](#pushnotificationdtomapper).

The fan-out then runs off the request path, one page at a time.
[`DeliverPushNotificationPageInternalCommand`](#deliverpushnotificationpageinternalcommand) carries
two integers, the notification id and a keyset cursor `AfterUserId` (null for the first page), under
the stable queue name `MMCA.Notifications.DeliverPushNotificationPage.v1`, and is itself
`ITransactional`, so a page's inbox rows, its outcome on the notification row and the next page's
schedule commit together or not at all
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommand.cs`).
Its handler is registered beside the other handlers so the decorators wrap it and the
internal-command processor finds it
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).
[`DeliverPushNotificationPageInternalCommandHandler`](#deliverpushnotificationpageinternalcommandhandler)
runs each page in this order
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`):

- **Load the notification** tracked, and complete without work when it is gone (deleted, or past
  retention, before its delivery finished).
- **Detect a re-run.** An inbox row for this notification past the page's cursor (soft-deleted rows
  included) can only exist if this page already committed, and a page commits its continuation (the
  next page's schedule, or the final status on the last page) with its rows, so the re-run completes
  without writing, sending or scheduling anything.
- **Read the page.** The handler asks the provider's `GetRecipientPageAsync` for the next
  `DeliveryPageSize` ids after the cursor, a keyset read, so no page ever loads the whole audience,
  and normalizes the answer defensively (distinct, after the cursor, ascending, at most one page) so
  a provider that breaks the ordering contract cannot move the cursor backwards. The provider owes
  **exactly** `take` ids unless the
  audience is exhausted, because a short page is read as the last one; an implementation that
  filters rows after reading them must keep reading until the page is full
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INotificationRecipientProvider.cs`).
  A recipient added after the send is delivered when the walk reaches it and one removed is skipped,
  while `RecipientCount` stays the send-time count.
- **Write the page's inbox rows**, one [`UserNotification`](#usernotification) per recipient, and
  save.
- **Attempt SignalR delivery** to the page via
  [`IPushNotificationSender`](#ipushnotificationsender), passing the scope key as live metadata so a
  client viewing another scope can leave it out of its toast and badge; any exception marks the
  notification `Failed` and does not stop the page, since delivery failure is non-fatal.
- **Attempt the native-push leg** through
  [`INativePushSender`](group-07-persistence-ef-core.md#inativepushsender)
  ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)). A
  [`NativePushOutcome`](group-07-persistence-ef-core.md#nativepushoutcome) carrying per-platform
  counts or a failure is added onto the row through `PushNotification.AddNativePushOutcome`, which
  accumulates the Android and Apple sent/failed counts across pages (an outcome with neither leaves
  the row as it is), and the outcome's first failure is logged at Warning with its exception, the
  row the production native-push alert reads; the leg never throws and never changes the audit status, which stays
  the SignalR leg's (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`).
- **Continue or finish.** A full page schedules the next one with its last recipient as the cursor
  (a failed schedule rolls the page back, so the retry delivers it again); a short page ends the walk
  and moves a still-`Pending` notification to `Sent`.

When the internal-command processor dead-letters a page, the walk stops short: no later page is scheduled,
so the recipients past its cursor are not delivered. (A notification deleted mid-walk ends it early too, as
the first step above says.) The dead letter has its own handler.
[`DeliverPushNotificationPageDeadLetterHandler`](#deliverpushnotificationpagedeadletterhandler), an
[`IInternalCommandDeadLetterHandler<DeliverPushNotificationPageInternalCommand>`](group-14-module-system-composition.md#iinternalcommanddeadletterhandlerin-tcommand)
the internal-command processor runs after it stamps the dead letter, marks the notification `Failed`
and logs one Warning carrying the
[`InternalCommandDeadLetterNotice`](group-14-module-system-composition.md#internalcommanddeadletternotice)'s
reason and attempt count, so the organizer's history shows the failure. The processor
logs a callback that throws and does not retry it, so in that case the notification stays `Pending`. The handler is idempotent (an already failed or since-deleted notification is left
alone), and requeuing the dead page resumes the walk from its cursor while the status stays `Failed`,
as it does after a failed live leg
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs`).
It is registered with `TryAddEnumerable` beside the page handler
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).

The durable inbox write happening **before** the transient channels on every page is the
load-bearing choice: the record of who should have been reached survives even when nobody is
connected, the status records whether any page's SignalR leg failed, and the native counts record
what the OS leg did. Execution is at-least-once (a host can die after a page commits and before the
processor stamps its queue row), and the re-run check turns that second run into a no-op, so
delivery is at-least-once for the live channels and exactly-once for the inbox rows
([Rubric §29, Resilience & Business Continuity]). Paging is also what bounds the work: the
organizer's POST returns after one insert and one queue row whatever the audience size, and each
page's transaction and provider calls stay short
([Rubric §12, Performance & Scalability]).

Who counts as a recipient is deliberately left to the consuming app.
[`INotificationRecipientProvider`](#inotificationrecipientprovider) is the extension point, and the
framework registers **no** default. Instead
[`NotificationRecipientProviderValidator`](#notificationrecipientprovidervalidator), an
`IValidateOptions<NotificationSettings>` run by `ValidateOnStart`, asks
`IServiceProviderIsService` whether a provider is registered (without resolving one) and fails
startup with a message naming the registration, so a host that forgot it fails at boot rather than
answering every send with `NoRecipients`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`). ADC
supplies [`AttendeeNotificationRecipientProvider`](#attendeenotificationrecipientprovider), which
bridges the Identity module's
[`IAttendeeQueryService`](group-24-identity-module.md#iattendeequeryservice) (over gRPC across
service boundaries) so a broadcast targets every active, unlocked conference attendee. Both of its members map one to
one onto Identity: `GetRecipientPageAsync` onto `GetAttendeeUserIdPageAsync`, which already honours
the page-full contract by reading past the synthetic load-test accounts it leaves out, and
`CountRecipientsAsync` onto `CountAttendeesAsync`, which applies the same rule
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/AttendeeNotificationRecipientProvider.cs`).
Because the check runs at start rather than at registration, ordering does not matter: ADC registers
its provider with `TryAddScoped` and then calls `AddNotificationApplicationServices()`, and either
order would pass
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`).

## Scope keys: one string that narrows a broadcast, an inbox, and a live channel

[`NotificationScopeKey`](#notificationscopekey) is the small type that ties three otherwise unrelated
paths together. It owns the format (`event:{id}` via `ForEvent`, `session:{id}` via `ForSession`,
both rendered under `InvariantCulture` so a culture with non-ASCII digits cannot produce a key the
guard rejects) and, in the same file, the regular expression that validates one:
`^(event|session):[0-9]+\z`, anchored with `\z` rather than `$` because `$` also matches before a
final newline and would let `event:1\n` pass
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs`),
compiled once through a source-generated `[GeneratedRegex]` with a one-second match timeout. That
constant is also the default of
[`PushNotificationSettings`](group-14-module-system-composition.md#pushnotificationsettings)`.ChannelKeyPattern`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`), which
is what [`NotificationHub`](#notificationhub) enforces before a client may join a group. Unless a host
overrides the pattern in configuration, producer and guard therefore cannot drift apart: keeping the
format and its pattern in one type is the whole point
of the class ([Rubric §15, Best Practices & Code Quality]).

On the send side the key is optional and opaque. It arrives as an `init` property on
[`SendPushNotificationRequest`](#sendpushnotificationrequest) rather than a positional parameter, so
every pre-existing caller keeps compiling and an omitted key means "unscoped"
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/SendPushNotificationRequest.cs`);
[`PushNotification`](#pushnotification)`.Create` caps its length at 128.
[`SendPushNotificationRequestValidator`](#sendpushnotificationrequestvalidator) states the same cap and
also requires `NotificationScopeKey.IsValid` when a key is present, because a key of any other shape
would reach no scoped reader. That validator is registered for the request type only, and no validator
is registered for `SendPushNotificationCommand`, so the command pipeline does not run it on a send and
the shape of the key is not checked there
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationRequestValidator.cs`, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`).
On the read side the scope is a **view filter, not a security boundary**, and the code says so in as
many words: a read that supplies a scope sees the notifications carrying that scope *plus* every
unscoped one, and a read that supplies none still sees everything. Ownership is enforced separately, by
the `un.UserId == query.UserId`
predicate that every inbox read carries. ADC's Engagement UI is the producer of the key in practice:
[`CurrentEventNotificationScopeProvider`](group-22-engagement-module.md#currenteventnotificationscopeprovider)
resolves `event:{EventId}` for the conference currently in focus and caches it for five minutes. When a
lookup finds no event it answers the last key it resolved or, if it never resolved one, `event:0` (a
well-formed key that names no event, so the inbox shows only the unscoped notifications and any sent
from a client in the same state, because the send service stamps the key it is given). It never answers
`null`, because on that contract `null` means unscoped and would widen an attendee's inbox to every event
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/Notifications/CurrentEventNotificationScopeProvider.cs`).

## The inbox side

Reading and acknowledging notifications is the query/command counterpart, served by
[`InboxController`](#inboxcontroller) under the same feature gate and a plain `[Authorize]`, so any
authenticated user reaches only their own inbox
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`);
every action re-reads `ICurrentUserService.UserId` and builds the message from it rather than
trusting a client-supplied id ([Rubric §11, Security]). It exposes four use cases, three of which
accept the optional `scope` query parameter, length-checked against
`PushNotification.ScopeKeyMaxLength` at the boundary:

- The **paged inbox** ([`GetMyNotificationsQuery`](#getmynotificationsquery) /
  [`GetMyNotificationsHandler`](#getmynotificationshandler)), which joins the per-user
  [`UserNotification`](#usernotification) rows to their [`PushNotification`](#pushnotification)
  content newest-first, applies the scope predicate to the `PushNotification` side only when one was
  supplied, and clamps paging through
  [`PagingMath`](group-03-querying-specifications.md#pagingmath) with a 500-row page ceiling
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsHandler.cs`).
- The **unread count** ([`GetUnreadNotificationCountQuery`](#getunreadnotificationcountquery) /
  [`GetUnreadNotificationCountHandler`](#getunreadnotificationcounthandler)), served
  `[ResponseCache(NoStore = true)]` so no HTTP cache answers the bell badge with an old count. Its join to `PushNotification` is
  introduced **only** for
  a scoped count, because an unconditional join would drag `PushNotification`'s soft-delete global
  query filter into the unscoped count and change a number no caller asked to change
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetUnreadCount/GetUnreadNotificationCountHandler.cs`).
- A **single mark-read** ([`MarkNotificationReadCommand`](#marknotificationreadcommand) /
  [`MarkNotificationReadHandler`](#marknotificationreadhandler)), which matches on both the
  notification id **and** the requesting user id, returning `UserNotification.NotFound` rather than a
  forbidden when the row belongs to somebody else
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkRead/MarkNotificationReadHandler.cs`).
- A **mark-all-read** ([`MarkAllNotificationsReadCommand`](#markallnotificationsreadcommand) /
  [`MarkAllNotificationsReadHandler`](#markallnotificationsreadhandler)), which issues one
  set-based `ExecuteUpdateAsync` that sets `IsRead` and `ReadOn` directly rather than loading and
  tracking every unread row: an inbox can hold an unbounded number of them, and `MarkAsRead` only sets
  those two columns and raises no domain event, so bypassing the change tracker loses nothing
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkAllRead/MarkAllNotificationsReadHandler.cs`).
  Its condition is the unread count's: a scoped command adds an `EXISTS` subquery over the
  `PushNotification` set (matching the scope or unscoped rows), so a scoped client never marks rows it
  cannot see, and that subquery takes `PushNotification`'s soft-delete filter exactly as the count's
  join does, while a no-scope command keeps the plain per-user predicate
  ([Rubric §8, Data Architecture]).

[`UserNotification`](#usernotification)`.MarkAsRead` is **idempotent** and takes the read timestamp
as a parameter (from an injected `TimeProvider`, `MarkNotificationReadHandler.cs`) so the
domain stays free of ambient clock access and the transition is deterministically testable
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/UserNotifications/UserNotification.cs`).
The organizer-facing history read is the fifth use case and lives on the other controller:
[`GetNotificationHistoryQuery`](#getnotificationhistoryquery) /
[`GetNotificationHistoryHandler`](#getnotificationhistoryhandler) pages the
[`PushNotification`](#pushnotification) audit rows newest-first under the same 500-row clamp and maps
them through [`PushNotificationDTOMapper`](#pushnotificationdtomapper)
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/GetHistory/GetNotificationHistoryHandler.cs`).
List reads that go through the generic query service take a different path again:
[`PushNotificationDTOProjector`](#pushnotificationdtoprojector) is itself a Mapperly `[Mapper]`
whose generated `ProjectTo` returns the DTO's columns instead of whole rows, writing
the status as a plain `Status.ToString()` that EF Core translates (a cast, since the column already
stores the status name) because the mapper's custom status method cannot run inside an expression tree;
its equivalence with
[`PushNotificationDTOMapper`](#pushnotificationdtomapper) is pinned by a test
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/DTOs/PushNotificationDTOProjector.cs`).
Merely registering it switches those reads onto server-side projection, while the shipped history
read above maps materialized rows and does not use it
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`)
([Rubric §12, Performance & Scalability]).

## The SignalR transport, and how it survives extraction

[`NotificationHub`](#notificationhub) is intentionally thin
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`): it is
`[Authorize]`d, and beyond ASP.NET's built-in per-user connection mapping it does four things.
It **caps concurrent connections per user** on the replica it runs on, counting them in a static
dictionary and refusing the surplus with a `HubException`, then handing the slot straight back so the
refused connections cannot lock the account out once aborted ones drain (the cap is
`PushNotificationSettings.MaxConnectionsPerUser`, 20 by default:
`NotificationHub.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`).
It **manages channel (SignalR group) membership** through `JoinChannel`/`LeaveChannel`, validating
each channel key against the configured pattern with a cached, one-second-timeout `Regex` so a bad
key throws `HubException` rather than opening an injection or ReDoS hole. A key that starts with the
tenant group prefix `mmca.tenant:` is refused the same way whatever pattern the host configured. Joins
are also bounded per connection on two axes: at most
`MaxChannelsPerConnection` memberships (32 by default), and a token bucket of
`ChannelJoinsPerMinute` (60) with a `ChannelJoinBurst` of 32. The join budget is spent before any
other check, so a refused join costs the same as an accepted one and a loop of refused joins cannot
drive the entitlement check without bound; the membership slot is reserved before that check and
released again if the join does not complete. Both live in the connection's `Context.Items` bag and
end with it. Before it creates the group membership it consults an
**entitlement check** ([Rubric §11, Security]). The group
calls take the connection's `Context.ConnectionAborted` token, because a hub method's signature is
the client-visible RPC contract and carries no `CancellationToken` argument.

The fourth thing applies only under multi-tenancy
([`TenancySettings`](group-07-persistence-ef-core.md#tenancysettings), `Tenancy:Enabled`): on connect,
a connection whose principal carries the tenant claim **joins its tenant's group**, which is what that
tenant's broadcast targets. The user identifier SignalR routes by is qualified by the tenant too, in
[`ClaimBasedUserIdProvider`](group-08-auth.md#claimbaseduseridprovider), so the connection cap counts
per tenant and user. Both sides build their addresses through
[`TenantDeliveryAddress`](group-14-module-system-composition.md#tenantdeliveryaddress), so the hub and
the sender agree on the format. Channel groups are **not** qualified: two tenants that use one channel
key share the group, so a multi-tenant app puts the tenant in its channel keys and checks it in its
join authorizer. With tenancy off, a user's address is the bare user id and
a broadcast goes to every connection.

The entitlement check is `IChannelJoinAuthorizer`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IChannelJoinAuthorizer.cs`),
an optional constructor dependency defaulted to `null`, and the reason
it exists is that **shape is not entitlement**: the pattern proves a key is well formed, not that the
caller may read what is published to it, and the keys end in plain integers (event ids are
consecutive), so guessing them is cheap. Without one the hub **fails closed**: every join is refused
with a `HubException`, each well-formed one within the limits also logs a Warning, and `AddPushNotifications` adds
[`ChannelJoinAuthorizerMissingWarningService`](group-14-module-system-composition.md#channeljoinauthorizermissingwarningservice)
to name the missing interface once at startup
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).
A host that wants channel joins at all therefore registers one. ADC does, as a scoped service in the
Notification host
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), and the implementation is
[`LiveChannelJoinAuthorizer`](#livechanneljoinauthorizer): it refuses an unauthenticated principal,
admits the privileged read audience without a lookup (`ConferenceReadAudience.PrivilegedRoles`, the
same Organizer / ContentEditor pair that reads the unfiltered catalog through REST), and otherwise
asks Conference's `IEventLiveValidationService` whether the event behind an `event:{id}` key is
published, or whether the session behind a `session:{id}` key is live-eligible and its owning event
published
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelJoinAuthorizer.cs`).
Reusing Conference's answer rather than inventing a second rule is the point: the same service
already gates opening a poll and submitting a question. Every other outcome, a failed lookup
included, is a refusal logged at Information, because
a join is not a request the user is waiting on data for, so failing closed costs a retry while
failing open would restore exactly the exposure the gate closes. It also parses the key with its own
`TryParseChannelKey` instead of trusting the hub's match, so the gate cannot be widened by a host
that widens `ChannelKeyPattern` in configuration.

The Conference lookup is not repeated for every attendee join. The authorizer reads and writes
[`LiveChannelVisibilityCache`](#livechannelvisibilitycache), a host-wide singleton the Notification
host registers beside it, keyed by channel key: a parsed key's answer is served
from the cache when present and stored after a lookup, while a malformed key is refused before any
lookup and never cached. The answer depends only on the
channel, never on the caller (a privileged reader is admitted before the lookup), so one entry serves
every attendee joining that channel, and refusals are cached as well as admissions, because a refused
join is the cheap one to repeat and leaving it uncached would keep the very load the cache removes. A
lookup that failed because Conference was unreachable is remembered as a refusal in the same way, so a
retry within the entry's lifetime is refused without asking again.
The cache owns its own `MemoryCache` capped at `MaxEntries` (4,096), so enumerating keys cannot grow
it without bound (past the cap an answer is simply not remembered, costing a lookup, never a wrong
answer), and each answer lives `EntryLifetime` (30 seconds), which is how long a change of visibility
can take to reach new joins; an existing membership is not re-checked either way. Each value is an
[`Entry`](#entry), a private record of the answer and an expiry stamped from the injected
`TimeProvider` and checked on read, so the lifetime holds under a test clock while the
`MemoryCache` expiration only evicts eventually
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelVisibilityCache.cs`)
([Rubric §12, Performance & Scalability]).

Actual delivery does not run inside the hub:
[`SignalRPushNotificationSender`](#signalrpushnotificationsender) and
[`SignalRLiveChannelPublisher`](#signalrlivechannelpublisher) both use `IHubContext<NotificationHub>`
so they can be called from any handler without a live connection. The push sender targets
`Clients.User` / `Clients.Users` / `Clients.All` and **batches large user lists in chunks of 100**
to avoid overwhelming the connection manager. When tenancy is enabled and its scope has a resolved
tenant, it addresses that tenant's users and broadcasts to that tenant's group instead of
`Clients.All`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs`)
([Rubric §12, Performance & Scalability]); the live publisher does a single `Clients.Group` send
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Live/SignalRLiveChannelPublisher.cs`).
Both are wired by `AddPushNotifications(configuration)`, which also attaches a Redis backplane when
a `redis` connection string is present (under a channel prefix per application, so two applications
sharing one Redis never receive each other's messages), so the fan-out crosses replicas
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).

The live channel is where the extracted-service topology shows through
([Rubric §7, Microservices Readiness]). In a monolith the default
[`NullLiveChannelPublisher`](#nulllivechannelpublisher) is registered, and a host that maps the hub
swaps in the real [`SignalRLiveChannelPublisher`](#signalrlivechannelpublisher)
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`). In extracted ADC, Engagement is a *different* process from the
one that owns the WebSocket, so Engagement's live layer depends on
[`ILiveChannelPublisher`](#ilivechannelpublisher) as usual but the composition root `Replace`s the
registration with [`LiveChannelPublisherGrpcAdapter`](#livechannelpublishergrpcadapter)
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`). That
adapter forwards each event over gRPC with a tight 2-second deadline to the Notification service's
[`LiveChannelGrpcService`](#livechannelgrpcservice), which then delegates to the local
[`SignalRLiveChannelPublisher`](#signalrlivechannelpublisher), the only host whose `IHubContext` can
reach connected clients
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/LiveChannelGrpcService.cs`).
The live path is **best-effort by contract** ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)),
but the adapter is not where that is enforced: a transport, resolution or broken-circuit failure
**propagates** from it. Its one caller, Engagement's
[`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor), runs each
publish inside [`BestEffort`](group-03-querying-specifications.md#besteffort)`.ExecuteAsync` off the
request path, which swallows the failure, logs one Warning and counts it on
`besteffort.dispatch.failed`
([ADR-096](https://ivanball.github.io/docs/adr/096-best-effort-side-effects.html)); swallowing in the
adapter as well would hide every push failure from that metric. A publishing command never awaits
the adapter, so a slow or down Notification service still cannot fail it. The caller's own
cancellation, which the gRPC client reports as an `RpcException` with `StatusCode.Cancelled`, is
rethrown as an `OperationCanceledException` so a host shutdown is not counted as a failed push
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs`)
([Rubric §29, Resilience & Business Continuity]).

Serving both a WebSocket and an h2c gRPC ingress from one host is the mixed-endpoint profile of
[ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html), and it is why the Notification host keeps its default endpoints on
`Http1AndHttp2` (the WebSocket Upgrade needs HTTP/1.1) while a second, `Http2`-only Kestrel endpoint
named `grpc` (8081 in the container, 5996 locally) is declared in the `Kestrel:Endpoints` config
section and resolved by peers as `_grpc.notification` through the
`services__notification__grpc__0` entry
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). The host maps the hub
itself at `/hubs/notifications` via `MapNotificationHub()` (which maps nothing unless
`PushNotifications:Enabled` is true, off by default and on in this host; the path comes
from `PushNotificationSettings.HubPath`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`) and both
gRPC services on that dedicated endpoint. Both are authorized, but against
different callers, and the difference is deliberate. The live-channel ingress WRITES (it fans poll
results and approved questions out to every client joined to the channel), so it is never left to internal-only
reach; its one caller, Engagement's
[`LiveChannelPublishProcessor`](group-22-engagement-module.md#livechannelpublishprocessor) background
drain, has no HttpContext and so no user bearer, and instead presents its own service token
(`WithServiceToken`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`). The edge is
therefore mapped under the service-only `ServiceTokenDefaults.ServiceCallerPolicy`, which refuses a
signed-in user's bearer, and the service still applies its
bounded-payload checks to every admitted call
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/LiveChannelGrpcService.cs`).
The export rpc is mapped with `.RequireAuthorization()` and takes the end user's forwarded JWT,
because its response carries personal data keyed by a raw user id.

## The module host, native-device registration, and the privacy export

On the ADC side the whole capability is packaged by [`NotificationModule`](#notificationmodule)
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/NotificationModule.cs`), an
[`IModule`](group-14-module-system-composition.md#imodule) that declares a hard dependency on
Identity (`Dependencies => ["Identity"]`, `RequiresDependencies => true`, since it needs attendee
data, `NotificationModule.cs`) and whose `Register` calls `AddNotificationModule`
to wire the
application handlers, the EF configurations, the SignalR push registration, the native-push channel,
the one role-to-permission grant ([`NotificationPermissionGrants`](#notificationpermissiongrants)),
and the Common controllers
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs`). It
is a deliberately thin module (API, Application and Shared projects, no Domain or Infrastructure
project of its own). The framework's own registration
(`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) uses
`TryAddScoped` for the handlers, mapper, projector and query service, so a consuming app can override
any of them, and it throws when it is called after the decorator pipeline is closed, because its
handlers would run undecorated. The API-layer registration
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/DependencyInjection.cs`) names
the Common controllers' assembly as an MVC application part. That call states the dependency rather
than deciding it: a host that references `MMCA.Common.API` usually discovers the controllers anyway.
What decides is [`NotificationControllerFeatureProvider`](#notificationcontrollerfeatureprovider),
which `AddAPI` installs: it keeps each controller only when the host registered every service its
constructor takes (`ICurrentUserService` aside). A host without the notification handlers has no
`/Notifications` or `/Notifications/Inbox` routes, so they answer 404 and are absent from its OpenAPI
document. [`DevicesController`](#devicescontroller) needs only an `IPushDeviceRegistrar`, and
`AddInfrastructure` registers an inert one ([Rubric §15, Best Practices & Code Quality]).

Native-device management is the third channel's control plane.
[`DevicesController`](#devicescontroller) ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)) lets an authenticated user upsert
(`PUT`, after login and on token rotation) or delete (`DELETE`, before logout) a device
installation, described by [`DeviceInstallationRequest`](#deviceinstallationrequest) (a
client-generated stable installation id, a platform of `fcmv1` or `apns`, and the platform push
handle, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationRequest.cs`).
The installation id has one shape check, [`DeviceInstallationId`](#deviceinstallationid)`.IsValid`:
1 to `MaxLength` (128) ASCII letters, digits, `-` or `_`, because every vendor adapter builds an
address from the id (a hub REST path, a document path, a table key), so a `/`, `..`, `%` or `?` can
never steer the vendor call
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationId.cs`).
The request record bounds the property with the same constant, and both verbs apply the check, to the PUT
body and to the
DELETE route value, refusing a bad id with a 400 `PushDevice.InvalidInstallationId` before any
registrar call (a missing, empty or over-long id in the PUT body gets its 400 from model validation, without
that code)
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs`).
Both verbs scope ownership the same way: each reads `currentUserService.UserId` and passes it to the
registrar, so a PUT can only register *the caller's own* installation and a DELETE only removes one
the caller owns. A PUT whose installation id belongs to another user's device hands the installation
over when the request carries that installation's current push channel (the same device changing
hands); otherwise it answers 409, and the client then mints a new id and retries.
The ownership check itself lives in the registrar
([`IPushDeviceRegistrar`](group-07-persistence-ef-core.md#ipushdeviceregistrar), Group 07): an id
that does not exist and an id belonging to another user both answer 204 without deleting anything,
so the response cannot be used as an existence oracle for other users' installation ids
([Rubric §11, Security]).

Finally, the module carries the Notification half of the cross-service data-subject export
(PRIVACY.md section 12), [`UserNotificationExportService`](#usernotificationexportservice),
published across modules as [`IUserNotificationExportService`](#iusernotificationexportservice) and
reachable from the Identity aggregator over gRPC via
[`UserNotificationExportGrpcService`](#usernotificationexportgrpcservice) and its client-side
[`UserNotificationExportServiceGrpcAdapter`](#usernotificationexportservicegrpcadapter). Beyond the
endpoint's authorization, the gRPC service answers only for the caller's own user id or an
Organizer (the export privilege), and refuses anything else with `PermissionDenied`; the edge takes
the default policy, which authenticates only the user bearer, so a service token never reaches that
check. It emits timestamps as round-trip UTC strings, stamping the `Utc` kind that SQL Server drops
so the `Z` marker the wire contract promises is present, and carries an unscoped notification as the
empty string, since proto3 has no null string
(`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/UserNotificationExportGrpcService.cs`).
The export produces
[`UserNotificationExportItemDTO`](#usernotificationexportitemdto) rows (id, title, sent/read dates,
and the scope the notification was sent under, but never the body) scoped strictly to the requested
user through a `where un.UserId == userId` filter on an unpaged, newest-first join
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/UserNotificationExportService.cs`, `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/UserNotifications/UserNotificationExportItemDTO.cs`).
The module's application registration binds the interface to that service with `TryAddScoped`,
beside the recipient provider
(`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`)
([Rubric §30, Compliance, Privacy & Data Governance]).

## Where this group sits

Upstream, this group depends on the domain building blocks of
[Group 02](group-02-domain-building-blocks.md) (both aggregates derive from
[`AuditableAggregateRootEntity<TIdentifierType>`](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)),
the [`Result`](group-01-result-error-handling.md#result) pattern of
[Group 01](group-01-result-error-handling.md), the CQRS pipeline of
[Group 05](group-05-cqrs-pipeline.md#itransactional) and
[`IUnitOfWork`](group-07-persistence-ef-core.md#iunitofwork) of persistence
([Group 07](group-07-persistence-ef-core.md)), the permission attribute of
[Group 08](group-08-auth.md#haspermissionattribute), the idempotency filter of
[Group 12](group-12-api-hosting-mapping.md#idempotencyfilter), and the module system and
internal-command queue of
[Group 14](group-14-module-system-composition.md#iinternalcommandscheduler). Downstream, the Blazor UI of
[Group 15](group-15-common-ui-framework.md) consumes it: the
[`NotificationBell`](group-15-common-ui-framework.md#notificationbell), inbox, and send pages call
these REST endpoints, ask an
[`INotificationScopeProvider`](group-15-common-ui-framework.md#inotificationscopeprovider) for the
scope to pass, and the UI's SignalR client listens on the hub's `ReceiveNotification` /
`ReceiveChannelEvent` methods. The ADC Engagement live layer
([Group 23](group-23-engagement-live-layer.md)) is the one producer of live-channel events in ADC, and
recipients are resolved through the [Identity module](group-24-identity-module.md#iattendeequeryservice).
Read this chapter as the answer to one question: how does a single "notify everyone" intent become a
durable inbox row, a real-time toast, an OS push, and (for the live layer) an ephemeral group event,
without a failed toast or OS push undoing the inbox rows, without a failed group event failing the
command that raised it, and without a retried request that repeats its `Idempotency-Key` creating a second notification.

### Entry
> MMCA.ADC.Notification.Service · `MMCA.ADC.Notification.Service.Live` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelVisibilityCache.cs` · Level 0 · record (private sealed, nested)

- **What it is**: one remembered visibility answer inside
  [LiveChannelVisibilityCache](#livechannelvisibilitycache): whether a live channel's subject is on the
  public agenda (`IsVisible`) and the instant the answer stops being reused (`ExpiresAt`).
- **Depends on**: nothing first-party (BCL `bool` and `DateTimeOffset`). Nested in, and only constructed
  by, [LiveChannelVisibilityCache](#livechannelvisibilitycache).
- **Concept**: the per-channel answer cache is introduced at
  [LiveChannelVisibilityCache](#livechannelvisibilitycache); this record is its value.
  `[Rubric §12, Performance & Scalability]` applies through that type.
- **Walkthrough**: a positional record with two members. `Set` builds it with the injected clock's
  current time plus `EntryLifetime`, and `TryGet` returns
  `IsVisible` only while `ExpiresAt` is still after that clock's current time.
- **Why it's built this way**: the expiry travels with the value so the lifetime holds under a test
  clock; the `MemoryCache` expiration set alongside it only evicts the entry eventually (the comment
  above the record). `private` keeps it out of every caller's view: the cache
  exposes a plain `bool`.
- **Where it's used**: only inside [LiveChannelVisibilityCache](#livechannelvisibilitycache), written by
  `Set` and read by `TryGet`.
- **Caveats / not-in-source**: the simple name collides with unrelated nested `Entry` types elsewhere
  (for example the inbox consume marker in `InboxConsumeScope`, G04); they share nothing but the name.

### GetMyNotificationsQuery
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.GetInbox` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsQuery.cs` · Level 0 · record

- **What it is**: the read request that backs a user's in-app notification inbox, "give me page N of my
  notifications". A `sealed record` carrying the caller's `UserId`, paging arguments, and an optional
  scope key.
- **Depends on**: the solution-wide `UserIdentifierType` alias (see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)) and the
  [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  marker, which records why the query declares no permission; BCL only otherwise.
  Handled by [GetMyNotificationsHandler](#getmynotificationshandler) through the query side of the CQRS
  pipeline ([IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)).
- **Concept introduced**: **the paged-query record shape.** This is the first notification query, so note
  the convention it shares with the codebase's other hand-written paged reads: an immutable positional
  `record` with
  defaulted paging (`PageNumber = 1`, `PageSize = 20`) is the message, a matching handler is the behavior, and the two are
  joined by a closed generic registration rather than a direct call
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).
  It also introduces **the scope key as an optional view filter**: `ScopeKey` defaults to `null`, and the
  XML doc states what that default means, namely that a null scope is
  the legacy read returning every notification, while a supplied scope narrows the inbox to notifications
  carrying that scope plus the unscoped ones. Making the narrowing opt-in is what keeps an existing
  caller's result set unchanged ([ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)
  records the scope key on the sent artifact).
  `[Rubric §6, CQRS & Event-Driven]` assesses whether reads and writes are modeled as distinct,
  single-purpose messages; this record is a pure read with no side effects.
  `[Rubric §12, Performance & Scalability]` assesses guarding against unbounded work: the XML doc pins
  `PageSize` at "max 500" and
  [GetMyNotificationsHandler](#getmynotificationshandler) enforces that ceiling as a `const`, so a client
  cannot request an unbounded page.
- **Walkthrough**: four positional members, `UserId` (the authenticated user), `PageNumber`
  defaulting to 1, `PageSize` defaulting to 20, and the nullable `ScopeKey`. No factory, no validation here: it is a plain carrier, and the page ceiling, the
  negative-offset guard and the scope join are all applied downstream in the handler.
- **Why it's built this way**: a positional record gives value equality and immutability for free, which
  is exactly what a query message wants (it is data in flight, never mutated). The default page size
  keeps the common "just show my inbox" call one-argument-simple, and the defaulted `ScopeKey` means
  adding scoping did not break a single existing construction site.
- **Where it's used**: constructed by [InboxController](#inboxcontroller) from the resolved caller id, the
  query-string paging values and the optional `scope` argument
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`),
  then handled by [GetMyNotificationsHandler](#getmynotificationshandler). The controller bounds the
  scope string with `[StringLength(PushNotification.ScopeKeyMaxLength)]`, the same 128-character constant
  the entity publishes
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`).

### IEmailSender
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Infrastructure.Mail` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Mail/IEmailSender.cs` · Level 0 · interface

- **What it is**: the Application-layer port for sending email. Two `SendAsync` overloads: one to an
  explicit recipient, one to a default/system recipient (admin notifications). Infrastructure supplies
  the concrete transport.
- **Depends on**: BCL only (`Task`, `CancellationToken`). Implemented by [SmtpEmailSender](#smtpemailsender)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs`).
- **Concept introduced**: **the port/adapter split for outbound side effects.** Application code that
  needs to send mail depends on this interface, never on an SMTP client; the XML doc names SMTP or
  SendGrid as interchangeable backings. `[Rubric §3, Clean Architecture]` assesses
  whether the core depends inward on abstractions rather than outward on I/O libraries, and this
  interface is a textbook outbound port: the dependency arrow points from Infrastructure's
  [SmtpEmailSender](#smtpemailsender) *into* Application, so the transport is swappable without touching
  a handler. `[Rubric §1, SOLID]` (Dependency Inversion): the high-level policy owns the contract, the
  low-level detail implements it.
- **Walkthrough**: `SendAsync(string to, string subject, string body, bool isHtml = false, CancellationToken cancellationToken = default)`: explicit recipient, HTML flag defaulting to plain text.
  `SendAsync(string subject, string body, bool isHtml = false, CancellationToken cancellationToken = default)`: the same message routed to the implementation's configured default/system recipient, so
  callers that always mail the operators do not repeat the address. Neither the framework nor its three
  consumer repositories call this overload: every send names its recipient. In the SMTP implementation that
  address is `SmtpSettings.To`, reached through a settings field captured once from `IOptions`
  and forwarded to the explicit-recipient overload.
- **Why it's built this way**: keeping the interface in Application (and the SMTP dependency in
  Infrastructure) is what lets a test host register a no-op sender and production register
  [SmtpEmailSender](#smtpemailsender). Registration is `TryAddTransient<IEmailSender, SmtpEmailSender>()`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), so the `TryAdd` lets
  a host pre-register its own sender and win.
- **Where it's used**: the framework's own consumers are the bases of three account flows: password reset, email
  confirmation
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/EmailConfirmation/SendEmailConfirmationHandlerBase.cs`)
  and sign-in links
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/SignInLinks/SendSignInLinkHandlerBase.cs`).
  For password reset,
  [ForgotPasswordHandlerBase<TUser, TCommand>](group-14-module-system-composition.md#forgotpasswordhandlerbasetuser-tcommand)
  takes it as a primary-constructor dependency
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`),
  and MMCA.ADC's concrete
  [ForgotPasswordHandler](group-24-identity-module.md#forgotpasswordhandler) passes its own sender through
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandler.cs`).
  Its email-confirmation and sign-in-link handlers do the same, and one ADC handler sends for itself:
  [SendSignInLinkInternalCommandHandler](group-24-identity-module.md#sendsigninlinkinternalcommandhandler),
  the ticket invitation.
  Beyond its own Identity handlers, MMCA.Store sends from seven places in its Sales module. Six are
  internal-command handlers: the order paid, payment failed, shipped, cancelled and delivered emails, and
  the guest order link. The event handlers (`OrderPaidHandler`, `OrderPaymentFailedSagaHandler` and their
  siblings), and `RequestGuestOrderLinkHandler` for the guest link, schedule those commands and send
  nothing themselves, so a failed send is retried by the queue
  (for example
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/SendOrderPaidEmailInternalCommandHandler.cs`).
  The seventh, `GuestOrderPlacedNotifier`, sends inline during guest checkout. The email part of
  [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html) describes this arrangement.
- **Caveats / not-in-source**: the "default/system recipient" of the second overload is not defined by
  this interface; it is whatever the implementation's settings configure.

### ILiveChannelPublisher
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/ILiveChannelPublisher.cs` · Level 0 · interface

- **What it is**: the port for publishing *ephemeral* live events to a channel of currently-connected
  clients (for example `event:1` or `session:123`). Its defining property, stated in the XML doc: channel events are **not persisted**, so a client that is not
  connected and subscribed at publish time never sees them.
- **Depends on**: BCL only. Contrast with [IPushNotificationSender](#ipushnotificationsender), whose
  framework send flow persists a [PushNotification](#pushnotification) plus per-user
  [UserNotification](#usernotification) inbox rows around the send; the XML doc draws that contrast via
  `<see cref="IPushNotificationSender"/>`. Implemented by
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher), the
  [NullLiveChannelPublisher](#nulllivechannelpublisher) no-op, and in MMCA.ADC by the out-of-process
  [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs`).
- **Concept introduced**: **ephemeral fan-out versus durable notification.** This is the distinction that
  splits the whole group in two: live channel events (poll-results-changed, an approved session question) are
  fire-and-forget to whoever is watching *right now*, while push notifications are durable and land in an
  inbox ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)). The interface
  deliberately speaks in strings (a `channelKey`, an application-defined `eventName`, a `payloadJson`
  string) so it stays transport-agnostic; the XML doc names SignalR groups or a message fan-out service
  as candidate backings.
  `[Rubric §7, Microservices Readiness]` assesses whether cross-boundary calls go through abstractions
  that can be re-homed onto a network transport: in MMCA.ADC this exact interface is served over gRPC by
  the Notification host's [LiveChannelGrpcService](#livechannelgrpcservice)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/LiveChannelGrpcService.cs`) and
  consumed through a scoped adapter that `Replace`s the local registration in publishing services
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`), so the boundary
  already survives extraction ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html),
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)).
- **Walkthrough**: one method,
  `PublishAsync(string channelKey, string eventName, string payloadJson, CancellationToken cancellationToken = default)`: publish an event to every client currently subscribed to `channelKey`. No return value
  beyond the `Task`, because there is no delivery guarantee to report.
- **Why it's built this way**: a JSON-string payload plus a free-form event name keeps the framework out
  of the business of knowing each live event's schema; the presentation and UI layers agree on the
  contract. Non-delivery to absent clients is the intended semantics, not a gap. The default registration
  is the inert [NullLiveChannelPublisher](#nulllivechannelpublisher)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), replaced by
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher) when a host opts into the SignalR wiring
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).
- **Where it's used**: ADC's conference-day live layer does **not** inject it into command handlers.
  Handlers enqueue a work item and a single-reader hosted drain,
  [LiveChannelPublishProcessor](group-22-engagement-module.md#livechannelpublishprocessor), resolves the
  publisher from a fresh scope per work item and calls `PublishAsync` in FIFO order
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Live/LiveChannelPublishProcessor.cs`).
  `[Rubric §29, Resilience & Business Continuity]` assesses whether a degraded dependency stays contained:
  the drain wraps each publish in [BestEffort](group-03-querying-specifications.md#besteffort),
  which turns any non-cancellation failure into one Warning log
  plus one metric increment instead of an exception
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Resilience/BestEffort.cs`). `BestEffort`
  rethrows the caller's own cancellation, so on host shutdown the worker loop ends quietly and
  `StopAsync` publishes what is still queued within a 5-second budget. A down Notification peer can
  therefore never fail an Engagement command. The other consumer is the Notification host's gRPC ingress,
  which forwards a wire call onto the local SignalR publisher.
- **Caveats / not-in-source**: the interface itself makes no delivery or ordering guarantee; those are
  properties of the concrete SignalR, queue and gRPC wiring, not visible here.

### INotificationRecipientProvider
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INotificationRecipientProvider.cs` · Level 0 · interface

- **What it is**: the port that answers *who* receives a broadcast push notification, read one keyset
  page at a time, plus a count of the whole audience. The framework knows *how* to send; the consuming
  app implements this to answer *who* (the XML doc's examples, `INotificationRecipientProvider.cs`:
  all users, users in a role, subscribers to a topic).
- **Depends on**: the `UserIdentifierType` alias; BCL only otherwise. Works alongside
  [IPushNotificationSender](#ipushnotificationsender). The framework registers no default
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`); MMCA.ADC supplies
  [AttendeeNotificationRecipientProvider](#attendeenotificationrecipientprovider)
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`).
- **Concept introduced**: **separating recipient policy from delivery mechanism.** "Who to notify" is
  app-specific domain knowledge; "how to notify" is framework infrastructure. Splitting them means the
  push pipeline never needs to understand ADC's attendee model. The second idea is **the audience as a
  keyset walk**: each delivery page asks for the next `take` ids after the last id it delivered, so no
  page ever loads the whole audience, and an implementation reads the page from its store
  (`WHERE Id > @after ORDER BY Id` with a row limit) rather than filtering a full list in memory.
  `[Rubric §7, Microservices Readiness]` assesses whether a shared component can be re-homed without its
  consumers changing; this is an inversion point that lets the shared framework host an app-defined
  audience query. `[Rubric §1, SOLID]` (Interface Segregation and Dependency Inversion): two focused
  methods, and both handlers depend on the abstraction rather than on a concrete audience source.
  `[Rubric §12, Performance & Scalability]`: the paged read keeps the memory and transaction size of a
  send bounded by the page, not by the audience.
- **Walkthrough**:
  - `GetRecipientPageAsync(UserIdentifierType? afterUserId, int take, CancellationToken cancellationToken = default)`: the next page of recipient ids after `afterUserId`, from the start when it is `null`.
    The page contract is strict: distinct ids, ascending, every one greater than
    `afterUserId`, and EXACTLY `take` of them unless the walk has reached the end, because the delivery
    handler reads a shorter page as the last one and completes the notification. An implementation that
    filters rows after reading them must keep reading until the page is full or the store is exhausted,
    or the walk ends early and silently skips everyone after the thinned page.
  - `CountRecipientsAsync(CancellationToken cancellationToken = default)`: every eligible
    recipient, under the same filter as the pages, read once per send for the notification's recipient
    count and the no-recipients answer.
- **Why it's built this way**: the framework deliberately binds no default provider.
  `AddNotificationApplicationServices()` leaves the slot empty and instead arms
  [NotificationRecipientProviderValidator](#notificationrecipientprovidervalidator) through
  `AddOptions<NotificationSettings>().ValidateOnStart()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), so a
  host that registers none fails at startup with a message naming the registration rather than sending
  to nobody. ADC registers its own with `TryAddScoped` before calling
  `AddNotificationApplicationServices()`
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`),
  which satisfies that check; the host may equally register it after the call. Splitting the count from
  the pages lets the send answer "no recipients" and stamp the audit count without walking the audience.
- **Where it's used**: [SendPushNotificationHandler](#sendpushnotificationhandler) takes it as a primary
  constructor dependency
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`)
  and calls `CountRecipientsAsync` for the audit row and the no-recipients answer.
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  takes it too
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`)
  and reads one page per delivery through `GetRecipientPageAsync`, normalizing it defensively (distinct,
  after the cursor, ascending, at most one page) so a provider that breaks the ordering contract cannot
  move the cursor backwards, before
  handing the page to [IPushNotificationSender](#ipushnotificationsender).

### IPushNotificationSender
> MMCA.Common.Application · `MMCA.Common.Application.Interfaces.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IPushNotificationSender.cs` · Level 0 · interface

- **What it is**: the Application-layer port for real-time push delivery, with three targeting shapes:
  one user, a set of users, or a broadcast to everyone connected. The XML doc names SignalR as the
  framework implementation and sends OS-level device push (Firebase Cloud Messaging, APNs) through
  [INativePushSender](group-07-persistence-ef-core.md#inativepushsender) instead.
- **Depends on**: the `UserIdentifierType` alias; BCL `Dictionary` for the optional metadata. Implemented
  by [SignalRPushNotificationSender](#signalrpushnotificationsender) (real delivery) and
  [NullPushNotificationSender](#nullpushnotificationsender) (the inert default). Paired with
  [INotificationRecipientProvider](#inotificationrecipientprovider) for audience resolution.
- **Concept introduced**: **the metadata dictionary as an open payload.** All three methods share
  `title`, `body`, and an optional `Dictionary<string, string>? metadata`. That
  dictionary carries typed extras (a deep-link URL, a notification type, per the XML doc)
  without a bespoke strongly-typed payload per notification kind, so a new notification variety needs no
  interface change. `[Rubric §3, Clean Architecture]` assesses whether a capability like push is reached through a port,
  and this single port serves both of its callers (named below). It is the
  user-targeted counterpart to [ILiveChannelPublisher](#ilivechannelpublisher)'s channel fan-out. The
  port itself stores nothing: the durability of a sent notification comes from the inbox rows its framework caller
  writes first ([ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html)).
- **Walkthrough**:
  `SendToUserAsync(UserIdentifierType userId, string title, string body, Dictionary<string, string>? metadata = null, CancellationToken cancellationToken = default)`: one user. `SendToUsersAsync(IEnumerable<UserIdentifierType> userIds, ...)`: an
  explicit set. `BroadcastAsync(string title, string body, ...)`: all connected clients. The
  three methods differ only in targeting; body and metadata are identical. The contract takes no tenant:
  with `Tenancy:Enabled` the SignalR implementation reads the tenant of the scope it was resolved in and
  keeps all three shapes inside that tenant, so a caller resolves the port from the scope the work runs in.
  In a scope with no resolved tenant, `BroadcastAsync` reaches every connection of every tenant.
- **Why it's built this way**: three targeting methods rather than one "audience" parameter keeps each
  call site's intent explicit and lets the SignalR implementation map each one onto SignalR's own targets
  (`Clients.User`, `Clients.Users` in batches of 100, and `Clients.All` or the tenant's group). The
  default registration is the no-op
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) so a host with no
  real-time transport still resolves the port; the SignalR wiring replaces it with `AddTransient`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`), a
  deliberate override rather than a `TryAdd`.
- **Where it's used**: the framework's one caller is
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler).
  Each page writes its per-user [UserNotification](#usernotification) rows and fans the message out
  through this port with `SendToUsersAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`).
  [SendPushNotificationHandler](#sendpushnotificationhandler) does not call it: it persists the
  [PushNotification](#pushnotification) record and schedules the first page. The page handler also runs a
  second, separate delivery leg, `INativePushSender`, which is the OS-level channel of
  [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) rather than part of this
  port. MMCA.Helpdesk uses the port directly, with no inbox: its `NotifyRequesterOfStatusChangeHandler`
  calls `SendToUserAsync` when a ticket's status changes
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/DomainEventHandlers/NotifyRequesterOfStatusChangeHandler.cs`).

### NotificationSettings
> MMCA.Common.Application · `MMCA.Common.Application.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs` · Level 0 · class

- **What it is**: the options class for the notification subsystem, bound from the `Notifications`
  configuration section (`SectionName`). It carries two concerns: how a
  send is paged into delivery batches, and how long sent notifications and inbox rows are kept.
- **Depends on**: BCL only, plus `System.ComponentModel.DataAnnotations` for the `[Range]` attributes.
  Read by [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  and by the retention sweep
  [NotificationCleanupService](group-14-module-system-composition.md#notificationcleanupservice); it is
  also the options type that [NotificationRecipientProviderValidator](#notificationrecipientprovidervalidator)
  hooks to fail startup.
- **Concept introduced**: **one options class sizing both the write fan-out and the data lifetime.**
  `DeliveryPageSize` (default 500, `[Range(1, 10000)]`) is the number of recipients
  one delivery page covers: a send schedules its first page as an internal command
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)), and each
  page writes its recipients' inbox rows, runs the live and native legs and schedules the next page, all
  in its own transaction. `[Rubric §12, Performance & Scalability]`: smaller pages
  keep each transaction and each provider call short, larger pages mean fewer queue rows per send.
  The retention trio is `RetentionEnabled` (default `true`), `RetentionDays` (default
  90, `[Range(1, 3650)]`) and `CleanupIntervalHours` (default 24, `[Range(1, 168)]`): past the
  cutoff the sweep soft-deletes the [UserNotification](#usernotification) rows and their
  [PushNotification](#pushnotification), which then leave every inbox, unread count and history read. `[Rubric §30, Compliance/Privacy/Data Governance]` assesses bounded retention of personal
  data, and this is the notification subsystem's bound.
- **Walkthrough**: a `sealed class` of `init`-only properties with defaults, so an unconfigured host gets
  500-recipient pages and a daily 90-day sweep. The sweep reads `CleanupIntervalHours` as its interval and
  `RetentionDays` as the cutoff, and applies them to the shared notification database and to each tenant
  that keeps its own copy of it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationCleanupService.cs`);
  the delivery handler reads `settings.Value.DeliveryPageSize` per page
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`).
- **Why it's built this way**: binding and range validation live in the Infrastructure registration,
  `AddNotificationInfrastructure`, which binds the section, calls `ValidateDataAnnotations()` and
  `ValidateOnStart()`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`), and
  registers the sweep only when `RetentionEnabled` reads true at registration time; the sweep checks the
  switch again when it starts. The XML doc on `RetentionEnabled` records that the switch only matters on a host
  that maps the notification tables, which is the host that calls that method.
- **Where it's used**: the Application registration also adds `AddOptions<NotificationSettings>().ValidateOnStart()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), which is
  what gives the recipient-provider check a startup hook even on a host that never binds the section.
- **Caveats / not-in-source**: on a host that calls only `AddNotificationApplicationServices()` and not
  `AddNotificationInfrastructure`, nothing binds the section, so the defaults apply. No host in the four
  repositories runs in that shape: ADC's Notification module, the one caller of the Application
  registration, calls both.

### UserNotificationExportItemDTO
> MMCA.ADC.Notification.Shared · `MMCA.ADC.Notification.Shared.UserNotifications` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/UserNotifications/UserNotificationExportItemDTO.cs` · Level 0 · record

- **What it is**: one notification-inbox row inside a user's *personal-data export* (the data-subject
  access artifact the XML doc ties to PRIVACY.md section 12): the
  notification id, title, sent/read timestamps, and the scope it was sent under. This is an
  MMCA.ADC-specific contract, not a framework type.
- **Depends on**: the ADC `UserNotificationIdentifierType` alias; BCL `string` and `DateTime`. Returned by
  [IUserNotificationExportService](#iusernotificationexportservice); consumed by the Identity module's
  [NotificationUserDataExportSection](group-24-identity-module.md#notificationuserdataexportsection) and
  projected into
  [UserDataExportNotificationDTO](group-24-identity-module.md#userdataexportnotificationdto).
- **Concept introduced**: **export DTOs deliberately omit content.** The XML doc records that
  the notification *body* is left out of the summary by design; the export carries the metadata a data
  subject is owed (that they were notified, when, whether they read it, under which scope) without
  duplicating message bodies. `[Rubric §30, Compliance/Privacy/Data Governance]` assesses whether the
  codebase has concrete data-subject access and portability paths, and this DTO is the Notification
  module's contribution to that per-user export.
- **Walkthrough**: a `sealed record class` with `required NotificationId`, `required Title`, `required SentOn` (UTC), then three optional members: `IsRead`, nullable
  `ReadOn` (null when unread) and nullable `ScopeKey` (null for an unscoped
  notification, documented with the `event:1` example). The `required` members force every
  export row to carry an identity, a title and a send time; the optional members model "never read" and
  "unscoped" without sentinel values.
- **Why it's built this way**: a flat immutable record is the right shape for a serialized export line:
  value semantics, no behavior, self-describing timestamps in UTC. Being `init`-only means an export row
  cannot be edited after assembly. Carrying `ScopeKey` keeps the export self-describing: two rows with
  the same title are distinguishable by the event they belonged to.
- **Where it's used**: assembled by the in-process
  [UserNotificationExportService](#usernotificationexportservice), which projects all six members
  server-side out of the inbox join
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/UserNotificationExportService.cs`),
  and returned across the export boundary to Identity; the out-of-process path is
  [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter).

### GetUnreadNotificationCountQuery
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.GetUnreadCount` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetUnreadCount/GetUnreadNotificationCountQuery.cs` · Level 0 · record

- **What it is**: the tiniest read in the group, "how many unread notifications does this user have?". A
  two-member `sealed record` wrapping `UserId` plus the same optional `ScopeKey` the inbox read takes.
  Its handler's XML doc
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetUnreadCount/GetUnreadNotificationCountHandler.cs`)
  names the notification bell badge as its consumer.
- **Depends on**: the `UserIdentifierType` alias and the
  [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  marker; BCL only otherwise. Handled by
  [GetUnreadNotificationCountHandler](#getunreadnotificationcounthandler).
- **Concept introduced**: none new; a purpose-built count query rather than fetching a page and counting
  client-side. The scope member exists for one reason, stated on the controller action that passes it
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`):
  the badge must count exactly what the list will show, so both reads narrow by the same rule (the
  query's own XML doc states that rule). `[Rubric §12, Performance & Scalability]`: a dedicated `COUNT`
  query avoids materializing rows just to size a badge, so the bell can poll cheaply.
- **Walkthrough**: two positional members, `UserId` and the nullable `ScopeKey`. No
  paging: the answer is a single integer.
- **Where it's used**: constructed by [InboxController](#inboxcontroller)'s unread-count action, which
  binds the optional `scope` from the query string, behind the
  [NotificationBell](group-15-common-ui-framework.md#notificationbell) badge; handled by
  [GetUnreadNotificationCountHandler](#getunreadnotificationcounthandler). That action is also marked
  `[ResponseCache(NoStore = true)]`, so a badge poll is never
  served from a stale cache.

### IUserNotificationExportService
> MMCA.ADC.Notification.Shared · `MMCA.ADC.Notification.Shared.UserNotifications` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/UserNotifications/IUserNotificationExportService.cs` · Level 1 · interface

- **What it is**: the cross-module service contract for exporting the personal data the Notification
  module holds for one user: their inbox rows (ids, titles, sent and read dates, scope keys). It is how
  the Identity
  module reaches into Notification-owned data to build a complete cross-service export.
- **Depends on**: [UserNotificationExportItemDTO](#usernotificationexportitemdto) (its return element),
  the ADC `UserIdentifierType` alias, and the `[ServiceContract]` marker from
  `MMCA.Common.Shared.Abstractions`. Implemented in-process by
  [UserNotificationExportService](#usernotificationexportservice) inside the Notification module
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/UserNotificationExportService.cs`)
  and, per the XML doc, by a gRPC adapter in
  `MMCA.ADC.Notification.Contracts` everywhere else
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`); there is no
  disabled-module stub.
- **Concept introduced**: **the "one interface, in-process or gRPC" extraction pattern.** The XML doc
  calls out that this mirrors Engagement's
  [IUserEngagementExportService](group-22-engagement-module.md#iuserengagementexportservice): a single
  interface the caller depends on, satisfied by an in-process implementation when the module is co-hosted
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`)
  and by a gRPC adapter registered through `Replace` when it is not
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`). The
  `[ServiceContract]` attribute is the machine-readable half of the same idea: it marks the interface as
  a cross-module boundary that architecture fitness tests can find and police.
  `[Rubric §7, Microservices Readiness]` assesses exactly this: whether a module boundary is expressed as
  an interface that can be re-homed onto a network transport without changing the caller
  ([ADR-007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html) for gRPC extraction,
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html) for topology).
  `[Rubric §30, Compliance/Privacy/Data Governance]`: it is one leg of the data-subject-access
  aggregation. `[Rubric §9, API & Contract Design]`: the contract is a plain async method over DTOs, so
  the same shape serves both the in-process and the wire binding (the `.proto` mirror lives at
  `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/Protos/user_notification_export.proto`, whose comments record that the `int` identifier aliases are `int32` on the wire and dates travel as round-trip
  ISO 8601 strings, `user_notification_export.proto`).
- **Walkthrough**: one method,
  `GetUserNotificationExportAsync(UserIdentifierType userId, CancellationToken cancellationToken)`, returning `IReadOnlyList<UserNotificationExportItemDTO>` newest-first. Note the token has
  **no default value** here, so every caller must pass one explicitly. The XML doc states
  the implementation joins the framework [UserNotification](#usernotification) rows with their
  [PushNotification](#pushnotification) content, which is the same join the inbox read performs.
- **Where it's used**: the Identity module wraps it in a per-section adapter,
  [NotificationUserDataExportSection](group-24-identity-module.md#notificationuserdataexportsection),
  which takes it as its single constructor dependency
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ExportUserData/NotificationUserDataExportSection.cs`),
  calls it and projects the rows into the export document, unaware of which of the two implementations it
  received. `[Rubric §29, Resilience & Business Continuity]`: that section deliberately does **not** catch
  transport failures, because the export handler wraps
  every section and degrades an unreachable peer to one unavailable section rather than failing the whole
  export.

### LiveChannelVisibilityCache
> MMCA.ADC.Notification.Service · `MMCA.ADC.Notification.Service.Live` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelVisibilityCache.cs` · Level 1 · class (sealed, `IDisposable`)

- **What it is**: a short-lived, size-bounded memory of whether the event or session behind a live
  channel key is on the public agenda, so
  [LiveChannelJoinAuthorizer](#livechanneljoinauthorizer) does not make a Conference gRPC call for every
  attendee join (the XML doc, tracking item NTF-102).
- **Depends on**: BCL `TimeProvider` (the constructor argument that ages the answers) and
  `Microsoft.Extensions.Caching.Memory` (`MemoryCache`). Its value type is the nested
  [Entry](#entry) record.
- **Concept introduced, a caller-independent answer cache that remembers refusals too.** The answer
  depends only on the channel, never on the caller (a privileged reader is admitted before the lookup),
  so one entry serves every attendee joining the same channel. Refusals are cached as well
  as admissions: a refused join is the cheap thing to repeat, so leaving refusals uncached would keep
  exactly the load the cache exists to remove, an attendee looping over unpublished or missing ids. `[Rubric §12, Performance & Scalability]` assesses bounding per-request remote calls and
  memory: the cache owns its own `MemoryCache` capped at `MaxEntries`, so a caller enumerating channel
  keys cannot grow it without bound; past the cap a new answer is simply not remembered, which costs a
  lookup and never a wrong answer. `[Rubric §11, Security]`: an answer can be stale for at
  most `EntryLifetime`, which the doc names as how long a visibility change (an event published or
  unpublished, a session moved off the agenda) can take to reach new joins; an existing membership is not
  re-checked either way.
- **Walkthrough**
  - `MaxEntries = 4_096` and `EntryLifetime = TimeSpan.FromSeconds(30)` are the two
    public knobs, both fixed in code rather than bound from configuration.
  - The private `MemoryCache` is built with `SizeLimit = MaxEntries`; the constructor
    null-checks and stores the `TimeProvider`.
  - `TryGet(string channelKey, out bool isVisible)` returns `true` with the remembered answer
    only when an entry exists and its `ExpiresAt` is still after `_timeProvider.GetUtcNow()`; otherwise
    `isVisible` is `false` and the method returns `false`.
  - `Set(string channelKey, bool isVisible)` stores a new [Entry](#entry) stamped with the
    injected clock plus `EntryLifetime`, with `Size = 1` and the same lifetime as an absolute
    `MemoryCache` expiration.
  - `Dispose()` disposes the owned `MemoryCache`.
- **Why it's built this way**: the expiry is stamped from the injected clock and checked on read, so the
  30-second lifetime holds under a test clock, while the `MemoryCache` expiration only evicts the entry
  eventually. Owning a dedicated `MemoryCache` rather than sharing the host's
  keeps the size cap meaningful: the 4,096 slots belong to channel answers alone.
- **Where it's used**: registered as a host-wide singleton by the Notification service, built over the
  registered `TimeProvider` or `TimeProvider.System`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), and injected into
  [LiveChannelJoinAuthorizer](#livechanneljoinauthorizer)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelJoinAuthorizer.cs`), which
  reads it before and writes it after each Conference lookup. Covered by `LiveChannelJoinAuthorizerTests`
  (`MMCA.ADC/Tests/Services/MMCA.ADC.Services.Tests/Live/LiveChannelJoinAuthorizerTests.cs`).
- **Caveats / not-in-source**: the cache is per process, so each Notification replica holds its own
  answers; how many replicas production runs is not determinable from these files.

### NotificationRecipientProviderValidator
> MMCA.Common.Application · `MMCA.Common.Application.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs` · Level 1 · class

- **What it is**: an `internal sealed` startup check that fails the host when
  `AddNotificationApplicationServices()` was called but nothing registered an
  [INotificationRecipientProvider](#inotificationrecipientprovider). Without it, every send would fail:
  [SendPushNotificationHandler](#sendpushnotificationhandler) takes the provider in its constructor, so the
  container could not build it.
- **Depends on**: `IServiceProviderIsService` (primary constructor), which answers whether a
  service is registered without resolving it; implements
  `IValidateOptions<`[NotificationSettings](#notificationsettings)`>`. Externals:
  `Microsoft.Extensions.Options` and `Microsoft.Extensions.DependencyInjection`.
- **Concept introduced**: **an options validator used as a startup hook for a registration check.** The
  validator ignores the options instance it is handed. It rides on `IValidateOptions<NotificationSettings>`
  only because `ValidateOnStart()` runs every registered validator for that type while the host starts,
  which gives a registration check a fail-fast moment that is neither registration time nor the first
  send. Checking at start rather than at registration is what lets the host register its provider before
  or after the notification services. `[Rubric §17, DevOps & Deployment]` assesses
  fail-fast configuration; this follows the contract of
  [ADR-070](https://ivanball.github.io/docs/adr/070-fail-fast-configuration-contract.html): a missing
  provider surfaces once, at startup, with a message that names the fix, instead of as a failure on
  every send.
- **Walkthrough**: one expression-bodied `Validate(string? name, NotificationSettings options)`: when
  `serviceProviderIsService.IsService(typeof(INotificationRecipientProvider))` is true it returns
  `ValidateOptionsResult.Success`; otherwise `ValidateOptionsResult.Fail` with a message naming the
  missing registration and the example `services.AddScoped<INotificationRecipientProvider, MyRecipientProvider>()`.
- **Why it's built this way**: `IsService` inspects the service collection rather than resolving the
  provider, so the check builds no scoped provider at startup and runs none of its constructor
  dependencies. `internal` keeps it out of the public surface: a consumer only ever meets it through the
  error message.
- **Where it's used**: registered by the Application-layer [DependencyInjection](#dependencyinjection)
  as a singleton through `TryAddEnumerable`, right after `AddOptions<NotificationSettings>().ValidateOnStart()`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), so a
  second call adds no second validator.

### LiveChannelJoinAuthorizer
> MMCA.ADC.Notification.Service · `MMCA.ADC.Notification.Service.Live` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Live/LiveChannelJoinAuthorizer.cs` · Level 4 · class (sealed, partial)

- **What it is**: the SignalR hub-join gate for the standalone Notification service's live channels. It
  implements [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer) and decides
  whether an authenticated caller may join a given `event:{id}` or `session:{id}` channel key.
- **Depends on**: [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer) (its
  interface); [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice)
  (primary-constructor parameter); [LiveChannelVisibilityCache](#livechannelvisibilitycache)
  (primary-constructor parameter); [ConferenceReadAudience](group-17-conference-domain.md#conferencereadaudience)
  (`PrivilegedRoles`); [NotificationScopeKey](#notificationscopekey) (`EventPrefix` and `SessionPrefix`); [Result](group-01-result-error-handling.md#result) (the
  `TryGetValue` read of each lookup). Externals: `System.Security.Claims`
  (`ClaimsPrincipal`), `Microsoft.Extensions.Logging` (`[LoggerMessage]`, source-generated), and
  `System.Globalization` (`CultureInfo.InvariantCulture` for the id parse).
- **Concept introduced, authorization by re-deriving public visibility, not by re-checking a role.** A
  privileged caller (a role in `ConferenceReadAudience.PrivilegedRoles`) is admitted outright. Everyone
  else is admitted only if the channel's subject is already something an ordinary
  attendee sees on the public agenda: `IsPubliclyVisibleChannelAsync` parses the channel key
  and asks [IEventLiveValidationService](group-17-conference-domain.md#ieventlivevalidationservice),
  through the private `LookUpVisibilityAsync`, whether the event or session is published, and
  any failed lookup is a refusal. The method
  never re-derives a role check: it re-derives the same published/unpublished question the public agenda
  already answers, so a join is admitted only for a subject the REST reads would also show (give or take
  the short life of a cached answer).
  `[Rubric §11, Security]` assesses whether a boundary check fails closed: an unparseable key or an
  unknown scope returns `false`, and a failed lookup yields no value from
  `TryGetValue`, so the join is refused rather than admitted.
  `[Rubric §12, Performance & Scalability]`: the lookup's answer, admission or refusal, is remembered per
  channel key in the host-wide [LiveChannelVisibilityCache](#livechannelvisibilitycache), so repeated
  joins of one channel, refused ones included, cost one Conference call per entry lifetime rather than
  one each (the remarks, NTF-102).
- **Walkthrough**
  - `CanJoinAsync(ClaimsPrincipal? user, string channelKey, CancellationToken)`: an
    unauthenticated user is refused immediately. A privileged role short-circuits to `true`. Otherwise it awaits `IsPubliclyVisibleChannelAsync`, logs a refusal via the
    source-generated `ChannelJoinRefused` (event id 5301) when admission fails, and
    returns the result.
  - `IsPubliclyVisibleChannelAsync`: calls the private `TryParseChannelKey`; an
    unparseable key returns `false` before any lookup, so a malformed key is never cached. A
    parsed key first tries `visibilityCache.TryGet` and returns a remembered answer;
    otherwise it awaits `LookUpVisibilityAsync`, stores the answer with `visibilityCache.Set` whether it
    is an admission or a refusal, and returns it.
  - `LookUpVisibilityAsync(string scope, int id, CancellationToken)`: for
    `NotificationScopeKey.EventPrefix` it awaits `GetEventLiveInfoAsync` and returns
    `eventInfo.TryGetValue(out var eventLive) && eventLive.IsPublished`. For
    `NotificationScopeKey.SessionPrefix` it awaits `GetSessionLiveInfoAsync` and returns the same
    `TryGetValue` shape; the comment notes this single check already
    covers "no such session", "service session" (BR-91), and a status that keeps a session off the
    public agenda (BR-49), while the published flag covers the owning event. `TryGetValue` binds the
    value only on success, so there is no null-forgiving `Value!` read. Any other scope prefix returns
    `false`.
  - `TryParseChannelKey(string? channelKey, out string scope, out int id)`: a null or empty
    key returns `false`; otherwise it splits on the first `:`, and a missing or
    leading separator or a non-integer suffix parsed with `NumberStyles.None` under
    `CultureInfo.InvariantCulture` returns `false`. The doc comment
    states this re-parses rather than trusts the hub's own pattern match, so the gate does not depend on
    a pattern a host configuration could widen.
- **Why it's built this way**: asking the same Conference live-validation service that Engagement's live
  layer asks (the remarks) avoids a second visibility rule inside the hub. The REST agenda does not go
  through that service: it filters with its own specifications, on the same published flag and session
  statuses. Caching the answer by channel
  key (not by caller) is sound because the privileged short-circuit runs before the cache is consulted,
  so every cached answer is the ordinary attendee's answer.
- **Where it's used**: registered as a scoped `IChannelJoinAuthorizer` by the Notification service
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), right after the singleton
  [LiveChannelVisibilityCache](#livechannelvisibilitycache) it depends on, and consulted by
  [NotificationHub](#notificationhub) on every channel join that passes the budget, shape and channel-cap checks.
  Covered by `LiveChannelJoinAuthorizerTests`
  (`MMCA.ADC/Tests/Services/MMCA.ADC.Services.Tests/Live/LiveChannelJoinAuthorizerTests.cs`).

---

### GetMyNotificationsHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.GetInbox` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetInbox/GetMyNotificationsHandler.cs` · Level 8 · class

- **What it is**: the query handler that materializes a user's inbox page. It joins the per-user
  [UserNotification](#usernotification) rows with their shared [PushNotification](#pushnotification)
  content, optionally narrows that join by scope, and projects the pair into a single flat
  [UserNotificationDTO](#usernotificationdto).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), resolved as
  [IReadRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)
  via `GetReadRepository` for both entities, and
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) (EF terminal operations kept
  out of Application), injected via primary constructor, plus
  [PagingMath](group-03-querying-specifications.md#pagingmath). Implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)`<GetMyNotificationsQuery, Result<PagedCollectionResult<UserNotificationDTO>>>`.
  Returns [Result](group-01-result-error-handling.md#result),
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt) and
  [PaginationMetadata](group-01-result-error-handling.md#paginationmetadata).
- **Concept introduced**: **the two-table inbox join and why the model is split.** A push notification is
  stored once (the [PushNotification](#pushnotification): title, body, created time, scope key) and fanned
  out into one lightweight [UserNotification](#usernotification) per recipient (which carries only
  per-user state: `IsRead`, `ReadOn`). The read side rejoins them. `[Rubric §8, Data Architecture]`
  assesses normalization and read/write model fit: the shared content is not duplicated per recipient,
  and the handler pays a join at read time to reassemble the inbox view. `[Rubric §3, Clean
  Architecture]`: the handler expresses the join as a LINQ `IQueryable` but never calls EF's
  `ToListAsync` or `CountAsync` directly, delegating those to
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) so Application stays EF-free.
  `[Rubric §11, Security]`: the `where un.UserId == query.UserId` clause is the entire ownership
  boundary for an inbox, and the value comes from the resolved caller rather than from client input
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`).
  The scope filter is explicitly **not** part of that boundary:
  the comment above it calls scope "a view filter, not a security boundary".
- **Walkthrough**: a `const int MaxPageSize = 500` states the ceiling on the type, matching the
  query's documented "max 500". `PagingMath.Clamp(query.PageNumber, query.PageSize, MaxPageSize)` turns the requested page into a
  [PageWindow](group-03-querying-specifications.md#pagewindow) named `window`, carrying the served
  `PageNumber` and `PageSize` beside a safe `Skip`/`Take` pair
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PageWindow.cs`); the comment above
  it records why: the offset is computed in 64-bit because a 32-bit
  `(PageNumber - 1) * PageSize` wraps negative near `int.MaxValue`, and SQL Server rejects a negative
  `OFFSET` outright (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/PagingMath.cs`). Then: grab the
  two read-only repositories from the unit of work via `GetReadRepository`, each typed by entity and
  identifier alias; build
  the push-notification source, which is `TableNoTracking` unchanged for an unscoped read and gains a
  `pn.ScopeKey == null || pn.ScopeKey == scopeKey` predicate when a scope is supplied (the
  local `string scopeKey` gives the expression tree a non-nullable capture); build the LINQ
  query-syntax join of `UserNotification` to that source on `un.PushNotificationId equals pn.Id`,
  filtered to `query.UserId`, ordered by `pn.CreatedOn` descending then `un.Id` descending,
  projected into `UserNotificationDTO` (mapping id, push id, title, body, `IsRead`, `ReadOn`, `SentOn = pn.CreatedOn`); count the joined set; page it with
  `Skip(window.Skip).Take(window.Take)` and materialize; wrap total, `window.PageSize` and
  `window.PageNumber` into
  [PaginationMetadata](group-01-result-error-handling.md#paginationmetadata) and return a
  successful [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt).
- **Why it's built this way**: both repositories are read through `TableNoTracking`, which is correct for
  a read (no change-tracking overhead since nothing is saved). Server-side projection into the DTO means
  only the needed columns cross the wire, and the count runs against the *same* joined expression, so it
  counts by the same rule the page is cut from. Note the count and the page are two round trips against one composed
  `IQueryable`, the standard cost of a paged read; a notification that arrives between them can make them
  differ by one. The scope predicate is applied to the push-notification
  side *before* the join rather than after it, so an unscoped read composes exactly the query it always
  did. The `un.Id` tie-break after `CreatedOn` makes the sort a total order: without it, two notifications
  created in the same instant have no defined relative order, so they could swap places between two
  `OFFSET` pages and one would repeat while the other vanished. The metadata reports the window actually
  served, so a sub-1 page number cannot throw.
  Its page size is the clamped request (`window.PageSize`) rather than `window.Take`: a page past the
  32-bit offset range reads nothing (`Take` 0), and a zero page size would report zero pages for a
  non-empty inbox. The clamp matters
  because the `[Range]` attributes at the API boundary only require a value of 1 or more, so a huge page
  size or page number arrives over HTTP too, and they do not protect a direct in-process caller at all.
- **Where it's used**: injected as a closed `IQueryHandler` into [InboxController](#inboxcontroller),
  which is how it reaches the CQRS decorator pipeline described in
  [Group 05](group-05-cqrs-pipeline.md).

### GetUnreadNotificationCountHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.GetUnreadCount` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/GetUnreadCount/GetUnreadNotificationCountHandler.cs` · Level 8 · class

- **What it is**: the query handler behind the unread badge: it counts a user's unread
  [UserNotification](#usernotification) rows, optionally narrowed to a scope, and returns the integer.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), resolved as
  [IReadRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)
  via `GetReadRepository` (and again for the scoped path), and
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) (primary constructor). Implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)`<GetUnreadNotificationCountQuery, Result<int>>`.
- **Concept introduced**: **a conditional join, and why the unscoped path must stay byte-for-byte the
  same.** The comment is the teaching moment: the join to
  [PushNotification](#pushnotification) is introduced **only** for a scoped count, because an
  unconditional join would drag `PushNotification`'s soft-delete global query filter into the legacy
  no-scope count and silently change a number no caller asked to change. A scoped count accepts that
  narrowing deliberately, since a scoped reader could not see a deleted parent anyway.
  `[Rubric §8, Data Architecture]` assesses awareness of how global query filters and joins interact;
  this is that awareness written into the code. `[Rubric §12, Performance & Scalability]`: the handler
  issues a server-side `COUNT` over `un.UserId == query.UserId && !un.IsRead` rather than fetching rows,
  so the bell can poll without materializing the inbox. It is also a good illustration of why
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) exists: the handler composes
  the predicate in Application and hands the still-unexecuted `IQueryable` to Infrastructure to run.
- **Walkthrough**: get the [UserNotification](#usernotification) read-only repository from the unit of
  work via `GetReadRepository`; compose the base filter over `TableNoTracking` for the user's
  unread rows; when and only when a non-blank `ScopeKey` arrived, resolve the
  [PushNotification](#pushnotification) read-only repository the same way and re-form the query as a join
  keeping rows whose parent is unscoped or matches the scope
  (with `select un` so the projection stays `UserNotification`); run
  `queryableExecutor.CountAsync`; return `Result.Success(count)`. No paging, no
  mapping, no failure branch: the count either comes back or the call throws through the pipeline.
- **Why it's built this way**: `string.IsNullOrWhiteSpace` is the gate, so a blank query-string
  scope is treated as absent rather than as a scope nothing matches. Reassigning `unread` rather than
  branching into two separate counts keeps a single execution path for the terminal operator.
- **Where it's used**: injected into [InboxController](#inboxcontroller), which serves the
  [NotificationBell](group-15-common-ui-framework.md#notificationbell) badge.

### DependencyInjection
> MMCA.Common.Application · `MMCA.Common.Application.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs` · Level 10 · class (static)

*(Application-layer notification DI. It is the first of five `DependencyInjection` entries in this group;
all keep the raw type name as their heading.)*

- **What it is**: the Application-layer composition helper for the notification subsystem. Its single
  `extension(IServiceCollection)` member, `AddNotificationApplicationServices`, registers every
  notification command and query handler (the paged delivery internal command included), the delivery
  dead-letter handler, the DTO mapper, the DTO projector, the entity query service and the validators,
  and arms the startup check that a host registered its own recipient provider.
- **Depends on**: [PushNotification](#pushnotification);
  [`IEntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#ientityqueryservicetentity-tentitydto-tidentifiertype)
  and [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype);
  [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype)
  and [PushNotificationDTOMapper](#pushnotificationdtomapper);
  [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype)
  and [PushNotificationDTOProjector](#pushnotificationdtoprojector); the handler contracts
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  and [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)
  with the seven concrete handlers named below;
  [`IInternalCommandDeadLetterHandler<in TCommand>`](group-14-module-system-composition.md#iinternalcommanddeadletterhandlerin-tcommand)
  and [DeliverPushNotificationPageDeadLetterHandler](#deliverpushnotificationpagedeadletterhandler);
  [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator);
  [INotificationRecipientProvider](#inotificationrecipientprovider) (documented in the remarks, not
  registered), [NotificationSettings](#notificationsettings) and
  [NotificationRecipientProviderValidator](#notificationrecipientprovidervalidator);
  [Result](group-01-result-error-handling.md#result) and
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt). Externals:
  `Microsoft.Extensions.DependencyInjection.Extensions` (`TryAddScoped`, `TryAddEnumerable`),
  `Microsoft.Extensions.Options` (`IValidateOptions<T>`) and `FluentValidation`
  (`AddValidatorsFromAssemblyContaining`).
- **Concept introduced, hand-registration with `TryAdd` for a module that lives inside the framework
  assembly.** Application modules are normally auto-registered by a scan over the module's own assembly.
  The notification types have no module assembly of their own: they live in `MMCA.Common.Application`, so
  they are wired explicitly here. Every handler, mapper, projector and query-service
  registration uses `TryAddScoped`, which is the override contract: a consuming
  app that registers its own handler, mapper or projector **before** calling this helper keeps its own
  registration, because `TryAdd` never replaces an existing service descriptor. The class documentation
  scopes that rule to exactly those registrations: the handlers, mapper, projector and
  query service. The other four registrations are not `TryAddScoped`: the validator scan, the
  `TryAddEnumerable` dead-letter handler, the `AddOptions` call and the `TryAddEnumerable` validator.
  `[Rubric §1, SOLID]` assesses dependency inversion: the notification send path depends on
  [INotificationRecipientProvider](#inotificationrecipientprovider), and this helper deliberately binds
  **no** default for it. The remarks state that the host must register its own, before or
  after this call, and that a host registering none fails at startup with a message naming the
  registration instead of failing every send.
  `[Rubric §3, Clean Architecture]` assesses whether wiring stays out of the domain: all of it is one
  static class in the Application layer, and nothing below Application knows these types exist.
- **Walkthrough**: `AddNotificationApplicationServices()`, inside
  `extension(IServiceCollection services)`, first refuses a call made after the decorator pipeline is
  closed: `ThrowIfPipelineSealed` throws an `InvalidOperationException` naming this method, because its
  handlers would run undecorated. It then registers in reading order:
  - The [PushNotification](#pushnotification) aggregate's
    [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
    closed over `PushNotification` / `PushNotificationDTO` / `PushNotificationIdentifierType`. No navigation populator is registered here: the comment records that
    the aggregate's populator is the open-generic
    [`NullNavigationPopulator<TEntity>`](group-11-navigation-populators.md#nullnavigationpopulatortentity)
    every host registers through `AddApplication`, which is what states
    that this aggregate has no navigations to batch-load.
  - The [PushNotificationDTOMapper](#pushnotificationdtomapper) twice, as the concrete type and as the
    `IEntityDTOMapper<...>` interface, so both the query service (which resolves the
    interface) and a direct consumer such as [SendPushNotificationHandler](#sendpushnotificationhandler)
    (which takes the concrete type) can each resolve one. They are two registrations, so two instances
    per scope.
  - The [PushNotificationDTOProjector](#pushnotificationdtoprojector) twice, as the concrete type and as the `IEntityDTOProjector<...>` interface. The comment
    records what this pair does and does not reach: registering it is what makes a `PushNotification`
    list read through `IEntityQueryService.GetAllAsync` use projection pushdown, because the query
    service resolves it through its longer constructor; the shipped history read,
    [GetNotificationHistoryHandler](#getnotificationhistoryhandler), maps materialized rows and does not
    use it. The projected values are pinned equal to the mapper's by test.
  - Three command handlers: [SendPushNotificationHandler](#sendpushnotificationhandler),
    [MarkNotificationReadHandler](#marknotificationreadhandler), and
    [MarkAllNotificationsReadHandler](#markallnotificationsreadhandler).
  - Three query handlers: [GetNotificationHistoryHandler](#getnotificationhistoryhandler),
    [GetMyNotificationsHandler](#getmynotificationshandler), and
    [GetUnreadNotificationCountHandler](#getunreadnotificationcounthandler). These six
    registrations are exactly the closures [NotificationsController](#notificationscontroller) and
    [InboxController](#inboxcontroller) inject, and they decide whether the host serves those controllers:
    [NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider) drops a notification
    controller whose services are not registered.
  - Every FluentValidation validator in the
    [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator) assembly, internal
    types included, through `includeInternalTypes: true`.
    Note this one is a plain `AddValidatorsFromAssemblyContaining`, not a `TryAdd`. It registers the
    send validator for `SendPushNotificationRequest`, not for the command, and nothing here adds the
    `CommandRequestValidator` bridge, so the validating decorator does not run it on a send.
  - The paged delivery handler,
    [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
    for [DeliverPushNotificationPageInternalCommand](#deliverpushnotificationpageinternalcommand). The comment records why it is registered here with the other handlers:
    so the decorators wrap it and the internal-command processor finds it
    ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)).
  - [DeliverPushNotificationPageDeadLetterHandler](#deliverpushnotificationpagedeadletterhandler) as a
    scoped `IInternalCommandDeadLetterHandler<DeliverPushNotificationPageInternalCommand>` through
    `TryAddEnumerable`. The comment records its job: a dead-lettered page ends
    the delivery walk, so this handler, run by the internal-command processor after the dead-letter stamp,
    marks the notification failed instead of leaving it pending forever.
  - `AddOptions<NotificationSettings>().ValidateOnStart()` and the
    [NotificationRecipientProviderValidator](#notificationrecipientprovidervalidator) as a singleton
    `IValidateOptions<NotificationSettings>` through `TryAddEnumerable`, then `return services`
    for chaining.
- **Why it's built this way**: hand-registration keeps the notification subsystem self-contained inside
  the framework package while still honoring the framework-wide override contract, and the
  `extension(IServiceCollection)` syntax lets it read as a first-class
  `services.AddNotificationApplicationServices()` call (see
  [primer §4](00-primer.md#c-extensiont-types-read-this-once)). Making the recipient provider a required
  registration checked at startup, rather than a silent empty default, means a host that forgot it learns
  so on the first start, not when the first send fails or reaches nobody.
- **Where it's used**: called by ADC's `AddModuleNotificationApplication()`, after it registers the
  attendee recipient provider and the data-export service
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`); no
  other host calls it. Ordering matters in one direction only: it must run before
  `AddApplicationDecorators()`, or inside `AddMmcaApplicationPipeline(...)`, because decoration can only
  wrap handlers that are already registered, and a late call throws. The recipient provider is the
  exception: the host may register it before or after this call.
- **Caveats / not-in-source**: the infrastructure side of the subsystem (the SignalR sender, the device
  registrar, the email sender, the section binding of [NotificationSettings](#notificationsettings) and
  the retention sweep) is not registered here; those live in the Infrastructure-layer registration, which
  this file does not reference.

### DeviceInstallationId
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationId.cs` · Level 0 · class (static)

- **What it is**: the one shape check for a client-supplied native push installation id. A static
  class with a single length constant, `MaxLength = 128`, and a single
  predicate, `IsValid(string?)`, that accepts 1 to 128 ASCII letters,
  digits, `-` or `_` and nothing else.
- **Depends on**: nothing first-party. It uses `System.Diagnostics.CodeAnalysis.NotNullWhenAttribute` and LINQ's `Enumerable.All` from the BCL.
- **Concept introduced, an allowlist for a value that becomes part of an address.** The doc comment
  states the threat: every vendor adapter builds an address from the
  installation id (a notification hub REST path, a Firestore document path, a DynamoDB key), so the id
  is limited to a character set in which a `/`, `..`, `%` or `?` can never steer the vendor call. The
  check is an allowlist, not a blocklist of dangerous characters: anything outside letters, digits,
  `-` and `_` fails, so a new encoding trick does not need a new rule. `[Rubric §11, Security]`
  assesses whether untrusted input is validated before it reaches an outbound call; here one predicate
  guards both entry points (the upsert body and the delete route value) ahead of any registrar call.
  `[Rubric §15, Best Practices & Code Quality]`: putting the rule on one type in
  `MMCA.Common.Shared` means the request contract's `[MaxLength]` and the controller's check read the
  same constant instead of restating `128`.
- **Walkthrough**: `MaxLength` is a `public const int`, so it can appear inside an attribute
  argument. `IsValid` is one expression: a property pattern
  `value is { Length: > 0 and <= MaxLength }` rejects null, empty and over-long input in one test, then
  `value.All(...)` with a `static` lambda checks every character with `char.IsAsciiLetterOrDigit` or
  `c is '-' or '_'`. `IsAsciiLetterOrDigit` is deliberately ASCII-only, so a Unicode letter that a
  vendor might normalize differently is refused. The parameter carries `[NotNullWhen(true)]`, so after a
  `true` return the compiler treats the argument as non-null at the call site.
- **Why it's built this way**: per
  [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) the installation id is
  client-generated, so it is untrusted, yet it flows into three different vendor address formats. A
  single shape check at the API edge is cheaper and harder to forget than escaping it correctly in
  every adapter. The framework's own client mints a GUID in its `"N"` form (32 hex digits), which always
  passes.
- **Caveats / not-in-source**: the 400 response message is a literal string that restates the limit,
  `"The installation id must be 1 to 128 letters, digits, '-' or '_'."`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs`),
  rather than formatting `MaxLength`, so a change to the constant would leave that message stale.
- **Where it's used**: [DevicesController](#devicescontroller) calls it on the upsert body's
  `InstallationId` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs`)
  and on the delete route value, answering a
  `"PushDevice.InvalidInstallationId"` validation failure before the registrar is called.
  [DeviceInstallationRequest](#deviceinstallationrequest) uses
  `MaxLength` as its `InstallationId` cap
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationRequest.cs`).
  The tests pin both sides of the boundary: unsafe and over-long ids are refused at the controller, and
  GUIDs and the safe character set are accepted
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Notifications/DevicesControllerTests.cs`); the
  Azure adapter's request-shape tests assert that a traversal id such as `../x` fails the check
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/Notifications/NotificationHubRestClientRequestShapeTests.cs`).

### DeviceInstallationRequest
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationRequest.cs` · Level 1 · record (sealed)

- **What it is**: the client request a native app sends to register or refresh *this* device for
  platform push delivery. It carries three strings: a client-generated stable `InstallationId`, a
  `Platform` discriminator, and the `PushChannel` platform handle (the FCM registration token or the
  APNs device token).
- **Depends on**: [DeviceInstallationId](#deviceinstallationid), whose `MaxLength` caps the
  `InstallationId`. It also uses
  `System.ComponentModel.DataAnnotations` (`[Required]`, `[MaxLength]`) from the BCL to bound the wire
  shape.
- **Concept introduced, the annotated request record.** This is the first push-side inbound contract in
  the chapter, and the only record in `MMCA.Common.Shared` that carries DataAnnotations: a `sealed record`
  with `required init` members whose attributes ASP.NET model validation checks before the
  action runs. Two `const string` platform values are published on the type itself,
  `FcmV1Platform = "fcmv1"` and `ApnsPlatform = "apns"`, and the vendor registrars name them in their
  refusal messages. They are not the only spelling of those tokens: the MAUI token providers and the
  registrars' own case-insensitive matching use literals. `[Rubric §9, API & Contract Design]` assesses whether
  request contracts are explicit, bounded, and self-describing: the
  `[MaxLength(DeviceInstallationId.MaxLength)]` (128), `[MaxLength(16)]`, and `[MaxLength(1024)]` caps bound the payload right on the contract. A
  `[MaxLength]` bounds only the length: the character set of the installation id is enforced by the
  controller through `DeviceInstallationId.IsValid`, as the member's doc comment says. `[Rubric §11, Security]` shows in the design rule the
  doc comment states: ownership is stamped server-side from the
  authenticated user and is deliberately *not* a field on this request, so a client cannot register a
  device against someone else's account.
- **Walkthrough**: two platform constants, then three `required string` init members,
  `InstallationId`, `Platform`, and `PushChannel`, each with `[Required]`
  and a `[MaxLength]` cap. The `InstallationId` is client-stable by design so that re-registering after
  a token rotation updates the same installation rather than creating a duplicate.
- **Why it's built this way**: the doc comment attributes the shape to
  [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) (native push delivery).
  A stable client id plus a rotating platform channel is the installation model of Azure Notification
  Hubs, which the AWS and Google Cloud adapters reproduce with a registry of their own (FCM and APNs know
  only the platform token). Keeping ownership server-stamped keeps the trust boundary at the authenticated request.
  Sourcing the id cap from [DeviceInstallationId](#deviceinstallationid) keeps the binding-time length
  check and the controller's shape check on one number.
- **Where it's used**: bound as the `[FromBody]` parameter of the registration action on
  [DevicesController](#devicescontroller) (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs`),
  which is routed at `Notifications/Devices` and gated by the
  [NotificationFeatures](#notificationfeatures)`.PushNotifications` flag.
  The action refuses an `InstallationId` that fails `DeviceInstallationId.IsValid`
  before handing the request to the push device registrar.

### MarkNotificationReadCommand
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.MarkRead` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkRead/MarkNotificationReadCommand.cs` · Level 0 · record (sealed)

- **What it is**: the CQRS command to mark a single inbox notification as read for the current user. A
  two-parameter positional record: the `NotificationId` to mark and the `UserId` that must own it.
- **Depends on**: the
  [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  marker and nothing else first-party. It uses the
  `UserNotificationIdentifierType` and `UserIdentifierType` aliases, which are solution-wide `global using ... = int;` aliases
  linked via `Directory.Build.props`, so the aliases add no first-party type edge.
- **Concept, a command carrying its own authorization key.** Unlike a request DTO, a command is the
  input to a [handler](#marknotificationreadhandler) in the CQRS pipeline (see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)). The load-bearing detail
  is that `UserId` is part of the command rather than looked up loosely later: the handler filters on
  it to enforce ownership. `[Rubric §6, CQRS & Event-Driven]` assesses whether writes flow through
  explicit command messages; this is the minimal shape of one.
- **Walkthrough**: two positional parameters. No decorator
  marker interfaces are declared on the type (no `ITransactional`, no cache-invalidation marker), so it
  rides the default command pipeline unadorned. Its one annotation, `[AuthorizationNotRequired]`, records why it implements no `IRequiresPermission` and changes
  nothing at run time.
- **Where it's used**: handled by [MarkNotificationReadHandler](#marknotificationreadhandler); the
  authenticated `UserId` is supplied by the inbox controller from the token claim, never by the client
  body.

### MarkAllNotificationsReadCommand
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.MarkAllRead` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkAllRead/MarkAllNotificationsReadCommand.cs` · Level 0 · record (sealed)

- **What it is**: the only bulk write an inbox user can trigger, "clear my unread badge". A two-member
  `sealed record`
  wrapping the authenticated `UserId` and the same optional `ScopeKey` the two inbox reads accept.
- **Depends on**: the `UserIdentifierType` alias and the
  [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  marker; BCL only otherwise. Handled by
  [MarkAllNotificationsReadHandler](#markallnotificationsreadhandler) via
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult).
  Its single-row sibling is [MarkNotificationReadCommand](#marknotificationreadcommand).
- **Concept introduced**: **commands opt into pipeline behavior through marker interfaces.** This record
  declares no base list at all, and neither does its single-row sibling
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkRead/MarkNotificationReadCommand.cs`).
  That has a consequence: the Transactional decorator only opens a transaction for a command
  that implements [ITransactional](group-05-cqrs-pipeline.md#itransactional) and otherwise passes it
  straight through
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/TransactionalCommandDecorator.cs`),
  so neither command opens an ambient transaction: the single-row command commits through its handler's one
  `SaveChangesAsync`, and this one through a single set-based `UPDATE` that never calls it.
  `[Rubric §6, CQRS & Event-Driven]` assesses whether the write path is modeled as
  explicit messages with explicit cross-cutting opt-ins; the decorator pipeline is described in
  [Group 05](group-05-cqrs-pipeline.md).
- **Walkthrough**: two positional members, `UserId` and the nullable `ScopeKey`. The
  scope of the write is entirely implied by those two values; there is no id list to validate. The XML
  doc states the rule that motivates the second member: a
  scoped caller marks only the notifications it could see, "so a scoped client never silently clears rows
  it could not see". `[Rubric §11, Security]`: read and write narrow by the identical predicate, which is
  what keeps a scoped client from mutating rows outside its view.
- **Why it's built this way**: taking the user id as data rather than reading an ambient identity keeps
  the handler pure and testable; the controller is the one place that resolves "who is calling".
- **Where it's used**: constructed by [InboxController](#inboxcontroller)'s `PUT read-all` action from the
  current user id and the optional scope, and dispatched
  through the injected `ICommandHandler<MarkAllNotificationsReadCommand, Result>`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`).
  Its handler is registered in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`.

### NotificationFeatures
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationFeatures.cs` · Level 1 · class (static)

- **What it is**: the feature-flag key constants for the Notification module. It holds exactly one:
  `PushNotifications = "Notification.PushNotifications"`, declared
  `[FeatureFlag(FeatureFlagLifetime.Permanent, Owner = "MMCA.Common")]`.
- **Depends on**: [FeatureFlagAttribute](group-12-api-hosting-mapping.md#featureflagattribute) and
  [FeatureFlagLifetime](group-12-api-hosting-mapping.md#featureflaglifetime).
- **Concept, feature flags as named constants with a declared lifecycle.** `[Rubric §15, Best
  Practices & Code Quality]` assesses whether cross-cutting configuration lives in one place rather than
  as copy-pasted string literals. Defining the flag key once as a `const string` keeps every gate
  that references it typo-free; the value is resolved at runtime by the feature-management layer
  that the feature-gate decorators and the `[FeatureGate]` attribute consult (see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)). The `[FeatureFlag]`
  attribute is ADR-031's dead-toggle detector: `Permanent` marks a flag with no end date (a
  capability a host chooses to run with or without), as opposed to `Temporary`, which must carry a
  removal date and fails the build once that date passes
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/FeatureFlags/FeatureFlagLifetime.cs`).
- **Walkthrough**: one `public const string` on a `static` class, carrying the `[FeatureFlag]`
  attribute.
- **Where it's used**: the constant is applied as `[FeatureGate(NotificationFeatures.PushNotifications)]`
  on all three notification controllers,
  [NotificationsController](#notificationscontroller), [InboxController](#inboxcontroller) and
  [DevicesController](#devicescontroller)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications`), so turning the flag off
  removes the whole notification REST surface at once. The SignalR hub does not read this flag: whether
  it is mapped follows `PushNotifications:Enabled`. The `[FeatureFlag]` declaration itself is asserted by
  `FeatureFlagLifecycleTests` and inventoried by `FeatureFlagRegistryTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/FeatureFlags/FeatureFlagRegistryTests.cs`).

### NotificationPermissions
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationPermissions.cs` · Level 0 · class (static)

- **What it is**: the permission-key constants for the Notification module. It holds exactly one:
  `Manage = "notifications:manage"`, covering both sending push
  notifications and reading the send history.
- **Depends on**: nothing first-party.
- **Concept, capability-named permissions instead of roles.** The doc comment states the rule: a host grants these constants to whichever roles it wants to hold
  them through `AddPermissions(...)`, and the endpoints state the *capability*, never a role.
  `[Rubric §11, Security]` assesses whether authorization is expressed as fine-grained capabilities
  that can be re-granted without touching endpoint code: because the controller carries
  `[HasPermission(NotificationPermissions.Manage)]`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`)
  rather than a role name, moving the capability from one role to another is a single line in the host's
  grant map. The permission machinery itself ([HasPermissionAttribute](group-08-auth.md#haspermissionattribute),
  [PermissionRegistry](group-08-auth.md#permissionregistry)) is taught in
  [Group 08](group-08-auth.md). `[Rubric §15, Best Practices & Code Quality]`: a `const string` means the grant site
  and the check site cannot drift apart by a typo.
- **Walkthrough**: one `public const string` on a `static` class.
- **Where it's used**: granted to [RoleNames](group-24-identity-module.md#rolenames)`.Organizer` and to no other
  role by ADC's [NotificationPermissionGrants](#notificationpermissiongrants), which the Notification
  module's [DependencyInjection](#dependencyinjection-3) and the token-minting Identity host both apply.
  Enforced on the framework's [NotificationsController](#notificationscontroller) and again in the CQRS
  pipeline, where [SendPushNotificationCommand](#sendpushnotificationcommand) and
  [GetNotificationHistoryQuery](#getnotificationhistoryquery) name it as their required permission. The
  framework UI gates the push-notifications navigation entry
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Notifications/NotificationUIModule.cs`) and the send
  and history pages (the page policy in
  `MMCA.Common/Source/Presentation/MMCA.Common.UI/DependencyInjection.cs`) on the same constant, and ADC's
  [AttendeesGrpcService](group-24-identity-module.md#attendeesgrpcservice) accepts it from a user caller.

### NotificationScopeKey
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationScopeKey.cs` · Level 0 · class (static partial)

- **What it is**: the canonical formatter *and* validator for a notification scope key (called a
  channel key on the SignalR join path): the `event:{id}` / `session:{id}` string that narrows a push
  notification, or a live channel, to one subject.
- **Depends on**: nothing first-party. It uses `System.Globalization.CultureInfo` and the source-generated
  `System.Text.RegularExpressions.Regex` from the BCL.
- **Concept introduced, keeping a format and its guard in one type.** A string format that is written in
  one place and validated in another is a latent bug: change either half and the other silently
  strands. This type collapses both halves onto one static class.
  The `Pattern` constant is literally the default value of
  `PushNotificationSettings.ChannelKeyPattern`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`), the
  regex [NotificationHub](#notificationhub) enforces before a client may join a group
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs`), so every key the
  factories produce from a non-negative id is a key the hub accepts, unless a host overrides the pattern in
  configuration (a negative id formats as `event:-1`, which the pattern refuses). `[Rubric §15, Best Practices & Code
  Quality]` assesses whether shared literals are centralized: the alternative is a hand-written
  interpolation at each call site. `[Rubric §12, Performance &
  Scalability]` shows in `[GeneratedRegex]`: the regex is compiled at
  build time by the source generator rather than parsed at runtime, and it carries a 1000 ms match
  timeout. `[Rubric §27, i18n]` is the subtle one: `ForEvent` and `ForSession` format the identifier
  under `CultureInfo.InvariantCulture`, so the key does not depend on the thread culture. The remarks give
  non-ASCII digits as the reason, but .NET formats an integer with ASCII digits in every culture; only the
  negative sign varies.
- **Walkthrough**: four constants first, `EventPrefix = "event"`, `SessionPrefix = "session"`, `Pattern = "^(event|session):[0-9]+\\z"`, and `MetadataKey = "scopeKey"`.
  The pattern ends in the regex anchor `\z`, not `$`, and its remarks say why: `$` also
  matches just before a trailing newline, so `event:1\n` would pass a `$`-anchored check; the remarks
  also note the pattern is only ever evaluated by .NET regular expressions. `MetadataKey` is the key under which a live (SignalR) notification's metadata carries its scope key so a client can
  leave a notification for another scope out of its toast and badge; each delivery page writes it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`)
  and [NotificationListener](group-15-common-ui-framework.md#notificationlistener) reads it; an unscoped
  send carries no metadata at all. Then two factories,
  `ForEvent(long)` and `ForSession(long)`, both built with
  `string.Create(CultureInfo.InvariantCulture, $"...")`, which formats through the interpolated-string handler's pooled buffer without an
  intermediate string. `IsValid(string?)` short-circuits on null or empty before
  running the generated matcher. The matcher itself is the private partial property `ScopeKeyRegex`, declared `[GeneratedRegex(Pattern, RegexOptions.ExplicitCapture,
  matchTimeoutMilliseconds: 1000)]`; the comment above it records why `ExplicitCapture` is
  safe, it only suppresses the unused capture group of the alternation and leaves the pattern text and
  `IsMatch` semantics identical.
- **Why it's built this way**: a scope key crosses three subsystems (the send request, the persisted
  aggregate, and the SignalR group name), so its shape is a contract. Putting the format, the prefixes,
  and the regex on one type keeps a change to any of them in one file. The compiler does not tie them
  together (`Pattern` spells the two prefixes out again): `NotificationScopeKeyTests` does, by checking the
  prefixes, the pattern text and that keys from both factories pass `IsValid`
  (`MMCA.Common/Tests/Core/MMCA.Common.Shared.Tests/Notifications/NotificationScopeKeyTests.cs`).
- **Where it's used**: ADC's Engagement module builds its event and session keys through it, for live
  channels and points subjects alike (the `sponsor:{id}` points key is formatted by `PointsSubjectKeys`
  itself): [LivePollChannel](group-23-engagement-live-layer.md#livepollchannel)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/LivePolls/LivePollChannel.cs`),
  [PointsSubjectKeys](group-22-engagement-module.md#pointssubjectkeys)
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Shared/Points/PointsSubjectKeys.cs`),
  and [CurrentEventNotificationScopeProvider](group-22-engagement-module.md#currenteventnotificationscopeprovider),
  which even builds its unresolved-state sentinel from `EventPrefix`
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.UI/Services/Notifications/CurrentEventNotificationScopeProvider.cs`)
  so the hub guard still accepts it. ADC's [LiveChannelJoinAuthorizer](#livechanneljoinauthorizer)
  compares a parsed key's prefix with `EventPrefix` and `SessionPrefix`, and
  [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator) has a rule that refuses
  a key that fails `IsValid`, although the send pipeline does not run that validator (its own section
  explains why). The `Pattern` constant is consumed as a settings default by
  [PushNotificationSettings](group-14-module-system-composition.md#pushnotificationsettings).

### PushNotificationStatus
> MMCA.Common.Domain · `MMCA.Common.Domain.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotificationStatus.cs` · Level 0 · enum

- **What it is**: the delivery lifecycle status of a push notification: `Pending`, `Sent`, `Failed`.
- **Depends on**: nothing first-party.
- **Concept**: a domain lifecycle enum owned by the [PushNotification](#pushnotification) aggregate.
  Its members are unnumbered, so the ordinal is implicit
  (`Pending` = 0), and it is never persisted: the EF configuration stores the member name
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`, `HasConversion<string>()`), so a reorder is harmless, a rename is the breaking change, and a pinned
  numeric contract is not required here. `[Rubric §4, DDD]` assesses whether state is modeled explicitly rather than as
  loose booleans; a three-state enum captures the send outcome precisely.
- **Walkthrough**: three members with the obvious transition, `Pending` moves to either `Sent` or
  `Failed`, driven by the aggregate's `MarkAsSent`/`MarkAsFailed` methods.
- **Where it's used**: the `private set` `Status` property on [PushNotification](#pushnotification);
  surfaced as its string name on
  [PushNotificationDTO](#pushnotificationdto).

### SendPushNotificationRequest
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/SendPushNotificationRequest.cs` · Level 0 · record (sealed)

- **What it is**: the broadcast request to push a notification to every recipient. A two-parameter
  positional record, `sealed record SendPushNotificationRequest(string Title, string Body)`, plus an optional `ScopeKey` init property and the two length
  limits both sides of the wire share.
- **Depends on**: nothing first-party.
- **Concept, publishing an invariant's number on the contract.** `TitleMaxLength = 200` and `BodyMaxLength = 2000` mirror the domain invariants
  `PushNotificationInvariants.TitleMaxLength` / `.BodyMaxLength`
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs`),
  which the server enforces. The doc comment gives the reason:
  the contract is the one type both sides of the wire share, so a compose form can cap its input and
  draw its character counter from the same number the server rejects on, instead of restating it.
  `[Rubric §9, API & Contract Design]` assesses whether the contract is self-describing; publishing the
  bound is exactly that. `[Rubric §24, Forms/Validation/UX Safety]`: the framework's send page takes its
  input cap, character counter and length rule from these constants, and its test exercises the title
  boundary through them
  (`MMCA.Common/Tests/Presentation/MMCA.Common.UI.Tests/Pages/Notifications/NotificationSendTests.cs`).
  The server validates against the domain constants, so the two pairs must stay equal:
  `RequestLimits_EqualTheDomainLimits` compares them
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Notifications/PushNotificationInvariantsTests.cs`).
- **Walkthrough**: two positional parameters; two `public const int` limits;
  and `ScopeKey` as a nullable `init` property rather than a third positional parameter,
  which the comment notes was deliberate so every existing caller keeps compiling. Null,
  the default, sends an unscoped notification that every read sees. No validation attributes live on
  this record: the content invariants are enforced server-side by the
  [PushNotification](#pushnotification) aggregate's `Create` factory. The
  [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator) states them too, but the
  send pipeline does not run it.
- **Why it's built this way**: mirroring rather than importing the domain constant keeps
  `MMCA.Common.Shared` free of a dependency on `MMCA.Common.Domain`, which is what lets a client
  project reference the contracts assembly alone `[Rubric §3, Clean Architecture]`.
- **Where it's used**: bound as the `[FromBody]` parameter of the send action on
  [NotificationsController](#notificationscontroller)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`),
  which also reads the `Idempotency-Key` header and passes it on as the dedup key; consumed client-side by
  [PushNotificationService](group-15-common-ui-framework.md#pushnotificationservice).

### UserNotificationDTO
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications.UserNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/UserNotifications/UserNotificationDTO.cs` · Level 0 · record (sealed)

- **What it is**: the read DTO for one item in a user's notification inbox. It merges the user's
  read-tracking (`IsRead`, `ReadOn`) with the underlying push content (`Title`, `Body`, `SentOn`) into
  the single shape the inbox UI renders.
- **Depends on**: nothing first-party. It uses the `UserNotificationIdentifierType` and
  `PushNotificationIdentifierType` aliases, which are
  `global using ... = int;` aliases, so there is no first-party edge.
- **Concept, identifier-type aliases in a DTO.** `[Rubric §4, DDD]` assesses avoiding primitive
  obsession: the `Id` is typed `UserNotificationIdentifierType` and the foreign key
  `PushNotificationId` is typed `PushNotificationIdentifierType`, so the *names* carry intent even
  though both currently resolve to `int`. Change the alias in one file and every usage updates (see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)).
- **Walkthrough**: a `sealed record class` with `required init` values that must always be present,
  `Id`, `PushNotificationId`, `Title`, `Body`, and `IsRead`, plus plain
  `init` members for the nullable `ReadOn` and the always-present `SentOn`.
  `required` plus `init` gives set-once, non-null-where-it-matters immutability without a hand-written
  constructor.
- **Why it's built this way**: the DTO flattens two persistence concepts (the per-user read row and the
  shared push content) into the one row the inbox needs `[Rubric §9]`, mirroring the two-table join the
  read handler performs.
- **Where it's used**: returned by the inbox query
  [GetMyNotificationsHandler](#getmynotificationshandler). Note that the ADC privacy export uses a
  separate [UserNotificationExportItemDTO](#usernotificationexportitemdto) shape instead, because it
  carries the scope key and omits the body.

### PushNotificationDTO
> MMCA.Common.Shared · `MMCA.Common.Shared.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/PushNotificationDTO.cs` · Level 1 · record class

- **What it is**: the read DTO for a persisted [PushNotification](#pushnotification): id, title, body,
  the sender, the recipient count, a delivery-status string, the optional scope key, the per-platform
  native push counts with their delivery unit, and the creation timestamp.
- **Depends on**: [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)
  (implements `IBaseDTO<PushNotificationIdentifierType>`).
- **Concept**: the standard `IBaseDTO` read-model shape (see
  [IBaseDTO<TIdentifierType>](group-12-api-hosting-mapping.md#ibasedtotidentifiertype)). Note that
  `Status` is a `string` even though the domain uses the
  [PushNotificationStatus](#pushnotificationstatus) enum: the DTO carries the serialized form so the API
  surface can evolve independently of the domain enum and stays readable in responses without a separate
  enum-to-string step at the client. `[Rubric §9, API & Contract Design]`.
- **Walkthrough**: `required init` members for `Id`, `Title`, `Body`, `SentByUserId`, `RecipientCount`,
  and `Status`, then plain `init` members: the nullable `ScopeKey`, the four nullable native push counts `AndroidSent`, `AndroidFailed`, `AppleSent` and
  `AppleFailed`, the nullable `NativeDeliveryUnit` string naming the unit those counts
  are in (`Batch`, `Endpoint` or `Message`), and `CreatedOn`. `ScopeKey` is optional
  rather than required precisely because unscoped notifications are the default (see
  [PushNotification](#pushnotification)). The native fields are nullable because a null pair means
  that platform was not attempted or not recorded (doc comments); like `Status`, the unit
  travels as a string rather than an enum. `DedupKey` is deliberately absent from the DTO: it is
  internal idempotency plumbing, not something a reader needs.
- **Where it's used**: returned by the send command and the notification-history query, and rendered on the organizer's
  push-notification admin view, where the notification list turns the native counts into per-platform
  phone delivery lines
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Notifications/NotificationList.razor.cs`).

### PushNotification
> MMCA.Common.Domain · `MMCA.Common.Domain.Notifications.PushNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs` · Level 7 · class (sealed)

- **What it is**: the framework-level aggregate root for a push-notification broadcast. It records the
  title, body, sender, recipient count, delivery status, an optional deduplication key, an optional
  scope key, and the per-platform native (OS-level) push outcome. It raises no domain event, not even
  on creation.
- **Depends on**:
  [AuditableAggregateRootEntity<TIdentifierType>](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (base class), [PushNotificationInvariants](#pushnotificationinvariants) and
  [CommonInvariants](group-02-domain-building-blocks.md#commoninvariants) (validation),
  [PushNotificationStatus](#pushnotificationstatus), and
  [Result](group-01-result-error-handling.md#result) (factory return). It carries the
  [IdValueGeneratedAttribute](group-02-domain-building-blocks.md#idvaluegeneratedattribute).
- **Concept, the aggregate-root factory idiom applied to a framework-owned entity** (the canonical
  entity-chain teaching is [Group 02](group-02-domain-building-blocks.md)). Three design choices are
  worth naming. First, `[IdValueGenerated]` tells the persistence layer the database
  generates the id, so `Create` sets `Id = default` and lets SQL Server fill the `IDENTITY`.
  Second, the aggregate raises no domain event at all, `Create` included: the factory's doc comment records that nothing consumes one and that the id is not known until the first
  save. `[Rubric §6, CQRS & Event-Driven]` and `[Rubric §4, DDD]` both reward events that carry a
  business-observable fact to a real consumer; an event with no handler, stamped with a `default` id,
  would be neither, so the send's follow-on work is driven by the handler that created the row
  instead. Third, and this is the
  interesting one, `DedupKey` is the aggregate's idempotency anchor:
  the doc comment records that a *filtered unique index* on the column lets the database arbitrate a
  race between two retried sends, so the same notification is never delivered twice.
  `[Rubric §29, Resilience & Business Continuity]` assesses whether retries are safe; here the
  guarantee is pushed down to a database constraint rather than trusted to a read-then-write check.
  `ScopeKey` is explicitly *not* a security boundary: the comment states that a read
  supplying a scope sees the notifications carrying that scope plus every unscoped one, and a read
  supplying none still sees everything, so it is an opaque view filter `[Rubric §11, Security]`.
- **Walkthrough**: three length constants first, `DedupKeyMaxLength = 128`,
  `ScopeKeyMaxLength = 128` and `NativeDeliveryUnitMaxLength = 20`. Then twelve
  `private set` properties: `Title`, `Body`, `SentByUserId`, `RecipientCount`, `Status`;
  the two nullable keys `DedupKey` and `ScopeKey`; and the native push outcome
  (ADR-044), four nullable counts `AndroidSent`, `AndroidFailed`, `AppleSent`, `AppleFailed` plus the nullable `NativeDeliveryUnit` naming the provider's unit (for example
  `Batch`, `Endpoint` or `Message`). A null count means nothing was attempted on that platform,
  or the row predates the recorded outcome. A private parameterless constructor seeds non-null strings for EF materialization; a private all-args constructor sets `Status = PushNotificationStatus.Pending` and normalizes both optional
  keys, whitespace collapses to `null`, so "empty string" can never become a distinct
  dedup identity. The static `Create` factory combines four invariant checks through
  `Result.Combine`: title, body, and the two `EnsureStringMaxLength` guards for the
  dedup and scope keys, each carrying its own error code (`"PushNotification.DedupKey.TooLong"`; `"PushNotification.ScopeKey.TooLong"`) and an invariant-culture message. On any
  failure it returns `Result.Failure<PushNotification>(result.Errors)`, aggregating
  every broken rule rather than reporting only the first. Otherwise it constructs the entity with
  `Id = default` and returns success, adding no domain event.
  `MarkAsSent` and `MarkAsFailed` are
  one-line expression-bodied `void` transitions with no event: they record the delivery outcome for
  audit. `AddNativePushOutcome` is the third event-free mutator, and it accumulates
  rather than overwrites: each call adds one delivery page's per-platform outcome to the counts
  already recorded. A blank or null `deliveryUnit` keeps the unit
  already stored, otherwise the new name replaces it. Each of the four counts goes
  through the private `Accumulate` helper: a null page
  value leaves the stored count as it is (that platform was not attempted on this page), and a
  non-null one is added to the stored count with null reading as zero, so the first page of a send
  records exactly what it reports. It leaves `Status` alone because `Status` is the SignalR leg's
  outcome, not the native one.
- **Why it's built this way**: living in `MMCA.Common.Domain`, this aggregate is available to any
  consuming app without coupling to that app's modules; ADC is the one that uses it. The `Pending` to
  `Sent`/`Failed` bookkeeping and the
  native outcome recording are intentionally event-free because they reflect an infrastructure
  callback, not a business decision. Keeping the native counts separate from `Status` means one
  broadcast can be `Sent` over SignalR while, say, Apple delivery failed, and the history shows both.
  Accumulating per page, instead of overwriting, lets a broadcast delivered in several pages end
  with totals for the whole send rather than the last page's numbers. Both optional keys default to `null`: no dedup key means every send creates a new notification, and
  no scope key makes the notification visible to every read, scoped or not.
- **Caveats / not-in-source**: the filtered unique index that makes `DedupKey` a real race arbiter is
  described in the entity's doc comment but is declared in the EF configuration and
  migration, not here; the aggregate itself performs no uniqueness check. Likewise
  `AddNativePushOutcome` does not validate `NativeDeliveryUnitMaxLength`: the limit is applied as
  the column length in
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`,
  and the only caller passes an enum name or null, and calls it only when the page outcome carries a
  platform count or a failure
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`).
  The accumulation also does not deduplicate: a page whose outcome is recorded twice is counted
  twice, and nothing in the aggregate guards against that.
- **Where it's used**: created by [SendPushNotificationHandler](#sendpushnotificationhandler) (one per
  broadcast), which schedules the first delivery page;
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  then creates a [UserNotification](#usernotification) per recipient, page by page; its native
  outcome is added page by page by
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler); read back
  through [PushNotificationDTO](#pushnotificationdto) and joined for the privacy export by
  [UserNotificationExportService](#usernotificationexportservice).

### MarkNotificationReadHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.MarkRead` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkRead/MarkNotificationReadHandler.cs` · Level 8 · class (sealed)

- **What it is**: the command handler that marks one inbox notification as read, but only if it belongs
  to the requesting user.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (save, and the
  [IRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype)
  it reads through),
  `TimeProvider` (BCL, testable clock), [MarkNotificationReadCommand](#marknotificationreadcommand)
  (input), [UserNotification](#usernotification) (the aggregate it mutates), and
  [Result](group-01-result-error-handling.md#result) /
  [Error](group-01-result-error-handling.md#error) (outcome).
- **Concept, ownership enforced in the query, not after it.** `[Rubric §11, Security]` assesses whether
  authorization is enforced where the data is touched. This handler never loads a row by id and then
  checks the owner in memory; it filters on both `Id` and `UserId` in the same predicate, so a mismatched owner simply yields zero rows and the handler
  answers `NotFound` rather than leaking that the notification exists for someone else.
  `[Rubric §14, Testability]` shows in the injected `TimeProvider`: the read timestamp comes from
  `timeProvider.GetUtcNow().UtcDateTime`, not `DateTime.UtcNow`, so a test can pin the clock.
- **Walkthrough**: `HandleAsync` gets the `UserNotification` repository from the unit of
  work and awaits its `FirstOrDefaultAsync` with the `Id && UserId` predicate and `asTracking: true`. The
  tracking flag is load-bearing: repository reads are untracked by default, and an untracked row would be
  changed in memory and never saved. The handler then returns an `Error.NotFoundError` failure with code
  `"UserNotification.NotFound"` when there is no match, otherwise calls the aggregate's
  `MarkAsRead(...)` with the injected UTC time, saves through the unit of work, and
  returns success. Every await uses `ConfigureAwait(false)`.
- **Why it's built this way**: `FirstOrDefaultAsync` with the owner-scoped predicate has the database
  return at most one row, and idempotency lives in the aggregate, not the handler:
  [UserNotification](#usernotification)`.MarkAsRead` returns immediately when `IsRead` is already true
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/UserNotifications/UserNotification.cs`),
  so a repeated mark neither overwrites the original `ReadOn` nor produces a spurious update. That keeps
  this handler a thin orchestrator.
- **Where it's used**: dispatched by [InboxController](#inboxcontroller)'s mark-read action, with the
  authenticated user id supplied server-side. `MarkNotificationReadHandlerTrackingTests` runs it against a
  real SQLite database and asserts that the owner's request reaches the stored row and another user's does
  not
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/MarkNotificationReadHandlerTrackingTests.cs`).

### MarkAllNotificationsReadHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.UserNotifications.UseCases.MarkAllRead` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/UserNotifications/UseCases/MarkAllRead/MarkAllNotificationsReadHandler.cs` · Level 8 · class (sealed)

- **What it is**: the command handler that clears a user's unread notifications (all of them, or just the
  ones in a scope) with one set-based `UPDATE`: it builds a predicate over the user's unread rows and
  hands it to the repository's `ExecuteUpdateAsync`, never loading a row.
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), resolved as
  [IRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype)
  via `GetRepository`, and the BCL `TimeProvider` (primary constructor). Implements
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)`<MarkAllNotificationsReadCommand, Result>`
  and writes the same two columns [UserNotification](#usernotification)'s `MarkAsRead` owns.
- **Concept introduced**: **a set-based write that deliberately bypasses the change tracker.** The type's
  `<remarks>` carry the argument: an inbox can hold an unbounded number of unread rows, and
  `MarkAsRead` only sets `IsRead` and `ReadOn` and raises no domain event
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/UserNotifications/UserNotification.cs`),
  so issuing `UPDATE ... SET IsRead = 1, ReadOn = @now WHERE ...` loses nothing that loading and tracking
  each row would have kept. The repository contract spells out the bypass: no domain events and no
  field-level audit-trail rows, while global query filters still apply to the predicate and the update runs
  on the ambient transaction when one is active
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IRepository.cs`).
  Audit fields are not lost either: because `ExecuteUpdate` skips the save pipeline's audit interceptor,
  `EFRepository` stamps `LastModifiedOn` and `LastModifiedBy` itself unless the caller set them
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Repositories/EFRepository.cs`).
  `[Rubric §12, Performance & Scalability]`: one statement regardless of inbox size, with no
  materialization. `[Rubric §4, DDD]` assesses whether state changes go through the aggregate rather than
  around it: here they go around it on purpose, and the invariant `MarkAsRead` protects (an already-read
  row keeps its original `ReadOn`) is preserved by the `!un.IsRead` term in
  the predicate, so a read row never matches and its timestamp is never overwritten.
  `[Rubric §14, Testability]`: the read timestamp comes from an injected `TimeProvider` rather than
  `DateTime.UtcNow`, which is what makes the clock substitutable in a unit test.
- **Walkthrough**: get the [UserNotification](#usernotification) write repository via `GetRepository`; form the base predicate `un.UserId == command.UserId && !un.IsRead` as an
  `Expression<Func<UserNotification, bool>>`; when and only when a non-blank `ScopeKey`
  arrived, copy it into a local, take the [PushNotification](#pushnotification) repository's
  `TableNoTracking` and replace the predicate with one that adds a correlated
  `pushNotifications.Any(pn => pn.Id == un.PushNotificationId && (pn.ScopeKey == null || pn.ScopeKey == scopeKey))`
  test, which EF translates to an `EXISTS` subquery; take one UTC instant for the whole
  batch so every row in one call reports the same read time; call
  `repository.ExecuteUpdateAsync` with the predicate and setters for `IsRead = true` and
  `ReadOn = readOnUtc`; return `Result.Success()`.
- **Why it's built this way**: the scope condition mirrors the unread count for the two reasons the
  comment gives: a scoped client must not mark rows it cannot see as read, and a no-scope
  command keeps the legacy predicate exactly as it was rather than inheriting `PushNotification`'s
  soft-delete global query filter. Expressing the scope as an `EXISTS` subquery rather than a join keeps
  the update targeted at `UserNotification` alone while the push-notification filter applies to the
  subquery exactly as it does to the unread count's join. A repeated "mark all read" is a cheap
  no-op at the database: the predicate matches zero rows and nothing changes. The returned row count is
  discarded, since the command reports
  success either way. Since [MarkAllNotificationsReadCommand](#markallnotificationsreadcommand) does not
  implement [ITransactional](group-05-cqrs-pipeline.md#itransactional), the single `UPDATE` statement is
  the atomic unit; see [Group 05](group-05-cqrs-pipeline.md) for the decorator order.
- **Where it's used**: injected into [InboxController](#inboxcontroller) as
  `ICommandHandler<MarkAllNotificationsReadCommand, Result>` and
  invoked by the `PUT read-all` action, which returns 204 on success
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs`).
  The inbox page calls that action from its "mark all read" button.

### LiveChannelGrpcService
> MMCA.ADC.Notification.Service · `MMCA.ADC.Notification.Service.Grpc` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/LiveChannelGrpcService.cs` · Level 1 · class (sealed)

- **What it is**: the gRPC **server** endpoint that other services call to fan an ephemeral "live"
  event out to connected clients. It implements the generated
  `LiveChannelPushService.LiveChannelPushServiceBase` and delegates each call to the framework's
  [ILiveChannelPublisher](#ilivechannelpublisher).
- **Depends on**: [ILiveChannelPublisher](#ilivechannelpublisher) (injected via the primary
  constructor; in this host it resolves to [SignalRLiveChannelPublisher](#signalrlivechannelpublisher), registered by
  `AddPushNotifications` because Notification is the host that maps the SignalR
  [NotificationHub](#notificationhub)), the generated `LiveChannelPushService` base (compiled from the
  `.Contracts` `.proto`), and `Grpc.Core.ServerCallContext`.
- **Concept introduced, the live-channel ingress ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)).** `[Rubric §6, CQRS & Event-Driven]`
  assesses whether state changes travel as events; `[Rubric §7, Microservices Readiness]` assesses
  whether cross-process collaboration rides typed transports. The conference-day live layer (LivePolls,
  SessionQuestions) lives in the Engagement service, but only the Notification host owns the SignalR
  `IHubContext` that can reach browsers. So Engagement calls THIS gRPC endpoint **post-commit** to hand
  off an ephemeral event, which the service passes to the local publisher that fans it out over
  [NotificationHub](#notificationhub) (class doc). This is the server
  half; its client half is [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter).
- **Walkthrough**: the single `PushToChannel` override null-guards
  `request` and `context`, validates the three fields, then awaits
  `publisher.PublishAsync(request.ChannelKey, request.EventName, request.PayloadJson, context.CancellationToken)` and returns an empty `PushToChannelResponse`. The transport relays the event rather than modeling it, but it
  does not accept arbitrary strings: the class doc calls these the
  "bounded-payload checks", enforced for every admitted caller.
  - Three caps: `MaxChannelKeyLength` = **200**,
    `MaxEventNameLength` = **100**, `MaxPayloadBytes` = **64 KiB** (`64 * 1024`).
  - `AllowedChars`, a `SearchValues<char>` over
    `abcdefghijklmnopqrstuvwxyz0123456789:.-`, is the one character set shared by channel keys and event
    names; its doc comment notes it covers every producer format,
    [NotificationScopeKey](#notificationscopekey) keys such as `event:1` and the live-layer event names
    such as `poll.results-changed`.
  - `ValidateName` rejects a blank value, one over its cap, and one
    containing any character outside `AllowedChars` (`ContainsAnyExcept`).
    `ValidatePayload` rejects a payload whose UTF-8 byte count
    exceeds the cap; a null payload passes.
  - Every refusal is an `RpcException` with `StatusCode.InvalidArgument` built by `InvalidArgument`, thrown before the publisher is reached, with the numbers in the size messages formatted
    under `CultureInfo.InvariantCulture`. `[Rubric §11, Security]`: input bounding is what limits the
    blast radius of every call the `ServiceCaller` policy admits.
- **Why it's built this way (security posture)**: the class carries no `[Authorize]` attribute; the
  host applies the policy at the mapping instead, with
  `.RequireAuthorization(ServiceTokenDefaults.ServiceCallerPolicy)`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). The comment above that
  mapping gives the reasoning. `[Rubric §11, Security]`: the edge **writes** (it fans
  poll results and approved questions out to every client joined to the channel), so it is never left to the
  internal-only reach (`external:false` ACA ingress, never routed by the Gateway) alone. Its one caller
  is Engagement's [LiveChannelPublishProcessor](group-22-engagement-module.md#livechannelpublishprocessor)
  background drain, which runs with no `HttpContext` and so has no user bearer to forward; Engagement's
  live-channel client always presents its own service token (`Grpc:ServiceToken`) instead. Because no
  caller forwards a user token, the edge takes the ServiceCaller policy and a signed-in user's bearer is
  refused, while the bounded-payload checks above still run on every admitted call. (The class doc
  comment describes the same posture and names the same
  `ServiceCaller` policy the mapping in `Program.cs` applies.)
  Transport-wise it rides the [ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html)
  mixed-endpoint profile: Notification keeps its default endpoint `Http1AndHttp2` for SignalR WebSockets
  and serves this h2c gRPC ingress on a dedicated `Http2`-only endpoint named `grpc`
  (port 8081 in the container, 5996 locally), declared in the `Kestrel:Endpoints` config section rather
  than in code; the comment on the host options in `Program.cs` spells out the full reasoning.
- **Where it's used**: mapped by the Notification service's `Program.cs`; invoked by
  [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter) running inside Engagement.

---

### LiveChannelPublisherGrpcAdapter
> MMCA.ADC.Notification.Contracts · `MMCA.ADC.Notification.Contracts` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/LiveChannelPublisherGrpcAdapter.cs` · Level 1 · class (sealed)

- **What it is**: the **client** half of the live-channel ingress. It is a hand-written adapter that
  implements the framework port [ILiveChannelPublisher](#ilivechannelpublisher) on top of the generated
  gRPC client, so a publishing service (Engagement) can keep calling the abstraction while the event
  actually travels to the Notification host over the wire.
- **Depends on**: [ILiveChannelPublisher](#ilivechannelpublisher) (Level 0, the implemented port); the
  generated `LiveChannelPushService.LiveChannelPushServiceClient` from the `.Contracts` `.proto`
  (its only constructor dependency, injected via the primary constructor).
  It talks to [LiveChannelGrpcService](#livechannelgrpcservice) on the far side.
- **Concept introduced, the hand-written adapter over a generated gRPC client.** `[Rubric §1, SOLID]`
  assesses dependency inversion: Engagement's live handlers enqueue on `ILiveChannelPublishQueue`, the
  drain behind that queue depends only on `ILiveChannelPublisher`, and whether that
  resolves to the in-process SignalR publisher or this remote adapter is a composition-root decision. `[Rubric §7, Microservices Readiness]`
  assesses whether a module survives extraction: this class is exactly the piece that makes the extracted
  topology work without touching the handlers or the drain.
  `[Rubric §29, Resilience & Business Continuity]` assesses graceful degradation, and the policy is
  enforced one layer up. Live channel events are ephemeral by contract
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), but a failure
  (transport, name resolution, an open circuit) **propagates** from this adapter
  (ADR-096). The only caller, Engagement's
  `LiveChannelPublishProcessor`, runs every publish inside `BestEffort.ExecuteAsync` off the request
  path, which swallows the failure, logs one Warning and counts it on `besteffort.dispatch.failed`
  (operation `live-channel-publish:*`); swallowing in the adapter as well would hide every push failure
  from that metric ([ADR-121](https://ivanball.github.io/docs/adr/121-ephemeral-in-process-work-queue.html)).
  A publishing command never awaits this adapter, so a down Notification service still cannot fail it.
- **Walkthrough**
  - `PushDeadline`, a private `static readonly TimeSpan` of
    **2 seconds**. The comment above it explains the choice: it is deliberately tighter than
    the framework's default call deadline,
    [HttpResilienceDefaults](group-16-aspire-orchestration.md#httpresiliencedefaults)`.GrpcCallDeadline`
    (5 seconds, `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`),
    because a live event that takes longer than two seconds is stale anyway and the publishing drain
    should not be held hostage waiting for it. A caller-set deadline wins over that default, so this
    one applies.
  - `PublishAsync(channelKey, eventName, payloadJson, cancellationToken)` builds a `PushToChannelRequest` from the three opaque
    strings and awaits `client.PushToChannelAsync(...)` with `deadline: DateTime.UtcNow.Add(PushDeadline)`
    and the caller's token.
  - The only catch is a filtered `catch (RpcException ex) when (ex.StatusCode == StatusCode.Cancelled
    && cancellationToken.IsCancellationRequested)`, which rethrows as
    `OperationCanceledException(ex.Status.Detail, ex, cancellationToken)`. The gRPC client reports
    the caller's own cancellation as a `Cancelled` `RpcException`, which `BestEffort` would otherwise count
    as a failed push on every host shutdown. Every other failure leaves untouched, so
    `[Rubric §13, Observability]` is served by the caller's one Warning and metric rather than a log line
    here (the adapter takes no `ILogger`).
- **Why it's built this way**: writing the adapter by hand (rather than letting consumers inject the
  generated client directly) is what keeps the gRPC dependency out of the Engagement module. The
  best-effort policy is stated once, in the caller's `BestEffort` wrapper, so a swallow here would only
  blind that wrapper. Its sibling
  [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter) also lets
  transport failures propagate, because the caller needs to know the export section is unavailable.
- **Where it's used**: registered by the Notification.Contracts
  [DependencyInjection](#dependencyinjection-2)'s `AddNotificationLiveChannelClient`, which uses
  `services.Replace(...)` so the adapter overwrites the framework's
  [NullLiveChannelPublisher](#nulllivechannelpublisher) default
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`). The one caller
  today is the Engagement service's composition root
  (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`).

---

### SendPushNotificationCommand
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationCommand.cs` · Level 1 · record (sealed)

- **What it is**: the CQRS command that triggers a push-notification broadcast. It wraps a
  [SendPushNotificationRequest](#sendpushnotificationrequest) plus the sender's `UserIdentifierType`,
  carries an optional deduplication key, marks the whole send as transactional, and declares the
  permission the pipeline checks before the handler runs.
- **Depends on**:
  [ICommandWithRequest<out TRequest>](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest)
  (Level 0), [ITransactional](group-05-cqrs-pipeline.md#itransactional) (Level 0),
  [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission) (Level 0),
  [NotificationPermissions](#notificationpermissions) (Level 0),
  [SendPushNotificationRequest](#sendpushnotificationrequest) (Level 0).
- **Concept**: the *command-wraps-request* idiom (see
  [ICommandWithRequest<out TRequest>](group-05-cqrs-pipeline.md#icommandwithrequestout-trequest), G05).
  The public HTTP request is the small `Title`/`Body`/`ScopeKey` record; the command additionally carries
  server-derived context (`SentByUserId`, taken from the caller's token, not the body) so the client
  cannot spoof the sender. Exposing `Request` satisfies the
  `ICommandWithRequest<SendPushNotificationRequest>` contract, which is what lets a
  `CommandRequestValidator` bridge the command to its request's validators. No registration adds that
  bridge for this command: `AddNotificationApplicationServices` lists its services by hand and the
  module scan, which adds the bridge, reads only a module's own assembly. The pipeline therefore does
  not run [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator) on a send, and
  the checks that hold are those in [PushNotification](#pushnotification)`.Create`. `[Rubric §6, CQRS & Event-Driven]`, `[Rubric §11, Security]`.
- **Walkthrough**: a two-parameter positional record implementing
  `ICommandWithRequest<SendPushNotificationRequest>`, `ITransactional` and `IRequiresPermission`,
  plus two body members.
  - `Request` is the request body as the client sent it; `SentByUserId` is the sender recorded on the
    notification row and mixed into the dedup key.
  - `Permission` returns
    [NotificationPermissions](#notificationpermissions)`.Manage` (`"notifications:manage"`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/NotificationPermissions.cs`), the same
    permission the send endpoint's policy already requires (the property's doc comment).
    Implementing [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission) opts the command
    into the Authorization command decorator, which resolves the caller's roles and permission claims and
    short-circuits with a `Forbidden` failure when none grants it
    (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/IRequiresPermission.cs`), so
    the check holds on every hop that dispatches the command, not only at the HTTP edge.
    `[Rubric §11, Security]`.
  - `DedupKey`, an `init`-only `string?`, is the optional
    deduplication key, typically the caller's `Idempotency-Key` header. Its doc comment states the contract: when present, a send whose key has
    already been seen returns the existing notification instead of creating a second one and sending
    again; when null (the default, and what the send endpoint passes when the request carries no key)
    every send creates a new notification. The key is **scoped to the sender**: the handler stores and
    looks up a SHA-256 of `{SentByUserId}:{key}`, never the raw client key, so two senders reusing one
    client key never collide, and the stored value always fits the column.
    `[Rubric §29, Resilience & Business Continuity]` assesses whether a retry is safe: this property is
    what makes a retried broadcast create at most one notification (see the matching logic in
    [SendPushNotificationHandler](#sendpushnotificationhandler)). It complements, and is distinct from,
    the HTTP-level [IdempotentAttribute](group-12-api-hosting-mapping.md#idempotentattribute) response
    cache ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)).
- **Why it's built this way (the `ITransactional` marker)**: the class doc is unusually explicit, and it is the key to reading the
  handler. The handler writes the audit row and schedules the first
  [DeliverPushNotificationPageInternalCommand](#deliverpushnotificationpageinternalcommand) on the same
  unit of work, so **without** a transaction a fault between the two would leave a committed
  notification row carrying `DedupKey` that nothing ever delivers, and every later retry with that key
  would short-circuit on the dedup lookup and report success forever. Under `ITransactional` the
  Transactional decorator in the CQRS pipeline
  ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)) rolls the failed
  attempt back whole, so the retry genuinely re-runs the send. The doc also states what the transaction
  does not hold: no sender call runs inside it, because the delivery pages make those calls, each in its
  own transaction. `[Rubric §8, Data Architecture]`,
  `[Rubric §29, Resilience]`.
- **Where it's used**: constructed by the push-notification send endpoint of the
  [NotificationsController](#notificationscontroller) (gated on `notifications:manage`), with the `DedupKey` set from the request
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`);
  handled by [SendPushNotificationHandler](#sendpushnotificationhandler).

---

### AttendeeNotificationRecipientProvider
> MMCA.ADC.Notification.Application · `MMCA.ADC.Notification.Application` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/AttendeeNotificationRecipientProvider.cs` · Level 1 · class (sealed)

- **What it is**: the ADC-specific implementation of the framework's
  [INotificationRecipientProvider](#inotificationrecipientprovider) boundary. It answers the question
  "who are the recipients of a broadcast push?" with "every attendee", by delegating to the Identity
  module's attendee query.
- **Depends on**: [INotificationRecipientProvider](#inotificationrecipientprovider) (implements it) and
  [IAttendeeQueryService](group-24-identity-module.md#iattendeequeryservice) (constructor-injected).
- **Concept introduced, the app-supplied recipient strategy.** The framework defines *what* a recipient
  provider must return but deliberately does not decide *who* recipients are; that is an application
  policy each host plugs in. This is the `[Rubric §1, SOLID]` dependency-inversion story in miniature:
  `MMCA.Common` owns the [INotificationRecipientProvider](#inotificationrecipientprovider)
  abstraction, and ADC supplies the concrete "all attendees" rule; a host that registers the
  notification services but supplies no provider fails startup instead
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs`).
  `[Rubric §3, Clean Architecture]` is why the class lives in ADC's module rather than in Common:
  recipient policy is business-specific and must not leak into the reusable framework.
  `[Rubric §7, Microservices Readiness]`: the provider talks to Identity through an interface. Identity
  runs in its own process, so in the Notification host that interface resolves to a gRPC adapter
  (`AddIdentityAttendeeClient`), and nothing here knows it.
- **Walkthrough**: a primary-constructor class taking `IAttendeeQueryService`. Both members of the interface are non-async
  expression-bodied methods that return the `Task` from Identity directly (no `await`, so no extra
  state machine), with no added logic:
  - `GetRecipientPageAsync(afterUserId, take, cancellationToken)` returns
    `attendeeQueryService.GetAttendeeUserIdPageAsync(afterUserId, take, cancellationToken)`, one keyset
    page of attendee ids after the cursor.
  - `CountRecipientsAsync(cancellationToken)` returns
    `attendeeQueryService.CountAttendeesAsync(cancellationToken)`.

  The remarks record why the mapping can be one to
  one: the framework's page contract says a page shorter than `take` ends the delivery walk, so a
  provider that filters ids out must keep reading until the page is full
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INotificationRecipientProvider.cs`).
  Identity's attendee page already honours that contract (it reads past the synthetic load-test
  accounts it leaves out until the page is full or the audience is exhausted), and its count applies
  the same rule.
- **Why it's built this way**: keeping the provider a thin bridge means the "who is a recipient"
  decision has exactly one place to change, and the Identity module stays the owner of the attendee
  roster. Asking for a page at a time, rather than the whole roster, means a delivery page never holds more
  than `NotificationSettings.DeliveryPageSize` attendee ids.
- **Where it's used**: registered as the scoped `INotificationRecipientProvider` in the Notification
  module's application-layer [DependencyInjection](#dependencyinjection-1)
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`);
  `CountRecipientsAsync` is consumed by [SendPushNotificationHandler](#sendpushnotificationhandler) for
  the audit count, and `GetRecipientPageAsync` by
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  for each delivery page.

### GetNotificationHistoryQuery
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.GetHistory` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/GetHistory/GetNotificationHistoryQuery.cs` · Level 1 · record (sealed)

- **What it is**: the read request for the push-notification *sent history* (the admin-facing "what did
  we broadcast" list), as opposed to a single user's inbox. A `sealed record` of paging arguments plus
  the permission it requires.
- **Depends on**: [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission) (Level 0) and
  [NotificationPermissions](#notificationpermissions) (Level 0). Handled by
  [GetNotificationHistoryHandler](#getnotificationhistoryhandler).
- **Concept introduced**: none new; this is the same paged-query shape
  [GetMyNotificationsQuery](#getmynotificationsquery) introduced, minus a user filter and minus the scope
  key. History is global (it lists [PushNotification](#pushnotification) rows, the sent artifacts), so
  there is no `UserId` member and no per-reader narrowing. `[Rubric §6, CQRS & Event-Driven]`: a second
  read model (sent history) distinct from the inbox read model, each with its own query, handler and DI
  entry (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`).
- **Walkthrough**: two positional members, `PageNumber = 1` and `PageSize = 10`. Note
  the default page size is 10 here versus 20 for the inbox; both are capped at 500 by their handlers, and
  both XML docs state the ceiling. One body member, `Permission`, returns [NotificationPermissions](#notificationpermissions)`.Manage`,
  the permission the history endpoint's policy already requires (the property's doc comment).
  Implementing [IRequiresPermission](group-05-cqrs-pipeline.md#irequirespermission) puts the query behind
  the Authorization query decorator, which returns a `Forbidden` failure when none of the caller's roles
  or permission claims grants it
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Markers/IRequiresPermission.cs`).
  `[Rubric §11, Security]`.
- **Where it's used**: constructed by [NotificationsController](#notificationscontroller)
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs`),
  handled by [GetNotificationHistoryHandler](#getnotificationhistoryhandler).

### UserNotificationExportService
> MMCA.ADC.Notification.Application · `MMCA.ADC.Notification.Application` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/UserNotificationExportService.cs` · Level 8 · class (internal sealed)

- **What it is**: the Notification half of ADC's cross-service data-subject export (PRIVACY.md section 12). It
  returns every live notification row for one user, joined to its push content, unpaged and newest first, so
  Identity's export aggregator can include a person's inbox in their downloadable data. Rows the retention
  sweep has soft-deleted are left out by the global query filter.
- **Depends on**: [IUserNotificationExportService](#iusernotificationexportservice) (implements it, the
  interface lives in `MMCA.ADC.Notification.Shared`),
  [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor), the framework
  [UserNotification](#usernotification) and [PushNotification](#pushnotification) entities, and the
  [UserNotificationExportItemDTO](#usernotificationexportitemdto) projection.
- **Concept, the privacy export read.** `[Rubric §30, Compliance/Privacy/Data Governance]` assesses
  whether a person can obtain the data held about them; this class is one section of that answer. It
  performs the same join as the inbox query but strips paging and always constrains to the requested
  user's rows. It does not check who is asking: that check sits in front of it, in
  [UserNotificationExportGrpcService](#usernotificationexportgrpcservice).
  `[Rubric §12, Performance & Scalability]` shows in the two `TableNoTracking` reads: the
  export is read-only, so change tracking is disabled. Note the class is `internal sealed`:
  only the interface is public, so nothing outside the assembly but its own test project
  (`InternalsVisibleTo`) can bind to the implementation `[Rubric §1, SOLID]`.
- **Walkthrough**: `GetUserNotificationExportAsync` gets both repositories from the unit
  of work, builds a LINQ query-syntax join of `UserNotification` to `PushNotification` on
  `PushNotificationId`, filters `where un.UserId == userId` and orders by
  `pn.CreatedOn descending`, projects into
  [UserNotificationExportItemDTO](#usernotificationexportitemdto) including the `ScopeKey`,
  materializes through the queryable executor, and returns a fresh list via a collection
  expression.
- **Why it's built this way**: using the inbox join without a scope filter gives the export the same rows
  as an unscoped inbox read, whatever scope the app's own inbox is showing, while the no-tracking, unpaged read matches a one-shot export rather than an interactive
  page.
- **Where it's used**: registered as the scoped
  [IUserNotificationExportService](#iusernotificationexportservice) by the module's application-layer
  [DependencyInjection](#dependencyinjection-1)
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs`);
  its one caller is [UserNotificationExportGrpcService](#usernotificationexportgrpcservice) in the
  Notification host, which answers Identity's export aggregation over gRPC. There is no
  disabled-module stub: the Identity host, which never loads the Notification module, registers
  [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`).

### GetNotificationHistoryHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.GetHistory` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/GetHistory/GetNotificationHistoryHandler.cs` · Level 9 · class (sealed)

- **What it is**: the query handler for the push *sent history*: a reverse-chronological page of
  [PushNotification](#pushnotification) rows (no per-user join), mapped to
  [PushNotificationDTO](#pushnotificationdto).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork), resolved as
  [IReadRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#ireadrepositorytentity-tidentifiertype)
  via `GetReadRepository`,
  [IQueryableExecutor](group-07-persistence-ef-core.md#iqueryableexecutor) and
  [PushNotificationDTOMapper](#pushnotificationdtomapper) (primary constructor), plus
  [PagingMath](group-03-querying-specifications.md#pagingmath). Implements
  [IQueryHandler<in TQuery, TResult>](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult)`<GetNotificationHistoryQuery, Result<PagedCollectionResult<PushNotificationDTO>>>`.
- **Concept introduced**: none new; note the contrast with the inbox handler. History reads a *single*
  table (the sent artifacts) with no `UserId` filter and no scope narrowing, and maps entities to DTOs
  with an explicit [PushNotificationDTOMapper](#pushnotificationdtomapper) rather than an inline LINQ
  projection, which means it materializes whole entities before mapping. `[Rubric §6, CQRS &
  Event-Driven]`: a separate read model and handler for the admin history view, sharing with the inbox
  read only the `PushNotification` table and the paging helper. `[Rubric §15, Best Practices & Code Quality]`: the paging
  arithmetic that both this handler and the inbox handler need lives once in
  [PagingMath](group-03-querying-specifications.md#pagingmath), whose own remarks name both notification
  reads among its callers and tell every caller to route through it rather than open-code the multiply.
- **Walkthrough**: `const int MaxPageSize = 500` then
  `PagingMath.Clamp(query.PageNumber, query.PageSize, MaxPageSize)`, which yields a
  [PageWindow](group-03-querying-specifications.md#pagewindow) named `window`; get the
  [PushNotification](#pushnotification) read-only repository via `GetReadRepository`; ask the
  repository itself for the total via
  `repository.CountAsync` (note this one goes through the repository, not the queryable
  executor, because there is no composed predicate to count); page `TableNoTracking` ordered by
  `CreatedOn` descending then `Id` descending with `Skip(window.Skip)`/`Take(window.Take)` and
  materialize the entities through the executor; run them through `dtoMapper.MapToDTOs`; build [PaginationMetadata](group-01-result-error-handling.md#paginationmetadata) from the
  total, `window.PageSize` (the clamped request, not `window.Take`, so a page past the offset range that
  reads nothing still reports a non-zero size) and `window.PageNumber` (the comment above the
  metadata gives that reason); return a successful
  [PagedCollectionResult<T>](group-01-result-error-handling.md#pagedcollectionresultt).
- **Why it's built this way**: the `ThenByDescending(n => n.Id)` tie-break makes the order
  total, so two notifications sent in the same instant cannot repeat or skip across `OFFSET` pages, the
  same guarantee the inbox handler gets from its `un.Id` tie-break. History has no per-user state, so
  there is nothing to join; a dedicated mapper (versus an inline projection) is used because
  [PushNotificationDTO](#pushnotificationdto) is a richer contract reused across the push endpoints, and
  centralizing that mapping keeps the shape consistent (see
  [ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html) on manual/Mapperly mapping).
- **Where it's used**: injected into [NotificationsController](#notificationscontroller), whose `GetHistoryAsync`
  action builds the query from its query-string arguments.

### DependencyInjection
> MMCA.ADC.Notification.Application · `MMCA.ADC.Notification.Application` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Application/DependencyInjection.cs` · Level 9 · class (static)

- **What it is**: the Notification module's application-layer DI composition. Its single extension
  method `AddModuleNotificationApplication` wires ADC's recipient policy and export service, then pulls
  in the framework's shared notification handlers.
- **Depends on**: [INotificationRecipientProvider](#inotificationrecipientprovider) plus
  [AttendeeNotificationRecipientProvider](#attendeenotificationrecipientprovider),
  [IUserNotificationExportService](#iusernotificationexportservice) plus
  [UserNotificationExportService](#usernotificationexportservice), and the framework's
  `AddNotificationApplicationServices()` registration.
- **Concept, the `extension(IServiceCollection)` registration block.** DI wiring here uses the C# 14
  extension-member syntax, which lets a library add methods
  directly to `IServiceCollection` (taught in the
  [primer](00-primer.md#c-extensiont-types-read-this-once)).
  `[Rubric §3, Clean Architecture]` is visible in the split of responsibility: this method registers the
  module's *app-specific* choices (attendees as recipients, the export service) and then calls the
  framework's `AddNotificationApplicationServices()` for the reusable handlers, mapper,
  validator, and entity query service, so shared and app-specific wiring stay separate and only the
  app-specific half needs review when policy changes.
- **Walkthrough**: `AddModuleNotificationApplication()` takes no parameters. It registers
  [AttendeeNotificationRecipientProvider](#attendeenotificationrecipientprovider) as the scoped
  `INotificationRecipientProvider`, registers
  [UserNotificationExportService](#usernotificationexportservice) as the scoped
  `IUserNotificationExportService` for the privacy export, calls the framework's
  `AddNotificationApplicationServices()`, and returns the collection for chaining.
  Both module registrations use `TryAddScoped`, so they apply only when no
  implementation of that interface is registered yet: a registration made before this method runs
  (a host override or a test double) wins, and calling the method twice does not stack a second
  descriptor. The framework call has an ordering rule of its own: `AddNotificationApplicationServices`
  throws `InvalidOperationException` when the decorator pipeline is already sealed, because handlers
  registered after that point would run undecorated. ADC meets the rule by registering its modules as a
  step inside the composed pipeline
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`).
- **Where it's used**: called first thing by the API-layer
  [DependencyInjection](#dependencyinjection-3)`.AddNotificationModule`, which is
  itself driven by [NotificationModule](#notificationmodule)`.Register`.

### DeliverPushNotificationPageInternalCommand
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommand.cs` · Level 4 · record (sealed)

- **What it is**: the durable work item for one page of a push-notification fan-out. It names the
  notification being delivered and a keyset cursor, and the internal-command queue
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)) runs it
  later, outside the HTTP request that accepted the send.
- **Depends on**: [IInternalCommand](group-14-module-system-composition.md#iinternalcommand) (the
  queue marker) and [ITransactional](group-05-cqrs-pipeline.md#itransactional) (the transaction
  marker), both on the record declaration;
  [AuthorizationNotRequiredAttribute](group-05-cqrs-pipeline.md#authorizationnotrequiredattribute)
  records why it carries no permission of its own (it is scheduled only by
  [SendPushNotificationCommand](#sendpushnotificationcommand), which requires one, and by the page
  before it);
  [InternalCommandNameAttribute](group-14-module-system-composition.md#internalcommandnameattribute)
  gives it the stable wire name `MMCA.Notifications.DeliverPushNotificationPage.v1`. The two members use the
  `PushNotificationIdentifierType` and `UserIdentifierType` aliases.
- **Concept introduced, a broadcast as a chain of paged internal commands.** `[Rubric §6, CQRS &
  Event-Driven]` and `[Rubric §12, Performance & Scalability]`: instead of writing every inbox row and
  pushing to every recipient inside one request, the send queues a first page, and each page queues
  the next (class doc). The page size is
  [NotificationSettings](#notificationsettings)`.DeliveryPageSize`, **500** by default and bounded
  `[Range(1, 10000)]`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`).
  `[Rubric §29, Resilience & Business Continuity]`: because the record is `ITransactional`, a page's
  inbox rows, its outcome on the notification row and the next page's schedule commit together or not
  at all (remarks).
- **Walkthrough**: a positional record with two members.
  - `PushNotificationId`: the notification being
    delivered.
  - `AfterUserId`: the keyset cursor, the last
    recipient the previous page covered, or `null` for the first page (param doc).

  The remarks note that the payload is two integers, which round-trip through JSON as the queue
  requires.
- **Where it's used**: the first page (cursor `null`) is scheduled by
  [SendPushNotificationHandler](#sendpushnotificationhandler)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`);
  every later page by
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  (`DeliverPushNotificationPageInternalCommandHandler.cs`), which is registered against it in
  `AddNotificationApplicationServices`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`). ADC's
  Notification and Identity hosts name it in comments: the recipient provider runs from this
  command with no `HttpContext`, so Notification presents its service token to Identity's attendee
  edge (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`, `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`).

---

### DeliverPushNotificationPageDeadLetterHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageDeadLetterHandler.cs` · Level 8 · class (internal sealed partial)

- **What it is**: the dead-letter callback for a
  [DeliverPushNotificationPageInternalCommand](#deliverpushnotificationpageinternalcommand). When the
  internal-command queue gives up on a delivery page, this handler marks the owning
  [PushNotification](#pushnotification) `Failed` (class doc).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) and `ILogger<>`, both
  injected via the primary constructor. It
  implements the framework's `IInternalCommandDeadLetterHandler<DeliverPushNotificationPageInternalCommand>`, whose `HandleAsync` receives the dead-lettered command and an
  [InternalCommandDeadLetterNotice](group-14-module-system-composition.md#internalcommanddeadletternotice)
  carrying the reason and the attempt count.
- **Concept introduced, closing the status gap a dead-lettered page leaves.**
  `[Rubric §29, Resilience & Business Continuity]`: a delivery walk continues only because each page
  schedules the next, so a page the queue dead-letters ends the walk at that page and the recipients
  after its cursor are not delivered. Without this handler the notification would stay `Pending`
  forever and the organizer would see nothing wrong. The remarks add two rules:
  the handler is idempotent (marking an already failed notification again changes nothing, and a
  notification deleted meanwhile is skipped), and requeuing the dead-lettered page resumes the walk
  from its cursor and delivers the remaining recipients while the notification stays `Failed`, as it
  does after a page whose live leg failed: the status records that delivery did not run cleanly, and
  the inbox rows record who received it
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)).
- **Walkthrough** (`HandleAsync`)
  1. **guard** both arguments with `ArgumentNullException.ThrowIfNull`.
  2. **load the notification tracked** by `command.PushNotificationId`.
  3. **skip** when the row is gone or its `Status` is already
     [PushNotificationStatus](#pushnotificationstatus)`.Failed`: this is the idempotency rule.
  4. **mark and save**: `notification.MarkAsFailed()`, then `SaveChangesAsync`.
  5. **log** one Warning naming the notification, the dead-letter reason and the attempt count, through the source-generated `LogMarkedFailed`. `[Rubric §13, Observability]`.
- **Why it's built this way**: the page handler cannot record its own final failure, because by then
  the queue has stopped running it; a dead-letter callback keyed on the command type is the one place
  that still runs. Reading the status before writing keeps a repeated callback harmless.
- **Where it's used**: registered with `TryAddEnumerable` as a scoped
  `IInternalCommandDeadLetterHandler<DeliverPushNotificationPageInternalCommand>` in
  `AddNotificationApplicationServices`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) and
  invoked by the internal-command processor when a page is dead-lettered. The class is `internal`; the
  tests drive it through `PushDeliveryHarness`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Notifications/PushDeliveryHarness.cs`).

---

### DeliverPushNotificationPageInternalCommandHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs` · Level 8 · class (internal sealed partial)

- **What it is**: the handler that runs one
  [DeliverPushNotificationPageInternalCommand](#deliverpushnotificationpageinternalcommand): it writes
  the page's inbox rows, sends the page through the SignalR leg and the native leg, records the outcome
  on the notification row, and schedules the next page, all in the page's own transaction (class doc).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork),
  [INotificationRecipientProvider](#inotificationrecipientprovider) (the audience),
  [IPushNotificationSender](#ipushnotificationsender) (the live leg),
  [INativePushSender](group-07-persistence-ef-core.md#inativepushsender) (the OS-level leg),
  [IInternalCommandScheduler](group-14-module-system-composition.md#iinternalcommandscheduler) (the next
  page), `IOptions<`[NotificationSettings](#notificationsettings)`>` (the page size) and `ILogger<>`, all
  injected via the primary constructor.
  It implements
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  returning a plain [Result](group-01-result-error-handling.md#result), and writes
  [PushNotification](#pushnotification) and [UserNotification](#usernotification).
- **Concept introduced, a re-runnable keyset walk.** `[Rubric §29, Resilience & Business Continuity]`:
  queue execution is at-least-once, so a host that dies after a page committed but before the processor
  stamped the queue row runs that page again. The remarks
  give the guard: only a page at or after this one ever writes an inbox row for a recipient past this
  page's cursor, and every page commit also commits the next schedule, so finding such a row means this
  page already committed and its continuation is queued. The result is **exactly-once** inbox rows and
  **at-least-once** live and native legs. `[Rubric §8, Data Architecture]`: each page reads only its
  own recipients from the provider, as a keyset page after the cursor walked in ascending id order, so a
  recipient added after the send is delivered when the walk reaches it and one removed is skipped, a
  page shorter than the page size is the provider's signal that the walk has reached its end, and
  `PushNotification.RecipientCount` stays the send-time count.
- **Walkthrough** (`HandleAsync`)
  1. **load the notification tracked**. A missing row (deleted, or past retention) logs a
     Warning and returns success: nothing is left to deliver.
  2. **re-run guard**: `PageAlreadyCommittedAsync` asks the inbox repository
     whether any [UserNotification](#usernotification) for this notification exists past the cursor
     (or at all, for the first page) with `ignoreQueryFilters: true`, because a soft-deleted row was
     delivered all the same. A hit logs and returns success without writing, sending or scheduling.
  3. **cut the page**: `NextPageAsync` asks the provider for one keyset page,
     `recipientProvider.GetRecipientPageAsync(afterUserId, pageSize, cancellationToken)`, then normalizes
     it defensively, keeping the ids after the cursor and returning `Distinct().Order().Take(pageSize)`.
     The doc comment gives the reason: a provider that breaks the ordering contract cannot
     move the cursor backwards, and the normalization touches one page only.
  4. **deliver** (`DeliverAsync`): `AddRangeAsync` of one
     `UserNotification.Create(userId, notification.Id)` per recipient, a save, then the live leg and the
     native leg, then one Information line per page.
     - `SendLiveAsync` calls `pushNotificationSender.SendToUsersAsync` with the page, the
       title, the body and `LiveMetadata(notification.ScopeKey)`: a dictionary keyed by
       [NotificationScopeKey](#notificationscopekey)`.MetadataKey` for a scoped send, `null` otherwise,
       so a client viewing another scope can leave the notification out of its toast and badge. Any
       exception is caught under a justified `CA1031` suppression, calls `notification.MarkAsFailed()`
       and logs an Error; the page carries on.
     - `SendNativeAsync` ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)) awaits
       `nativePushSender.SendToUsersAsync` for a
       [NativePushOutcome](group-07-persistence-ef-core.md#nativepushoutcome). Only an outcome with
       Android or Apple counts or a failure is added to the row, through
       `notification.AddNativePushOutcome(unit, androidSent, androidFailed, appleSent, appleFailed)`, with the unit passed only when it is not
       [NativePushDeliveryUnit](group-07-persistence-ef-core.md#nativepushdeliveryunit)`.None`; the
       comment explains that a recorded unit without counts therefore always means a
       failure the sender could not attribute to a platform. `outcome.FirstFailure` and any thrown
       exception both log the Warning **with** the exception, because the
       production native-push alert reads that exception row. The native leg never
       touches `Status`, and the default
       [NullNativePushSender](group-14-module-system-composition.md#nullnativepushsender) keeps it a
       no-op until a native push adapter is configured.
  5. **end or continue**: a short page (fewer than `pageSize`) calls `Complete`,
     which moves a still-`Pending` notification to `Sent` (a page that marked it `Failed` keeps that) and
     logs the completion with the send-time count. A full page schedules the next command with the
     page's last id as the cursor; a scheduling failure returns `Result.Failure`, which rolls the page
     back so the retry delivers it again rather than ending the walk. A page that keeps
     failing until the queue dead-letters it ends the walk there; its
     [DeliverPushNotificationPageDeadLetterHandler](#deliverpushnotificationpagedeadletterhandler) marks
     the notification `Failed` so it does not stay `Pending`.
  6. **final save** and success.
  - Six source-generated `[LoggerMessage]` methods close the file: page delivered and
    delivery complete (Information), delivery failed (Error), native failed and notification missing
    (Warning), and page already committed (Information). `[Rubric §13, Observability]`.
- **Why it's built this way**: paging takes the fan-out out of the request and bounds each transaction
  and each recipient-provider call (the provider is asked for `pageSize` ids, never the whole
  audience), so a large audience never means one long request holding one long transaction
  (`NotificationSettings.cs`). Deriving "already done" from the inbox rows
  themselves, rather than from a separate progress table, keeps the guard inside the same transaction
  as the work it protects.
- **Where it's used**: registered with `TryAddScoped` as the
  `ICommandHandler<DeliverPushNotificationPageInternalCommand, Result>` in
  `AddNotificationApplicationServices`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) and
  dispatched by the internal-command processor (ADR-114). The class is `internal`; the tests drive it
  through `PushDeliveryHarness`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Notifications/PushDeliveryHarness.cs`).

---

### SendPushNotificationRequestValidator
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationRequestValidator.cs` · Level 8 · class (sealed)

- **What it is**: the FluentValidation validator for
  [SendPushNotificationRequest](#sendpushnotificationrequest): it enforces that title and body are
  present and within the length limits declared by
  [PushNotificationInvariants](#pushnotificationinvariants), and that an optional scope key stays within
  the aggregate's limit and, when present, has the shape the scope filters expect.
- **Depends on**: [SendPushNotificationRequest](#sendpushnotificationrequest) (Level 0, the validated
  type), [PushNotificationInvariants](#pushnotificationinvariants) (the domain limits),
  [PushNotification](#pushnotification) (for `ScopeKeyMaxLength`),
  [NotificationScopeKey](#notificationscopekey) (for `IsValid` and the two prefixes), and
  `FluentValidation.AbstractValidator<T>` (NuGet base class).
- **Concept**: request validation as a pipeline concern, not handler code. `[Rubric §24, Forms,
  Validation & UX Safety]` (server-side validation with actionable messages) and `[Rubric §15,
  Best Practices & Code Quality]`. Reusing the *same* constants here and in the
  [PushNotification](#pushnotification) domain factory keeps the API limit and the entity limit from
  drifting apart.
- **Walkthrough**: the constructor
  defines four rules.
  - `Title` gets `NotEmpty()` plus
    `MaximumLength(PushNotificationInvariants.TitleMaxLength)` (200, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs`).
  - `Body` gets `NotEmpty()` plus
    `MaximumLength(PushNotificationInvariants.BodyMaxLength)` (2000, `PushNotificationInvariants.cs`).
  - `ScopeKey` length gets
    `MaximumLength(PushNotification.ScopeKeyMaxLength)` (128, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`),
    and no `NotEmpty`: the inline comment records that
    the scope key stays optional, a null or blank one being an unscoped send (the factory normalizes
    blank to null).
  - `ScopeKey` shape gets
    `Must(NotificationScopeKey.IsValid)`, applied only `When` the key is not null or whitespace. The
    same comment gives the reason: a present key must have the shape every client scope filter and the
    hub's default channel-key pattern expect, or the notification reaches no scoped reader.

  Each rule supplies a human-readable `WithMessage`: the length messages interpolate the limit under
  `CultureInfo.InvariantCulture`, and the shape message names the accepted forms
  `{NotificationScopeKey.EventPrefix}:{id}` and `{NotificationScopeKey.SessionPrefix}:{id}`. Each
  message is paired with a stable `WithErrorCode` in a `SendPushNotification.{Property}.{Rule}` form:
  `Title.Required` and `Title.MaxLength`,
  `Body.Required` and `Body.MaxLength`, `ScopeKey.MaxLength` and
  `ScopeKey.Invalid`. A client can therefore branch on the code rather than parse the English
  message text.
- **Where it's used**: registered by
  `AddValidatorsFromAssemblyContaining<SendPushNotificationRequestValidator>(includeInternalTypes: true)`
  in the notification Application DI
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), which also
  makes this class the assembly anchor for that scan. That registers it as
  `IValidator<SendPushNotificationRequest>`. The Validating command decorator asks for validators of the
  command, and nothing registers one for
  [SendPushNotificationCommand](#sendpushnotificationcommand), so these rules do not run before
  [SendPushNotificationHandler](#sendpushnotificationhandler). The title, body and key length limits
  still hold, because [PushNotification](#pushnotification)`.Create` enforces them; the shape rule for
  the scope key does not
  ([ADR-014](https://ivanball.github.io/docs/adr/014-cqrs-decorator-pipeline.html)).

---

### SendPushNotificationHandler
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.UseCases.Send` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs` · Level 9 · class (sealed partial)

- **What it is**: the command handler for the push-notification broadcast. It short-circuits duplicate
  sends by deduplication key, counts the recipients, persists the sender-side audit aggregate, and
  schedules the first [DeliverPushNotificationPageInternalCommand](#deliverpushnotificationpageinternalcommand),
  then returns a [PushNotificationDTO](#pushnotificationdto). The recipient fan-out (inbox rows, the
  SignalR leg and the native leg) runs page by page in those internal commands, never inside this
  request (class doc).
- **Depends on**: [IUnitOfWork](group-07-persistence-ef-core.md#iunitofwork) (repositories plus save),
  [INotificationRecipientProvider](#inotificationrecipientprovider) (the audience count),
  [IInternalCommandScheduler](group-14-module-system-composition.md#iinternalcommandscheduler) (the
  first delivery page), [PushNotificationDTOMapper](#pushnotificationdtomapper) (the success-payload
  mapper), and `ILogger<>` (all injected via the primary constructor); the persisted aggregate is
  [PushNotification](#pushnotification). Implements
  [ICommandHandler<in TCommand, TResult>](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult)
  and returns `Result<PushNotificationDTO>` ([Result](group-01-result-error-handling.md#result)). The
  delivery transports belong to
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler).
- **Concept introduced, accept fast, deliver durably in pages, guarded by a dedup key.**
  `[Rubric §6, CQRS & Event-Driven]`, `[Rubric §8, Data Architecture]`, `[Rubric §29, Resilience &
  Business Continuity]`. The class doc's "Atomicity" paragraph
  states the contract: [SendPushNotificationCommand](#sendpushnotificationcommand) is `ITransactional`
  and the scheduler writes on this request's own unit of work, so the audit row and the first page's
  queue row commit together or not at all. That is what keeps the dedup short-circuit honest: a
  committed row always has its delivery queued, so answering a retry with the existing row never hides
  a send nothing will deliver. A newly accepted notification is returned as `Pending`; the last delivery page moves it
  to `Sent`, while a page whose live leg failed, or one the queue dead-letters, moves it to `Failed`
  ([ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)).
- **Walkthrough** (teaching order)
  1. **null guard and deduplication gate**: the command's
     [DedupKey](#sendpushnotificationcommand) is normalized so whitespace counts as absent
     (a blank header cannot claim the single "empty" key), and a
     present key is replaced by its sender-scoped hash (see `SenderScopedDedupKey` below), so another
     caller reusing the same client key can neither suppress this send nor be handed this sender's
     notification; when a key is present,
     `FindByDedupKeyAsync` looks for an already-persisted notification and, on a hit, logs and returns
     the existing one mapped to a DTO **without sending again**.
  2. **count recipients** with `CountRecipientsAsync` on the
     app-specific [INotificationRecipientProvider](#inotificationrecipientprovider) (in ADC,
     [AttendeeNotificationRecipientProvider](#attendeenotificationrecipientprovider)), an `int`, so the
     request never loads the audience itself. The comment records that this count is for
     the audit row and the no-recipients answer only: the delivery pages read the recipients page by
     page, so a recipient added or removed meanwhile is delivered or skipped. A zero count
     short-circuits to a `Result.Failure`
     with an [Error](group-01-result-error-handling.md#error) `Validation` code
     `PushNotification.NoRecipients`, before any write.
  3. **create the audit aggregate** via
     `PushNotification.Create(title, body, sentByUserId, recipientCount, dedupKey, scopeKey)`;
     `createResult.TryGetValue(out var notification)` both checks success and binds the aggregate, and
     a failure propagates the errors as `Result.Failure<PushNotificationDTO>(createResult.Errors)`; the bound aggregate is then added to the repository. The aggregate raises no domain event on creation, so
     the save writes the audit row alone.
  4. **save, a lost dedup race propagates**: a bare
     `SaveChangesAsync` with no catch, which also assigns the id the first page carries. The dedup
     lookup in step 1 is a check-then-act, so two concurrent sends of one key can both pass it and the
     loser fails here, on the insert, against the filtered unique index on `DedupKey`. The class doc's
     "Deduplication race" paragraph states the contract: the
     failure propagates as the persistence exception (a 409 through `DbUpdateExceptionHandler`), the
     transactional decorator rolls the attempt back, and the client's retry is then answered by the
     dedup lookup with the winner's notification. Recovering in place is not possible in this layer:
     the failed insert stays tracked (nothing in the Application contract can detach it) so the commit
     would throw, and on PostgreSQL the unique violation has already aborted the transaction a requery
     would run in.
  5. **schedule the first page**:
     `scheduler.ScheduleAsync(new DeliverPushNotificationPageInternalCommand(notification.Id, AfterUserId: null))`.
     A scheduling failure fails the command, which rolls the audit row back with it, so the client's
     retry re-runs the whole send instead of being answered by a row with no delivery queued.
  6. **log and return**: one Information line ("accepted ...
     delivery scheduled") and the mapped DTO.
  - `SenderScopedDedupKey` derives the stored key as
    `Convert.ToHexString(SHA256.HashData(...))` over the invariant-culture string
    `{sentByUserId}:{clientKey}`, so the persisted value is always **64** hex characters (within the
    column) whatever the client sent. `[Rubric §11,
    Security]`: the client key alone does not identify a notification across senders.
  - `FindByDedupKeyAsync` resolves the read repository from
    the unit of work (`unitOfWork.GetReadRepository<...>()`), never
    an injected
    [IRepository<TEntity, TIdentifierType>](group-07-persistence-ef-core.md#irepositorytentity-tidentifiertype),
    so the lookup runs against the same data source as the write (its doc comment says exactly that).
  - Two source-generated `[LoggerMessage]` methods close the file: delivery scheduled (Information) and dedup hit
    (Information). The delivery-side lines live on the page handler. `[Rubric §13, Observability]`.
- **Why it's built this way**: shipping the whole feature in the *framework* means a consumer such as ADC
  supplies only its recipient provider and its registration calls, with the audience and both
  transports as injected abstractions (`[Rubric §29,
  Resilience, Reliability & Business Continuity]`). Accepting the send in one short transaction and
  handing the fan-out to the durable internal-command queue keeps the request time independent of the
  audience size and makes delivery survive a host restart. The dedup key plus the filtered unique index
  gives the retry safety a broadcast needs: the index is declared with `IsUnique()` and a
  soft-delete-aware `DedupKey IS NOT NULL` filter (the column quoted for the configured engine) in the
  EF configuration
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`),
  so the database, not the application, is the arbiter of "already sent". The real-time sends do
  **not** go through the outbox: they run in the page handler, carried by the durable
  internal-command queue.
- **Where it's used**: registered in `AddNotificationApplicationServices`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`) and
  dispatched from [NotificationsController](#notificationscontroller) (mounted into ADC by the
  Notification DI facade); the real-time legs then land on connected clients through
  [NotificationHub](#notificationhub) and, for native push, through the configured native push adapter,
  one page at a time.
- **Caveats / not-in-source**: there is no automatic redelivery of a failed live push: a page whose
  live leg throws marks the notification `Failed` and the walk carries on with the next page.

---

### UserNotificationExportGrpcService
> MMCA.ADC.Notification.Service · `MMCA.ADC.Notification.Service.Grpc` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Grpc/UserNotificationExportGrpcService.cs` · Level 9 · class (sealed)

- **What it is**: the gRPC **server** endpoint that exposes the in-process
  [IUserNotificationExportService](#iusernotificationexportservice) over the wire. The Identity service
  calls it to pull a user's notification inbox rows (ids, titles, sent/read dates, scope key) so it can
  assemble the data-subject export document (PRIVACY.md section 12, per the class doc; the GDPR right
  of access).
- **Depends on**: [IUserNotificationExportService](#iusernotificationexportservice) (injected via the
  primary constructor),
  the generated `UserNotificationExportService.UserNotificationExportServiceBase` (compiled from the
  `.Contracts` `.proto`), and `Grpc.Core.ServerCallContext`.
  Formats timestamps through the framework's
  [GrpcWireFormat](group-13-grpc-contracts.md#grpcwireformat) (`MMCA.Common.Grpc`), and checks the
  caller against [RoleNames](group-24-identity-module.md#rolenames)`.Organizer`. The items it reads are
  [UserNotificationExportItemDTO](#usernotificationexportitemdto) rows.
- **Concept introduced, cross-service data-subject export over internal gRPC.** `[Rubric §30,
  Compliance, Privacy & Data Governance]` assesses whether the system can satisfy a subject-access
  request across service boundaries: each service owns its own database
  ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)), so the user's inbox
  rows live in `ADC_Notification`, not in Identity; this RPC lets the Identity export aggregator gather
  that slice without a cross-database query. `[Rubric §7, Microservices Readiness]` and `[Rubric §9, API
  & Contract Design]`: the export contract is a versioned `.proto` shared through the `.Contracts`
  project, the same extraction pattern as the live-channel ingress. `[Rubric §27, i18n]`: timestamps are
  serialized with the round-trip `"O"` format under `CultureInfo.InvariantCulture` by
  `GrpcWireFormat.FormatUtc`
  and its nullable form `FormatUtcOrEmpty`
  (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/GrpcWireFormat.cs`), so the export is
  locale-stable.
- **Walkthrough**: the single `GetUserNotificationExport` override null-guards `request` and `context`, then runs an **ownership check** on the caller
  (`context.GetHttpContext().User`): unless the caller's
  user id equals `request.UserId` or it holds the `RoleNames.Organizer` role, the call throws an `RpcException` with `StatusCode.PermissionDenied` ("The
  export is available only for the caller's own account."). It then awaits
  `inner.GetUserNotificationExportAsync(request.UserId, context.CancellationToken)` to get the in-process items. It builds a
  `GetUserNotificationExportResponse` and `AddRange`s a
  projection of each item into a `UserNotificationExportItem`: `NotificationId`, `Title`, `SentOn` via
  `GrpcWireFormat.FormatUtc`, `IsRead`, `ReadOn` via
  `GrpcWireFormat.FormatUtcOrEmpty` (`string.Empty` when the notification is unread), and `ScopeKey` (also
  `string.Empty` when null, because proto3 has no null
  string, per the comment; the adapter maps it back to null). `FormatUtc` stamps `DateTimeKind.Utc` with
  `DateTime.SpecifyKind` before `ToString("O", ...)`: the class doc
  (and, for every contract at once, the doc of `GrpcWireFormat`) explains why: SQL Server hands back `DateTimeKind.Unspecified` values and
  the `"O"` format omits the `Z` marker for that kind, so the stamp only restores the marker the wire
  contract promises (the stored values are already UTC). The format is written once in the
  framework, and this server and its client adapter both call it.
- **Why it's built this way (security posture)**: this endpoint **requires the end user's
  authorization**, where [LiveChannelGrpcService](#livechannelgrpcservice) admits only a service token: it is
  mapped with `.RequireAuthorization()` and no named policy
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`) and the class doc says why. `[Rubric §11, Security]`, `[Rubric §30, Compliance,
  Privacy & Data Governance]`: internal-only ingress is **not sufficient** here because the response
  carries personal data keyed by a raw `UserId`, so the calling service forwards the end user's JWT via
  [JwtForwardingClientInterceptor](group-13-grpc-contracts.md#jwtforwardingclientinterceptor), and the
  service itself answers only for the caller's own `UserId` or for an Organizer (the export privilege
  Identity's export endpoint grants), refusing anything else with `PermissionDenied` (class doc). There is no service-caller bypass: the
  edge takes the default policy, which authenticates only the user bearer, so a service token never
  reaches the check (class doc). A caller who is not an Organizer therefore cannot read another user's
  inbox by naming that user's id on the wire. It is served on the same dedicated `Http2`-only "grpc" Kestrel endpoint as the live-channel
  ingress ([ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed-endpoint
  profile).
- **Where it's used**: mapped by the Notification service's `Program.cs`; the wire is
  dialed by its client half
  [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter), which runs
  inside the Identity service, where
  [ExportUserDataHandler](group-24-identity-module.md#exportuserdatahandler) assembles this
  Notification slice into the full data-subject export. The in-process implementation it wraps is
  [UserNotificationExportService](#usernotificationexportservice).

---

### UserNotificationExportServiceGrpcAdapter
> MMCA.ADC.Notification.Contracts · `MMCA.ADC.Notification.Contracts` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/UserNotificationExportServiceGrpcAdapter.cs` · Level 9 · class (internal sealed)

- **What it is**: the **client** half of the data-subject export RPC. It implements
  [IUserNotificationExportService](#iusernotificationexportservice) on top of the generated gRPC client,
  so Identity's export aggregator keeps depending on the plain C# interface from
  `MMCA.ADC.Notification.Shared` while the inbox rows are actually fetched from the Notification
  service's database over the wire.
- **Depends on**: [IUserNotificationExportService](#iusernotificationexportservice) (Level 1, the
  implemented port); the generated
  `UserNotificationExportService.UserNotificationExportServiceClient` (injected via the primary
  constructor);
  [UserNotificationExportItemDTO](#usernotificationexportitemdto) (the returned shape); the
  `UserIdentifierType` alias; [GrpcWireFormat](group-13-grpc-contracts.md#grpcwireformat) for parsing
  the wire timestamps. Its server counterpart is
  [UserNotificationExportGrpcService](#usernotificationexportgrpcservice).
- **Concept**: the same error policy as
  [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter), with a different caller-side
  degradation. `[Rubric §29, Resilience & Business Continuity]` assesses degradation strategy per call
  site: both adapters let transport failures propagate, and each caller decides what a failure means.
  The live-channel caller swallows it inside `BestEffort` because a dropped ephemeral event is harmless;
  the export handler behind **this** adapter's caller marks the Notifications section `Available = false`
  rather than silently emit an empty one (`RunSectionAsync` in `ExportUserDataHandlerBase`).
  `[Rubric §9, API & Contract Design]` on version tolerance: the projection treats an empty proto3 string
  as "absent" in two places, so a peer replica that predates a field still deserializes.
- **Walkthrough**
  - `GetUserNotificationExportAsync(userId, cancellationToken)` issues `client.GetUserNotificationExportAsync`
    with a `GetUserNotificationExportRequest { UserId = userId }` and the caller's token. No
    `try/catch`: failures surface. The adapter sets no deadline of its own: the typed client registered
    by `AddTypedGrpcClient` (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`)
    gets the framework default from
    [GrpcDefaultDeadlineInterceptor](group-13-grpc-contracts.md#grpcdefaultdeadlineinterceptor), which
    applies
    [HttpResilienceDefaults](group-16-aspire-orchestration.md#httpresiliencedefaults)`.GrpcCallDeadline`
    (**5 seconds**, `MMCA.Common/Source/Core/MMCA.Common.Shared/Resilience/HttpResilienceDefaults.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Interceptors/GrpcDefaultDeadlineInterceptor.cs`)
    to any call without one, so a **hung** (as opposed to refused) Notification peer still degrades its
    export section quickly. `[Rubric §12, Performance & Scalability]`.
  - The projection maps each wire item back into a
    [UserNotificationExportItemDTO](#usernotificationexportitemdto) with a collection expression.
    `SentOn` is read by `GrpcWireFormat.ParseUtc`. Two fields undo the proto3 encoding: `ReadOn`
    becomes `null` when the string is empty through `GrpcWireFormat.ParseUtcOrNull`, and
    `ScopeKey` likewise by an inline length check, with the comment recording that a
    peer replica predating the field and a genuinely unscoped notification both arrive as the empty
    string and mean the same thing.
  - The parsing itself lives in the framework, the counterpart of the server's `"O"` formatting:
    `ParseUtc` is `DateTime.Parse` under `CultureInfo.InvariantCulture` with
    `DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal`
    (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/GrpcWireFormat.cs`). The comment
    on those styles is worth reading in full: those two flags defend against a peer
    replica that still emits the marker-less form during a rolling deploy (without them a suffix-less
    value parses as `Kind=Unspecified`, and `AssumeUniversal` alone yields `Kind=Local`), while a
    `Z`-suffixed value takes the same path and keeps its instant. `DateTimeStyles.RoundtripKind` is
    deliberately absent because `DateTime.Parse` rejects it alongside either flag with an
    `ArgumentException`, and its job (preserving a non-UTC kind) is the opposite of what this contract
    wants. A malformed value throws `FormatException`, which this adapter
    lets propagate like any other failure. `[Rubric §15, Best Practices & Code Quality]`: a subtle BCL
    interaction is documented once, beside the shared helper both ends call.
- **Why it's built this way**: keeping the class `internal` means no production code outside the `.Contracts`
  project can bind to the concretion (only the service unit tests see its internals); consumers get it only through the DI helper below, always behind
  the interface. The rolling-deploy tolerance in the parser and the two empty-string mappings are what
  let Identity and Notification deploy independently, which is the point of
  [ADR-008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html)'s topology.
- **Where it's used**: registered by the Notification.Contracts
  [DependencyInjection](#dependencyinjection-2)'s `AddNotificationUserExportClient` via
  `services.Replace(...)`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`); the one caller
  today is the Identity service's composition root
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). There
  [NotificationUserDataExportSection](group-24-identity-module.md#notificationuserdataexportsection)
  consumes the interface, as one of the export sections
  [ExportUserDataHandler](group-24-identity-module.md#exportuserdatahandler) runs.

---

### DependencyInjection
> MMCA.ADC.Notification.Contracts · `MMCA.ADC.Notification.Contracts` · `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs` · Level 10 · class (static, `extension(IServiceCollection)`)

*(The consumer-side gRPC client DI for the Notification service. Several other classes in this chapter
are also named `DependencyInjection`, one per layer; all of them keep the raw type name as their
heading.)*

- **What it is**: the composition helper that a **consuming** service calls to point its notification
  ports at the extracted Notification service. Its two methods register a typed gRPC client and swap the
  local implementation for the matching adapter.
- **Depends on**: [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter) and
  [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter) (the registered
  concretions); the ports [ILiveChannelPublisher](#ilivechannelpublisher) and
  [IUserNotificationExportService](#iusernotificationexportservice); the generated clients from the
  `.Contracts` `.proto`; and `AddTypedGrpcClient<TClient>` from `MMCA.Common.Grpc` (see the gRPC helper
  [DependencyInjection](group-13-grpc-contracts.md#dependencyinjection)), which brings the Aspire service
  discovery address, the [JwtForwardingClientInterceptor](group-13-grpc-contracts.md#jwtforwardingclientinterceptor),
  the default-deadline interceptor, and the standard Polly resilience handler. Externals:
  `Microsoft.Extensions.DependencyInjection.Extensions` (`ServiceCollectionDescriptorExtensions.Replace`).
- **Concept introduced, `Replace` rather than `TryAdd` at a consumer composition root.** The framework
  registers defaults with `TryAdd*`, which is a no-op when something is already registered. A consumer
  that wants the remote adapter to win therefore cannot use `TryAdd`: it must overwrite. Both methods use
  `services.Replace(ServiceDescriptor.Scoped<TPort, TAdapter>())`, and
  each carries an inline comment saying what it is overwriting: the framework's
  [NullLiveChannelPublisher](#nulllivechannelpublisher) in the first case, and in the
  second any registration made before the call. Only the first method's doc states an ordering
  rule: `AddNotificationLiveChannelClient` is to be called after `AddInfrastructure(...)`, the
  call that registers the default it overwrites. The second method carries no ordering
  rule: the Identity host names only its own module, so no in-process export service exists there and
  `Replace` simply adds the scoped adapter, whatever the registration order.
  `[Rubric §7, Microservices Readiness]` and `[Rubric §3, Clean Architecture]`: the code that
  uses either port is the same in the co-hosted monolith and in the extracted topology; which
  descriptor sits in the container is decided at the composition root.
- **Walkthrough**: one `extension(IServiceCollection services)` block with
  two methods, each defaulting `serviceName` to `"_grpc.notification"` and returning the collection for
  chaining.
  - `AddNotificationLiveChannelClient(string serviceName = "_grpc.notification")` registers
    `AddTypedGrpcClient<LiveChannelPushService.LiveChannelPushServiceClient>(serviceName).WithServiceToken()` then `Replace`s `ILiveChannelPublisher` with
    [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter) as **scoped**. The
    `WithServiceToken()` opt-in is explained in the doc: the publisher's background drain runs
    with no `HttpContext`, so there is no user bearer to forward; the client attaches a service token
    instead, Notification maps this edge under the service-only `ServiceCaller` policy, and the calling
    host must register `AddServiceTokenClient`. `[Rubric §11, Security]`.
  - `AddNotificationUserExportClient(string serviceName = "_grpc.notification")` registers
    `AddTypedGrpcClient<UserNotificationExportService.UserNotificationExportServiceClient>(serviceName)`, without the service-token opt-in, so a call carries only the end user's forwarded JWT; it then `Replace`s
    `IUserNotificationExportService` with
    [UserNotificationExportServiceGrpcAdapter](#usernotificationexportservicegrpcadapter), also scoped.
  - The **named-endpoint** default is the subtle part. `"_grpc.notification"` is Aspire
    service-discovery syntax for a *named* endpoint, not the service's default one. Notification's
    default endpoint has to stay `Http1AndHttp2` for SignalR WebSockets, so its cleartext gRPC (h2c)
    lives on a separate `Http2`-only Kestrel endpoint named `grpc`
    ([ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html)). Discovery resolves
    `http://_grpc.notification` from the `services__notification__grpc__0` configuration entry, injected
    by the AppHost's `WithReference` locally and by `infra/main.bicep` in production.
- **Why it's built this way**: putting both registrations in the `.Contracts` project (next to the
  `.proto` and the adapters) means a consuming service makes one call (plus `AddServiceTokenClient` for
  the live-channel client) and inherits the correct endpoint, interceptors, resilience policy, and
  lifetime, with no knowledge of Notification's Kestrel layout. The
  second method's doc also records the consumer-side contract (the
  `GET /users/{userId}/export` document, PRIVACY.md section 12): the export aggregation is
  best-effort per section, so if this peer stays unreachable after the resilience pipeline the Identity
  handler marks the Notifications section unavailable instead of failing the whole export.
- **Where it's used**: `AddNotificationLiveChannelClient` is called by the Engagement service's
  application pipeline (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs`);
  `AddNotificationUserExportClient` by the Identity service's
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The matching AppHost references
  that inject the `services__notification__grpc__0` entry are
  `engagementService.WithReference(notificationService)`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and
  `identityService.WithReference(notificationService)` in the same file, both deliberately without a
  `WaitFor`. The comments there give a reason for each: Engagement must never block on Notification
  for a best-effort publish, and Notification already waits for Identity, so a reciprocal wait would
  deadlock startup.

### NullPushNotificationSender
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullPushNotificationSender.cs` · Level 1 · class (sealed)

- **What it is**: the no-op default for the [IPushNotificationSender](#ipushnotificationsender) port, the
  delivery-side counterpart of [NullLiveChannelPublisher](#nulllivechannelpublisher). It lets a host
  resolve and run the send pipeline even with no real-time transport configured.
- **Depends on**: [IPushNotificationSender](#ipushnotificationsender) (Level 0). Uses the solution-wide
  `UserIdentifierType` alias (see
  [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to)).
- **Concept**: cross-reference the Null Object pattern taught on
  [NullLiveChannelPublisher](#nulllivechannelpublisher). `[Rubric §29, Resilience]`: because push
  delivery is best-effort (the durable inbox is the source of truth), a missing transport must not break
  sending, it must simply deliver nothing.
- **Walkthrough**: three methods, each `=> Task.CompletedTask`: `SendToUserAsync`,
  `SendToUsersAsync`, and `BroadcastAsync`. Together they mirror the full `IPushNotificationSender` surface
  (single user, batch, broadcast) so the interface is satisfied without behavior.
- **Why it's built this way**: the doc comment notes downstream
  apps override this with [SignalRPushNotificationSender](#signalrpushnotificationsender) via
  `AddPushNotifications()`. The paged delivery handler
  ([DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler),
  whose first page the send handler schedules) calls the port for every page it delivers; whether anything reaches a browser is
  a composition-root decision.
- **Where it's used**: registered as the default `IPushNotificationSender` by `AddInfrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`); superseded by the
  SignalR sender in any host that calls `AddPushNotifications`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`).

---

### NullLiveChannelPublisher
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Live` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Live/NullLiveChannelPublisher.cs` · Level 1 · class (sealed)

- **What it is**: a no-op implementation of the [ILiveChannelPublisher](#ilivechannelpublisher) port. It
  is the default the container resolves when a host has not wired a real transport, so the live-channel
  path always has *something* to call.
- **Depends on**: [ILiveChannelPublisher](#ilivechannelpublisher) (Level 0). No externals beyond the BCL
  `Task`.
- **Concept introduced, the Null Object pattern for optional infrastructure.** `[Rubric §1, SOLID]`
  assesses the Dependency Inversion Principle: application handlers depend only on the abstraction, and
  the concrete adapter is chosen at the composition root. `[Rubric §29, Resilience & Business
  Continuity]` assesses graceful degradation: rather than leave the port unregistered (which would make
  DI throw when a handler asks for it), the framework registers a member that does nothing, so a host
  that never configures push simply publishes into the void without failing. This is the same idea behind
  [NullPushNotificationSender](#nullpushnotificationsender) and
  [NullNavigationPopulator<TEntity>](group-11-navigation-populators.md#nullnavigationpopulatortentity).
  The recipient port is the deliberate exception: `INotificationRecipientProvider` has no null default,
  and `NotificationRecipientProviderValidator` fails startup when none is registered
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationRecipientProviderValidator.cs`).
- **Walkthrough**: one method, `PublishAsync(channelKey, eventName, payloadJson, cancellationToken)`, whose
  whole body is `=> Task.CompletedTask`. No exception, no logging, no
  work.
- **Why it's built this way**: the class doc comment states the
  contract: downstream apps override this with
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher) via `AddPushNotifications()`, or with their
  own transport (in ADC, a gRPC adapter that forwards to the host that maps the hub). Because the default
  resolves cleanly, no host is *forced* to configure a real-time transport
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html), live channels are
  best-effort by design).
- **Where it's used**: registered as the framework default with
  `services.TryAddTransient<ILiveChannelPublisher, NullLiveChannelPublisher>()`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) so the port is always
  resolvable; `AddPushNotifications` adds the SignalR implementation over it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`), and in ADC Engagement's composition root `services.Replace(...)`
  overwrites it with the [LiveChannelPublisherGrpcAdapter](#livechannelpublishergrpcadapter)
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Contracts/DependencyInjection.cs`).

---

### NotificationModule
> MMCA.ADC.Notification.API · `MMCA.ADC.Notification.API` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/NotificationModule.cs` · Level 2 · class (sealed)

- **What it is**: the [IModule](group-14-module-system-composition.md#imodule) entry point for the
  Notification bounded context. It is discovered at startup, declares its dependency on Identity, and
  hands registration off to the module's [DependencyInjection](#dependencyinjection-3).
- **Depends on**: [IModule](group-14-module-system-composition.md#imodule) (implements it),
  [ApplicationSettings](group-14-module-system-composition.md#applicationsettings) (part of the
  `Register` signature the interface fixes; this module accepts it and does not pass it on),
  `IServiceCollection` / `IConfigurationBuilder`, and the API-layer
  [DependencyInjection](#dependencyinjection-3).
- **Concept, the module manifest.** The module system is taught in
  [Group 14](group-14-module-system-composition.md); what this class shows is how thin a real module
  manifest is. Three properties describe the module to
  [ModuleLoader](group-14-module-system-composition.md#moduleloader), which registers modules in
  topological (Kahn) order, and one method registers it. `RequiresDependencies => true` is the
  strict setting: Notification cannot come up unless Identity is enabled in the same host or declared
  remote in the module's `RemoteDependencies` setting (the standalone Notification host does the latter),
  because its recipient provider needs the attendee roster. `[Rubric §7, Microservices Readiness]` assesses whether a module's boundary is explicit
  enough to extract: `Dependencies => ["Identity"]` is that boundary stated as data, which is
  also what lets ADC run Notification as its own service host. The one cross-module service the module
  publishes, the Notification half of the PRIVACY.md section 12 data-subject export, is reached by
  Identity over gRPC (class doc comment) rather than through an in-process service. A
  disabled module registers nothing, and any contract of it that an enabled module still resolves is the
  host's to register
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Modules/IModule.cs`), so a host that turns the
  module off has no in-process contract of this module left to satisfy.
- **Walkthrough**: `Name => "Notification"` is the key
  [ModuleLoader](group-14-module-system-composition.md#moduleloader) uses to order and address the
  module; `Dependencies => ["Identity"]` and `RequiresDependencies => true` declare
  the hard edge. `Register` is a one-line expression body forwarding to
  `services.AddNotificationModule((IConfiguration)configuration)`; the cast is needed because
  the interface hands the module an `IConfigurationBuilder`, and the `applicationSettings` argument is not
  used. There is no other member.
- **Why it's built this way**: modules as data-declaring classes rather than hand-ordered startup calls
  is the pattern behind ADRs
  [007](https://ivanball.github.io/docs/adr/007-grpc-extraction.html),
  [008](https://ivanball.github.io/docs/adr/008-service-extraction-topology.html), and
  [059](https://ivanball.github.io/docs/adr/059-module-contract-and-composition.html). Keeping the
  manifest to properties plus one forwarding call leaves every registration decision in the module's
  [DependencyInjection](#dependencyinjection-3), where it reads as one ordered sequence.
- **Where it's used**: discovered by [ModuleLoader](group-14-module-system-composition.md#moduleloader);
  the standalone Notification service host names this type's assembly as its only module assembly
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). Covered by
  `NotificationModuleTests`
  (`MMCA.ADC/Tests/Modules/Notification/MMCA.ADC.Notification.API.Tests/NotificationModuleTests.cs`).

---

### SmtpEmailSender
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Mail` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Mail/SmtpEmailSender.cs` · Level 2 · class (sealed)

- **What it is**: the SMTP adapter for the [IEmailSender](#iemailsender) port. It sends mail through a
  `System.Net.Mail.SmtpClient` configured from bound
  [SmtpSettings](group-14-module-system-composition.md#smtpsettings). This is the entire "email channel"
  of the notification subsystem, independent of the push/inbox flow.
- **Depends on**: [IEmailSender](#iemailsender) (Level 0);
  [SmtpSettings](group-14-module-system-composition.md#smtpsettings) (Level 0), taken as
  `IOptions<SmtpSettings>` and unwrapped once into a readonly field by the constructor;
  [SmtpTransportSecurity](group-14-module-system-composition.md#smtptransportsecurity), which the
  constructor calls to resolve TLS. Externals: `Microsoft.Extensions.Options`
  (`IOptions<T>`), `Microsoft.Extensions.Configuration` (`IConfiguration`),
  `Microsoft.Extensions.Hosting` (`IHostEnvironment`), `Microsoft.Extensions.Logging`
  (`ILogger<SmtpEmailSender>`), `System.Net.Mail` (`SmtpClient`, `MailMessage`), and `System.Net`
  (`NetworkCredential`).
- **Concept introduced, the options-bound infrastructure adapter.** `[Rubric §3, Clean Architecture]`
  assesses whether transport detail stays at the edge: the port `IEmailSender` lives in Application, and
  this SMTP concretion lives in Infrastructure, so nothing above it knows what "email" is made of.
  `[Rubric §17, DevOps & Deployment]`: host, port, credentials, and the default from/to addresses come
  from configuration bound at startup by `AddInfrastructure`
  (`services.AddOptions<SmtpSettings>().Bind(configuration.GetSection(SmtpSettings.SectionName))`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), never hard-coded,
  so the same code targets a real relay in production and a local SMTP container in development.
  - `[Rubric §11, Security]` (SEC-Common-54): TLS is not read verbatim from `SmtpSettings.EnableSsl`.
    The constructor resolves it through
    [SmtpTransportSecurity](group-14-module-system-composition.md#smtptransportsecurity): an explicit
    `Smtp:EnableSsl` setting wins, otherwise TLS defaults **on** outside Development, so a deployed host that never set the flag does not send
    credentials in the clear.
- **Walkthrough**: one constructor, storing into `_smtpSettings` and `_enableSsl`, and one static flag.
  - `SmtpEmailSender(IOptions<SmtpSettings>, IConfiguration, IHostEnvironment, ILogger<SmtpEmailSender>)`: null-checks the options
    (`ArgumentNullException.ThrowIfNull`), unwraps `.Value` once, and resolves
    `_enableSsl` via `SmtpTransportSecurity.Resolve(...)`. When a deployed host disables TLS
    deliberately, one warning is logged per process: the sender is transient, so a static flag,
    `_cleartextWarned`, lets only the first one built pass its logger to `Resolve`
    (`ManySendersOfAHostWithTlsOff_WarnOnce` in
    `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Mail/SmtpEmailSenderTests.cs` pins it). There is no settings-only constructor, so every instance,
    container-built or hand-built, goes through the same TLS resolution.
  - `SendAsync(to, subject, body, isHtml, cancellationToken)`: guards the three
    strings with `ArgumentException.ThrowIfNullOrEmpty`, builds the client
    via `CreateClient(_smtpSettings, _enableSsl)` inside a `using`, builds a `MailMessage` from
    `_smtpSettings.From` (also `using`), and awaits
    `SendMailAsync(message, cancellationToken)`.
  - `SendAsync(subject, body, isHtml, cancellationToken)`: a convenience
    overload that forwards to the five-argument method with the default `_smtpSettings.To` recipient, for
    admin/system mail with no explicit addressee.
  - `CreateClient(SmtpSettings, bool)`: `internal static`, factored out so
    the bounded timeout is assertable without a live relay. Builds the `SmtpClient` from
    `Host`/`Port` with a `NetworkCredential` and the resolved `enableSsl` (justified
    `#pragma warning disable S5332`, restored, because TLS is resolved by
    `SmtpTransportSecurity` rather than read verbatim), and sets `Timeout` from
    `SmtpSettings.TimeoutSeconds`: `SmtpClient`'s own default is 100 seconds, longer than the
    callers in front of it, so an unresponsive relay would otherwise hold the request for the whole of
    it; the bound is validated at startup (ADR-070).
  - It also sets `DeliveryFormat = SmtpDeliveryFormat.International`. The
    comment above it gives the reason: the 7-bit default throws for an address with a
    non-ASCII local part, while `International` lets the client use SMTPUTF8 when the server advertises
    it. ASCII mail is delivered either way, and a relay that does not advertise SMTPUTF8 gets 7-bit mail
    and still refuses only a non-ASCII local part. `[Rubric §27, i18n]`.
- **Why it's built this way**: a per-send client keeps sending stateless and thread-safe with no
  connection lifecycle to manage, acceptable for the one-at-a-time transactional mail this channel
  carries (password reset, email confirmation, sign-in links and Store's order mail). The type's doc comment is explicit that a new client is created and disposed **per send**, no pooled long-lived
  connection. A single constructor that always resolves TLS leaves no path that reads `EnableSsl`
  verbatim. Unlike push, email has **no** null-object default:
  `SmtpEmailSender` itself is what `AddInfrastructure` registers as `IEmailSender`
  (`services.TryAddTransient<IEmailSender, SmtpEmailSender>()` in the same file), so a host that never
  configures SMTP settings still resolves a real sender that will fail at send time rather than silently
  no-op.
- **Where it's used**: injected as `IEmailSender` by callers (the port, not this class); the transient
  registration needs `IConfiguration`, `IHostEnvironment`, and `ILogger<SmtpEmailSender>` from the
  container to build it, all of which a standard host provides. It is not called from the
  push/inbox send flow.
- **Caveats / not-in-source**: `IOptions<T>` (not `IOptionsMonitor<T>`) plus the read-once fields mean a
  configuration change after startup is not picked up by an already-constructed instance. The registration
  is transient, yet `IOptions<T>` hands every instance the same value for the life of the container, and
  the semantics of a live reload are not exercised anywhere in this file.

---

### NotificationHub
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/NotificationHub.cs` · Level 4 · class (sealed, partial)

- **What it is**: the SignalR hub that anchors the group's real-time transport. It is deliberately thin:
  it maps authenticated connections, bounds per-user connection count, and manages channel (SignalR
  group) membership under a per-connection channel cap and join budget. It does not itself construct or fan out messages, that work lives in
  [SignalRPushNotificationSender](#signalrpushnotificationsender) and
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher), both of which push through
  `IHubContext<NotificationHub>` (class doc).
- **Depends on**:
  [PushNotificationSettings](group-14-module-system-composition.md#pushnotificationsettings) (read
  through `IOptions<T>` for the channel-key pattern, `MaxConnectionsPerUser`, `MaxChannelsPerConnection`,
  `ChannelJoinsPerMinute`, and `ChannelJoinBurst`);
  [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer) (constructor-defaulted
  to `null`, and with none registered every channel join is refused); the BCL `TimeProvider`
  (constructor-defaulted to `null`, falling back to `TimeProvider.System`, the clock the join budget
  refills by); [TenancySettings](group-07-persistence-ef-core.md#tenancysettings) (an optional
  `IOptions<T>`, also defaulted to `null`) and
  [TenantDeliveryAddress](group-14-module-system-composition.md#tenantdeliveryaddress) (the tenant group
  name and its reserved prefix); externals
  `Microsoft.AspNetCore.SignalR` (the `Hub` base class, `Groups`, `Context`, `HubException`,
  `[HubMethodName]`), `Microsoft.AspNetCore.Authorization` (`[Authorize]`), `Microsoft.Extensions.Options`
  (`IOptions<T>`), `Microsoft.Extensions.Logging` (`ILogger<NotificationHub>`, `[LoggerMessage]`), and the BCL
  `System.Text.RegularExpressions.Regex` plus `System.Collections.Concurrent.ConcurrentDictionary`.
- **Concept introduced, the SignalR hub as a real-time transport endpoint.** A SignalR `Hub` is a
  server-side endpoint over a persistent connection (WebSockets where available). Clients invoke named
  hub methods on it, and the server pushes messages back to individual connections or to named *groups*
  (here called channels). This hub keeps only the membership half of that contract:
  `JoinChannelAsync`/`LeaveChannelAsync` add or remove the calling connection to a SignalR group, and
  delivery is done elsewhere through `IHubContext`. Keeping the hub free of message construction means
  the sender and publisher services can be tested without a live connection.
  - `[Rubric §11, Security]` assesses whether the boundary authenticates and constrains input. The class
    carries a class-level `[Authorize]`, so only
    authenticated connections can open the hub, and every channel key is validated against a configured
    allow-pattern before a connection may join a group, so a client cannot subscribe to an arbitrary group
    name. Shape is not entitlement, though (SEC-ADC-25 / the join-authorizer note below): a well-formed
    key alone does not mean the caller is entitled to it, which is what
    [IChannelJoinAuthorizer](group-07-persistence-ef-core.md#ichanneljoinauthorizer) decides. The hub
    fails closed: with no authorizer registered every join is refused, so
    a host that uses channels must register one, while a host that uses none needs none because
    user-targeted notifications do not go through channels (constructor doc comment). `OnConnectedAsync`/`OnDisconnectedAsync` additionally cap
    live connections per user identifier (qualified by the tenant on a multi-tenant host) **on this replica** at `PushNotificationSettings.MaxConnectionsPerUser`
    (default 20, `PushNotificationSettings.cs`), the same per-process bound the in-memory rate limiters
    use: it constrains what one token can do to one process, the resource actually being exhausted.
    Channel joins are bounded per connection on two further axes (class remarks): at most `MaxChannelsPerConnection` channels held at once (default 32, `PushNotificationSettings.cs`), and a token-bucket join budget of `ChannelJoinsPerMinute` (default
    60, `PushNotificationSettings.cs`) with bursts of up to `ChannelJoinBurst` (default 32, `PushNotificationSettings.cs`). The budget is spent before any other check, so a refused join
    costs the same as an accepted one and a loop of refused joins cannot drive the entitlement check
    without bound.
  - **Tenant isolation.** With `Tenancy:Enabled`, a connection whose principal carries the tenant claim
    joins that tenant's group on connect, and a tenant's broadcast targets that group. The group prefix
    `mmca.tenant:` is reserved: a join or leave whose key starts with it is refused whatever
    pattern the host configured, so a client can never place itself in another tenant's broadcast group.
    Channel groups themselves are NOT qualified by tenant (class remarks): two tenants that use the same
    channel key share the group, so a multi-tenant app puts the tenant in its channel keys and checks it
    in its `IChannelJoinAuthorizer`
    ([ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).
  - `[Rubric §12, Performance & Scalability]` assesses whether hot paths avoid repeated work. The
    `Regex` instance is cached in a static `ConcurrentDictionary` keyed by the pattern string so join/leave calls do not build it again,
    and each match runs under a 1-second timeout (`ChannelKeyMatchTimeout`) to bound worst-case matching
    (a defense against catastrophic-backtracking, ReDoS-style input).
- **Walkthrough**
  - Primary-constructor DI of `IOptions<PushNotificationSettings>`, `ILogger<NotificationHub>`, an
    optional `IChannelJoinAuthorizer? joinAuthorizer = null`, an optional
    `TimeProvider? timeProvider = null`, and an optional
    `IOptions<TenancySettings>? tenancy = null`, over the `Hub` base. The class is
    `partial` because of the source-generated `[LoggerMessage]` method near the bottom. The authorizer
    parameter is defaulted so the hub still resolves in a host that registers none, but such a host
    refuses every channel join (see `EnsureAuthorizedForChannelAsync` below); the clock is defaulted so
    production uses the system clock while a test can drive the join budget deterministically.
  - The shared method-name constants: `ReceiveNotificationMethod` = `"ReceiveNotification"` and
    `ReceiveChannelEventMethod` = `"ReceiveChannelEvent"` are the client-listen method names the sender
    and publisher target; `JoinChannelMethod` = `"JoinChannel"` and `LeaveChannelMethod` = `"LeaveChannel"`
    are the server methods clients invoke. The hub, the sender and the publisher share these constants;
    the shipped client,
    [NotificationHubService](group-15-common-ui-framework.md#notificationhubservice), does not reference them and
    repeats the four strings as private constants of its own, so a rename has to be made on both sides.
  - `ChannelKeyMatchTimeout` (1 second) and the `ChannelKeyRegexCache` (`StringComparer.Ordinal`) back the
    validation helper.
  - `ConnectionsPerUser`: a static `ConcurrentDictionary<string, int>`,
    `StringComparer.Ordinal`, tracking live connection count per user identifier on this replica.
  - `SlotItemKey`: a private const, `"mmca.hub.slot"`, the key of the
    per-connection marker in `Context.Items` that says this connection holds a counted slot.
    `ChannelsItemKey`, `"mmca.hub.channels"`, is the key of the same bag's
    per-connection channel state (`ConnectionChannels`, below), so that state ends with the connection.
  - `OnConnectedAsync`: when `MaxConnectionsPerUser` is positive and
    `Context.UserIdentifier` is set, atomically increments the count with `AddOrUpdate`; if the new count exceeds the cap, it gives the slot straight back via `Decrement`
    (so a refused connection cannot keep counting against the user and lock it out once the
    aborted ones drain) and throws `HubException("Too many concurrent connections for this account.")`; otherwise it marks the connection with `Context.Items[SlotItemKey] = true`.
    Then, when `TenantDeliveryAddress.TenantOf(Context.User, tenancy?.Value)` finds a tenant, it awaits
    `Groups.AddToGroupAsync` for `TenantDeliveryAddress.Group(tenantId)`, and finally awaits
    `base.OnConnectedAsync()`. A throw while joining the tenant group does not leak the slot: SignalR
    still runs `OnDisconnectedAsync`, which gives it back.
  - `OnDisconnectedAsync`: decrements the caller's count **only if** the
    connection carries the marker (`Context.Items.Remove(SlotItemKey)`), then returns
    `base.OnDisconnectedAsync(exception)` without `async`. The guard exists because SignalR also runs
    `OnDisconnectedAsync` for a connection whose `OnConnectedAsync` threw; releasing a slot for that
    refused connection would erode the cap one refusal at a time (doc comment on `ConnectionsPerUser`).
  - `Decrement(string userId)`: a lock-free loop over
    `TryGetValue`/`TryRemove`/`TryUpdate` that removes the entry entirely at zero, so the dictionary
    tracks only users who are actually connected rather than everyone who ever was.
  - `JoinChannelAsync(string channelKey)`: attributed
    `[HubMethodName(JoinChannelMethod)]`, it fetches the connection's channel state and spends
    one join from the budget first (`TrySpendJoin`), throwing
    `HubException("Too many channel joins; try again shortly.")` when the bucket is empty. It then
    validates the key via `EnsureValidChannelKey` and reserves a membership slot with
    `TryReserve(channelKey, MaxChannelsPerConnection, out var reserved)`, throwing
    `HubException("Too many channels joined on this connection.")` at the cap. The slot is taken
    before the entitlement check so two concurrent joins on one connection cannot both take the last one.
    Inside a `try` it awaits `EnsureAuthorizedForChannelAsync(channelKey)` and then
    `Groups.AddToGroupAsync(Context.ConnectionId, channelKey, Context.ConnectionAborted)`;
    `catch when (reserved)` gives a freshly reserved slot back and rethrows, so a refused or
    failed join does not keep counting, while a failed re-join of a channel already held keeps its slot.
    Its `<exception>` doc names all four refusals: a spent join budget, a key that fails the
    pattern, a connection at its channel cap, and a caller not entitled to the channel (or no
    `IChannelJoinAuthorizer` registered).
  - `LeaveChannelAsync(string channelKey)`:
    `[HubMethodName(LeaveChannelMethod)]`, an `async` method that validates, awaits
    `Groups.RemoveFromGroupAsync(...)` with the same connection token, and then releases the
    channel's slot (`ChannelsOfConnection().Release(channelKey)`). Leaving spends no join budget
    and is not re-checked against the authorizer.
  - `ChannelsOfConnection()`: returns the `ConnectionChannels` stored
    under `ChannelsItemKey` in `Context.Items`, creating and storing one on the connection's first join or
    leave.
  - `ConnectionChannels`: a private nested class holding one connection's
    joined set (`HashSet<string>` with `StringComparer.Ordinal`) and its token bucket, guarded by a
    `Lock` because a host may allow a client parallel hub invocations.
    `TrySpendJoin` always succeeds when `ChannelJoinsPerMinute` is not positive;
    otherwise the first call starts the bucket full at `ChannelJoinBurst` (the `-1` sentinel),
    later calls refill by elapsed minutes times the rate, capped at the burst, and a join is
    refused when less than one token remains. `TryReserve` reports success without reserving
    for a channel already held, refuses when a positive cap is reached, and otherwise adds the
    key. `Release` removes it.
  - `EnsureAuthorizedForChannelAsync`: fails closed. When
    `joinAuthorizer` is `null` it logs a Warning through `LogJoinRefusedNoAuthorizer` and throws
    `HubException("Not authorized for this channel.")`; otherwise it awaits
    `joinAuthorizer.CanJoinAsync(Context.User, channelKey, Context.ConnectionAborted)` and throws the same
    `HubException` on a `false` result. Either way a caller not entitled to the channel is
    refused before the group membership is created and never receives a single published payload.
  - `LogJoinRefusedNoAuthorizer`: a source-generated
    `[LoggerMessage(Level = LogLevel.Warning)]` that names the refused channel key and states that no
    `IChannelJoinAuthorizer` is registered, so a host that forgot to register one sees why its joins fail
    instead of a bare client-side error.
  - Both `JoinChannelAsync`/`LeaveChannelAsync` take **no `CancellationToken` parameter**, and the comment
    inside `JoinChannelAsync` explains why: a hub method signature is the client-visible RPC
    contract bound by SignalR's dispatcher, so the cancellation token comes from the connection
    (`Context.ConnectionAborted`) instead, and `CancellationTokenConventionTestsBase`, which the repo's
    `CancellationTokenConventionTests` runs, exempts both methods explicitly. `[Rubric §15, Best Practices & Code Quality]`: the convention is enforced
    by a test, and the deviation is documented at the deviation site.
  - `EnsureValidChannelKey`: `GetOrAdd`s the cached `Regex` for
    `settings.Value.ChannelKeyPattern`; an empty key, a key that starts with
    `TenantDeliveryAddress.TenantGroupPrefix` or a non-matching key throws
    `HubException("Invalid channel key.")`, which SignalR surfaces to the caller rather than
    tearing down the connection.
- **Why it's built this way**: routing delivery through `IHubContext` instead of hub instance methods
  lets the framework construct and send messages from any code in the host (background senders, a gRPC ingress)
  without holding a live hub instance, and it is the shape SignalR scale-out (a Redis backplane) expects.
  The thin hub plus a configured channel-key pattern is the framework default; the pattern lives in
  [PushNotificationSettings](group-14-module-system-composition.md#pushnotificationsettings) (it defaults
  to [NotificationScopeKey](#notificationscopekey)`.Pattern`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`) so a host
  tunes which channels exist without touching code. None of the connection cap, the per-connection join
  bounds, or the join authorizer changes the wire contract: the join bounds and the authorizer
  surface as a `HubException` on the existing `JoinChannel` call, and a connection over the cap is
  refused while it opens (`OnConnectedAsync` throws). The cap is zero-safe (a non-positive `MaxConnectionsPerUser` disables it), and so are the join bounds (a non-positive `ChannelJoinsPerMinute` turns the
  budget off; a non-positive `MaxChannelsPerConnection` lifts the channel cap); the
  authorizer is deliberately not: a missing one refuses every join rather
  than letting any authenticated caller into any well-formed channel, so forgetting the registration
  fails safe and visibly (the Warning log) instead of silently leaking channel payloads.
- **Where it's used**: mapped by a consuming host through the API-layer helper `MapNotificationHub`,
  which reads the path from settings and only maps when push is enabled
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/SignalRExtensions.cs`); the default
  path is `/hubs/notifications`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/PushNotificationSettings.cs`), and in
  ADC the Notification service calls it at
  `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`. It is driven by
  [SignalRPushNotificationSender](#signalrpushnotificationsender) (per-user notification delivery) and
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher) (ephemeral channel events), both via
  `IHubContext<NotificationHub>`. `AddPushNotifications` registers the `IUserIdProvider`
  ([ClaimBasedUserIdProvider](group-08-auth.md#claimbaseduseridprovider)) that maps a connection's claims
  to the address the sender targets (the user id, qualified by the tenant under multi-tenancy)
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`). ADC's
  [LiveChannelJoinAuthorizer](#livechanneljoinauthorizer) (`MMCA.ADC.Notification.Service.Live`) is the
  concrete `IChannelJoinAuthorizer` the ADC Notification service registers, without which its channel
  joins would all be refused. The per-connection join bounds are covered by
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Hubs/NotificationHubChannelBoundsTests.cs`,
  the connection cap by `NotificationHubConnectionCapTests` beside it, and the tenant group and its
  reserved prefix by `NotificationHubTenantTests` and `NotificationHubReservedChannelTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/TenantDelivery/`).

---

### NotificationPermissionGrants
> MMCA.ADC.Notification.Shared · `MMCA.ADC.Notification.Shared.Authorization` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.Shared/Authorization/NotificationPermissionGrants.cs` · Level 3 · class (static)

- **What it is**: the one place ADC binds the Notification module's single capability to a role. Its
  only member, `Apply(PermissionRegistryBuilder permissions)`, grants
  [NotificationPermissions](#notificationpermissions)`.Manage` (sending push notifications and reading
  the send history) to [RoleNames](group-24-identity-module.md#rolenames)`.Organizer` and to no other role.
- **Depends on**: [PermissionRegistryBuilder](group-08-auth.md#permissionregistrybuilder) (the parameter
  it accumulates into), [RoleNames](group-24-identity-module.md#rolenames), and
  [NotificationPermissions](#notificationpermissions).
- **Concept, one grant map two callers can share.** The binding is a named, static `Apply` method
  rather than an inline lambda at a call site, so a second host
  applies the identical grant instead of restating it: the token-minting Identity host also calls it (see
  Usage below), so the service that enforces the capability and the service that mints the token
  carrying it run the same code to decide which role may broadcast push notifications.
  `[Rubric §11, Security]` assesses whether a role-to-permission binding has one source of truth: a
  second caller of the same map is exactly the case this guards against, an accidental second grant that
  disagrees with the first.
- **Walkthrough**: `Apply` null-guards `permissions` with `ArgumentNullException.ThrowIfNull`, then calls `permissions.Grant(RoleNames.Organizer, NotificationPermissions.Manage)`. There is no other member.
- **Why it's built this way**: a static class with one method keeps the grant a pure function of the
  registry builder, so calling it twice from two different hosts is safe and cannot pick up ambient
  state.
- **Where it's used**: called from the ADC Notification module's
  [DependencyInjection](#dependencyinjection-3)`.AddNotificationModule` and from
  `MMCA.ADC.Identity.Service`'s `TokenPermissionGrants`, so the capability the Identity host encodes into
  a minted token matches the one the Notification host enforces.

---

### SignalRPushNotificationSender
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Push` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/SignalRPushNotificationSender.cs` · Level 5 · class (sealed)

- **What it is**: the real adapter for [IPushNotificationSender](#ipushnotificationsender). It delivers a
  notification to specific users, a batch of users, or everyone, through
  [NotificationHub](#notificationhub), and chunks large audiences so one send does not overwhelm the
  SignalR connection manager.
- **Depends on**: [IPushNotificationSender](#ipushnotificationsender) (Level 0);
  [NotificationHub](#notificationhub) (Level 4);
  [ITenantContext](group-05-cqrs-pipeline.md#itenantcontext) and
  [TenancySettings](group-07-persistence-ef-core.md#tenancysettings) (both optional constructor
  parameters, defaulted to `null`);
  [TenantDeliveryAddress](group-14-module-system-composition.md#tenantdeliveryaddress) (builds every user
  address and the tenant group name). Externals: `Microsoft.AspNetCore.SignalR`
  (`IHubContext<THub>`), `Microsoft.Extensions.Options` (`IOptions<T>`), `System.Globalization`
  (invariant `ToString`).
- **Concept**: cross-reference out-of-band delivery via `IHubContext` taught on
  [SignalRLiveChannelPublisher](#signalrlivechannelpublisher). `[Rubric §12, Performance &
  Scalability]` here is about **batching**: a private `const int BatchSize = 100`
  caps how many user ids ride a single `Clients.Users(batch)` call, so a `SendToUsersAsync` to a large
  attendee list is split into bounded sends rather than one giant fan-out. `[Rubric §27, i18n]` in miniature: user
  ids are stringified with `CultureInfo.InvariantCulture` so the SignalR user-id keys are locale-stable.
- **Concept introduced, tenant-qualified delivery.** `[Rubric §11, Security]` assesses isolation: with a
  database per tenant the user ids repeat, so an address made of the user id alone would reach user N of
  every tenant. `TenantDeliveryAddress` is the one place that builds the address, used by the connection
  side ([ClaimBasedUserIdProvider](group-08-auth.md#claimbaseduseridprovider) and
  [NotificationHub](#notificationhub)) and by this sender, so the two cannot drift apart. With
  `Tenancy:Enabled` and a tenant resolved in the sender's scope, a message for user N reaches only that
  tenant's user N and a broadcast only that tenant's connections. With no resolved tenant the sender
  addresses the bare user id and broadcasts to every connection, as a single-tenant host does; on a
  multi-tenant host that bare address matches no tenant's connection, so a user-targeted send fails
  closed (class remarks,
  [ADR-073](https://ivanball.github.io/docs/adr/073-multi-tenancy-model.html)).
- **Walkthrough**
  - `SendToUserAsync(userId, title, body, metadata, cancellationToken)`: addresses
    `Clients.User(...)` with `TenantDeliveryAddress.User(SendingTenant(), ...)` over the
    invariant-culture id, and invokes
    `NotificationHub.ReceiveNotificationMethod`, returning the
    `SendAsync` task directly (non-`async`).
  - `SendToUsersAsync(userIds, ...)`: iterates
    `BatchUserIds(userIds, SendingTenant())` and sends each batch to `Clients.Users(batch)`.
  - `BroadcastAsync(...)`: addresses `BroadcastTarget()`, also returning the task directly. Only
    `SendToUsersAsync` stays `async`, because it awaits inside a loop.
  - `BatchUserIds(userIds, tenantId)`: a private static iterator that
    accumulates the tenant-qualified addresses into a `List` and `yield return`s each time it reaches
    `BatchSize`, flushing the remainder at the end.
  - `SendingTenant()` and `BroadcastTarget()`: the first returns the tenant resolved in the scope, or
    `null` when tenancy is off or no tenant is resolved; the second returns the tenant's group when
    there is one and `Clients.All` otherwise.
- **Why it's built this way**: all three delivery shapes route through the one hub context and the one
  shared method-name constant, so the client listens on a single event regardless of how it was targeted.
  Batching keeps a `SendToUsersAsync` to thousands of recipients from constructing one oversized argument list for
  the connection manager.
- **Where it's used**: registered over [NullPushNotificationSender](#nullpushnotificationsender) by
  `AddPushNotifications`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`); called by
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler)
  (the paged delivery [SendPushNotificationHandler](#sendpushnotificationhandler) schedules) after each
  page's inbox rows are persisted, inside
  a swallow-everything `try/catch` so a transport hiccup is recorded as a status rather than thrown.
  Covered by `SignalRPushNotificationSenderTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/Push/SignalRPushNotificationSenderTests.cs`)
  and, for the tenant addresses, `PushSenderTenantTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Notifications/TenantDelivery/PushSenderTenantTests.cs`).

---

### SignalRLiveChannelPublisher
> MMCA.Common.Infrastructure · `MMCA.Common.Infrastructure.Notifications.Live` · `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Live/SignalRLiveChannelPublisher.cs` · Level 5 · class (sealed)

- **What it is**: the real (non-null) adapter for [ILiveChannelPublisher](#ilivechannelpublisher). It
  fans an ephemeral channel event out to every connection subscribed to a channel by doing a SignalR
  **group send** through [NotificationHub](#notificationhub).
- **Depends on**: [ILiveChannelPublisher](#ilivechannelpublisher) (Level 0);
  [NotificationHub](#notificationhub) (Level 4, referenced for its group send and method-name constant).
  External: `Microsoft.AspNetCore.SignalR` (`IHubContext<THub>`).
- **Concept introduced, out-of-band delivery via `IHubContext<THub>`.** `[Rubric §12, Performance &
  Scalability]` assesses horizontal scale-out: because the publisher addresses the hub through
  `IHubContext<NotificationHub>` (injected) rather
  than holding a hub connection, it works from any host that maps the hub, and when a Redis backplane is
  configured the group send fans out across replicas (class doc). `[Rubric §1, SOLID]`: the same `ILiveChannelPublisher`
  abstraction is implemented by the null default, this SignalR adapter, and (in ADC) a gRPC adapter, port
  and adapter taken to its conclusion.
- **Walkthrough**: one method, `PublishAsync(channelKey, eventName, payloadJson, cancellationToken)`:
  `hubContext.Clients.Group(channelKey).SendAsync(NotificationHub.ReceiveChannelEventMethod, channelKey,
  eventName, payloadJson, cancellationToken)`, returned
  directly as an expression-bodied, non-`async` method (no `await`, so the `Task` from `SendAsync`
  is the result). It invokes the
  hub's `ReceiveChannelEventMethod` constant so the client and server agree on the method name, and
  passes the channel key, event name, and opaque JSON payload straight through.
- **Why it's built this way**: live channels are transient by contract
  ([ADR-039](https://ivanball.github.io/docs/adr/039-live-channel-push.html)), so this adapter just
  addresses the group and sends, with no persistence and no per-recipient bookkeeping. The channel key
  is used as given, with no tenant added (see [NotificationHub](#notificationhub)). A connection that
  is not subscribed at publish time simply never receives the event.
- **Where it's used**: registered over [NullLiveChannelPublisher](#nulllivechannelpublisher) by
  `AddPushNotifications` in any host that maps the hub
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`); in ADC it is the
  *local* implementation the Notification service's gRPC ingress
  ([LiveChannelGrpcService](#livechannelgrpcservice)) delegates to. The browser side lives in
  [group 15](group-15-common-ui-framework.md).

---

### UserNotification
> MMCA.Common.Domain · `MMCA.Common.Domain.Notifications.UserNotifications` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/UserNotifications/UserNotification.cs` · Level 5 · class (sealed)

- **What it is**: the framework-level aggregate root that tracks delivery of a single
  [PushNotification](#pushnotification) to one user, giving each recipient a per-user inbox row with
  `IsRead`/`ReadOn` state.
- **Depends on**:
  [AuditableAggregateRootEntity<TIdentifierType>](group-02-domain-building-blocks.md#auditableaggregaterootentitytidentifiertype)
  (its base, closed over `UserNotificationIdentifierType`);
  [IdValueGeneratedAttribute](group-02-domain-building-blocks.md#idvaluegeneratedattribute) (the
  `[IdValueGenerated]` marker);
  [Result](group-01-result-error-handling.md#result); the identifier aliases
  `UserNotificationIdentifierType`, `UserIdentifierType`, and `PushNotificationIdentifierType`; and
  `TimeProvider` (BCL, the injectable clock the caller reads from).
- **Concept**: the fan-out-on-send inbox row. One [PushNotification](#pushnotification) produces N
  `UserNotification` rows, one per recipient, so read state is tracked per user. `[Rubric §4,
  Domain-Driven Design]` assesses whether behavior and invariants live inside the aggregate: state
  changes flow through the factory and `MarkAsRead` (mark-all instead runs a set-based update in
  [MarkAllNotificationsReadHandler](#markallnotificationsreadhandler) that bypasses the entity), never
  through public setters (every property
  has a `private set`). `[Rubric §14, Testability]` assesses whether time is
  injectable: `MarkAsRead` takes the read instant as a parameter rather than reading an ambient clock, so
  behavior is deterministic under test.
- **Walkthrough**
  - State: `UserId`, `PushNotificationId`, `IsRead`, and the nullable `ReadOn` timestamp, all
    `private set`. Two private constructors: the parameterless one EF Core needs and the state-setting one the factory calls, which seeds `IsRead = false`.
  - `Create(userId, pushNotificationId)`: a direct
    `Result.Success(new UserNotification(...) { Id = default })`. There is no validation, the only inputs
    are two foreign keys, and `Id = default` because `[IdValueGenerated]`
    hands id generation to the database.
  - `MarkAsRead(DateTime readOnUtc)`: **idempotent**, an early
    `if (IsRead) return` preserves the original read time on repeat calls;
    otherwise it sets `IsRead = true` and `ReadOn = readOnUtc`. The instant
    is supplied by the caller (from an injected `TimeProvider`, per the method's own doc), so the domain stays free of ambient clock access. No domain event is
    raised on read.
- **Why it's built this way**: idempotent `MarkAsRead` shrugs off duplicate UI calls without corrupting
  the first read time, and passing the clock in keeps the entity pure. Database-generated ids
  (`[IdValueGenerated]`) suit a high-volume fan-out table where a factory-assigned sequence would be
  extra coordination.
- **Where it's used**: created by
  [DeliverPushNotificationPageInternalCommandHandler](#deliverpushnotificationpageinternalcommandhandler),
  one page of recipients at a time, for each recipient; read by [GetMyNotificationsQuery](#getmynotificationsquery)'s handler for the inbox and by
  [GetUnreadNotificationCountHandler](#getunreadnotificationcounthandler) for the badge count; flipped
  by [MarkNotificationReadHandler](#marknotificationreadhandler) and its mark-all sibling behind
  [InboxController](#inboxcontroller); soft-deleted past the retention window by
  [NotificationCleanupService](group-14-module-system-composition.md#notificationcleanupservice). Its rows are also the data
  [UserNotificationExportService](#usernotificationexportservice) projects into the data-subject export.

---

### PushNotificationInvariants
> MMCA.Common.Domain · `MMCA.Common.Domain.Notifications.PushNotifications.Invariants` · `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/Invariants/PushNotificationInvariants.cs` · Level 6 · class (static)

- **What it is**: the domain rule set for a push notification's text. It owns the two length limits
  (title 200, body 2000) and the two checks that enforce them, and the other server-side layers read
  the limits from here.
- **Depends on**: [CommonInvariants](group-02-domain-building-blocks.md#commoninvariants) (every check
  delegates to it) and [Result](group-01-result-error-handling.md#result) (`Result.Combine`). Externals:
  `System.Globalization` (`CultureInfo.InvariantCulture` for the message text). Its code uses no entity,
  not even [PushNotification](#pushnotification): both checks take plain strings.
- **Concept**: the static invariant class is taught at
  [CommonInvariants](group-02-domain-building-blocks.md#commoninvariants); this is that pattern applied
  to one aggregate. What is worth studying here is the **single source of truth for a length limit**.
  `TitleMaxLength` and `BodyMaxLength` are read in three places that would otherwise drift apart: the
  domain factory
  (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`),
  the request validator, whose rules mirror the factory's but do not run on a send
  ([SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator), `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationRequestValidator.cs`),
  and the EF column definition
  ([PushNotificationConfiguration](group-07-persistence-ef-core.md#pushnotificationconfiguration), `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`).
  The compose form cannot read them, because the Shared contract does not reference Domain, so
  [SendPushNotificationRequest](#sendpushnotificationrequest) repeats the two numbers as `const` and the
  test `RequestLimits_EqualTheDomainLimits` fails when the pairs differ
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Notifications/PushNotificationInvariantsTests.cs`).
  Raising a limit is therefore an edit here, the same edit on the request contract, and a migration.
  `[Rubric §4, DDD]` assesses whether business rules live in the domain rather than in the layers that
  happen to call it: the rule is stated once, in the Domain assembly, and the Application and
  Infrastructure layers consume it rather than duplicate it.
  `[Rubric §8, Data Architecture]` assesses whether domain constraints and the physical schema agree:
  the `HasMaxLength` call literally reads the domain value, so the EF model always agrees with the rule;
  the physical column follows once the migration that carries a changed limit has run.
- **Walkthrough**
  - `TitleMaxLength = 200` and `BodyMaxLength = 2000` are `public static readonly
    int`, not `const`. The distinction has a visible consequence: a `static readonly` value is resolved
    at runtime, so it cannot be used as an attribute argument. That is why the one length an attribute
    needs, `PushNotification.ScopeKeyMaxLength` behind the inbox controller's `[StringLength(...)]`, is
    declared `public const int` on the entity instead (`PushNotification.cs`), while these two, which
    are only ever read from ordinary code, are not.
  - `EnsureTitleIsValid(string title, string source)` returns `Result.Combine` over two
    `CommonInvariants` calls: `EnsureStringIsNotEmpty` with code
    `"PushNotification.Title.Empty"`, then `EnsureStringMaxLength` with code
    `"PushNotification.Title.TooLong"` and a message interpolated from `TitleMaxLength` under
    `CultureInfo.InvariantCulture`. `Result.Combine` accumulates rather than short-circuits, so a caller
    sees every violated rule at once.
  - `EnsureBodyIsValid(string body, string source)` is the same shape over `BodyMaxLength` and
    the `"PushNotification.Body.*"` codes.
  - Both take a `source` string and forward it to the underlying helper, which puts it on the `Error`
    for tracing
    (`MMCA.Common/Source/Core/MMCA.Common.Domain/Invariants/CommonInvariants.cs`). Callers pass
    `nameof(Create)`, so a failure names the factory that rejected the input rather than the invariant
    helper.
  - Note the asymmetry inherited from the helpers: `EnsureStringMaxLength` lets null and empty pass
    (`CommonInvariants.cs`), which is exactly why each rule pairs it with the non-empty check.
- **Why it's built this way**: keeping the rules in a static class rather than on the entity gives the
  validator and the EF configuration one place to read the limits from, and keeps the entity factory
  readable as a list of named rules.
- **Where it's used**: [PushNotification](#pushnotification)`.Create` combines both checks with its own
  dedup-key and scope-key length checks (`PushNotification.cs`);
  [SendPushNotificationRequestValidator](#sendpushnotificationrequestvalidator) reuses the values for
  its FluentValidation rules; the EF configuration reuses them for the column widths. Covered directly
  by `PushNotificationInvariantsTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Notifications/PushNotificationInvariantsTests.cs`).

---

### PushNotificationDTOMapper
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.DTOs` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/DTOs/PushNotificationDTOMapper.cs` · Level 8 · class (sealed, partial)

- **What it is**: the Mapperly-generated mapper that projects the [PushNotification](#pushnotification)
  domain entity onto its [PushNotificationDTO](#pushnotificationdto) response shape, one instance at a
  time. It implements
  [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype)
  closed over `PushNotification` / `PushNotificationDTO` / `PushNotificationIdentifierType`.
- **Depends on**: [`IEntityDTOMapper<TEntity, TEntityDTO, TIdentifierType>`](group-12-api-hosting-mapping.md#ientitydtomappertentity-tentitydto-tidentifiertype),
  [PushNotification](#pushnotification), [PushNotificationDTO](#pushnotificationdto),
  [PushNotificationStatus](#pushnotificationstatus); external `Riok.Mapperly.Abstractions` (`[Mapper]`,
  `[MapProperty]`) and the BCL `ArgumentNullException`.
- **Concept**: compile-time DTO mapping ([ADR-001](https://ivanball.github.io/docs/adr/001-manual-dto-mapping.html)).
  The `[Mapper]` attribute makes the Mapperly source generator emit the body of the `partial`
  `MapToDTO` at build time, so the mapping costs no reflection at runtime and a DTO property with no
  matching entity member fails the build rather than staying silently null (Mapperly reports the
  warning RMG012, and the repository builds with `TreatWarningsAsErrors`). The reverse case, an entity
  member the DTO does not carry, is not reported: `Directory.Build.props` suppresses RMG020 for this
  project.
  `[Rubric §9, API & Contract Design]` assesses whether the domain type is kept off the wire: this
  mapper and its projector twin are the two places a `PushNotification` becomes a
  `PushNotificationDTO`, so the entity never leaks into a response body.
  `[Rubric §15, Best Practices & Code Quality]` assesses whether generated code replaces hand-copied
  boilerplate: the only hand-written lines here are the collection helper and one enum converter.
- **Walkthrough**
  - `MapToDTO(PushNotification entity)` is `partial`: Mapperly writes the member-by-member
    copy. The single override is
    `[MapProperty(nameof(PushNotification.Status), nameof(PushNotificationDTO.Status), Use = nameof(MapStatusToString))]`, which routes the status through the custom converter instead of a straight assignment.
    The override is needed because the entity's `Status` is a `PushNotificationStatus` enum while the
    DTO's is a `required string`
    (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/PushNotificationDTO.cs`).
  - `MapToDTOs(IReadOnlyCollection<PushNotification> entityCollection)` is hand-written: it
    null-guards with `ArgumentNullException.ThrowIfNull` and then projects with a collection
    expression over `Select(MapToDTO)`.
  - `MapStatusToString(PushNotificationStatus status)` is the private converter, a plain
    `status.ToString()`, so a client reads `"Sent"` rather than a numeric enum value.
- **Why it's built this way**: Mapperly keeps mapping fast and analyzer-checked while still allowing a
  per-property override where a straight copy would be wrong (the enum-to-string case). Rendering the
  status as its name rather than its ordinal means adding an enum member cannot renumber an existing
  contract value.
- **Where it's used**: registered twice by the Application-layer [DependencyInjection](#dependencyinjection)
  earlier in this chapter (as itself and as the `IEntityDTOMapper<...>` interface, `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), and
  consumed through it by [SendPushNotificationHandler](#sendpushnotificationhandler) and
  [GetNotificationHistoryHandler](#getnotificationhistoryhandler) to shape what
  [NotificationsController](#notificationscontroller) returns. It is not the only path: the mapper
  serves by-id reads and the non-projectable fallback, while qualifying list reads are served by
  [PushNotificationDTOProjector](#pushnotificationdtoprojector)
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`).

---

### PushNotificationDTOProjector
> MMCA.Common.Application · `MMCA.Common.Application.Notifications.PushNotifications.DTOs` · `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/DTOs/PushNotificationDTOProjector.cs` · Level 8 · class (sealed, partial)

- **What it is**: the Mapperly-generated **projection** from [PushNotification](#pushnotification) to
  [PushNotificationDTO](#pushnotificationdto), and at the same time the framework's projection contract
  [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype)
  closed over `PushNotification` / `PushNotificationDTO` / `PushNotificationIdentifierType`.
  Where the mapper above converts an already-materialized entity, this converts an
  `IQueryable<PushNotification>` into an `IQueryable<PushNotificationDTO>`, so the database returns only
  the DTO's columns instead of whole notification rows that are mapped afterwards (class doc).
  Registering it is what switches `PushNotification` list reads that go through
  `IEntityQueryService.GetAllAsync` onto the server-side projection path; the shipped history read does
  not use it.
- **Depends on**: [`IEntityDTOProjector<TEntity, TEntityDTO, TIdentifierType>`](group-05-cqrs-pipeline.md#ientitydtoprojectortentity-tentitydto-tidentifiertype),
  [PushNotification](#pushnotification), [PushNotificationDTO](#pushnotificationdto); externals
  `Riok.Mapperly.Abstractions` (`[Mapper]`) and `System.Linq` (`IQueryable<T>`). It has no
  constructor and no state, so it is safe to resolve at any lifetime.
- **Concept introduced, mapping an expression tree instead of an object, and opting one aggregate into
  projection pushdown.** A normal mapper is compiled code that runs after rows arrive. A projection has
  to be an **expression tree** the database provider can translate into SQL, so every step of the
  mapping must be expressible in that tree. That constraint explains the status handling:
  [PushNotificationDTOMapper](#pushnotificationdtomapper) renders `Status` with a custom method
  (`Use = nameof(MapStatusToString)`), and a projection cannot call a method the provider has never
  heard of. Without that override Mapperly writes a plain `Status.ToString()` into the expression, which
  EF Core does translate. Because the column already stores the status name (`HasConversion<string>()` in
  [PushNotificationConfiguration](group-07-persistence-ef-core.md#pushnotificationconfiguration)), the
  SQL only casts the stored text; EF Core writes a `CASE` over the members for an enum stored as a
  number, which is the form the class remarks describe. Either way the strings are the ones
  `PushNotificationStatus.ToString()` gives.
  The opt-in is a registration, not a code change in any handler.
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  declares a five-argument constructor and a six-argument one that additionally takes an
  `IEntityDTOProjector<...>`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Query/EntityQueryService.cs`). The container
  picks the longer constructor when a projector is registered and the shorter one when it is not,
  because one parameter set is a strict superset of the other.
  So registering **this** class in
  [DependencyInjection](#dependencyinjection) (the Application-layer one, earlier in this chapter) is the
  entire opt-in gesture.
  The projection path is not taken unconditionally. The decision is taken per list read,
  and the private `CanProject` requires three things:
  a projector is registered, the request's specification does not ask for tracking
  (a projection yields DTOs, which the change tracker has nothing to do with), and there are no
  unsupported cross-source includes (those are batch-loaded after materialization by the navigation
  populator, and a projection has no entity rows to hand it). Field shaping deliberately does not disqualify,
  because shaping runs after materialization over whatever object the pipeline produced.
  `[Rubric §1, SOLID]` assesses dependency inversion and interface segregation: the contract has exactly
  one member, and the query service depends on that interface rather than on Mapperly or on this class.
  `[Rubric §12, Performance & Scalability]` assesses whether reads move only the data they need: a
  projected list read transfers the DTO's columns rather than every column of the notification row, and
  no entity is ever materialized.
  `[Rubric §8, Data Architecture]` assesses how the query layer shapes data at the source: pushing the
  shape into SQL is the difference between shaping at the database and shaping in the process.
- **Walkthrough**
  - `[Mapper]` marks the class for the Mapperly source generator; `public sealed partial class` lets the generator supply the member body in the other half of the partial type.
  - `ProjectTo(IQueryable<PushNotification> source)` is the one member, declared
    `public partial` and implementing the interface member directly. Mapperly writes the body: a
    `source.Select(x => new PushNotificationDTO { ... })` whose initializer turns the status into
    text with `ToString()`. Nothing is enumerated here: the returned queryable is still open for the pipeline's
    `Where`, `OrderBy`, `Skip`, and `Take`.
- **Why it's built this way**: one generated class that is both the projection and the injectable
  contract, so no hand-written adapter sits between Mapperly and DI. It stays separate from the instance
  mapper because the two have genuinely different capability sets (one may call arbitrary C#, the other
  may not), and keeping them separate is what makes their equivalence testable. The Application-layer
  registration uses `TryAddScoped`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/DependencyInjection.cs`), so a
  consuming app can register its own projector first and keep it. See
  [ADR-055](https://ivanball.github.io/docs/adr/055-repository-and-specification-contract.html), which
  defines projection pushdown as an optional capability of the read contract and records the trade-off:
  nothing tells a caller which path ran, so a projector that stops being registered loses the
  optimization with no signal beyond query latency.
- **Where it's used**: registered twice by the Application-layer [DependencyInjection](#dependencyinjection)
  earlier in this chapter (as itself and as the interface, `DependencyInjection.cs`), then resolved by
  [`EntityQueryService<TEntity, TEntityDTO, TIdentifierType>`](group-03-querying-specifications.md#entityqueryservicetentity-tentitydto-tidentifiertype)
  closed over the notification triple, which serves
  `IEntityQueryService.GetAllAsync` list reads of `PushNotification` (the shipped
  [GetNotificationHistoryHandler](#getnotificationhistoryhandler) maps materialized rows through the
  mapper and does not use it). Its output is pinned
  equal to the mapper's by `PushNotificationDTOProjectorTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Notifications/PushNotificationDTOProjectorTests.cs`; a `[Theory]` over every `PushNotificationStatus` member), which also asserts that
  `ProjectTo` returns a still-composable queryable rather than a materialized list and
  that a null source throws `ArgumentNullException`. Its SQL translatability is covered
  by `PushNotificationProjectionTranslationTests`
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/PushNotificationProjectionTranslationTests.cs`),
  which runs `ProjectTo` through a real SQLite provider.
- **Caveats / not-in-source**: the generated body is not in the repository (it is emitted at build
  time), so neither it nor the SQL it leads to is readable from these files; apart from checking
  that the SQL holds a `SELECT` and no `*`, the tests above assert the observable result rather than the
  generated text.

---

### DevicesController
> MMCA.Common.API · `MMCA.Common.API.Controllers.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/DevicesController.cs` · Level 9 · class (sealed)

- **What it is**: the REST controller that lets any authenticated user manage THEIR own native
  push-device installations ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
  `PUT /Notifications/Devices` upserts the installation (called after login and on token rotation) and
  `DELETE /Notifications/Devices/{installationId}` removes it (called before logout), per the class
  doc.
- **Depends on**: [ApiControllerBase](group-12-api-hosting-mapping.md#apicontrollerbase) (its base); [IPushDeviceRegistrar](group-07-persistence-ef-core.md#ipushdeviceregistrar)
  (primary-constructor parameter);
  [ICurrentUserService](group-08-auth.md#icurrentuserservice);
  [DeviceInstallationRequest](#deviceinstallationrequest) (the PUT body);
  [DeviceInstallationId](#deviceinstallationid) (the id-shape check);
  [NotificationFeatures](#notificationfeatures); [Result](group-01-result-error-handling.md#result)
  and [Error](group-01-result-error-handling.md#error). Externals: ASP.NET Core MVC (`[ApiController]`,
  `[Route]`, `[HttpPut]`, `[HttpDelete]`, `ProblemDetails`), `Asp.Versioning` (`[ApiVersion("1.0")]`), `Microsoft.AspNetCore.Authorization` (`[Authorize]`), and
  `Microsoft.FeatureManagement.Mvc` (`[FeatureGate]`).
- **Concept introduced, the ownership-stamped resource whose id comes from the client.** The inbox
  controller addresses a server-generated notification id. A device installation id is a
  **client-generated GUID** instead, minted on the device (class doc). Two consequences are visible in the code. First, the owner is never taken
  from the request: both actions re-derive `userId` from `ICurrentUserService.UserId`
  and pass it to the registrar, so a caller cannot register or delete a device on someone else's behalf.
  Because the id is client-supplied, both actions also refuse one that fails
  [DeviceInstallationId](#deviceinstallationid)`.IsValid` with a 400 before any registrar call, since every vendor adapter builds an address from it (class doc). The
  rule is 1 to 128 ASCII letters, digits, `-` or `_`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationId.cs`), and the refusal is the shared `InvalidInstallationId()` helper, an
  `Error.Validation("PushDevice.InvalidInstallationId", ...)` routed through `HandleFailure`.
  Second, the delete is deliberately indistinguishable between "no such installation" and "not yours":
  [IPushDeviceRegistrar](group-07-persistence-ef-core.md#ipushdeviceregistrar) verifies the owning
  `user:{id}` tag and reports both cases as success
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IPushDeviceRegistrar.cs`),
  so the endpoint cannot be used as an existence oracle for other users' installation ids (the action's own
  doc says the same).
  `[Rubric §11, Security]` assesses whether authorization and ownership are enforced at the boundary:
  class-level `[Authorize]` plus server-side ownership stamping plus an id-shape check plus a
  uniform 204 on delete is the whole posture here.
  `[Rubric §9, API & Contract Design]` assesses REST-shape consistency: both actions declare typed
  `[ProducesResponseType]` results (204 on success, plus `ProblemDetails` failure shapes: 400 and 409 on the
  upsert, 400 and 401 on the delete; the 409 answers an installation id owned by another user's device,
  and the client then mints a new id and retries, per the action doc) and share the `HandleFailure`-or-success
  return shape used across the group.
- **Walkthrough**
  - Primary-constructor DI of the registrar and the current-user service; the class is
    `sealed` and derives from `ApiControllerBase`, which supplies `HandleFailure`.
  - `UpsertAsync([FromBody] DeviceInstallationRequest request, ...)`: reads
    `currentUserService.UserId`; a null user short-circuits through
    `HandleFailure([Error.Unauthorized("PushDevice.Unauthorized", "User is not authenticated.")])`. A `request.InstallationId` that fails `DeviceInstallationId.IsValid` returns
    `InvalidInstallationId()`. Otherwise it awaits
    `registrar.UpsertAsync(userId.Value, request, cancellationToken)` and returns `NoContent()`
    (204) or `HandleFailure(result.Errors)`.
  - `DeleteAsync(string installationId, ...)`: the id arrives from the route
    (`[HttpDelete("{installationId}")]`). The same null-user guard runs, then the
    same id-shape check on the route value, then
    `registrar.DeleteAsync(userId.Value, installationId, cancellationToken)`, which is scoped to the
    owner (the port has no unscoped delete), and the action answers 204 on any non-failure.
- **Why it's built this way**: the controller is wrapped in
  `[FeatureGate(NotificationFeatures.PushNotifications)]`, so with the
  `Notification.PushNotifications` flag off its actions answer 404. Whether the routes exist at all is
  decided separately, by
  [NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider): the controller stays
  only in a host that registered an `IPushDeviceRegistrar`, and the inert one `AddInfrastructure`
  registers counts, so clients may call it unconditionally there (class doc). Routing all storage through
  [IPushDeviceRegistrar](group-07-persistence-ef-core.md#ipushdeviceregistrar) keeps the controller free
  of any push-provider detail, which is what lets the default implementation stay a no-op until a
  native push adapter is configured (Azure Notification Hubs, Amazon SNS or Firebase Cloud Messaging)
  ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: added to the MVC application parts by the API-layer
  [DependencyInjection](#dependencyinjection-4) helper below (`AddNotificationControllers`); called by a native client's login and logout flows. Covered by
  `DevicesControllerTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Notifications/DevicesControllerTests.cs`).

---

### InboxController
> MMCA.Common.API · `MMCA.Common.API.Controllers.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationInboxController.cs` · Level 9 · class (sealed)

- **What it is**: the REST controller for one user's in-app notification inbox: read the inbox (paged),
  read the unread count, mark one notification read, and mark everything read. An authenticated caller
  reaches only their own inbox. Note the file name and the type name differ: the class is
  `InboxController`, so the `[controller]` token in `[Route("Notifications/[controller]")]`
  yields `Notifications/Inbox`, but it lives in `NotificationInboxController.cs`. Each action's doc
  comment names its route in that form (for example `GET /Notifications/Inbox`).
- **Depends on**: [ApiControllerBase](group-12-api-hosting-mapping.md#apicontrollerbase);
  [ICurrentUserService](group-08-auth.md#icurrentuserservice); the handler contracts
  [`IQueryHandler<in TQuery, TResult>`](group-05-cqrs-pipeline.md#iqueryhandlerin-tquery-tresult) and
  [`ICommandHandler<in TCommand, TResult>`](group-05-cqrs-pipeline.md#icommandhandlerin-tcommand-tresult); the four use cases [GetMyNotificationsQuery](#getmynotificationsquery),
  [GetUnreadNotificationCountQuery](#getunreadnotificationcountquery),
  [MarkNotificationReadCommand](#marknotificationreadcommand) and
  [MarkAllNotificationsReadCommand](#markallnotificationsreadcommand);
  [UserNotificationDTO](#usernotificationdto); [PushNotification](#pushnotification) (for the
  `ScopeKeyMaxLength` constant);
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt),
  [Result](group-01-result-error-handling.md#result), [Error](group-01-result-error-handling.md#error);
  [NotificationFeatures](#notificationfeatures). Externals: ASP.NET Core MVC, `Asp.Versioning`,
  `Microsoft.FeatureManagement.Mvc`, and `System.ComponentModel.DataAnnotations` (`[Range]`,
  `[StringLength]`).
- **Concept introduced, the feature-gated controller that injects handlers directly.** There is no
  service layer between HTTP and the use cases: the constructor takes the four
  `IQueryHandler`/`ICommandHandler` closures it needs and every action does exactly three
  things, resolve the caller, build the query or command, translate the `Result` to a status code.
  Everything cross-cutting (logging, caching, validation, transaction) is added by the CQRS decorator
  pipeline around those handlers, so none of it appears here.
  `[Rubric §6, CQRS & Event-Driven]` assesses whether presentation delegates to command/query handlers
  rather than to service wrappers: this class is the reference shape for that.
  `[Rubric §11, Security]` assesses boundary authorization: a plain `[Authorize]` gates the
  class, since any authenticated identity may have an inbox and no capability is required, and every
  action re-scopes to `currentUserService.UserId` so the data read is user-scoped, not merely
  route-scoped. Contrast [NotificationsController](#notificationscontroller) below, whose broadcast
  surface carries the `notifications:manage` capability instead.
  `[Rubric §9, API & Contract Design]` assesses contract consistency: `[ApiVersion("1.0")]`,
  typed `[ProducesResponseType]` on each action, and query-string paging with `[Range(1, int.MaxValue)]`
  validation.
- **Concept introduced, the optional `scope` filter.** Three of the four actions take an optional
  `scope` query parameter bounded by `[StringLength(PushNotification.ScopeKeyMaxLength)]` (128
  characters, `MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`),
  which narrows the inbox to notifications carrying that scope plus the unscoped ones; omitting it
  returns everything (action doc). The parameter is threaded through the read, the badge
  count, and the bulk write on purpose: a scoped caller must never clear notifications its own inbox
  read hid from it. See
  [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html).
- **Walkthrough**
  - Primary-constructor DI of two query handlers, two command handlers, and the current-user service.
  - `GetInboxAsync`: `[HttpGet]`; `pageNumber` defaults to 1 and `pageSize` to 20, both `[Range(1, int.MaxValue)]`; `scope` is optional. A null user
    short-circuits to `Error.Unauthorized("Notification.Unauthorized", ...)`. It builds
    `new GetMyNotificationsQuery(userId.Value, pageNumber, pageSize, scope)`, awaits the
    handler, and returns 200 with the
    [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt) or
    `HandleFailure`.
  - `GetUnreadCountAsync`: route `unread-count` and
    `[ResponseCache(NoStore = true)]`, so the badge count is never served from a cache. It
    issues `new GetUnreadNotificationCountQuery(userId.Value, scope)` and returns the raw
    `int`.
  - `MarkReadAsync`: route `{id:int}/read`, the id bound `[FromRoute]` as
    `UserNotificationIdentifierType`. It issues
    `new MarkNotificationReadCommand(id, userId.Value)` and returns 204 or, per its declared
    contract, a 404 `ProblemDetails`.
  - `MarkAllReadAsync`: route `read-all`, no body, optional `scope`.
    It issues `new MarkAllNotificationsReadCommand(userId.Value, scope)` and returns 204.
- **Why it's built this way**: passing `userId` into every query and command keeps authorization a data
  concern rather than only a routing concern, which is what makes the same handlers reusable from a
  non-HTTP caller. The class-level `[FeatureGate(NotificationFeatures.PushNotifications)]`
  makes every inbox action answer 404 when the flag is off. A host that never registered the four inbox
  handlers has no inbox routes at all:
  [NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider) drops the controller
  there, so the host does not advertise endpoints it cannot serve.
- **Where it's used**: registered into MVC application parts by `AddNotificationControllers`
  ([DependencyInjection](#dependencyinjection-4), API layer, below); consumed by the in-app inbox UI (the
  unread badge plus the notification list). Covered by `NotificationInboxControllerTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Notifications/NotificationInboxControllerTests.cs`).

---

### NotificationsController
> MMCA.Common.API · `MMCA.Common.API.Controllers.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Notifications/NotificationsController.cs` · Level 9 · class (sealed)

- **What it is**: the manage-only REST controller for push notifications: `POST /Notifications` sends a
  notification to all recipients and returns 201, `GET /Notifications` returns the paged send history.
  Both actions require the `notifications:manage` capability.
- **Depends on**: the same controller family as [InboxController](#inboxcontroller)
  ([ApiControllerBase](group-12-api-hosting-mapping.md#apicontrollerbase),
  [ICurrentUserService](group-08-auth.md#icurrentuserservice),
  [Result](group-01-result-error-handling.md#result), [Error](group-01-result-error-handling.md#error),
  [`PagedCollectionResult<T>`](group-01-result-error-handling.md#pagedcollectionresultt),
  [NotificationFeatures](#notificationfeatures)), plus
  [HasPermissionAttribute](group-08-auth.md#haspermissionattribute) and
  [NotificationPermissions](#notificationpermissions),
  [SendPushNotificationCommand](#sendpushnotificationcommand),
  [GetNotificationHistoryQuery](#getnotificationhistoryquery),
  [SendPushNotificationRequest](#sendpushnotificationrequest),
  [PushNotificationDTO](#pushnotificationdto),
  [IdempotentAttribute](group-12-api-hosting-mapping.md#idempotentattribute) and
  [IdempotencyHeaders](group-08-auth.md#idempotencyheaders). Externals: ASP.NET Core MVC,
  `Asp.Versioning`, `Microsoft.FeatureManagement.Mvc`, and `System.ComponentModel.DataAnnotations` (`[Range]`).
- **Concept**: the feature-gated, handler-injecting controller shape is taught at
  [InboxController](#inboxcontroller). What differs here is the authorization boundary:
  `[HasPermission(NotificationPermissions.Manage)]` restricts both actions to callers holding
  the `notifications:manage` capability, because sending is a broadcast while the inbox is per-user.
  The gate names a capability rather than a role, so each host decides which of its roles holds it
  (class doc); see
  [NotificationPermissions](#notificationpermissions) for the constant and
  [HasPermissionAttribute](group-08-auth.md#haspermissionattribute) for the machinery behind the
  attribute.
  `[Rubric §11, Security]` assesses least privilege: the write side carries its own stricter,
  capability-based gate instead of reusing the authenticated-only one the inbox uses.
  `[Rubric §9, API & Contract Design]` assesses REST correctness: `SendAsync` answers 201
  with the notification as the body and no `Location` header, because no endpoint reads a single
  notification and a client that followed such an address would get a 404.
- **Concept introduced, two-level retry safety (response replay plus delivery dedup).** The send path is
  protected twice over, and the doc comment spells out why one level is not enough.
  `[Idempotent]` makes the [IdempotencyFilter](group-12-api-hosting-mapping.md#idempotencyfilter)
  replay the original HTTP response for a repeated `Idempotency-Key`
  ([ADR-017](https://ivanball.github.io/docs/adr/017-request-idempotency.html)). That protects the
  response, but only while the cached entry survives. So the action ALSO reads the raw header itself and
  carries it into the domain as the command's `DedupKey`, where a key that has already
  been seen returns the existing notification instead of sending a second time
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationCommand.cs`).
  The filter protects the response; the `DedupKey` protects delivery when the cache is cold, evicted, or
  degraded. See [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html).
  `[Rubric §29, Resilience & Business Continuity]` assesses whether a retried or replayed request can
  cause duplicate side effects: the two levels together mean a client can retry a send freely.
- **Walkthrough**
  - Primary-constructor DI of the send command handler, the history query handler, and the current-user
    service.
  - `SendAsync([FromBody] SendPushNotificationRequest request, ...)`: guards a null user with
    `Error.Unauthorized("Notification.Unauthorized", ...)`. It then reads
    `IdempotencyHeaders.IdempotencyKey` off `Request.Headers` directly; an absent or
    whitespace-only value leaves `dedupKey` null, which is the behavior where every send creates a new
    notification. The header is read manually rather than bound with
    `[FromHeader]` (and Sonar's S6932 suppressed with that reason) so protocol plumbing
    shared with the idempotency filter does not appear in the generated OpenAPI contract. It builds
    `new SendPushNotificationCommand(request, userId.Value) { DedupKey = dedupKey }`. The
    result is branched with `!result.TryGetValue(out var created)`: a failure goes to
    `HandleFailure(result.Errors)`, and a success returns
    `Created((Uri?)null, created)`, so the success path reads the bound `created` value rather than a null-forgiving
    `result.Value!`.
  - `GetHistoryAsync`: `[HttpGet]` with `[Range(1, int.MaxValue)]` paging,
    `pageSize` defaulting to 10. It runs
    `new GetNotificationHistoryQuery(pageNumber, pageSize)` and returns 200 with the paged
    [PushNotificationDTO](#pushnotificationdto) collection. Unlike the inbox, history takes no
    user filter and no null-user guard: the capability gate already established who may read it, and a
    holder sees every send.
- **Why it's built this way**: splitting the broadcast surface from the per-user inbox surface lets each
  controller carry exactly its own authorization gate, so widening the inbox's gate can never widen the
  send gate by accident. Both stay behind
  `[FeatureGate(NotificationFeatures.PushNotifications)]`, and this one is routed only in a host that
  registered the send and history handlers
  ([NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider)).
- **Where it's used**: registered via `AddNotificationControllers`
  ([DependencyInjection](#dependencyinjection-4), API layer, below); consumed by the organizer
  push-notification UI. Covered by `NotificationsControllerTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Notifications/NotificationsControllerTests.cs`).

---

### DependencyInjection
> MMCA.ADC.Notification.API · `MMCA.ADC.Notification.API` · `MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs` · Level 4 · class (static)

- **What it is**: the Notification module's *outermost* DI composition. Its single extension method
  `AddNotificationModule` assembles the whole module: application services, EF configuration, the
  SignalR push pipeline, the optional native-push channel, the one permission grant, and the framework
  controllers.
- **Depends on**: `IConfiguration` (its one parameter), the application-layer
  [DependencyInjection](#dependencyinjection-1)`.AddModuleNotificationApplication`,
  `AddNotificationInfrastructure(configuration)`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Notifications.cs`),
  `AddPushNotifications(configuration)`,
  `AddAzureNotificationHubsPush(configuration)` from `MMCA.Common.Azure`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`),
  `AddPermissions(...)` plus [NotificationPermissionGrants](#notificationpermissiongrants), and
  `AddControllers().AddNotificationControllers()` (the API-layer
  [DependencyInjection](#dependencyinjection-4)).
- **Concept, the module composition root as a single ordered method.** Where the application-layer
  [DependencyInjection](#dependencyinjection-1) registers only the application services (ADC's recipient
  provider and export service, plus the framework's notification handlers), this one composes every layer of the module in one readable sequence, so a reader can see the module's entire surface
  without opening five files. `[Rubric §3, Clean Architecture]` assesses layer separation: the calls
  descend from application to infrastructure to presentation in that order, and the framework pieces
  (`AddPushNotifications`, `AddAzureNotificationHubsPush`, `AddNotificationControllers`) come from
  `MMCA.Common` packages while the application registration (`AddModuleNotificationApplication`) and the
  permission grant are app-specific. The native-push vendor is
  chosen here, at the module edge, by calling the Azure Notification Hubs adapter from the separate
  `MMCA.Common.Azure` package, rather than inside the framework's core
  infrastructure. `[Rubric §11, Security]` shows in that grant: the doc comment states the module's one role grant in one place, that
  [NotificationPermissions](#notificationpermissions)`.Manage` is held by
  [RoleNames](group-24-identity-module.md#rolenames)`.Organizer` and by no other role, so an attendee cannot
  broadcast and no content editor holds a notification capability it was not given. The map itself
  lives in [NotificationPermissionGrants](#notificationpermissiongrants) rather than an inline lambda
  here, because the token-minting Identity host applies the identical binding.
- **Walkthrough**: an `extension(IServiceCollection services)` block containing
  `AddNotificationModule(IConfiguration)`. It calls
  `AddModuleNotificationApplication()` for ADC's recipient provider and data-export service and the
  framework's notification handlers,
  `AddNotificationInfrastructure(configuration)` for the EF configuration, the
  `NotificationSettings` bound from the `Notifications` section, and the retention sweep unless
  `Notifications:RetentionEnabled` is false (its doc comment), `AddPushNotifications(configuration)` for SignalR with the push sender and the
  live-channel publisher (the host maps the hub itself, with `MapNotificationHub()` in
  `MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), and `AddAzureNotificationHubsPush(configuration)`
  for the native third channel over Azure Notification Hubs. The comment on that call
  records that it is a no-op unless the `NativePush` configuration section is enabled and complete,
  which is why it is safe to call unconditionally in every environment. Then the single grant,
  `services.AddPermissions(NotificationPermissionGrants.Apply)`, and finally
  `services.AddControllers().AddNotificationControllers()`, which adds the framework's
  notification controllers as an explicit ASP.NET Core application part. All three stay routed in this
  host, because the earlier calls and `AddInfrastructure` register every service they take
  ([NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider)). The collection is returned for
  chaining.
- **Why it's built this way**: one method that a module's `Register` calls keeps the whole notification
  surface (handlers, persistence, push channels, grant, controllers) composed in one place, and naming
  the Azure adapter here keeps the vendor choice at the app edge. Registering the native channel
  unconditionally and letting configuration decide keeps environment differences in `appsettings`, not
  in code ([ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html)).
- **Where it's used**: called from [NotificationModule](#notificationmodule)`.Register`
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/NotificationModule.cs`).

### DependencyInjection
> MMCA.Common.API · `MMCA.Common.API.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/DependencyInjection.cs` · Level 10 · class (static)

*(API-layer notification DI. It is the last of five `DependencyInjection` entries in this group; the ADC
Notification module's one sits just before it, and all keep the raw type name as their heading.)*

- **What it is**: the API-layer DI helper for the notification subsystem. Its one member,
  `AddNotificationControllers`, adds this package's assembly to the MVC application parts, which makes
  the host's dependency on the three notification controllers explicit.
- **Depends on**: the [NotificationsController](#notificationscontroller) type, used only as an assembly
  anchor; externals `Microsoft.Extensions.DependencyInjection` (`IMvcBuilder`) and ASP.NET Core
  MVC application parts.
- **Concept introduced, an explicit application part for controllers that ship in a NuGet package.**
  ASP.NET Core discovers controllers through the host's application parts. The notification controllers
  live in `MMCA.Common.API`, a referenced package, and the member's own documentation
  records that a referencing host usually discovers them already: the SDK-generated
  `MvcApplicationPartsAssemblyInfo` lists every referenced assembly that depends on MVC, and adding
  the part again maps no controller twice. The call therefore states the dependency rather than switching something
  on. What decides is
  [NotificationControllerFeatureProvider](#notificationcontrollerfeatureprovider): in a host composed
  with `AddAPI`, each controller is routed and documented only when the built host holds the services it
  takes. For the inbox and the sender's side the host calls `AddNotificationApplicationServices`, before
  or after this call; without it those routes answer 404. The device registrations need an
  `IPushDeviceRegistrar`, which `AddInfrastructure` registers. `AddNotificationControllers` is written as an
  `extension(IMvcBuilder builder)` member that calls
  `builder.AddApplicationPart(typeof(NotificationsController).Assembly)`, which covers all
  three controllers in one call because they share an assembly.
  `[Rubric §7, Microservices Readiness]` assesses whether a capability packages cleanly for reuse across
  hosts: shipping the controllers together with their own one-line registration means the whole
  notification HTTP surface moves into an extracted service without editing the controllers.
  `[Rubric §3, Clean Architecture]` assesses whether composition stays at the edge: the host's
  composition root names the notification surface it depends on instead of leaving it implicit in a
  package reference.
- **Walkthrough**: inside the `extension(IMvcBuilder builder)` block,
  `AddNotificationControllers()` adds the application part and returns the builder
  for fluent chaining. There is no other member; the class is `static`.
- **Why it's built this way**: exposing the registration as a named `extension(IMvcBuilder)` member keeps
  a host's composition root declarative and reads as
  `AddControllers().AddNotificationControllers()` (see
  [primer §4](00-primer.md#c-extensiont-types-read-this-once)). This is the API counterpart to the
  Application-layer `AddNotificationApplicationServices` (its entry is earlier in this group): one call wires the handlers, the other
  names the controllers that expose them over HTTP, and only the handler registration decides whether
  the inbox and send routes exist.
- **Where it's used**: called from a consuming host's MVC setup, alongside the Application-layer
  registration. ADC's Notification module is the caller
  (`MMCA.ADC/Source/Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs`); the
  framework's own controller discovery tests call it too.

---

### NotificationControllerFeatureProvider
> MMCA.Common.API · `MMCA.Common.API.Notifications` · `MMCA.Common/Source/Presentation/MMCA.Common.API/Notifications/NotificationControllerFeatureProvider.cs` · Level 10 · class (internal sealed)

- **What it is**: an MVC feature provider that keeps each of the framework's three notification
  controllers only in a host that registered the services its constructor takes. In any other host the
  controller is removed from discovery, so its routes answer 404 and are absent from the OpenAPI document.
- **Depends on**: [InboxController](#inboxcontroller),
  [NotificationsController](#notificationscontroller) and [DevicesController](#devicescontroller) (the
  fixed list it judges); [ICurrentUserService](group-08-auth.md#icurrentuserservice) (the one constructor
  parameter it ignores). Externals: ASP.NET Core MVC (`IApplicationFeatureProvider<ControllerFeature>`,
  `ApplicationPart`) and `Microsoft.Extensions.DependencyInjection` (`IServiceCollection`, its one
  constructor parameter).
- **Concept introduced, routes that follow the registrations.** The three controllers ship inside
  `MMCA.Common.API`, so MVC finds them in every host that references the package, including hosts that
  have nothing to do with notifications. A controller whose handlers are not registered could only fail
  at request time. This provider asks the service collection instead: a controller that cannot be served
  is not mapped. It has the same mechanism as
  [ModuleControllerFeatureProvider](group-12-api-hosting-mapping.md#modulecontrollerfeatureprovider),
  which removes the controllers of disabled modules, but the input is what the host registered rather
  than a configuration switch.
  `[Rubric §9, API & Contract Design]` assesses whether the published contract matches what the host can
  do: the routes and the OpenAPI document list only endpoints that can answer.
  `[Rubric §11, Security]` assesses the exposed surface: a host without notifications has no
  notification endpoints to probe.
- **Walkthrough**
  - `NotificationControllers`: a private static array with the three controller types.
  - `PopulateFeature(parts, feature)`: for each discovered controller in that list, takes the parameter
    types of its single constructor, leaves out `ICurrentUserService`, and removes the controller from
    `feature.Controllers` unless every remaining type is registered. One missing service removes the whole
    controller, because none of its actions could be served.
  - `IsRegistered(Type service)`: true when a non-keyed descriptor has that service type, or its open
    generic definition when the service is a constructed generic.
- **Why it's built this way**: MVC discovers controllers when the built host first reads its endpoints,
  so the provider reads a complete collection and the order of the registration calls does not matter
  (class remarks). `ICurrentUserService` does not decide because every host registers it, and a host that
  forgot to must fail loudly instead of losing its routes. See
  [ADR-024](https://ivanball.github.io/docs/adr/024-push-notifications.html).
- **Where it's used**: added to the application part manager by `AddAPI`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`), so every host composed with
  that call gets it. In practice the inbox and send controllers follow `AddNotificationApplicationServices`,
  while [DevicesController](#devicescontroller) stays in any host that calls `AddInfrastructure`, which
  registers an inert `IPushDeviceRegistrar`. Covered by `NotificationControllerDiscoveryTests`
  (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Notifications/NotificationControllerDiscoveryTests.cs`),
  which checks the 404 answers, the endpoint list and the OpenAPI document with and without the services,
  in both registration orders, and with each inbox handler missing in turn.

---


---
[⬅ Caching](group-09-caching.md)  •  [Index](00-index.md)  •  [Navigation Metadata & Populators (EF-decoupled eager loading) ➡](group-11-navigation-populators.md)
