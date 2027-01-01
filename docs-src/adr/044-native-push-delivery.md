# ADR-044: Native Push Delivery (the Third Notification Channel)

## Status
Accepted (2026-07-11). Amends ADR-024. The framework pipeline is implemented and inert by
default; each consumer switches it on by provisioning a notification hub with platform
credentials and enabling the `NativePush` configuration section. Revised 2026-10-01 (UI.Maui
ships credentialed FCM/APNs token providers and token-rotation re-registration; see Revision below).
Revised 2026-10-06: the device DELETE route is `/Notifications/Devices/{installationId}`.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the releases that moved the device controller, the
registration service and the registrar.
Revised 2026-10-24: the Notification Hubs sender and registrar moved to MMCA.Common.Azure, registered by `AddAzureNotificationHubsPush` ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)); see Revision (2026-10-24).
Revised 2026-10-25: two more delivery adapters ship, SNS mobile push over a DynamoDB registry (MMCA.Common.Aws) and FCM HTTP v1 over a Firestore registry (MMCA.Common.Gcp), and the payload builders moved into the core; see Revision (2026-10-25).
Revised 2026-10-26: anchors refreshed after the releases that moved the SNS sender and registrar and the core payload builders.
Revised 2026-10-28: the hub-call cost consequence is scoped to the Notification Hubs adapter, with the SNS per-endpoint cost beside it, and the native-leg anchor is corrected.
Revised 2026-11-07: `INativePushSender.BroadcastAsync` and the SNS and FCM broadcast topics are removed (breaking), and the Notification Hubs sender attempts every chunk on both platforms and rethrows the collected failures at the end; see Revision (2026-11-07).
Revised 2026-11-07 (v1.280.0, breaking): `SendToUsersAsync` returns a per-platform `NativePushOutcome` instead of throwing, and the handler records it on each notification for a "Phone delivery" column; see Revision (2026-11-07): per-platform outcome.
Revised 2026-11-23: anchors refreshed after the releases since v1.280.0 that moved the registrar interface, the three adapters' registration calls, senders and registrars, the startup tripwire and the client sign-out leg.
Revised 2026-12-05 (MMCA.Common v1.335.0): the client asks for notification permission outside the registration lock, bounds the FCM token fetch at 10 seconds and still sends the sign-out DELETE after a 5-second lock wait, and the device endpoints refuse a malformed installation id with 400 `PushDevice.InvalidInstallationId`; the Decision is corrected in place.
Revised 2026-12-06: the native leg runs in the paged `DeliverPushNotificationPageInternalCommand` (ADR-114), not in `SendPushNotificationHandler`, so its at-least-once mechanism is per page; account erasure requires the internal command scheduler; anchors refreshed; see Revision (2026-12-06).
Revised 2026-12-08: the domain method that stores the native outcome is `PushNotification.AddNativePushOutcome`, which adds each page's counts to the stored ones (the 2026-11-07 revision's `RecordNativePushOutcome` no longer exists); anchors refreshed after the 2026-12-07 tripwire AuditTrail check and UI.Maui changes; see Revision (2026-12-08).
Revised 2027-01-01: the Decision states the registration conflict path: a PUT for an installation id another user holds under a different push channel answers 409 `PushDevice.InstallationConflict` on all three adapters, and the client then creates a new installation id and retries once; see Revision (2027-01-01).

## Context
ADR-024 established two notification channels: a durable per-user `UserNotification` inbox (the
source of truth) and a transient SignalR push behind `IPushNotificationSender`. Both stop at the
edge of a connected client: a phone with the app backgrounded, killed, or offline hears nothing
until the next launch. Conference announcements ("lunch is served", "room change") are exactly
the messages that must reach pockets, not open tabs.

OS-level delivery needs three things the framework did not have: a per-device registration
store keyed to users, a sender that speaks FCM v1 (Android) and APNs (iOS), and a client-side
lifecycle that registers the device after sign-in and unregisters it before sign-out. It also
needs credentials (a Firebase service account, an APNs auth key) that cannot live in source and
may not exist when the code ships.

## Decision
- **Two Application abstractions, Null by default** (the ADR-024 pattern):
  `INativePushSender` (user-targeted native sends only, `SendToUsersAsync`, returning a
  `NativePushOutcome`; `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INativePushSender.cs`) and `IPushDeviceRegistrar`
  (installation upsert/delete, `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IPushDeviceRegistrar.cs`, `UpsertAsync`, `DeleteAsync`, `DeleteAllForUserAsync`, which removes
  every installation one user holds). `AddInfrastructure` TryAdds no-op defaults.
- **Account erasure removes the user's devices.** `DeleteUserHandlerBase` takes a required
  `IInternalCommandScheduler`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`)
  and schedules `DeleteUserPushInstallationsInternalCommand` in the erasure's unit of work
  (the command at `DeleteUserPushInstallationsInternalCommand.cs`); a scheduling
  failure fails the erasure. Its
  handler calls `DeleteAllForUserAsync` (`DeleteUserPushInstallationsInternalCommandHandler.cs`), so
  a failure retries as a durable internal command (`IPushDeviceRegistrar.cs`). Every registrar
  implements it: the Null default
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullPushDeviceRegistrar.cs`),
  Azure Notification Hubs by listing the registrations under the user's `user:{id}` owner tag and
  reading each one's `$InstallationId` system tag
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubDeviceRegistrar.cs`, `FindInstallationIdsAsync`),
  SNS through the `UserId` index
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushDeviceRegistrar.cs`) and FCM
  through its Firestore registry query
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`). ADC
  runs erasure on its Identity service, which registers `AddAzureNotificationHubsPush` so the
  registrar reaches the hub devices register in
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), and its `DeleteUserHandler`
  takes the scheduler and forwards it to the base
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`). Store does the same
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/DeleteUser/DeleteUserHandler.cs`).
- **Three delivery adapters, one registration call each.** Each call implements both abstractions
  and swaps them in only when `NativePush:Enabled` is true AND its own section is complete, so hosts
  call it unconditionally and deployments flip the channel on by configuration alone:
  - **Azure Notification Hubs**, `AddAzureNotificationHubsPush(configuration)` (MMCA.Common.Azure),
    gated on `ConnectionString` and `HubName`. One hub abstracts both platforms behind one API, holds
    the platform credentials outside our code, and its installation model gives upsert semantics
    with client-generated stable ids. The free tier covers conference volumes.
  - **AWS SNS mobile push**, `AddAmazonSnsPush(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`), gated on
    `NativePush:Sns` carrying `InstallationsTable` and at least one of
    `FcmPlatformApplicationArn` / `ApnsPlatformApplicationArn` (`.../MMCA.Common.Aws/Notifications/SnsNativePushSettings.cs`). SNS keeps
    no owner per endpoint, so a DynamoDB table is the installation registry: partition key
    `InstallationId`, global secondary index `UserId-index` on `UserId` (`.../MMCA.Common.Aws/Notifications/SnsInstallationRegistry.cs`). The ownership and handover
    rule is one conditional write, `attribute_not_exists(InstallationId) OR UserId = :me OR
    PushChannel = :channel` (`SnsInstallationRegistry.cs`, applied), so it holds under
    concurrency without a lock. Endpoints are subscribed to no topic (the broadcast topic was removed;
    see Revision (2026-11-07)), and an endpoint SNS reports disabled or missing is removed with its row on send
    (`SnsNativePushSender.cs`, `RemoveStaleAsync`).
  - **Google FCM HTTP v1**, `AddFirebaseCloudMessagingPush(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`), gated on
    `NativePush:Fcm` carrying `ProjectId` and `InstallationsCollection`
    (`.../MMCA.Common.Gcp/Notifications/FcmNativePushSettings.cs`), with
    Application Default Credentials. A Firestore collection is the
    registry, one document per installation id, and every ownership decision is a Firestore
    transaction (`.../MMCA.Common.Gcp/Notifications/FirestoreInstallationRegistry.cs`).
    Only FCM registration tokens are accepted: an APNs-platform registration fails validation with
    `PushDevice.UnsupportedPlatform` (`Notifications/FcmPushDeviceRegistrar.cs`), so an iOS
    client registers its FCM token on this adapter. The registrar subscribes tokens to no topic (see
    Revision (2026-11-07)), and a send that reports the token unregistered, or
    names it as an invalid registration token, prunes the installation
    (`Notifications/FcmSendOutcome.cs`, `FcmNativePushSender.cs`). The token target is set
    under a scoped CS0618 suppression (`Notifications/FcmPushMessage.cs`): FirebaseAdmin 3.6+
    deprecates `Message.Token` in favour of Firebase installation ids (FIDs), kept deliberately because
    this adapter registers FCM registration tokens and the FCM HTTP v1 API still accepts a token target.
    The exit is moving registration and send to FIDs together.
- **A lost adapter call fails startup.** `NativePush:Enabled=true` while `INativePushSender` is
  still the Null sender fails validation with a message naming all three calls and their keys
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, message).
- **Sends target users, never raw tokens**; a user's every device gets the message. On Notification
  Hubs installations are tagged `user:{id}` and tag expressions are OR-chunked at the hub's 20-tag
  cap (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/NativePushUserTags.cs`, unit-tested), so audience size is unbounded. The SNS and FCM registries look installations up by
  their `UserId` field instead (`SnsInstallationRegistry.cs`; Firestore queries at most 30 users
  at a time, `FirestoreInstallationRegistry.cs`).
- **One payload shape in the core.** `NativePushPayloads.BuildFcmV1Payload` and `BuildApnsPayload`
  are public in `MMCA.Common.Infrastructure.Notifications.Push`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs`),
  called by the Notification Hubs sender
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`)
  and the SNS message builder
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushMessage.cs`). The FCM adapter
  maps the same fields onto FirebaseAdmin's typed `Message` instead of raw JSON
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs`), with a
  test pinning the equivalence.
- **The paged delivery command carries the third leg.** `SendPushNotificationHandler` only writes
  the `Pending` audit row and schedules the first `DeliverPushNotificationPageInternalCommand`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`); the fan-out runs page by page in that `ITransactional` internal command (ADR-114, `DeliverPushNotificationPageInternalCommand.cs`), one page of `NotificationSettings.DeliveryPageSize`
  recipients each (default 500, `NotificationSettings.cs`). Each page writes its inbox rows, runs
  the SignalR leg, then calls `INativePushSender.SendToUsersAsync` for the same page inside its own
  non-fatal catch (`DeliverPushNotificationPageInternalCommandHandler.cs`, `SendNativeAsync`). The audit status stays owned by the SignalR leg: a page whose live leg throws marks
  the notification `Failed`, and the last page moves a still-`Pending` one to `Sent`. The inbox remains the source of truth, and a hub outage must not fail the command or
  the other channels.
- **`DevicesController` (PUT `/Notifications/Devices`, DELETE `/Notifications/Devices/{installationId}`, `DevicesController.cs`)** ships in `MMCA.Common.API` via
  the existing `AddNotificationControllers` application part, `[Authorize]` for any signed-in
  user and feature-gated with the same `Notification.PushNotifications` flag as the rest of the
  pipeline. Ownership is stamped server-side from the current user; installation ids are
  client-generated GUIDs (not enumerable), and both actions refuse an id that fails
  `DeviceInstallationId.IsValid` (1 to 128 characters of `[A-Za-z0-9_-]`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Notifications/PushNotifications/DeviceInstallationId.cs`) with 400 `PushDevice.InvalidInstallationId` (`DevicesController.cs`), so a route value that bypasses the request record cannot carry `/` or `..` into a
  registry key. DELETE is idempotent and owner-scoped:
  `IPushDeviceRegistrar.DeleteAsync(userId, installationId, ct)` takes the owning user, and an
  unknown id and another user's id both answer success without deleting anything.
- **A PUT does not take over another user's device.** An installation id names a device, so
  `IPushDeviceRegistrar.UpsertAsync` hands an id another user holds to the caller when the request
  presents the installation's current push channel (the same phone changing hands). When the channel
  differs, nothing is overwritten and the PUT answers 409 `PushDevice.InstallationConflict`. All three
  registrars apply this rule: Notification Hubs reads the installation before it writes
  (`AzureNotificationHubDeviceRegistrar.cs`, `ClaimedByAnotherDeviceAsync`), a separate read and
  not an atomic check. SNS refuses on a strongly consistent read, before it creates anything, and
  repeats the rule atomically in the conditional write described above, for a row that appears in
  between (`SnsPushDeviceRegistrar.cs`, `RegisterAsync`; `SnsInstallationRegistry.cs`, `TryPutAsync`).
  FCM decides inside the Firestore transaction (`FirestoreInstallationRegistry.cs`, `TryClaimAsync`).
- **Client orchestration behind two UI capability contracts** (ADR-042 pattern): `IPushRegistrationService`
  (register after sign-in, unregister BEFORE sign-out - the delete call is authenticated) and
  `IPushDeviceTokenProvider` (the platform token extension point). UI.Maui ships `MauiPushRegistrationService`
  (stable installation id in `IDevicePreferences`, sync over the named API client, with a `SemaphoreSlim`
  serializing registration passes,
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs`).
  A pass first asks the token provider for the platform's notification permission,
  `IPushDeviceTokenProvider.RequestPermissionAsync`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/Notifications/IPushDeviceTokenProvider.cs`),
  OUTSIDE the registration lock and with no timeout, because the prompt waits on the user
  (`MauiPushRegistrationService.cs`); the non-interactive token fetch is bounded at 10 seconds on both
  platforms (`FcmPushDeviceTokenProvider.cs`; `ApnsPushDeviceTokenProvider.cs`). While the
  preference store survives, the installation id stays the same until the server answers a PUT with
  409: the pass then creates a new id, stores it in the preferences and retries the PUT once (`MauiPushRegistrationService.cs`, `RegisterCoreAsync`); a
  second refusal ends the pass unregistered. `UnregisterAsync` waits at
  most 5 seconds for a pass in flight and, on timeout, still sends the DELETE for the stored installation id
  without the lock (`MauiPushRegistrationService.cs`), so a stuck registration cannot leave the device row
  bound to a signed-out user. The token provider defaults to `NullPushDeviceTokenProvider` (TryAdd,
  `MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`); the opt-in
  `AddMauiPushDeviceTokenProvider()` (`MMCA.Common.UI.Maui/DependencyInjection.cs`) replaces it with
  `FcmPushDeviceTokenProvider` on Android (gated on the `Push:Fcm` section, `FcmPushDeviceTokenProvider.cs`)
  and `ApnsPushDeviceTokenProvider` on iOS/MacCatalyst (gated on `Push:Apns:Enabled`,
  `ApnsPushDeviceTokenProvider.cs`), while the windows TFM keeps the Null default. A build WITHOUT push
  credentials is therefore wired but inert end to end. `PushRegistrationListener` (rendered through the host
  layout extension point) re-registers on auth-state changes, and on Android
  `MauiFirebaseMessagingService.OnNewToken` re-registers when FCM rotates the token
  (`MauiFirebaseMessagingService.cs`). `AuthUIService` owns the unregister leg: `LogoutAsync` and
  `RevokeAllSessionsAsync` both call `UnregisterPushAsync` before the local sign-out (`AuthUIService.cs`);
  `RevokeAllSessionsAsync` does so only after the server revoke succeeded.

## Consequences
- On Notification Hubs, sends fan out per 20-user chunk and per platform: an audience of N users
  costs `ceil(N/20) * 2` hub calls. Acceptable at conference scale; a template-based send can
  consolidate later without touching callers. The SNS adapter instead costs at least one DynamoDB
  query per distinct user (the registry pages until `LastEvaluatedKey` is empty, `SnsInstallationRegistry.cs`, `LastEvaluatedKey`) plus one publish per distinct
  endpoint (`SnsNativePushSender.cs`, `PublishAsync`), sent to at most 16 users
  at a time (`MaxConcurrentUsers`, `Parallel.ForEachAsync`), and a disabled or
  missing endpoint adds its removal calls (`SnsNativePushSender.cs`). The FCM adapter costs one
  Firestore query per 30 distinct users (`FcmNativePushSender.cs`, `FirestoreInstallationRegistry.cs`) plus one `SendEachAsync` per 500 distinct tokens
  (`FcmNativePushSender.cs`, `IFcmMessagingClient.cs`). Every count is per delivery page, since each page calls the sender
  for its own recipients.
- On Notification Hubs one failing send does not stop the rest. Every 20-tag chunk is attempted on
  both platforms; a failure is counted and the loop continues, and the counts and the first failure
  come back in the outcome rather than as an exception
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`, `TrySendAsync`). The caller's own cancellation is not counted and stops the loop.
- The third leg is best-effort: each delivery page awaits it inside a non-fatal catch
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`),
  adding the page's per-platform counts to the notification but keeping no per-device
  delivery tracking. Each page is an at-least-once internal command: a page that rolled back after
  sending runs again in full, while a re-run of a page that already committed finds its inbox rows
  and completes without delivering (`PageAlreadyCommittedAsync`). The live
  and native legs are therefore at-least-once and a device can receive the same OS push twice, while
  the inbox rows are exactly-once. The observability surface is the vendor's delivery
  telemetry plus each adapter's own log messages (for SNS, `SnsNativePushSender.cs`; for
  FCM, `FcmNativePushSender.cs`); the inbox remains the recovery path.
- A delete verifies ownership before it acts: the registrar reads the installation and checks
  the `user:{id}` tag `UpsertAsync` stamped on it
  (`AzureNotificationHubDeviceRegistrar.cs`, unknown-id success), so an id belonging to someone else deletes
  nothing. That costs an extra hub round trip per delete, and the response cannot tell a caller
  which case it hit: an unknown id and a foreign one both answer success, deliberately, so the
  endpoint is not an existence oracle for other users' installation ids.
- Consumers must update PRIVACY.md/store data-safety forms (push tokens are device identifiers)
  BEFORE store metadata mentions push. Credential provisioning (Firebase service account, APNs
  key) is a manual runbook step per app; until done, the hub rejects sends and the client
  token provider yields nothing - both by design.
- `INativePushSender` is a constructor parameter of the internal
  `DeliverPushNotificationPageInternalCommandHandler` (DI-resolved, `DeliverPushNotificationPageInternalCommandHandler.cs`); `SendPushNotificationHandler` takes
  none (`SendPushNotificationHandler.cs`).

## Revision (2026-10-01)
The client half of the pipeline is no longer Null-only. `MMCA.Common.UI.Maui` ships credentialed
token providers behind the opt-in `AddMauiPushDeviceTokenProvider()`
(`MMCA.Common.UI.Maui/DependencyInjection.cs`): `FcmPushDeviceTokenProvider` on Android,
which yields nothing unless the four `Push:Fcm` values are present
(`FcmPushDeviceTokenProvider.cs`), and `ApnsPushDeviceTokenProvider` on iOS/MacCatalyst,
gated on `Push:Apns:Enabled` (`ApnsPushDeviceTokenProvider.cs`) and fed by `ApnsTokenBridge`.
The windows TFM registers nothing and keeps the `NullPushDeviceTokenProvider` TryAdd default
(`MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`), so the inert-without-credentials
property holds. Android also gains a second registration trigger: `MauiFirebaseMessagingService`
re-registers on FCM token rotation (`MauiFirebaseMessagingService.cs`), and
`MauiPushRegistrationService` serializes concurrent passes with a `SemaphoreSlim`
(`MauiPushRegistrationService.cs`). The unregister leg runs from both `LogoutAsync` and
`RevokeAllSessionsAsync` (`AuthUIService.cs`). The Consequences entry on the third leg
now reads best-effort rather than fire-and-forget: the native send is awaited inside a non-fatal
catch, and because `SendPushNotificationCommand` is `ITransactional` a retried final save re-runs
the live legs, making native delivery at-least-once (`SendPushNotificationHandler.cs`).
The server-side decision (Notification Hubs, `user:{id}` tags, the Null-by-default sender and
registrar) is unchanged.

## Revision (2026-10-06)
- The Decision entry on `DevicesController` now names the DELETE route correctly: PUT is the bare
  `/Notifications/Devices` route and DELETE is `/Notifications/Devices/{installationId}`
  (`DevicesController.cs`).
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: Notification Hubs, `user:{id}` tags, the
Null-by-default sender and registrar, and the unregister leg running before the local sign-out in both
`LogoutAsync` and `RevokeAllSessionsAsync`.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: Notification Hubs, `user:{id}` tags, the
Null-by-default sender and registrar, the owner-scoped idempotent DELETE, and the unregister leg running
before the local sign-out.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves the Notification Hubs implementation out of
MMCA.Common.Infrastructure into the `MMCA.Common.Azure` adapter. The decision is unchanged: the
Null-by-default sender and registrar, the `NativePush` section enabled AND complete as the gate, and
`user:{id}` tags.

1. **Registration renamed.** `AddNativePushNotifications(configuration)` is now
   `AddAzureNotificationHubsPush(configuration)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`), with the same
   gate on `Enabled`, `ConnectionString` and `HubName` before it registers the sender and
   registrar.
2. **Types moved.** `AzureNotificationHubNativePushSender`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`)
   and `AzureNotificationHubDeviceRegistrar` (`Notifications/AzureNotificationHubDeviceRegistrar.cs`)
   live in `MMCA.Common.Azure.Notifications`, and `NativePushSettings` is now
   `AzureNotificationHubSettings` (`Notifications/AzureNotificationHubSettings.cs`). The `NativePush`
   section and its keys are unchanged (`MMCA.Common/CHANGELOG.md`).
3. **A lost call fails startup.** `NativePush:Enabled=true` while `INativePushSender` is still the
   Null sender fails `ValidateOnStart`, naming the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`).
4. **Corrected in place:** the Decision bullet that named `AddNativePushNotifications(configuration)`.
  

## Revision (2026-10-25)
MMCA.Common v1.257.0 adds two native push adapters beside Notification Hubs
(`MMCA.Common/CHANGELOG.md`). The pipeline is unchanged: the Null-by-default sender and
registrar, the `NativePush:Enabled` gate, user-targeted sends, the owner-scoped idempotent DELETE and
the client lifecycle. The Decision now describes three adapters.

1. **SNS mobile push** (`AddAmazonSnsPush`, MMCA.Common.Aws) over a DynamoDB installation registry
   with the `UserId-index` global secondary index, the ownership and handover rule as one conditional
   write, a broadcast topic, and disabled-endpoint pruning on send (anchors in the Decision).
2. **FCM HTTP v1** (`AddFirebaseCloudMessagingPush`, MMCA.Common.Gcp) over a Firestore registry
   updated inside transactions. FCM registration tokens only: an APNs-platform registration fails
   validation. Broadcast uses an FCM topic, and unregistered tokens are pruned on send.
3. **Payload builders moved into the core.** `NativePushPayloads.BuildFcmV1Payload` and
   `BuildApnsPayload` are public in `MMCA.Common.Infrastructure.Notifications.Push`, with output
   byte-identical to the former Azure-internal builders (`MMCA.Common/CHANGELOG.md`). The 20-tag
   chunking stays in the Azure adapter as `NativePushUserTags`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/NativePushUserTags.cs`); the
   Decision bullet that credited it to `NativePushPayloads` is corrected in place.
4. **The startup tripwire names all three calls**
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, `MMCA.Common/CHANGELOG.md`).
5. **Scoped CS0618 suppression on `Message.Token`**
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs`, rationale and
   exit): FirebaseAdmin 3.6+ deprecates tokens for FIDs, while the topic-subscription
   APIs take tokens only. The exit is moving registration and send to FIDs together.
6. **Rejected alternative: registry rows in each consumer's own database.** Keeping the SNS and FCM
   installations as rows in each consumer's database was weighed on 2026-10-24 and rejected (a design
   decision recorded here, not in source): an adapter-owned table would need a migration and a PR in every
   consumer that enables push, and the adapter would no longer hold everything its capability needs.
   Revisit if a consumer must keep installation data inside its own database for a residency or audit
   reason. The registries are vendor-side resources provisioned outside the application instead
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`).
7. The Consequences entries on hub-call cost (`ceil(N/20) * 2`) and on the tag-based delete check
   describe the Notification Hubs adapter. The SNS and FCM registrars enforce the same owner-scoped
   delete and channel handover through the DynamoDB condition and the Firestore transaction
   (`AwsServiceCollectionExtensions.cs`, `GcpServiceCollectionExtensions.cs`).

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: three delivery adapters, the Null-by-default
sender and registrar, the `NativePush:Enabled` gate, and one payload shape in the core.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: three delivery adapters, the Null-by-default
sender and registrar, the `NativePush:Enabled` gate, and the best-effort native leg with at-least-once
delivery. One Consequences entry is scoped.

1. **Send cost scoped per adapter.** The Consequences entry on `ceil(N/20) * 2` calls now names
   Notification Hubs, since the Decision describes three adapters, and gives the other two beside
   it. The SNS sender costs at least one DynamoDB query per distinct user, because
   `QueryByUserAsync` pages until `LastEvaluatedKey` is empty
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsInstallationRegistry.cs`),
   plus one publish per distinct endpoint (`Notifications/SnsNativePushSender.cs`), with
   stale-endpoint removal calls on top. The FCM sender costs one Firestore query per 30
   distinct users and one `SendEachAsync` per 500 distinct tokens
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmNativePushSender.cs`, `FirestoreInstallationRegistry.cs`, `IFcmMessagingClient.cs`).
2. **Observability no longer credited to the hub alone.** The same Consequences entry now names
   each adapter's log messages beside the vendor telemetry (`SnsNativePushSender.cs`, `FcmNativePushSender.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-07)
Two breaking removals and one delivery fix in the Common release after v1.277.0
(`MMCA.Common/CHANGELOG.md`). User-targeted sends, the three adapters, the Null defaults and the
best-effort native leg are unchanged.

1. **`BroadcastAsync` is removed.** `INativePushSender` now declares `SendToUsersAsync` alone
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INativePushSender.cs`), and the method is gone from `NullNativePushSender`, the Notification Hubs sender and the
   SNS and FCM senders. No first-party host called it. A class of a consumer's own that implements the
   interface deletes its `BroadcastAsync`; a caller has no replacement.
2. **The SNS and FCM broadcast topics are removed.** The `NativePush:Sns:BroadcastTopicArn` and
   `NativePush:Fcm:BroadcastTopic` settings are gone, so neither is part of an adapter's completeness
   gate any more (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsNativePushSettings.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmNativePushSettings.cs`), and a
   malformed topic name can no longer fail startup. The SNS registrar no longer subscribes an endpoint
   to a topic, and the identity's documented permissions drop the topic actions
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`); the FCM
   registrar no longer subscribes or unsubscribes tokens, so a registration is the Firestore document
   alone. The CS0618 rationale in the Decision no longer leans on the topic APIs
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs`). Deployments
   delete both keys; the topics can be deleted.
3. **The Notification Hubs sender attempts every chunk on both platforms.** Before, the first failing
   send (an APNs rejection, say) ended the loop, skipping the remaining chunks and the FCM sends after
   it. `SendToUsersAsync` now sends FCM v1 and APNs for every 20-tag chunk through `TrySendAsync`, which
   logs and collects a failure instead of throwing
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`), and rethrows at the end, the single failure as itself through `ExceptionDispatchInfo` and
   several as an `AggregateException`. `SendPushNotificationHandler`'s non-fatal catch
   therefore still sees the failure and logs its warning. The catch filter excludes the caller's own
   cancellation, which still stops the loop at once. A new Consequences entry records it.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-11-07): per-platform outcome
On 2026-10-17 iOS delivery failed for every recipient and nobody in the app could tell: the only trace
was a log Warning. MMCA.Common v1.280.0 makes the native leg report what it achieved, per platform,
and shows it to the organizer who pressed Send (`MMCA.Common/CHANGELOG.md`). User-targeted
sends, the three adapters, the Null defaults, the best-effort leg and the SignalR-owned `Status` are
unchanged.

1. **The interface returns an outcome (breaking).** `SendToUsersAsync` returns
   `Task<NativePushOutcome>` and reports a failed send instead of throwing; only the caller's own
   cancellation propagates
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/INativePushSender.cs`).
   `NativePushOutcome` carries `Android` and `Apple` (`NativePushPlatformCounts?`, null when that
   platform was not attempted), the `Unit`, the `FirstFailure`, `HasFailures`, `None` and `From(...)`
   (`.../Notifications/NativePushOutcome.cs`); `NativePushPlatformCounts` is `Sent`, `Failed` and
   `Attempted` (`.../Notifications/NativePushPlatformCounts.cs`). `NullNativePushSender` returns
   `None` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NullNativePushSender.cs`).
   A custom sender changes its return type, and a Moq mock returns
   `NativePushOutcome.None` (`MMCA.Common/UPGRADING.md`).
2. **Units per provider** (`NativePushDeliveryUnit`, `.../Notifications/NativePushDeliveryUnit.cs`):
   - Notification Hubs counts `Batch`, one per 20-user chunk per platform, Android for FCM v1 and
     Apple for APNs, because the hub reports per send only, never per device. The rethrow the previous
     revision added is gone: the counts and the first failure are returned
     (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`). An audience of 8 users therefore shows "1 of 1 batch".
   - SNS counts `Endpoint`, on the platform of the endpoint's platform application (`fcmv1` Android,
     `apns` Apple); a disabled or missing endpoint counts as failed, which is how a bad APNs
     credential surfaces, and a failed user lookup is a failure with no platform count
     (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsNativePushSender.cs`).
   - FCM reports `Message` with the first failure and **no per-platform counts**. An FCM installation
     records platform `fcmv1` on Android and iOS alike
     (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`), so a
     token does not say which phone it belongs to, and guessing would mislabel phones
     (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmNativePushSender.cs`).
3. **The handler records five columns and keeps the Warning.** The native leg moved into
   `SendNativeAsync`, which records the outcome with `PushNotification.RecordNativePushOutcome`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`):
   `AndroidSent`, `AndroidFailed`, `AppleSent`, `AppleFailed` (nullable ints; null means not attempted,
   or a row written before this release) and `NativeDeliveryUnit` (the unit's name, at most 20
   characters) (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`), mapped in the one engine-neutral configuration
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`)
   and carried on `PushNotificationDTO`. An outcome with no counts and no failure (nothing attempted, or
   a fully successful FCM send) records nothing (`SendPushNotificationHandler.cs`), so a stored
   unit without counts always means a failure no platform could be named for. When `FirstFailure` is
   set the handler logs the same Warning, "Push notification {NotificationId} native (OS-level)
   delivery failed; inbox and SignalR legs unaffected", WITH that exception,
   and an exception from the sender itself still lands in the same catch. The production
   native-push alert reads that exception row, so the message text and the exception both stay. SNS and
   FCM failures now raise the Warning too, where before neither sender threw.
4. **The Phone delivery column.** `NotificationList` gains a "Phone delivery" column
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Notifications/NotificationList.razor`; `SharedResource.resx`): per platform counted, status first with the unit
   explicit, for example "Android: delivered (1 of 1 batch)" or "iPhone: partly failed (2 of 3
   batches)", the unit word singular for a count of 1 (batch, device or message); "Phones: failed" when
   a failure was recorded without counts; "-" for a row with nothing recorded
   (`NotificationList.razor.cs`; `SharedResource.resx`). The chip text carries the
   status, so color and icon are never the only cue. English and Spanish.
5. **Consequences.** One migration on the Notification database of every host that maps `PushNotification`
   (five nullable columns, no default, no backfill; `MMCA.Common/UPGRADING.md`); among the first-party
   consumers only ADC maps it. Two live Consequences entries are corrected in place (the Notification Hubs
   failure handling no longer rethrows; the third leg now records per-platform counts).
6. **Not done.** A per-device delivery record (the hub does not return one, and the stored counts are
   per-platform totals), retrying a failed batch, and any change to the inbox or SignalR legs or to the overall `Status`.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: three delivery adapters each gated on
`NativePush:Enabled` and a complete section, the Null-by-default sender and registrar, account erasure
removing a user's devices through `DeleteAllForUserAsync` on every registrar, the startup tripwire naming all
three calls, one payload shape in the core, and the unregister leg running before the local sign-out in both
`LogoutAsync` and `RevokeAllSessionsAsync`.

1. The code references in this ADR were re-checked against the source. ADC's Identity service calls
   `AddAzureNotificationHubsPush`. The FCM registrar rejects APNs and any other non-`fcmv1` platform.
   `SnsInstallationRegistry.cs` applies the SNS ownership condition, and `QueryByUserAsync` pages
   (`LastEvaluatedKey`). FCM sends are chunked per 30 users. The delete ownership check in
   `AzureNotificationHubDeviceRegistrar.cs` treats an unknown id as success. Client: the unregister calls in
   `AuthUIService.cs` each run ahead of `SignOutLocallyAsync`.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: three delivery adapters each gated on
`NativePush:Enabled` and a complete section, the Null-by-default sender and registrar, user-targeted
sends, the best-effort native leg with the SignalR-owned `Status`, the owner-scoped idempotent DELETE
and the client lifecycle. Where the native leg runs, and so how it comes to be at-least-once, moved.

1. **The native leg runs per delivery page.** `SendPushNotificationHandler` writes the `Pending` audit
   row and schedules the first `DeliverPushNotificationPageInternalCommand`, and takes no
   `INativePushSender`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/SendPushNotificationHandler.cs`). The `ITransactional` internal command (`DeliverPushNotificationPageInternalCommand.cs`)
   delivers one page of `NotificationSettings.DeliveryPageSize` recipients (default 500, `MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/NotificationSettings.cs`): inbox
   rows, the SignalR leg, then `SendNativeAsync`
   (`DeliverPushNotificationPageInternalCommandHandler.cs`), with the last page
   moving a still-`Pending` notification to `Sent`. The Decision bullet that credited the
   third leg to `SendPushNotificationHandler`, and the Consequences entry on its constructor
   parameter, are corrected in place.
2. **At-least-once per page.** The Consequences entry no longer rests on a retried final save of
   `SendPushNotificationCommand`: a page that rolled back after sending re-runs in full, and a re-run
   of a committed page completes without delivering, so the live and
   native legs stay at-least-once and the inbox rows are exactly-once. The handler adds each page's
   counts to the notification.
3. **Erasure requires the scheduler.** `DeleteUserHandlerBase` takes a required, non-nullable
   `IInternalCommandScheduler` (`DeleteUserHandlerBase.cs`), always schedules the device deletion and fails the erasure when scheduling fails; the Decision no longer says
   "optional" or "when one is supplied". The Notification Hubs registrar finds a user's installations
   by listing the registrations under the owner tag and reading each `$InstallationId` system tag
   (`AzureNotificationHubDeviceRegistrar.cs`).
4. **Two client and SNS details now stated.** `RevokeAllSessionsAsync` unregisters the device only
   after the server revoke succeeded (`AuthUIService.cs`), and the SNS sender works
   through at most 16 users at a time (`SnsNativePushSender.cs`).
5. The code references in this ADR were re-checked against the source. ADC's Identity service calls
   `AddAzureNotificationHubsPush`; ADC's `DeleteUserHandler` takes the scheduler and forwards it, as does
   Store's. The Notification Hubs sender loops over chunks, returns the outcome, sends through
   `TrySendAsync` and excludes the caller's cancellation. SNS sends catch a disabled or missing endpoint and
   remove it. FCM sends are chunked per 30 users and prune stale tokens. The delete ownership check in
   `AzureNotificationHubDeviceRegistrar.cs` treats an unknown id as success.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the startup tripwire still fails validation
when `NativePush:Enabled=true` leaves the Null sender in place, naming all three adapter calls and their keys,
and the opt-in UI.Maui token provider still picks FCM on Android and APNs on iOS/MacCatalyst. The name of the
domain method that stores the native outcome moved, and the tripwire gained its AuditTrail check
(`CloudAdapterTripwire.cs`).

1. **The outcome is accumulated by `AddNativePushOutcome`.** The 2026-11-07 revision names
   `PushNotification.RecordNativePushOutcome`, which no longer exists. The method is
   `AddNativePushOutcome`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Notifications/PushNotifications/PushNotification.cs`):
   it keeps the last non-blank delivery unit and adds each page's per-platform counts to the stored
   ones, a null page count leaving the stored value alone (`Accumulate`). The paged
   handler calls it at most once per page, and only when the page's outcome carries an Android or
   Apple count or a failure
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Notifications/PushNotifications/UseCases/Send/DeliverPushNotificationPageInternalCommandHandler.cs`);
   a sender exception is caught and only logged.
2. The code references in this ADR were re-checked against the source.
   `NativeDeliveryUnitMaxLength` is 20, beside five native outcome columns.

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: three delivery adapters, the Null-by-default
sender and registrar, user-targeted sends, the best-effort native leg and the owner-scoped idempotent
DELETE. The Decision now states what a registration does when its installation id is already taken.

1. **Registration conflict on the server.** `UpsertAsync` refuses an installation id that another user
   holds under a different push channel with `PushDevice.InstallationConflict`, and hands the
   installation over when the channel matches
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Notifications/IPushDeviceRegistrar.cs`).
   The rule is the same in the three registrars
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubDeviceRegistrar.cs`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushDeviceRegistrar.cs`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`), and the
   conflict maps to HTTP 409
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs`). On Notification
   Hubs the check is a read before the write, so it is not atomic. SNS also reads first, and repeats
   the rule atomically in its conditional write; FCM decides inside the Firestore transaction.
   Unlike the DELETE, the PUT does tell the caller that an id is taken: ids are random
   client-generated GUIDs, so the answer is of no use to an attacker.
2. **One retry with a new id on the client.** On a 409, `MauiPushRegistrationService` creates a new
   installation id, stores it before the retry so that later passes and the sign-out DELETE use it, and
   sends the PUT once more
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Notifications/MauiPushRegistrationService.cs`,
   `RegisterCoreAsync`). One way this arises is when a restored backup or a copied preference store
   carries an id to a second phone used by another user.
