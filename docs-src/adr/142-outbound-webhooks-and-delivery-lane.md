# ADR-142: Outbound Webhooks (Signed Delivery over Internal Commands, with a Dedicated Delivery Lane)

## Status
Accepted (2026-11-12). Released in v1.289.0, `MMCA.Common/CHANGELOG.md`. Off unless the host calls
`AddWebhooks(configuration)` and sets `Webhooks:Enabled`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookSettings.cs`, default false). Revised
2026-11-23: the delivery handler's disabled-host failure is now stated (a delivery row run where
`Webhooks:Enabled` is false fails, retries and dead-letters without sending). Revised 2026-12-06: Decision 1
names the model contributor (ADR-148) that keeps the table unmapped unless webhooks are on. Revised
2026-12-18: the startup warning for an unpersisted data-protection key ring and the lane's oldest-due-age
gauge are stated. Revised 2027-01-01: a host can give any other internal command a lane of its own through
the public `AddInternalCommandLane<TCommand>`, so the shared loop leaves out every owned command type, and
the background-work hold (ADR-151) is stated for the shared loop and the lane; a 410 that loses a
concurrent write still disables its subscription, and a tenant's webhooks are also sent for an event handled
in the process that raised it.

## Context
An integration event leaves its aggregate through the outbox ([ADR-003](003-outbox-dual-dispatch.md),
[ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md)) and reaches two kinds of receiver: the
in-process integration event handlers of the host and, under broker messaging, the consumers of other
services, which dedupe through the inbox ([ADR-021](021-consumer-inbox-idempotency.md)). Both are code the
operator deploys. A third party (a tenant's ticketing tool, a chat integration, a partner's server) had no
way to hear about an event without polling an API.

Five forces shaped the decision:

- **A receiver is untrusted and unreliable.** Its URL is operator input, so a naive client can be pointed
  at the host's own network (server-side request forgery). Its response time is unbounded, and it can be
  down for days.
- **Durable deferred work already exists.** Internal commands ([ADR-114](114-internal-commands-durable-job-queue.md))
  give a durable row per unit of work, retry with backoff, dead-letter and an operator console. A
  delivery is exactly one such unit.
- **The internal-command queue is shared.** Business commands run on the same queue, so a slow or dead
  receiver must not delay them.
- **Tenancy is per request** ([ADR-073](073-multi-tenancy-model.md)), and a subscription must belong to the
  tenant that created it, including in a host that never resolves a tenant.
- **Secrets must survive replicas.** A signing secret written by one replica must be readable by another,
  which is the job of the shared data-protection key ring ([ADR-069](069-shared-data-protection-key-ring.md)).

## Decision
**MMCA.Common ships opt-in outbound webhooks: subscriptions stored per host, HMAC-signed delivery
scheduled as internal commands, an outbound address policy enforced at validation time and again at
connect time, and a dedicated delivery lane so deliveries never delay other internal commands.**

1. **Opt-in registration in three calls.** `AddWebhooks(configuration)` binds the `Webhooks` section with
   data-annotation validation at startup and registers the store, the administration service, the target
   validator, the sender, the secret protector, the DNS resolver and the event catalog
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`), a startup notice for an unpersisted key ring (see Consequences),
   plus the table's model contributor
   ([ADR-148](148-model-contributors-for-optional-framework-tables.md)), which maps
   `WebhookSubscription` only while `Webhooks:Enabled` is true and only on the source
   `Webhooks:DataSourceName` names
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs`).
   `AddWebhookEvent<TEvent>(eventType)` publishes one integration event contract under one webhook type
   name and registers its fan-out handler
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`); the name is
   lower case, dot, dash or underscore separated, at most 100 characters
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookEventCatalog.cs`), and
   the WHOLE event is the published payload, so only the terminal contract is registered
   (`DependencyInjection.Webhooks.cs`). `pipeline.AddWebhookDelivery()` inside
   `AddMmcaApplicationPipeline` registers the delivery handler so every decorator wraps it, plus a startup
   check that fails, naming `AddWebhooks`, when no subscription store is registered
   (`DependencyInjection.Webhooks.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/WebhookRegistrationValidator.cs`). With
   `Webhooks:Enabled` false the fan-out stays inert, every administration endpoint answers 404 and no
   context maps the table (`WebhookServiceCollectionExtensions.cs`). Under broker messaging the
   fan-out runs only in a host that consumes the event (`DependencyInjection.Webhooks.cs`).

2. **One subscription entity, scoped by its own store.** `WebhookSubscription` holds the target URL (at
   most 2048 characters, absolute http or https, no user info, no fragment), an optional description (200),
   1 to 20 event types or `*`, a nullable `TenantId`, the protected current and previous secrets, and the
   last-outcome columns
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Webhooks/WebhookSubscription.cs`). The table is mapped only where the host opts in, in the data source
   `Webhooks:DataSourceName` names (default `"Default"`, `WebhookSettings.cs`; `WebhookSubscription.cs`). `TenantId` is a plain column stamped at create, deliberately not the
   `ITenantEntity` marker (`WebhookSubscription.cs`): the marker's interceptor refuses an untenanted
   insert from an untenanted scope, and webhooks must work in a host that never resolves a tenant. The
   store filters every read on `TenantId == tenantId` explicitly, null matching only null
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Webhooks/EFWebhookSubscriptionStore.cs`), and the tenancy architecture rule lists the entity as its one exemption with that
   reason (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Tenancy.cs`).
   Administration goes through `WebhookSubscriptionsControllerBase`: list, event types, create, update,
   rotate secret, disable, enable and delete, each answering 404 while webhooks are off
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`), behind the permission `webhooks:manage`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Permissions/AdministrationPermissions.cs`). Create checks
   the whole definition first, then the subscription limit, then the target's DNS answer, so an invalid
   definition answers 400 even at the limit (`WebhookSubscriptionService.CreateAsync`).

3. **Standard Webhooks signatures with a rotation window.** A secret is `whsec_` plus Base64 of 32 random
   bytes; a signature is `v1,` plus Base64 HMAC-SHA256 over `{id}.{timestamp}.{body}`, sent in the
   `webhook-id`, `webhook-timestamp` and `webhook-signature` headers
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookSignature.cs`).
   `WebhookSignature.Verify` gives receivers a tolerance-bounded, constant-time check. The
   plaintext secret is generated, stored only protected and returned once, at create or rotate
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/WebhookSubscriptionService.cs`). After a rotation the previous secret keeps signing beside the new one for
   `PreviousSecretGraceHours` (default 24, range 0 to 168, `WebhookSettings.cs`; `WebhookSubscription.cs`), so a delivery carries two space-separated signatures during the
   window. Secrets are protected by the host's data-protection key ring under the fixed purpose
   `MMCA.Common.Webhooks.Secret.v1`; an unreadable secret is a `Webhooks.SecretUnreadable` result, never an
   exception
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DataProtectionWebhookSecretProtector.cs`). An unreadable current secret means nothing is sent; an unreadable previous one is dropped
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/HttpWebhookSender.cs`).

4. **At-least-once delivery over internal commands, with a deterministic delivery id.** The fan-out handler
   lists the enabled subscriptions of the event's tenant, keeps those that list the event type (or `*`), and
   schedules one `DeliverWebhookInternalCommand` per match inside ONE transaction
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookFanOutHandler.cs`). A
   failed schedule throws so the outbox or the broker redelivers the event, and an event over
   `MaxPayloadBytes` (default 65536, range 1024 to 1048576, `WebhookSettings.cs`) is skipped with one
   warning (`WebhookFanOutHandler.cs`). The `webhook-id` is the first 16 bytes of SHA-256 over the
   event id and the subscription id
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookDeliveryId.cs`), so a
   redelivered event schedules the same id and a receiver dedupes on it. The row is the delivery history,
   under the stable name `MMCA.Webhooks.Deliver.v1`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommand.cs`),
   and retries come from the `InternalCommands:*` settings (`WebhookSettings.cs`). The handler maps the
   outcome (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs`):
   2xx completes the row; 410 Gone records the failure, disables the subscription and completes the row (when
   another write to the subscription wins the race, the store reloads it and saves the 410 again, at most five
   saves in all, unless the subscription was deleted, disabled or given another URL,
   `EFWebhookSubscriptionStore.RecordOutcomeAsync`); a
   refused target records a fixed reason and completes the row, since retrying cannot change it; any other
   status (redirects included), a transport failure (timeouts included) or an unreadable secret fails the
   row so it retries with backoff and dead-letters after `MaxAttempts`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/WebhookSendStatus.cs`). A
   missing, deleted or disabled subscription completes the row without sending
   (`DeliverWebhookInternalCommandHandler.cs`). Before any read or send, a host with
   `Webhooks:Enabled` false fails the row with `WebhookErrorCodes.DeliveryFailed` and one handler Warning line
   (the logging decorator adds its own failure line), so
   a row queued before webhooks were switched off retries, dead-letters and stays requeue-able. The handler is not `ITransactional`: the outcome is recorded on its own save.

5. **The outbound address policy, enforced twice.** `OutboundAddressPolicy.IsPublicAddress` denies, for
   IPv4, `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.168/16`,
   `198.18/15`, `224/4`, `240/4` and the single cloud host address `168.63.129.16`. IPv6 is an allow-list,
   not a deny-list: only global unicast `2000::/3` is public, and inside it Teredo `2001::/32`, 6to4
   `2002::/16` and the documentation prefixes `2001:db8::/32` and `3fff::/20` are still denied. Everything
   outside `2000::/3` is therefore refused without being listed (`::`, `::1`, IPv4-compatible `::/96`, both
   NAT64 prefixes, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`), as is a range added to the address
   architecture later. An IPv4-mapped IPv6 address is judged as its IPv4 form, and any other address family
   is not public (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Http/OutboundAddressPolicy.cs`).
   `IsAcceptableTargetUri` requires https, a host that is not `localhost` or `*.localhost`, and a public
   address for an IP literal. At create and update the target validator applies that rule,
   resolves the host and refuses when the answer is empty or ANY address is not public
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/DnsWebhookTargetValidator.cs`; `WebhookSubscriptionService.cs`). That answer is early feedback only. The authoritative check is the
   delivery client's connect callback: it resolves the host itself, refuses BEFORE opening a socket when any
   resolved address is not public, and dials only the addresses it checked, so the policy holds against DNS
   rebinding and against any handler that rewrites the request URI
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookConnectCallback.cs`). The
   sender re-applies the scheme rule at send time, so a stored `http://` row never goes out in plaintext
   on a production host (`HttpWebhookSender.cs`). `AllowInsecureTargetsInDevelopment` lifts these
   rules only when the environment is Development and is otherwise ignored with one startup warning
   (`WebhookSettings.cs`; `WebhookServiceCollectionExtensions.cs`).

6. **A client that runs its own handler and nothing else.** The `MMCA.Webhooks` client's primary handler
   follows no redirect, uses no proxy, keeps no cookies, propagates no activity headers and connects through
   the callback above; every additional handler a host default adds is cleared and its default loggers are
   removed (`WebhookServiceCollectionExtensions.cs`). The reasons are in the registration: a host-wide resilience pipeline would add a second retry policy beside the queue's, which
   stays the only one ([ADR-009](009-resilience-and-recovery-objectives.md) still governs the host's other
   clients); the client loggers would write the target URL, which often carries the receiver's token in its
   path; and `traceparent`, `tracestate` and `baggage` would leak internal trace context to a third party.
   The request timeout is `TimeoutSeconds` (default 10, range 1 to 30, `WebhookSettings.cs`; `WebhookServiceCollectionExtensions.cs`), and the response body is never read
   (`HttpWebhookSender.cs`).

7. **A dedicated delivery lane.** On a host where the lane is registered, delivery rows are drained by
   their own `InternalCommandLaneProcessor` and never by the shared loop
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookDeliveryLane.cs`). The lane
   and its ownership record are registered only when `Webhooks:Enabled` and `InternalCommands:Enabled` are both
   true (`WebhookDeliveryLane.cs`, `InternalCommandLaneOwnership.cs`). A host that drains the queue with webhooks disabled registers no
   webhook lane, so its shared loop still picks up a delivery row
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandProcessorTests.cs`),
   and, when that host called `AddWebhookDelivery()` (a registration independent of `Webhooks:Enabled`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.Webhooks.cs`), the real
   handler there fails it without sending (Decision 4, `DeliverWebhookInternalCommandHandler.cs`), spending an attempt and eventually dead-lettering it
   (a host without that call has no handler and dead-letters the row at once, `InternalCommandProcessorTests.cs`):
   every replica that drains a queue holding delivery rows needs the same `Webhooks:Enabled` value.
   - **One guarded predicate on the shared loop.** The lane's ownership record, `InternalCommandLaneOwnership`, exists
     only together with the lane (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneOwnership.cs`).
     The shared processor reads the records of every lane once and, only when one is registered, leaves the owned command
     types out of its fetch and its count
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.CommandTypes.cs`). A host without any
     lane, and with no hold in force, polls exactly the pending predicate.
   - **A hold stops the lane too.** While `BackgroundWorkKinds.InternalCommands` is held
     ([ADR-151](151-holding-background-work-back-after-a-restore.md)), the lane waits unless the hold allows
     its command type
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.Hold.cs`).
     The shared loop waits unless the hold allows a type it drains, and then fetches and counts only the
     allowed types (`InternalCommandProcessor.CommandTypes.cs`).
   - **The same row code.** The lane polls with the shared pending predicate, order, batch size and loop,
     and claims, renews and runs rows through the shared processor's row methods, so a delivery executes,
     retries and dead-letters through the same code as any other row
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.cs`).
   - **Bounded concurrency, never two rows for one receiver.** Up to `DeliveryConcurrency` rows of a claimed
     batch run at once per replica (default 4, range 1 to 16, `WebhookSettings.cs`); a row whose
     receiver already has a row running is passed over, earliest first
     (`InternalCommandLaneProcessor.cs`). The receiver key is the subscription id
     (`WebhookDeliveryLane.cs`).
   - **The receiver cooldown CHARGES an attempt without sending.** A failed real attempt cools its receiver
     down on this replica, from the instant the attempt failed; a success closes the cooldown
     (`InternalCommandLaneProcessor.cs`). While a receiver cools down, each of its rows
     whose turn comes is not sent and its handler is not invoked: it is charged one failed attempt through
     the unchanged failure path, with the error code `InternalCommands.ReceiverCoolingDown` and the message
     "Receiver cooling down after a failed delivery.", so it keeps the
     normal retry timeline and dead-letters on the normal attempt budget. The configured
     `ReceiverCooldownSeconds` (default 60, range 5 to 120, `WebhookSettings.cs`) is clamped to
     `min(configured, S - TimeoutSeconds - 1 s)`, never below 1 second, where `S` is the shortest span from
     a row's first attempt to its last (when `S` is zero, which is `InternalCommands:MaxAttempts` 1, the
     cooldown is off); that is what guarantees a receiver answering from the moment a row
     is scheduled at least one real attempt on that row before it can dead-letter, on any number of
     replicas, unless the floor applied. A clamp and a too-short retry span each log one startup
     warning. The cooldown state is in memory, per replica
     (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/ReceiverCooldowns.cs`).
   - **The start budget.** No row of a batch starts once `TimeoutSeconds` has elapsed since the batch's
     first start; when every running row has finished, the rows that never started are released uncharged
     and are due again at once (`InternalCommandLaneProcessor.cs`; `WebhookDeliveryLane.cs`).
   - **Visibility.** The lane emits the `lane` tag `webhooks` (`WebhookDeliveryLane.cs`), its own
     depth gauge (`InternalCommandLaneProcessor.cs`), a per-source gauge of the oldest due row's age in
     seconds (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`),
     a short-circuit counter for charged rows (`InternalCommandLaneProcessor.cs`), a
     cooldown-opened counter and a released counter.

8. **The gates that keep it true.** In `MMCA.Common/Tests/`: with no hold in force, the shared loop carries no
   command-type predicate without a lane and skips only lane rows with one
   (`Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandProcessorTests.cs`); the lane claims only its type, never opens or extends a cooldown from a
   charge, charges a cooling receiver's row without renew or handler, retries it on the normal backoff
   and dead-letters it on its last attempt
   (`.../InternalCommandLaneProcessorTests.cs`); host default handlers
   never wrap or replace the webhook client while still wrapping other clients, and the webhook client has
   no logging handler (`Core/MMCA.Common.Infrastructure.Tests/Webhooks/WebhookClientCompositionTests.cs`); the delivery handler stays decorated and a missing store fails startup
   naming `AddWebhooks` (`Core/MMCA.Common.Application.Tests/Webhooks/AddWebhookDeliveryTests.cs`); the design-time model excludes the table by default
   (`Core/MMCA.Common.Infrastructure.Tests/Webhooks/WebhookSubscriptionModelGateTests.cs`).

## Rationale
- **Internal commands give delivery for free what a webhook system needs.** Durable rows, backoff,
  dead-letter and requeue already exist and are operated through one console
  ([ADR-114](114-internal-commands-durable-job-queue.md)); a delivery is one row
  (`DeliverWebhookInternalCommand.cs`), and the handler runs inside the full decorator pipeline
  (`DependencyInjection.Webhooks.cs`).
- **The deterministic delivery id turns at-least-once into dedupable.** The outbox and the broker can both
  redeliver an event; the same (event, subscription) pair always yields the same `webhook-id`
  (`WebhookDeliveryId.cs`), which is the receiver-side equivalent of the inbox
  ([ADR-021](021-consumer-inbox-idempotency.md)).
- **The policy is checked where the socket opens.** A check at validation time alone is defeated by a DNS
  answer that changes after the check; the connect callback judges the addresses it actually dials
  (`WebhookConnectCallback.cs`).
- **The lane isolates the shared queue with the smallest change to it.** One SQL predicate, present only
  when a lane is registered, moves the shared fetch window past every row a lane owns
  (`InternalCommandProcessor.CommandTypes.cs`). The rest of the change to the shared processor is access, not
  behaviour: the row methods and the settings became internal so the lane can call them, and the row
  runner takes an optional failed-attempt callback that the shared loop never passes.
- **The charged cooldown bounds a dead receiver's cost.** A failing receiver costs one real attempt per
  cooldown window per replica; every other due row of that receiver costs one database write and one
  attempt, so its backlog drains on the normal retry budget instead of accumulating
  (`InternalCommandLaneProcessor.cs`). Only HTTP 410 disables a subscription
  (`DeliverWebhookInternalCommandHandler.cs`), so nothing else would bound that backlog.
- **The subscription keeps its own tenant filter** because the marker's interceptor would refuse it in an
  untenanted host (`ArchitectureRules.Tenancy.cs`).

## Trade-offs
- **Many distinct failing receivers still consume slots.** Each gets a real attempt per cooldown window per
  replica, and a receiver that hangs holds a slot for up to `TimeoutSeconds` (`WebhookSettings.cs`),
  so `DeliveryConcurrency` or more such receivers can fill the lane. One tenant can hold up to
  `MaxSubscriptionsPerTenant` subscriptions (default 25, range 1 to 500, a soft limit that concurrent
  creates can exceed, `WebhookSettings.cs`), so one tenant CAN dominate other tenants' delivery
  latency. It cannot delay the shared queue.
- **A slow but succeeding receiver never cools down.** A success closes the cooldown
  (`InternalCommandLaneProcessor.cs`), and one receiver never runs two rows at once, so its backlog
  drains at one row per response time per replica.
- **The cooldown is per replica.** It lives in memory (`ReceiverCooldowns.cs`), so R replicas each
  spend a real attempt per window on a failing receiver.
- **Targets are drained through the shared `PollingLoop.DrainAllAsync`** (`InternalCommandLaneProcessor.cs`),
  so under database per tenant one tenant database's batch precedes the next one's in each cycle.
- **Recovery after an outage costs a window.** Because a cooling receiver's rows are charged, a row is
  delivered after an outage only if the outage ends at least one cooldown before that row's last attempt
  (`InternalCommandLaneProcessor.cs`). This is the stated price of the charged fail-fast.
- **The shared predicate scans past pending lane rows.** The exclusion of the owned command types
  (`InternalCommandProcessor.CommandTypes.cs`) has no index of its own; the charged cooldown keeps the
  delivery backlog bounded by event rate times the retry span. Adding `CommandType` to the pending index would be a
  migration in every adopter, because the internal-command table is mapped unconditionally.
- **The client trace still records the URL path.** Loggers and trace headers are removed, but the HTTP
  client span is not, so a host that exports traces to a shared backend filters the `MMCA.Webhooks` spans
  itself (`WebhookServiceCollectionExtensions.cs`).
- **The whole event is the payload.** There is no projection step; a contract registered with
  `AddWebhookEvent` is sent in full (`DependencyInjection.Webhooks.cs`).

## Alternatives rejected
Each was weighed on 2026-11-12, against these tests: the shared queue is not delayed by deliveries, one
dead endpoint cannot starve other receivers, no schema change, unchanged behaviour without opt-in, and a
dead receiver's backlog stays bounded.

- **A separate delivery worker or table.** A separate table is a migration for every adopter plus a
  second processor, retention sweep and operator surface, and the existing console would not see a
  dead-lettered delivery. Revisit if deliveries need retention or administration that the
  internal-command console cannot give.
- **A wall-time or row budget for delivery rows inside the shared loop.** The shared batch is ordered by
  `ScheduledOn`, so a delivery row ahead of a business command still runs first and delays it up to
  `TimeoutSeconds` per cycle; and the rows the budget skipped stay due at the head of the oldest-first
  window, so a backlog of `BatchSize` delivery rows keeps every other command from being fetched. Revisit
  if the shared loop ever fetches per command type (an indexed partition key), which removes the window
  problem.
- **Parallel execution of delivery rows in the shared loop.** A shared batch ends only when its slowest row
  ends, so a dead endpoint holds the next fetch for `TimeoutSeconds`, and delivery rows still compete for
  the shared window. Running ALL commands in parallel would run every adopter's handlers concurrently on
  one replica for the first time. Bounded concurrency is kept, inside the lane only. Revisit if the shared
  loop adopts concurrent execution for its own reasons.
- **Free deferral during a cooldown.** Deferring a cooling receiver's rows without charging an attempt
  leaves a permanently dead receiver one real attempt per cooldown per replica, so at a 60-second cooldown
  and the default five attempts
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs`)
  its rows dead-letter at about 0.2 per minute; a subscription receiving more events
  than that accumulates pending rows forever, each one more row the shared predicate scans past. Revisit
  if a subscription is ever disabled on sustained failure (today only 410 does it, `DeliverWebhookInternalCommandHandler.cs`), which would bound the backlog another way.
- **A public "any command names a lane" API (superseded: a narrower form is adopted).** As weighed on
  2026-11-12, it needed a public attribute or key with validation, a registry several callers write, a
  receiver-key notion only webhooks have, and per-lane metric documentation. The lane is an internal record
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLane.cs`),
  so a second lane is additive. The revisit condition was a second command type that needs isolation from the
  shared queue (the long scoring pass of [ADR-052](052-background-job-execution.md) was the obvious
  candidate). That condition is met: MMCA.ADC's Identity service gives `SendSignInLinkInternalCommand` a lane named
  `invitations` (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), through the public
  `AddInternalCommandLane<TCommand>(configuration, laneName)`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`). Of the
  costs weighed then, it pays a smaller form of two. The public key is `laneName`: a blank name is refused,
  and so is a name another command's lane already has (`InternalCommandLaneOwnership.Register`). The metric
  documentation is the parameter's own: the name is the value of the `lane` tag on the existing lane metrics.
  It avoids the other two: each lane adds its own `InternalCommandLaneOwnership` record instead of writing a
  shared registry, and there is no receiver key. Such a lane runs one row at a time on each replica, with no
  cooldown, and its batch start budget is `InternalCommands:LeaseSeconds`. `InternalCommandLane` itself
  stays internal, so the receiver key, the cooldown and the concurrency remain the webhook lane's own.
  [ADR-114](114-internal-commands-durable-job-queue.md) owns the general rules.

## Consequences
- **What an adopter adds.** MMCA.Helpdesk is the worked example: `services.AddWebhooks(builder.Configuration)`
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), `.AddWebhookDelivery()` inside the
  pipeline, one `AddWebhookEvent<TicketOpenedIntegrationEvent>("ticket.opened")` in the Tickets
  module (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/DependencyInjection.cs`),
  `"Webhooks": { "Enabled": true }` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.json`)
  with `AllowInsecureTargetsInDevelopment` set only in the Development file
  (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/appsettings.Development.json`), and a sealed
  `WebhookSubscriptionsController` deriving from the base that redeclares `webhooks:manage`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.API/Controllers/WebhookSubscriptionsController.cs`),
  pinned by `MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Tickets/WebhookSubscriptionsControllerTests.cs`.
- **The migration.** The table is created on the `Webhooks:DataSourceName` database by setting
  `DesignTimeDbContextOptions.EnableWebhooks`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs`);
  Helpdesk sets it in its design-time factory
  (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/DesignTimeSQLServerDbContextFactory.cs`)
  and ships `AddWebhookSubscriptions`
  (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20261112163619_AddWebhookSubscriptions.cs`).
  The lane needs no migration: it reuses the internal-command table.
- **Multi-replica hosts need the shared key ring** ([ADR-069](069-shared-data-protection-key-ring.md)), or
  a replica cannot read a secret another wrote; that surfaces as `Webhooks.SecretUnreadable` and a retried
  row, never as an exception (`DataProtectionWebhookSecretProtector.cs`). `AddWebhooks` also
  registers a startup notice (`WebhookServiceCollectionExtensions.cs`): outside Development, with no
  key-ring persistence configured and not on Azure App Service, the host logs one Warning naming the
  webhook signing secrets
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`).
  It warns and does not refuse to start, and it checks only that the ring is persisted, not that every
  replica shares it.
- **The lane needs the queue.** With `InternalCommands:Enabled` false no lane is registered
  (`WebhookDeliveryLane.cs`) and no delivery is drained in that host.
- **What to watch.** The lane's short-circuit, cooldown and released counters and its depth and
  oldest-due-age gauges (Decision 7) show a failing receiver before its rows dead-letter.
- **What is not verified.** Nothing here has been exercised against real third-party receivers or a
  Standard Webhooks library on the receiving side; the evidence is the unit and integration tiers named in
  Decision 8.

## Revision (2026-11-23)
Re-verified against current source. The eight decisions, the lane design and the adopter wiring are unchanged;
the delivery handler's behavior on a host with webhooks disabled was not stated.

1. **A host with `Webhooks:Enabled` false fails a delivery row without sending.** Before reading the
   subscription, the handler returns `WebhookErrorCodes.DeliveryFailed` with the message "Webhooks are
   disabled in this host (Webhooks:Enabled is false)." and logs one handler Warning (the logging decorator adds its own failure line), so the row retries,
   dead-letters and stays requeue-able
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Delivery/DeliverWebhookInternalCommandHandler.cs`), pinned by
   `MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Webhooks/DeliverWebhookInternalCommandHandlerTests.cs`.
   Decision 4 now states it.
2. **The multi-replica consequence is stated.** A host draining the queue with webhooks disabled still
   picks a delivery row up in its shared loop (the shared-loop test uses a recording handler, `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandProcessorTests.cs`), and the real handler there fails it per item 1, spending an attempt toward dead-letter.
   Decision 7 now says so; the conclusion that every replica needs the same `Webhooks:Enabled` value is
   unchanged.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The eight decisions, the lane design, every default and range, and the
adopter wiring are unchanged; one registration was not named.

1. **The table's model contributor is named.** `AddWebhooks` also registers
   `WebhookSubscriptionModelContributor`
   ([ADR-148](148-model-contributors-for-optional-framework-tables.md), `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`),
   which applies only when `Webhooks:Enabled` is true and the source's name equals
   `Webhooks:DataSourceName`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Webhooks/WebhookSubscriptionModelBuilderExtensions.cs`).
   That is the mechanism behind "no context maps the table" with webhooks off. Decision 1 now says so.
2. **The shared-loop test citations are corrected.** Decision 7 cited
   `InternalCommandProcessorTests.cs` for "the shared loop picks up a delivery row" for the
   no-handler dead-letter; after the file grew those lines fall inside other tests. The tests are
   `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/InternalCommands/Processing/InternalCommandProcessorTests.cs`
   (recording handler). Decision 8 now lists the lane tests in their file order.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The eight decisions, the lane design, every default and range, and the
adopter wiring are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The eight decisions, the lane design, every default and range, and the
adopter wiring are unchanged; one startup notice and one lane gauge were not named.

1. **An unpersisted key ring is warned about at startup.** `AddWebhooks` calls
   `AddKeyRingPersistenceNotice("webhook signing secrets")`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`, added in 1.342.0, `MMCA.Common/CHANGELOG.md`). Outside Development, with no
   `KeyManagementOptions.XmlRepository` set and not on Azure App Service, the host logs one Warning and
   still starts
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`).
   `Webhooks.SecretUnreadable` and a retried row remain the symptom at delivery time. Decision 1 and the
   key-ring consequence now say so.
2. **The lane's oldest-due-age gauge is named.** The lane publishes
   `internal_commands.lane.oldest_due.age`, in seconds, tagged by lane and data source, on each cycle
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandMetrics.cs`).
   Decision 7 and the "What to watch" consequence now list it.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The signatures, the address policy, the webhook lane's own rules and
every default and range are unchanged. The webhook lane is no longer the only lane a host can have, the hold
on background work was not stated, and three webhook behaviors changed since the last revision: a 410 that
loses a race, the tenant of an event handled in process, and the order of the checks at create.

1. **Any internal command can have a lane.** `AddInternalCommandLane<TCommand>(configuration, laneName)`
   is public since 1.364.0 (`MMCA.Common/CHANGELOG.md`;
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Jobs.cs`), and MMCA.ADC's
   Identity service uses it for its invitation mails
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). The alternative rejected on
   2026-11-12 keeps its original reasoning, dated, and is marked superseded: it says that its revisit
   condition is met, and which of the costs weighed then the method pays and which it avoids.
2. **The shared loop leaves out every owned command type.** `SliceFor` excludes the command types of all
   registered lanes, in one predicate
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.CommandTypes.cs`).
   Decision 7, the Rationale and the Trade-offs now say so and name that file.
3. **There is no lane registry.** Each lane registers its own ownership record together with its hosted
   service (`InternalCommandLaneOwnership.Register`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneOwnership.cs`).
   The two flags the webhook lane needs are unchanged. Decision 7 is corrected.
4. **The hold is stated.** While internal commands are held
   ([ADR-151](151-holding-background-work-back-after-a-restore.md)), the webhook lane waits unless its
   command type is allowed
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandLaneProcessor.Hold.cs`),
   and the shared loop runs only allowed types
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Processing/InternalCommandProcessor.CommandTypes.cs`).
   Decision 7 now says so, and Decision 8 limits its no-predicate gate to a loop with no hold in force.
5. **A 410 survives a lost race.** Since 1.356.0 (`MMCA.Common/CHANGELOG.md`) a 410 outcome that loses to
   another write is saved again on the reloaded row, at most five saves in all, while the row still exists, is
   enabled and has the same URL
   (`EFWebhookSubscriptionStore.RecordOutcomeAsync`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Webhooks/EFWebhookSubscriptionStore.cs`).
   Any other outcome that loses the race is still dropped. Decision 4 now says so.
6. **A tenant's webhooks are sent for an event handled in process.** Since 1.354.0
   (`MMCA.Common/CHANGELOG.md`) the scope a handler opens has the tenant of the scope that saved
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs`). Before that, the fan-out
   handler had no tenant there during a web request and skipped the tenant's subscriptions. Decision 4's rule,
   the subscriptions of the event's tenant, is unchanged.
7. **An invalid definition answers 400 at the limit too.** Since 1.356.0 (`MMCA.Common/CHANGELOG.md`) the
   definition is checked before the subscription count, where a tenant at its limit got 409, and before the
   DNS lookup (`WebhookSubscriptionService.CreateAsync`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/Webhooks/Subscriptions/WebhookSubscriptionService.cs`).
   Decision 2 now says so.
