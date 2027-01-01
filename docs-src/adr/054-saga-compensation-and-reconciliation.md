# ADR-054: Choreographed Saga Compensation with a Reconciliation Backstop

## Status
Accepted (2026-07-25). Amended (2026-07-28): Store's reconciliation sweep now derives from
`PeriodicBackgroundService`, so the shared-loop and adoption paragraphs are rewritten and the
duplicated-scaffolding trade-off is dropped; the scope/`IUnitOfWork` and `maxReplicas` citations
are corrected. Amended (2026-08-01): `SafeDomainEventHandler<TDomainEvent>` logs and **rethrows**,
so the redelivery bullet, the throwing-is-correct rationale and the redelivery trade-off are
corrected: the framework packages no swallow, the one hand-rolled swallow is not an instance of the
base class, and the redelivery blast radius is the whole save's local batch. Amended (2026-09-01):
an order line whose inventory row is missing is no longer silently skipped, so the best-effort
trade-off is rewritten around the returned unmatched ids and the handler warning; the
`RestoreInventory` and `maxReplicas` citations are corrected. Revised (2026-09-11): the
reconciliation sweep now runs two passes per cycle, so the sweep bullet records the second one
(expiring stranded unpaid orders straight to `Cancelled` so the existing compensation releases their
stock) alongside the Stripe reconciliation it already described; the `PaymentReconciliationSettings`
path, the `CheckOutHandler` transaction range, the index, `appsettings.json`, `maxReplicas` and every
`PaymentReconciliationService` citation are re-anchored. Revised again (2026-09-11): unpaid-order
expiry is now armed per order at checkout, so the sweep bullet, the "no new infrastructure" rationale
and the bounded-inconsistency trade-off record the scheduled `Sales.ExpireUnpaidOrder` deadline that
runs ahead of the sweep, and the sweep's expiry pass is described as the backstop it now is; every
`PaymentReconciliationService`, `CheckOutHandler` and `OrderPaymentFailedSagaHandler` citation is
re-anchored, and the two sentences describing that saga handler as an inline notification are
corrected. See the Revision below. Revised (2026-09-19): `CancelOrderHandler` no longer performs the
guarded transition and nothing else, so the compensation bullet records the one compensating action
that now runs inside the command (retiring the provider's checkout session) and the already-paid case
that refuses the cancellation outright; the `CancelOrderHandler` citations are re-anchored with it.
Revised (2026-09-25): a new trade-off records that `OrderCancelledSagaHandler` returns early, saving
nothing, when an inventory invariant rejects an increase (a return rather than a throw, so the event is
not redelivered); the checkout deadline is armed through a `CheckOutDeadlineScheduler` collaborator the
transaction delegate calls, so the Revision (2026-09-11) cites it; the adoption paragraph points to
ADC's one compensating step (the session-asset orphan-blob delete, ADR-123); every Store citation is
re-anchored (`CheckOutHandler`, `OrderCancelledSagaHandler`, `OrderPaymentFailedSagaHandler`,
`Order`, `InventoryRestorationDomainService`, `appsettings.json`, `maxReplicas`).
Revised (2026-10-01): the restoration marker and the stock increase now commit in one transaction, marker first, with the stock moved by an atomic relative update, so the Decision and Rationale bullets are corrected and a trade-off records the discarded failed `Result`; `CancelOrderHandler` retires the session through `PaymentSessionRetirement`, the reconciliation pass is gated by `PaymentProof`, and `PeriodicBackgroundService` moved with Common now subclassing it; two Revision (2026-09-11) statements are marked as no longer holding; every current-state citation is re-anchored. See the Revision below.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the Common and Store changes that moved `DbContextFactory`, `OutboxProcessor`, `appsettings.json` and `main.bicep` lines.
Revised 2026-10-26: anchors refreshed after the Common and Store changes that moved `DomainEventSaveChangesInterceptor`, `OutboxProcessor`, `CheckOutHandler`, `appsettings.json`, `main.bicep`, `ProcessPaymentWebhookHandler` and `VerifyPaymentHandler` lines.
Revised 2026-10-28: the checkout deadline is now armed through `PlacedOrderFinalizer`, shared by the customer and guest checkouts, rather than by `CheckOutHandler` calling `CheckOutDeadlineScheduler` directly; both expiry paths cancel with `OrderCancellationReason.PaymentExpired`, which rides `OrderCancelled` to pick the cancellation email; the Context names the guest checkout's transaction; `CheckOutHandler`, `Order`, `OrderConfiguration`, `SalesModule`, the Sales infrastructure registration and `UploadSessionAssetHandler` anchors are refreshed.
Revised 2026-11-12: Store's unpaid-order deadline and its stock compensation now ride the process-manager bases of [ADR-143](143-process-manager-primitive.md): the "still unpaid and due" re-derivation lives on the aggregate in `Order.DecideTimeout`, `OrderCancelledSagaHandler` is a process step, the queued payload is unchanged, no migration or table came with it, and the reconciliation sweep is unchanged; the compensation bullets and trade-offs are re-anchored. See the Revision below.
Revised 2026-11-23: an `UnpaidOrderExpiry:MaxHoldMinutes` hold ceiling (default 240) now bounds every unpaid order, so both sweep passes also take orders created before it, the reconciliation pass cancels a past-ceiling order whose session is expired or still open, a new payment session is refused past it, and the expiry pass measures from the stored `PaymentWindowStartedOn`; `IsEnabled` checks only the toggle; every current-state anchor is refreshed. See the Revision below.
Revised 2026-12-06: the sweep now runs on one replica per interval through the base's opt-in, fail-open `CycleLock`, so the "not replica-leased" trade-off is rewritten; a past-ceiling order whose session is still open is retired through `PaymentSessionRetirement` before it is cancelled (a payment found meanwhile is re-read and marks it paid only when `PaymentProof` accepts it); in-process dispatch now isolates each local event, so a failed handler redelivers only its own event and later events on its ordering key, not the whole save; every current-state anchor is refreshed. See the Revision below.
Revised 2026-12-08: anchors refreshed after Store split `Order` and Common split `OutboxProcessor` and `ApplicationDbContext` into partial files, plus small ADC `UploadSessionAssetHandler` moves.
Revised 2026-12-18: the pre-commit session retirement now lives in `OrderCancellation.CancelAsync`, shared by the customer/administrator and guest cancels, and refuses a stale `If-Match` token before calling the provider; the webhook handler re-reads the session from the provider before marking an order paid; current-state anchors are refreshed. See the Revision below.
Revised 2026-12-24 (MMCA.Common v1.353.0): `OrderPaymentRecorder` records what the provider reports for every path but the admin override, `OrderPlacement` is the one writer that places an order, the shipping label is requested after the commit with an internal command as the retry, and the stock compensation no longer goes through an in-memory restore; see Revision (2026-12-24).
Revised 2027-01-01: an administrator can cancel a fully refunded paid order through `Order.CancelRefunded`, which raises the same `OrderCancelled` compensation without calling the provider; the sweep waits while background sweeps are held (ADR-151); the hold ceiling is stated as the usual limit with its exceptions rather than an absolute bound; and Helpdesk has the first production handler on `SafeDomainEventHandler`.

## Context
Checkout spans a boundary no transaction covers. One writer, `OrderPlacement`, commits the order insert
and the atomic conditional stock decrements in one local transaction for both checkouts
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/OrderPlacement.cs`, run through `ExecuteInTransactionAsync`). `CheckOutHandler` calls it with a delegate that
re-reads the cart and marks it checked out inside the same transaction
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs`, the delegate), and
`GuestCheckOutHandler` calls it with one that builds the guest order
(`.../Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs`, the delegate),
but the money moves at Stripe and the confirmation arrives later, as a webhook, from outside the
database. Two failure shapes follow directly:

- **A later step invalidates an earlier one.** Cancelling an order leaves stock that checkout already
  committed. The decrement cannot be rolled back, because its transaction closed minutes ago.
- **The external confirmation never arrives.** A dropped webhook (endpoint outage past Stripe's retry
  window, a misconfigured secret) leaves the order in `PaymentInitiated` forever with its stock held.

Neighbouring records answer adjacent questions and deliberately not this one. ADR-003 gets an event
out of the process at least once. ADR-021 stops a broker redelivery from being applied twice at the
consume edge. ADR-006 decides database-per-service and records "no cross-database transactions, no
two-phase commit" only as a **cost** it accepts. None of them says what a multi-step workflow does
when step two fails or step three never reports back. That is the decision recorded here:
consistency without a distributed transaction.

## Decision
Multi-step workflows are **choreographed sagas**: each step raises a domain event, and the follow-up
or compensating action lives in its own handler. A **periodic reconciliation sweep** is the
saga-timeout backstop for steps that depend on an external system.

- **Compensation is a domain-event handler, and the one exception has to run before the commit.**
  The two cancel requests a person can make before an order is paid run one shared sequence, `OrderCancellation.CancelAsync`
  (`.../Orders/UseCases/Cancel/OrderCancellation.cs`): `CancelOrderHandler` for the customer and
  the administrator (`.../Cancel/CancelOrderHandler.cs`) and `GuestCancelOrderHandler` for the guest
  link (`.../Orders/UseCases/GuestOrders/GuestCancelOrderHandler.cs`). Each of the two only finds the
  order by its own rule, and their shared base `MutateEntityHandlerBase` saves. Expiry, by the
  per-order deadline or by the sweep, does not use the sequence. The sequence first
  refuses a stale `If-Match` token through `OrderConcurrency.EnsureCurrent`
  (`OrderCancellation.cs`), so a live session is never expired on behalf of a stale view, and ends
  with the guarded transition. Between the two it owns exactly one compensating action itself:
  retiring the payment provider's checkout session
  (`OrderCancellation.cs`, `RetirePaymentSessionAsync` at `OrderCancellation.cs`). That
  call runs only for an order still in `PaymentInitiated` with a session id
  (`OrderCancellation.cs`); it goes through the shared `PaymentSessionRetirement.RetireAsync`
  (`OrderCancellation.cs`), which reads the session's authoritative status, expires the
  hosted page, and re-reads the status when the expire fails
  (`.../Orders/PaymentSessionRetirement.cs`; the same helper serves
  `.../UseCases/Pay/PayOrderHandler.cs` and the reconciliation sweep's hold ceiling, `PaymentReconciliationService.cs`). When either read finds the session already paid, the
  sequence **refuses the cancellation** with
  `OrderCancellationErrorCodes.PaymentAlreadyCompleted` instead of transitioning
  (`OrderCancellation.cs`, the code at `.../Cancel/OrderCancellationErrorCodes.cs`), so
  a paid order is left alone for a refund. Every other outcome (already expired, session gone,
  provider unreachable) is non-fatal and the cancellation proceeds, a failed status read or expire
  being logged at Warning (`OrderCancellation.cs`). It sits in the command rather than a
  saga step because a saga step runs *after* the commit and could only discover the money once the
  order was already `Cancelled` and a manual refund was the only remedy left. A separate command covers
  the order after its refund: `CancelRefundedOrderHandler`
  (`.../Orders/UseCases/CancelRefunded/CancelRefundedOrderHandler.cs`) lets an administrator cancel a
  `Paid` order whose whole payment the provider has already returned. It calls no provider and does not
  use the shared sequence: `Order.CancelRefunded` (`.../Domain/Orders/Order.Cancellation.cs`) refuses an
  order that is not paid or not fully refunded, and otherwise raises the same `OrderCancelled` with
  `OrderCancellationReason.Refunded`, so the stock returns through the same handler. Everything that
  compensates after the fact is still its own handler: restoring stock is
  `OrderCancelledSagaHandler`, a step of the order process that derives
  `ProcessDomainEventHandlerBase<OrderCancelled, Order, OrderIdentifierType>`
  ([ADR-143](143-process-manager-primitive.md); `.../Orders/Saga/OrderCancelledSagaHandler.cs`),
  and notifying the customer of a failed payment is `OrderPaymentFailedSagaHandler`, which stays a
  plain `IDomainEventHandler<OrderPaymentFailed>` (`.../Orders/Saga/OrderPaymentFailedSagaHandler.cs`).
  A new compensating action is a new handler unless it has to decide whether the commit may happen
  at all.
- **Each handler runs in its own DI scope.** Domain-event handlers are registered as singletons
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs`), so every one
  opens its own scope through `IServiceScopeFactory`: `OrderCancelledSagaHandler` through the step
  base, which opens one async scope per event
  (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessDomainEventHandlerBase.cs`),
  `OrderPaymentFailedSagaHandler` itself (`OrderPaymentFailedSagaHandler.cs`), and the sweep
  (`.../Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`). The ones that persist
  resolve their own `IUnitOfWork` inside it (`ProcessDomainEventHandlerBase.cs`, handed to the step
  as `context.UnitOfWork` at `OrderCancelledSagaHandler.cs`; `PaymentReconciliationService.cs`). `OrderPaymentFailedSagaHandler` is the exception that
  shows the rule: it resolves the internal-command scheduler, the expiry settings and the clock in its
  scope (`OrderPaymentFailedSagaHandler.cs`) and writes no aggregate of its own, because both halves of
  its compensation (the "your payment did not go through" notification and the re-armed payment
  deadline) are queue rows the scheduler persists. Compensation that does write therefore commits on its own, after the originating
  save, rather than joining the transaction it is compensating for.
- **Idempotency is a persisted marker committed in the SAME transaction as the compensating
  writes.** `Order.InventoryRestored` (`.../Domain/Orders/Order.cs`) is the marker;
  `MarkInventoryRestored` refuses a non-cancelled order and refuses a second call
  (`.../Domain/Orders/Order.Cancellation.cs`, the guards). The whole restoration runs as the step base's one `ExecuteInTransactionAsync`
  delegate, which loads the order tracked and hands it to the step
  (`ProcessDomainEventHandlerBase.cs`), with the order's lines included
  (`OrderCancelledSagaHandler.cs`). The step checks the marker first
  (`OrderCancelledSagaHandler.cs`) and reads the inventory rows without tracking, only to find
  the variants that have one (`OrderCancelledSagaHandler.cs`). It then saves the
  marker first, so a concurrent delivery fails on the order row before it touches any stock
  (`OrderCancelledSagaHandler.cs`), and moves the stock through
  `IInventoryAllocationService.IncrementAsync` (`OrderCancelledSagaHandler.cs`), a relative
  atomic `ExecuteUpdate` (`.../Infrastructure/Inventory/InventoryAllocationService.cs`). A failed
  `Result` from the delegate rolls the whole unit back, marker included
  (`MMCA.Common/.../DbContexts/Factory/TransactionRunner.cs`). Same database, one transaction: the marker
  cannot exist without the writes it guards, and the writes cannot land unmarked.
- **Redelivery is the retry mechanism.** A failing in-process handler leaves its outbox row
  unprocessed: the interceptor dispatches each local event of a save alone
  (`MMCA.Common/.../Outbox/Processing/InProcessDispatch.cs`, the per-event call), marks
  only the delivered rows processed and releases the lease on the rest
  (`MMCA.Common/.../Interceptors/DomainEventSaveChangesInterceptor.cs`, the mark, the
  release), and the `OutboxProcessor` re-dispatches the pure domain event on a later cycle
  (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.Dispatch.cs`, `DeliverAsync`, the
  dispatch), with the bounded retries, backoff and dead-lettering ADR-003 already
  defines (`OutboxProcessor.Retry.cs`, `ComputeRetryBackoffSeconds`). The framework packages that failure mode and only that
  one: `SafeDomainEventHandler<TDomainEvent>` runs the subclass inside an exception filter whose
  `LogAndRethrow` writes one error line and always returns `false`, so the exception keeps
  propagating, with `OperationCanceledException` excluded because a host shutdown is not a delivery
  failure (`MMCA.Common/.../DomainEvents/SafeDomainEventHandler.cs`, the filter, `LogAndRethrow`). What it standardizes is
  the log line, not a swallow. Its one production subclass in the four repos is Helpdesk's
  `NotifyRequesterOfStatusChangeHandler`
  (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/DomainEventHandlers/NotifyRequesterOfStatusChangeHandler.cs`),
  which sends the requester an on-screen message when a ticket's status changes and lets a failed send
  propagate, so the outbox, when it is on, can run the event again. The outbox is on under a broker
  transport or when `MessageBus:EnableOutbox` is true; with it off, a handler failure is logged at Error
  and nothing retries it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`, `IsOutboxEnabled`).
  A handler whose work is a pure side effect and must not force a redelivery therefore owns that
  decision alone: `OrderPaymentFailedSagaHandler` implements
  `IDomainEventHandler<OrderPaymentFailed>` directly (`OrderPaymentFailedSagaHandler.cs`) and
  turns each of its two failure modes into a log line rather than a throw: an Error when the
  notification could not be scheduled (`OrderPaymentFailedSagaHandler.cs`, message at
  `OrderPaymentFailedSagaHandler.cs`) and a Warning when the payment deadline could not be
  re-armed (`OrderPaymentFailedSagaHandler.cs`, message at
  `OrderPaymentFailedSagaHandler.cs`).
- **Concurrent redeliveries are serialized by the `RowVersion` concurrency token.** Every auditable
  entity carries one (`MMCA.Common/.../Entities/AuditableBaseEntity.cs`), configured as a
  concurrency token on every non-owned auditable type, a store-generated row version where the engine
  has one and a plain concurrency token otherwise
  (`MMCA.Common/.../DbContexts/ApplicationDbContext.QueryFilters.cs`, the row version, the plain token, ADR-035). Two deliveries that both
  pass the marker check carry the same original token into their update: one commits, the other gets
  `DbUpdateConcurrencyException` and its outbox retry then finds the committed marker and skips.
- **A periodic sweep drives the transitions a lost webhook would have, and backstops the orders no webhook
  will ever speak for.** `PaymentReconciliationService`
  (`.../Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`) is registered as a hosted
  service by the Sales module's infrastructure (`.../Infrastructure/DependencyInjection.cs`) and runs two
  passes per cycle against two cutoffs: the stuck-age cutoff, now minus `StuckAgeMinutes`, and a hold-ceiling
  cutoff, now minus `UnpaidOrderExpiry:MaxHoldMinutes`, passed to both passes
  (`PaymentReconciliationService.cs`). The ceiling exists because every failed payment hands the shopper a
  fresh window, so without it an order could hold its stock indefinitely through repeated failures; it is
  measured from the order's creation whatever its window says (`.../Domain/Orders/Order.Checkout.cs`,
  `IsPastPaymentHold`). Both passes select the oldest matching orders, ordered, bounded and projected to ids
  entirely in SQL through one shared helper (`PaymentReconciliationService.cs`) over the index
  `IX_Order_Status_Modified`, keyed on `Status`, `LastModifiedOn` and `CreatedOn` with the soft-delete filter
  (`.../Persistence/EntityConfiguration/OrderConfiguration.cs`). The reconciliation pass takes orders sitting
  in `PaymentInitiated` with a Stripe session whose last transition is older than the stuck-age cutoff or that
  were created before the hold cutoff (`PaymentReconciliationService.cs`), asks Stripe for the session's
  authoritative status, and applies the matching transition (`PaymentReconciliationService.cs`): an order past
  the hold ceiling whose session is not paid and is either expired or still open on the provider's page goes
  to `MarkAsCancelled(OrderCancellationReason.PaymentExpired)`, which is the sweep's own rule. Everything
  else is `OrderPaymentRecorder`'s (`.../Orders/Payments/OrderPaymentRecorder.cs`): a paid session that
  `PaymentProof` accepts as payment of this order (amount and currency) to `MarkAsPaid`, an expired one to
  `MarkAsPaymentFailed`, still open to nothing. A past-ceiling session still open on the provider's page is
  first retired through the shared `PaymentSessionRetirement.RetireAsync` (`PaymentReconciliationService.cs`,
  the helper call in `RetireOpenSessionAsync`), so the page stops taking payment before the cancel. When the
  retirement finds the session paid, the status is re-read and `PaymentProof` decides `MarkAsPaid` on the
  fresh read; a failed re-read leaves the order for the next cycle. A session the provider could not expire
  and whose state stays unknown is logged at Warning and the order is cancelled anyway. The ceiling never
  cancels an order whose session the provider reports paid, or one taken and still settling. A paid session
  the proof refuses changes nothing and is logged at Warning with what an operator needs to reconcile it by
  hand (`OrderPaymentRecorder.cs`). The expiry pass takes unpaid orders with no session to ask about,
  `PendingPayment` or `PaymentFailed` whose payment window (`PaymentWindowStartedOn`, falling back to
  `LastModifiedOn ?? CreatedOn` for rows written before that column) started before the stuck-age cutoff, or
  that were created before the hold cutoff (`PaymentReconciliationService.cs`). Those orders hold stock
  checkout already committed and nothing else can release it. Checkout starts that window before its save
  (`.../CheckOut/PlacedOrderFinalizer.cs`, called at `OrderPlacement.cs`), and every failed payment restarts
  it (`Order.Payment.cs`). The pass calls no provider: it drives the orders to `Cancelled` through
  `MarkAsCancelled` (`PaymentReconciliationService.cs`), the terminal state `OrderCancelledSagaHandler`
  already listens on, so the compensation and its marker return the stock exactly once. It passes
  `OrderCancellationReason.PaymentExpired`, which rides the `OrderCancelled` event only
  (`Order.Cancellation.cs`, `.../Orders/DomainEvents/OrderCancelled.cs`) and picks the payment-expired wording
  of the customer's cancellation email
  (`.../LifecycleEmails/SendOrderCancelledEmailInternalCommandHandler.cs`); the stock restoration does not
  depend on it. `Cancelled` rather than `PaymentFailed` because `PaymentFailed` is retryable
  (`PaymentReconciliationService.cs`), so such an order keeps its stock through its retry window, but
  normally not past the hold ceiling: once past it, the order is expired by the next cycle that runs and
  selects it, whatever its window says (the Trade-offs give the exceptions), and a retry is
  refused because `Order.CanOpenPaymentSession` fails (`Order.Checkout.cs`, called at
  `.../Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionHandler.cs`). Expiry runs before
  reconciliation in the cycle, but the order no longer decides correctness: an order the reconciliation pass
  moves into `PaymentFailed` has its window restarted at that instant, so the window cutoff cannot match it in
  the same cycle (`PaymentReconciliationService.cs`). The sweep is configuration-gated
  (`.../Payments/Reconciliation/PaymentReconciliationSettings.cs`, defaults of a 10-minute interval, a
  30-minute stuck age and a 50-order batch, carried in
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`). The ceiling defaults to 240 minutes
  (`appsettings.json`, inside `UnpaidOrderExpiry`) and is bounded only by `[Range(30, 10080)]`
  (`.../Orders/UnpaidOrderExpirySettings.cs`, validated on start at
  `.../MMCA.Store.Sales.API/SalesModule.cs`); the settings validator checks only that `StuckAgeMinutes` equals
  `UnpaidOrderExpiry:Minutes` (`PaymentReconciliationSettingsValidator.cs`), so nothing requires the ceiling
  to exceed the window.
- **The sweep gets no private path into the aggregate, and loses races on purpose.** It records a
  payment or an ended session through the same `OrderPaymentRecorder`
  (`PaymentReconciliationService.cs`) as the webhook handler
  (`.../Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`), the
  client-initiated check (`.../Orders/UseCases/VerifyPayment/VerifyPaymentHandler.cs`) and the
  checkout that resumes an existing session (`CreateCheckoutSessionHandler.cs`), so none of
  them accepts what another refuses. The recorder applies the guarded transitions and saves
  (`OrderPaymentRecorder.cs` for a payment, for an ended session). The administrator's
  manual pay, `PayOrderHandler`, is an override and does not go through it. The webhook
  handler itself pays an order only after re-reading the session from the provider
  (`ProcessPaymentWebhookHandler.cs`); a failed read returns a failure so the provider
  redelivers, with the sweep as the backstop. Both passes
  reload each order tracked in its own scope and re-check the status under the fresh load
  (`PaymentReconciliationService.cs` for reconciliation, `PaymentReconciliationService.cs` for expiry), and a `DbUpdateConcurrencyException` from a
  webhook or a customer that won the race is logged and skipped, not retried
  (`PaymentReconciliationService.cs`).

The loop shape is deliberate and shared, and it lives in the framework rather than in the sweep.
MMCA.Common ships it as an abstract base class, `PeriodicBackgroundService`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`),
whose `ExecuteAsync` owns the enablement gate, the startup delay, the per-cycle `try`/`catch` that
never kills the loop, and every wait through `TimeProvider`
(`PeriodicBackgroundService.cs`, the loop in `RunLoopAsync`). The base also owns
an opt-in one-replica-per-interval gate: a subclass that returns a `CycleLock` (virtual, `null` by default) runs a cycle only while it holds that lock on `CycleLockKey`,
taken at the start of each cycle with a time-to-live of one `Interval`, so another replica that
wakes inside that window skips; a lock store that cannot be reached runs the cycle anyway
(`CycleTurn`, the acquire, the fail-open catch, the skip). Before it tries for that lock, each cycle waits while
`BackgroundWorkKinds.Sweeps` is held, when the subclass returns a `WorkHold` (virtual, `null` by default;
[ADR-151](151-holding-background-work-back-after-a-restore.md)). `PaymentReconciliationService` derives from it
(`PaymentReconciliationService.cs`) and overrides only the five parts that are its own:
`Interval`, read from configuration (`PaymentReconciliationService.cs`); `CycleLock`, the
injected `IDistributedLock` (overridden, remarks), so one replica asks
Stripe per interval; `WorkHold`, the injected `IBackgroundWorkHold`, so that after a database restore
the sweep can be made to wait, cancelling no order, until the hold is lifted; `IsEnabled`, which
checks only the reconciliation toggle and logs its own reason before refusing to run, since a missing
Stripe secret key is `[Required]` and validated on start so the host never runs without one
(`PaymentReconciliationService.cs`); and `ExecuteCycleAsync`, which delegates to the
internally visible `ReconcileOnceAsync` so one cycle is testable without the timer
(`PaymentReconciliationService.cs`). It does not override the base's virtual
`LogCycleFailure` (`PeriodicBackgroundService.cs`), so a failed cycle logs the base's generic
Error line. It is the base class's **only** subclass outside
MMCA.Common. Inside the framework the base also carries Common's own periodic jobs
(`.../Persistence/Outbox/Administration/OutboxCleanupService.cs`, `.../Persistence/Auth/RefreshSessionCleanupService.cs`, `.../Persistence/InternalCommands/Administration/InternalCommandCleanupService.cs`, `.../Persistence/Auth/PermissionGrantRefreshService.cs`, `.../Notifications/NotificationCleanupService.cs`, `.../Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs`) and the test doubles in its unit tests
(under `Scheduling/` and `Hosting/Background/` in `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests`).

**Adoption is one module.** This pattern lives in MMCA.Store's Sales module only: the two saga
handlers and the one reconciliation sweep above. MMCA.ADC and MMCA.Helpdesk have no compensating saga
handler and no reconciliation sweep today. The nearest things in ADC are two compensating steps,
not a saga. The first: when a session-asset upload has put its bytes in storage but the row does not follow,
`UploadSessionAssetHandler` schedules the durable `Conference.DeleteSessionAssetBlob.v1` internal
command to remove the orphaned blob
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/UploadFile/UploadSessionAssetHandler.cs` and the schedule, the command at
`.../SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommand.cs`).
The second is the avatar upload: when an avatar's bytes are in storage but the user row does not
follow, `SetUserAvatarHandler` schedules the durable `DeleteAvatarBlob` internal command for the
orphaned blob (`SetUserAvatarHandler.cs` and the schedule, in
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases`), recorded in
[ADR-045](045-managed-file-storage-and-avatars.md). Those behaviours are recorded in
[ADR-123](123-speaker-session-assets.md) and ADR-045 and ride ADR-114's queue, not
this record's saga machinery. The record exists because the mechanism (compensate, mark, reconcile)
is the framework's stated answer to cross-boundary consistency, not because it is broadly adopted.

## Rationale
- **No two-phase commit is available, and none is wanted.** Transactions are per data source and
  best-effort sequential (ADR-006), and an external payment provider cannot enlist in a database
  transaction at all. Compensation plus reconciliation is the only mechanism left, so the decision is
  how to make it disciplined rather than whether to use it.
- **Choreography fits a workflow whose state is already on the aggregate.** `Order.Status` plus
  `Order.InventoryRestored` *are* the saga state. An orchestrator would add a state machine and a
  persistence store to track what the aggregate already records.
- **A marker committed with its writes beats a marker written after them.** Because both land in one
  transaction against one database, idempotency is a database invariant rather than handler
  discipline. This is strictly stronger than ADR-021's inbox, which records the message after the
  handlers succeed and therefore keeps a narrow crash window open.
- **Throwing is the correct failure mode.** The outbox already owns retry policy, backoff and
  dead-lettering, so a handler that cannot complete should fail loudly and let redelivery re-run it
  rather than invent local retries. The framework's one packaged base class now says the same thing
  in code: it logs and rethrows (`SafeDomainEventHandler.cs`), because a swallowing base made
  the "retried via the outbox" promise false. A handler that reported success had its outbox row
  marked processed, so nothing retried and the side effect was lost with only a log line to show for
  it. Opting out of redelivery is therefore an explicit, per-handler `catch`, not a base class.
- **The Stripe pass needs no new infrastructure; expiry has earned some.** For an order stuck in
  `PaymentInitiated` the authoritative answer already lives at the provider, so a bounded, indexed
  poll plus the existing guarded transitions is enough there: no timer message, no saga-timeout store.
  Expiry is a different question, because nothing outside the database has to be asked, and it is now
  armed per order on ADR-114's internal-command queue rather than waited for by a scan (see the
  Revision below). The sweep keeps running both passes, one as the primary path and one as a backstop.
- **Reusing the domain transitions keeps one state machine.** The sweep cannot reach a state the
  webhook could not, because it goes through the same `Result`-returning methods (ADR-013).

## Trade-offs
- **Inconsistency is normally bounded, not eliminated.** Between the cancellation commit and the compensation
  commit, stock is held against a cancelled order. Between a dropped webhook and the sweep, an order
  sits in `PaymentInitiated` with stock held for up to the stuck age plus one poll interval (30 plus
  10 minutes at the shipped defaults), and an order that never reaches Stripe at all is cancelled by
  its own scheduled deadline as the window closes, or by the expiry pass up to one poll interval
  later when that deadline was never written. An order that keeps failing payment, or whose
  session stays open, is normally cancelled within one poll interval of the hold ceiling (240 minutes
  at the shipped default). Those times assume a sweep that runs and a provider that answers. An order
  holds its stock for longer when the provider reports its session paid but `PaymentProof` refuses the
  payment (no time limit: it waits for an operator), when a payment was taken and is still settling,
  when the session's status cannot be read (the order waits for the next cycle, even past the
  ceiling), when handling that order throws, for example on its save (the sweep logs it, skips it and
  tries again in a later cycle), when more orders are due than one batch
  takes, or while the sweep is disabled or held (`PaymentReconciliationService.cs`,
  `ReconcileStripeSessionsAsync`, `ExpireStrandedUnpaidOrdersAsync`, `ReconcileOrderAsync`,
  `IsPastHoldAndUnpaid`, `QueryStrandedOrderIdsAsync`, `IsEnabled`,
  `WorkHold`). That window is the price of not having a distributed transaction.
- **Compensation is best-effort per line, and names what it could not restore.** The step skips an
  order line whose `InventoryItem` row is missing, but the skip is not silent: it collects the
  unmatched variant ids and logs them at Warning naming each one
  (`OrderCancelledSagaHandler.cs`, message at `OrderCancelledSagaHandler.cs`). The marker
  still commits anyway, so that quantity is never restored and nothing retries it: withholding the
  marker would re-apply every matched increase on the next redelivery, which is a double restore
  (`OrderCancelledSagaHandler.cs`). The miss is narrow because the handler reads inventory with
  `ignoreQueryFilters: true` (`OrderCancelledSagaHandler.cs`), so a soft-deleted row still counts
  and a missing row means the row never existed. The stock is still lost, but the loss is recorded
  rather than invisible.
- **A refused step abandons the compensation instead of retrying it.** A refused
  `MarkInventoryRestored` returns early with nothing saved and its codes in a Warning
  (`OrderCancelledSagaHandler.cs`, message at `OrderCancelledSagaHandler.cs`). A failed
  `IncrementAsync` after the marker save also
  returns a failed `Result` with a Warning (`OrderCancelledSagaHandler.cs`, message at
  `OrderCancelledSagaHandler.cs`), which rolls the
  marker back with the transaction (`TransactionRunner.cs`). Both are returns, not throws:
  after the rollback the step base hands the failure to `OnStepFailed`
  (`ProcessDomainEventHandlerBase.cs`), whose default throws so the outbox redelivers
  (`ProcessDomainEventHandlerBase.cs`), and `OrderCancelledSagaHandler` overrides it to return
  normally (`OrderCancelledSagaHandler.cs`), so the event counts as handled and its outbox row
  is marked processed. Nothing redelivers it, and that order's
  stock stays unrestored until someone acts on the Warning.
- **Redelivery re-runs every handler of the event, not the failed one.** The dispatcher iterates
  handlers sequentially with no per-handler isolation
  (`MMCA.Common/.../Services/Events/DomainEventDispatcher.cs`), so one throwing handler also
  skips the handlers after it, and a redelivery re-runs the ones that already succeeded. The blast
  radius stops at the event: the interceptor dispatches each local event of a save alone and marks
  the delivered ones processed (`InProcessDispatch.cs`, `DomainEventSaveChangesInterceptor.cs`), so only the failed event is redelivered, together
  with any later event of the same save that shares its ordering key, which is held back unattempted
  so that key is not delivered out of order (`InProcessDispatch.cs`). The whole
  save's local rows go back to the processor only when the dispatch is cancelled or the finalize
  itself fails (`DomainEventSaveChangesInterceptor.cs`); the delivered rows are marked only
  after every event has been dispatched, so in that case the sibling events already
  delivered by the save run their handlers again. Every handler on a shared event must therefore be
  idempotent against a repeat of its own event and, in that rare whole-save case, of a sibling event
  raised by the same save
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/SafeDomainEventHandler.cs`),
  or must swallow its failures itself.
- **The sweep runs on one replica per interval, and that gate fails open.** The outbox processor
  claims rows with a lease before working them (ADR-003); the sweep instead takes the base's cycle
  lock for one `Interval` (`PaymentReconciliationService.cs`, `PeriodicBackgroundService.cs`), so at the configured `maxReplicas: 2`
  (`MMCA.Store/infra/main.bicep`, the scale block of `salesApp`) the second replica
  skips the cycle rather than ask Stripe about the same stuck orders. In production the lock is
  Redis-backed: `IDistributedLock` resolves to `RedisDistributedLock` when a Redis connection is
  registered (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`),
  the service host adds Redis caching
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), and
  `salesApp` receives `ConnectionStrings__redis` (`main.bicep`). Two replicas can still spend a
  Stripe status call each on the same order when the lock store is unreachable (the cycle runs
  anyway, `PeriodicBackgroundService.cs`) or when a cycle outlasts one `Interval` and the
  lock lapses under it. Correctness never depended on the lock: it holds through the concurrency
  token, and the duplicated external call does not deduplicate.
- **Every compensating action needs its own marker.** There is no generic mechanism: the ADR-021
  inbox dedups broker messages between services, not in-process handler re-runs. A second compensating
  action means a second persisted marker or a naturally idempotent operation, decided by the author.

## Revision (2026-09-11): the unpaid-order deadline moves onto the order, and the sweep becomes its backstop

Expiring an unpaid order is no longer something a scan notices. Every order now arms its own
deadline, and the sweep's expiry pass stays exactly where it was, underneath.

`CheckOutHandler` arms one `ExpireUnpaidOrderInternalCommand(orderId)`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommand.cs`)
to run at `now` plus `UnpaidOrderExpirySettings.Minutes`, through `IInternalCommandScheduler`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs`, ADR-114's queue), from inside the same transaction that inserts the order and commits the stock: the
transaction delegate calls its `CheckOutDeadlineScheduler` collaborator
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs`), whose `ArmAsync` does the
scheduling (`.../CheckOut/CheckOutDeadlineScheduler.cs`, the schedule). Inside, not
after: "there is an order" and "there is a deadline for it" have to be one fact, or a crash between
two commits leaves stock held with nothing scheduled to release it. The arming happens after the save
within the delegate (`CheckOutHandler.cs`), because the order id is store-generated, and it is
followed by a second `SaveChangesAsync` (`CheckOutDeadlineScheduler.cs`), because
`ExecuteInTransactionAsync` commits without flushing pending changes first: the scheduler only
enrolled its row on the enlisted context, so without that save the deadline would be discarded at
commit. A scheduling failure is a Warning and nothing further (`CheckOutDeadlineScheduler.cs`, message at `CheckOutDeadlineScheduler.cs`); it never
fails the checkout, because the deadline is an optimization over a sweep that still runs, and losing
a completed checkout over an unwritten queue row would trade a slow stock release for a lost sale.

`OrderPaymentFailedSagaHandler` re-arms the same command from now after every failed payment attempt
(`.../Orders/Saga/OrderPaymentFailedSagaHandler.cs`), so a customer
whose card was declined gets the whole window again rather than the remainder of the old one. The
earlier row armed at checkout stays in the queue and runs as a no-op, because the due instant is
re-derived rather than trusted.

`ExpireUnpaidOrderInternalCommandHandler` is where that re-derivation lives
(`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`). It reloads the
order and returns success untouched if the order is gone or has left `PendingPayment`/`PaymentFailed`, then recomputes the deadline as `(LastModifiedOn ?? CreatedOn)` plus `Minutes` and does
nothing if that instant is still in the future. That is the sweep's own rule applied to a
single order, and it is why the payload is the order id alone: a row armed half an hour ago says
nothing about what the order is doing now, so what is stored decides. When the order is genuinely due
the handler calls the same guarded `MarkAsCancelled` the sweep calls, and
`OrderCancelledSagaHandler` returns the stock through the marker this record already describes. A
concurrency conflict on the save is a lost race to a webhook that moved the order between the load
and the save, so the row completes successfully rather than retrying into the same conflict, and the provider exception is classified through `IConcurrencyConflictDetector` because
the Application layer references no data provider.

Both paths are configuration-gated and are meant to agree. `UnpaidOrderExpirySettings`
(`.../Orders/UnpaidOrderExpirySettings.cs`, `Enabled` defaulting to true and `Minutes` to 30)
is bound and validated on start beside the sweep's own settings
(`.../MMCA.Store.Sales.API/SalesModule.cs`), and `PaymentReconciliation:StuckAgeMinutes` carries
the same 30 (`PaymentReconciliationSettings.cs`, `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`). Turning `Enabled` off
falls back to the sweep alone, which is slower and still correct.

**The sweep stays, and its expiry pass is unchanged.** A deadline is a row, and a row can fail to be
written (a scheduling failure at checkout is logged, never fatal), can be dead-lettered by the
internal-command processor, or can simply never have existed for an order created before the
mechanism did. Those cases are rare, which is precisely the argument for a backstop rather than
against one: one bounded, indexed query per cycle covers all three without anyone having to decide in
advance which one occurred. The Stripe half of the sweep is untouched and could not become a deadline
anyway, because its work is a live provider call whose answer is only knowable at the moment it is
made, and the failure it exists for (a prolonged webhook outage) strands a backlog, which is the
shape batching is right for (`PaymentReconciliationService.cs`). Both paths converge on the
same guarded transition and the same `OrderCancelled` compensation, so whichever arrives first wins
and the other finds nothing to do.

**What the deadline buys is timing, and a quieter sweep.** An unpaid order is now cancelled as its
window closes rather than up to one poll interval later (10 minutes at the shipped defaults), which
is the difference between holding a basket for 30 minutes and holding it for 30 minutes give or take
the next cycle. The common case also stops doing work: the expiry pass still runs on its interval,
but on a healthy system it now selects nothing, because the orders it used to collect have already
cancelled themselves.

## Revision (2026-10-01)

The idempotency guarantee is now one transaction rather than one `SaveChanges`.
`OrderCancelledSagaHandler` runs the whole restoration as a single `ExecuteInTransactionAsync`
delegate (`OrderCancelledSagaHandler.cs`), saves the marker first so a concurrent delivery fails
on the order row before any stock moves, and moves the stock through
`IInventoryAllocationService.IncrementAsync`, a relative atomic `ExecuteUpdate`
(`InventoryAllocationService.cs`). `InventoryRestorationDomainService` still
decides which lines match and whether every increase is allowed, but its in-memory increase lands on
a non-tracking snapshot and is never saved (`OrderCancelledSagaHandler.cs`). The Decision
bullet and the matching Rationale bullet are corrected. A new trade-off case follows: an
`IncrementAsync` failure returns a failed `Result`, which rolls the marker back
(`MMCA.Common/.../DbContexts/Factory/DbContextFactory.cs`), but the handler discards that
`Result` (`OrderCancelledSagaHandler.cs`), so the event is not redelivered, although the code
comment says a later delivery can still restore.

Three other statements moved. `CancelOrderHandler` retires the session through the shared
`PaymentSessionRetirement.RetireAsync` (`PaymentSessionRetirement.cs`), which adds a re-read on a
failed expire, so a session paid in that window is also refused. The reconciliation pass marks a paid
session paid only when `PaymentProof` accepts it for this order, and logs a refused one at Warning
(`PaymentReconciliationService.cs`). `PeriodicBackgroundService` moved to
`Hosting/Background/` and Common's own periodic jobs now derive from it, so the sweep is its only
subclass outside MMCA.Common rather than in all four repos.

Two statements in the Revision (2026-09-11) above no longer hold and are left there as the record of that
date. `CheckOutDeadlineScheduler` performs no second `SaveChangesAsync` (`ArmAsync` at
`CheckOutDeadlineScheduler.cs`): Common's `ExecuteInTransactionAsync` now saves the enrolled internal-command
rows just before the commit (`DbContextFactory.cs`), as the scheduler's remarks state
(`CheckOutDeadlineScheduler.cs`). And the sweep's stuck age no longer merely is meant to agree with the
unpaid-order window: `PaymentReconciliationSettingsValidator`, registered at
`.../MMCA.Store.Sales.API/SalesModule.cs` beside `ValidateOnStart` (`SalesModule.cs`), refuses to boot unless
`StuckAgeMinutes` equals `UnpaidOrderExpiry:Minutes` (`PaymentReconciliationSettingsValidator.cs`).

## Revision (2026-10-06)

No behaviour changed; this pass only re-anchors.

- The code references in this ADR were re-checked against the source.
- Facts the earlier Revisions record that still hold, at their current locations: the enrolled
  internal-command rows are flushed before commit by `FlushEnrolledCommandsBeforeCommitAsync`
  (called at `DbContextFactory.cs`, defined); `UnpaidOrderExpirySettings` is bound
  and validated on start at `SalesModule.cs`, `PaymentReconciliationSettings`, and
  `PaymentReconciliationSettingsValidator` is registered.
- Every other citation in the current-state sections was re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. No behaviour changed: a failing in-process handler still leaves its local
outbox rows unprocessed, the interceptor still dispatches every local event of a save in one call before
marking any row processed, and the `OutboxProcessor` still re-dispatches with bounded retries, backoff and
dead-lettering.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)

Re-verified against current source. No behaviour changed: a failed `Result` from the transaction delegate
still rolls the whole unit back, the enrolled internal-command rows are still flushed just before the commit,
the `OutboxProcessor` still redelivers with bounded retries, backoff and dead-lettering, the shipped defaults
are unchanged (unpaid-order window 30 minutes, a 10-minute poll, a 30-minute stuck age, a 50-order batch), and
`maxReplicas` is still 2.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)

Re-verified against current source. No behaviour changed: a failing in-process handler still leaves its local
outbox rows unprocessed (the interceptor marks them processed only after the dispatch succeeds, and its catch
logs, releases the local lease and signals), the `OutboxProcessor` still redelivers with bounded retries,
backoff and dead-lettering, the shipped defaults are unchanged (unpaid-order window 30 minutes, a 10-minute
poll, a 30-minute stuck age, a 50-order batch), `maxReplicas` is still 2, and the sweep still calls the same
guarded transitions as the webhook and the client-initiated check.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)

Re-verified against current source. No compensation, marker or redelivery behaviour changed: the checkout
write phase is still one transaction delegate, the unpaid-order deadline is still armed inside it after the
save, the stock restoration is untouched, and the sweep's settings validator still refuses to boot unless
`StuckAgeMinutes` equals `UnpaidOrderExpiry:Minutes`. What moved is who arms the deadline, and the reason both
expiry paths now attach to the cancellation.

1. `CheckOutHandler` no longer calls `CheckOutDeadlineScheduler` itself. After the save its write
   phase hands the new order to `PlacedOrderFinalizer.FinalizeAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs`),
   which attaches the shipping label (a label that cannot be issued is a Warning, not a failed
   checkout) and then calls `deadlineScheduler.ArmAsync`
   (`.../CheckOut/PlacedOrderFinalizer.cs`, the call; `ArmAsync` defined at
   `CheckOutDeadlineScheduler.cs`). The guest checkout runs the same finalizer inside its own
   transaction (`.../Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs`), so a guest order
   also gets its deadline. The Revision (2026-09-11) statement that the transaction delegate calls
   the scheduler directly no longer holds and is left there as the record of that date. The Context
   now names the guest checkout's transaction beside the customer one
   (`GuestCheckOutHandler.cs`, `ExecuteInTransactionAsync`).
2. Both expiry paths cancel with an explicit reason. The sweep's expiry pass calls
   `order.MarkAsCancelled(OrderCancellationReason.PaymentExpired)`
   (`PaymentReconciliationService.cs`), and so does the scheduled deadline
   (`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`); any other caller
   gets the default `Requested` (`Order.cs`). The reason is not stored: it travels on
   `OrderCancelled` (`Order.cs`, `OrderCancelled.cs`) and selects the payment-expired email
   (`SendOrderCancelledEmailInternalCommandHandler.cs`). `OrderCancelledSagaHandler` restores stock
   the same way for either reason. The sweep bullet records it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-11-12): the deadline and the compensation ride the process-manager bases

The order is now its own process aggregate under MMCA.Common's behaviour-only process-manager
primitive, recorded in [ADR-143](143-process-manager-primitive.md). The saga state is unchanged:
`Order` derives `ProcessManagerAggregateRoot<OrderIdentifierType>`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`), its remarks still name
`Status` plus `InventoryRestored` as the payment saga's state (`Order.cs`), and the base declares
no property and no field (`MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs`).

1. **The "still unpaid and due" re-derivation lives on the aggregate.** `Order.DecideTimeout` (`Order.cs`)
   answers not-applicable for any other timeout name or for an order no longer in
   `PendingPayment`/`PaymentFailed`, not-yet-due while the window measured from the last stored transition is
   still open, and otherwise cancels with `OrderCancellationReason.PaymentExpired`.
   `ExpireUnpaidOrderInternalCommandHandler` derives
   `ProcessTimeoutHandlerBase<ExpireUnpaidOrderInternalCommand, Order, OrderIdentifierType>`
   (`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs`), supplies the window from
   `UnpaidOrderExpirySettings.Minutes` and maps each outcome to its log line. The base loads the order, asks
   it to decide at the clock's now, completes the row with success for every outcome but a save fault, and
   treats a concurrency conflict as a lost race
   (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs`). The
   Revision (2026-09-11) statement that the re-derivation lives in the handler at
   `ExpireUnpaidOrderInternalCommandHandler.cs` no longer holds and is left as the record of its date.
2. **The queued payload is unchanged.** The command is still
   `ExpireUnpaidOrderInternalCommand(OrderIdentifierType OrderId)` under
   `[InternalCommandName("Sales.ExpireUnpaidOrder")]` (`ExpireUnpaidOrderInternalCommand.cs`); it implements
   `IProcessTimeoutCommand<OrderIdentifierType>.ProcessId` explicitly, which is not serialized, so the stored
   payload stays the order id alone.
3. **Both arming sites construct the timeout scheduler rather than resolving it.**
   `CheckOutDeadlineScheduler` builds `new ProcessTimeoutScheduler(...)` over its injected
   `IInternalCommandScheduler` and `TimeProvider` (`.../CheckOut/CheckOutDeadlineScheduler.cs`)
   and arms through it (`ArmAsync`, the arm); `OrderPaymentFailedSagaHandler`
   does the same over its scope's services (`OrderPaymentFailedSagaHandler.cs`). Neither
   resolves the `IProcessTimeoutScheduler` that the Sales Application DI registers through
   `AddProcessManagers()` (`.../MMCA.Store.Sales.Application/DependencyInjection.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ProcessManagers.cs`). The
   scheduler makes one `ScheduleAsync` call at the clock's now plus the window
   (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs`),
   the same row a direct call wrote. `OrderPaymentFailedSagaHandler` remains a plain
   `IDomainEventHandler<OrderPaymentFailed>` (`OrderPaymentFailedSagaHandler.cs`) and does not
   derive the step base.
4. **The compensation is a process step.** `OrderCancelledSagaHandler` derives
   `ProcessDomainEventHandlerBase<OrderCancelled, Order, OrderIdentifierType>`
   (`OrderCancelledSagaHandler.cs`); the base owns the scope and the one transaction
   (`ProcessDomainEventHandlerBase.cs`), and the override of `OnStepFailed` that returns normally
   (`OrderCancelledSagaHandler.cs`) keeps a failed restoration handled, as the discarded transaction `Result`
   did before.
5. **No migration and no new table.** The primitive is "no table, no migration and no configuration
   key" (`MMCA.Common/UPGRADING.md`), and the Store change set adds no file under its migrations
   projects.
6. **The reconciliation sweep is unchanged.** `PaymentReconciliationService` is not part of this change.

## Revision (2026-11-23): the hold ceiling bounds every unpaid order

Re-verified against current source. The compensation, the marker, the redelivery path, the `RowVersion`
serialization, the shipped sweep defaults (10-minute poll, 30-minute stuck age, 50-order batch), `maxReplicas:
2` and the unleased sweep are unchanged. What moved is how long an unpaid order may hold stock: a hold ceiling
now bounds it and the payment window has its own stored start.

1. **A hold ceiling bounds every unpaid order.** `UnpaidOrderExpiry:MaxHoldMinutes` (default 240, `[Range(30, 10080)]`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UnpaidOrderExpirySettings.cs`; `appsettings.json`) is measured from the order's creation by `Order.IsPastPaymentHold`
   (`.../Domain/Orders/Order.cs`). Each sweep cycle computes a second cutoff from it
   (`PaymentReconciliationService.cs`) and both passes widen their queries with
   `CreatedOn < holdCutoff`. The reconciliation pass cancels an order past the
   ceiling whose session is not paid and is expired or still open
   (`PaymentReconciliationService.cs`), and never one the provider reports paid or one
   taken and still settling. `Order.CanOpenPaymentSession` refuses a new payment session past the
   ceiling (`Order.cs`, called at `CreateCheckoutSessionHandler.cs`). The sweep
   bullet and the bounded-inconsistency trade-off record it. The ceiling does not govern the
   per-order deadline: `Order.DecideTimeout` (`Order.cs`) never consults it, and its
   handler supplies only `Minutes` (`ExpireUnpaidOrderInternalCommandHandler.cs`). Nothing
   requires `MaxHoldMinutes` to exceed `Minutes`: the settings validator compares only
   `StuckAgeMinutes` with `Minutes` (`PaymentReconciliationSettingsValidator.cs`).
2. **The payment window has a stored start.** Both checkouts call
   `PlacedOrderFinalizer.StartPaymentWindow` before the save (`CheckOutHandler.cs`, `GuestCheckOutHandler.cs`, `PlacedOrderFinalizer.cs`, setting the column at
   `Order.cs`), and `MarkAsPaymentFailed(failedOn)` restarts it (`Order.cs`; the webhook
   passes the clock's now at `ProcessPaymentWebhookHandler.cs`). The expiry pass measures from
   `PaymentWindowStartedOn ?? LastModifiedOn ?? CreatedOn` (`PaymentReconciliationService.cs`),
   and `Order.DecideTimeout` measures from `PaymentWindowStartedOn ?? GetLastTransitionOn()`
   (`Order.cs`) rather than from the last stored transition alone, as the Revision (2026-11-12)
   records for its date. Because a failed payment restarts the window, running expiry first no longer
   decides correctness (`PaymentReconciliationService.cs`); the sweep bullet says so.
3. **`IsEnabled` checks only the toggle.** It no longer distinguishes a missing Stripe
   configuration, because the Stripe secret key is `[Required]` and validated on start
   (`PaymentReconciliationService.cs`). The loop paragraph is corrected, and it records that
   the sweep does not override the base's new virtual `LogCycleFailure`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`).
4. **The index key does not carry the window column.** `IX_Order_Status_Modified` is keyed on
   `Status`, `LastModifiedOn` and `CreatedOn` (`OrderConfiguration.cs`), while the expiry
   predicate coalesces `PaymentWindowStartedOn` first (mapped at `OrderConfiguration.cs`).
   The sweep bullet no longer calls the index dedicated to the predicate.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)

Re-verified against current source. The compensation, the marker, the `RowVersion` serialization, the hold
ceiling, the shipped sweep defaults (10-minute poll, 30-minute stuck age, 50-order batch, 240-minute ceiling)
and `maxReplicas: 2` are unchanged. What moved: the sweep now takes a cycle lock, a past-ceiling open session
is retired before the cancel, and in-process dispatch isolates each local event.

1. **The sweep runs on one replica per interval.** `PeriodicBackgroundService` gained an opt-in
   `CycleLock` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs`), taken per cycle on `CycleLockKey` with a time-to-live of one
   `Interval` and fail-open when the store is unreachable.
   `PaymentReconciliationService` overrides it with the injected `IDistributedLock`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`),
   which is Redis-backed in production (`DependencyInjection.Caching.cs`, `ServiceHostBuilderExtensions.cs`, `MMCA.Store/infra/main.bicep`). The loop paragraph
   lists the override, and the trade-off formerly titled "The sweep is not replica-leased" now
   records that duplicate Stripe calls remain only under a fail-open lock or a cycle longer than one
   interval.
2. **A past-ceiling open session is retired before the cancel.** The reconciliation pass retires a
   still-open session of an order past the hold ceiling through `PaymentSessionRetirement.RetireAsync`
   (`PaymentReconciliationService.cs`, `RetireOpenSessionAsync`): a session
   found paid is re-read and `PaymentProof` decides `MarkAsPaid`, a failed re-read leaves
   the order for the next cycle, and an unretirable session is logged at Warning and cancelled anyway. The sweep is now a third caller of the helper beside
   `CancelOrderHandler` and `PayOrderHandler`; the compensation and sweep bullets record it.
3. **A failed handler redelivers its own event, not the whole save.** The interceptor dispatches
   each local event alone through `InProcessDispatch.DispatchBackedAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs`),
   marks only the delivered rows processed (`DomainEventSaveChangesInterceptor.cs`) and releases
   the lease on the failed event and the later events sharing its ordering key; its
   catch is reached only by cancellation or a failed finalize. Within one event the
   dispatcher still runs handlers sequentially with no per-handler isolation
   (`DomainEventDispatcher.cs`). The redelivery bullet and the blast-radius trade-off are
   corrected; the sibling-event idempotency requirement now applies only to that whole-save
   fallback, where no row has yet been marked processed (`SafeDomainEventHandler.cs`).
4. **Two more Common subclasses of the loop base.** `NotificationCleanupService`
   (`.../Notifications/NotificationCleanupService.cs`) and `PostgreSqlDeadLetterCleanupService`
   (`.../Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs`) join the list;
   `PaymentReconciliationService` is still the only subclass outside MMCA.Common.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)

Re-verified against current source. No behaviour changed: the marker and its two guards, the
`RowVersion` serialization, the outbox's bounded retries, backoff and dead-lettering, the hold
ceiling, the window restart on a failed payment and ADC's orphan-blob delete all hold as recorded.
What moved is where the code lives: `Order`, `OutboxProcessor` and `ApplicationDbContext` are now
partial classes split across files, so their citations point at the files that hold each member.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)

Re-verified against current source. The compensation, the marker, the redelivery path and `maxReplicas: 2` are
unchanged, and retiring the payment session is still the one compensating action that runs before the commit.
What moved: that action now lives in a sequence two cancel commands share, and the webhook handler confirms a
payment with the provider before recording it.

1. **One cancellation sequence, two callers.** `OrderCancellation.CancelAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellation.cs`)
   holds the session retirement, the already-paid refusal and the guarded
   transition. `CancelOrderHandler` (`CancelOrderHandler.cs`) and the guest link's
   `GuestCancelOrderHandler` (`.../UseCases/GuestOrders/GuestCancelOrderHandler.cs`) both call it,
   so a guest cancel retires the session and refuses a paid order the same way. The compensation
   bullet is rewritten around it.
2. **A stale view is refused before the provider is called.** `OrderConcurrency.EnsureCurrent`
   (`OrderCancellation.cs`) checks the caller's `If-Match` token first. The compensation bullet
   records it.
3. **The webhook handler re-reads the session before paying.** After the event itself passes
   `PaymentProof`, the handler reads the session from the provider and applies the proof again
   (`.../Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`). A failed
   read returns a failure so the event is redelivered; a session that does not prove payment leaves
   the order untouched. The sweep bullet records it.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-24)

The saga, the marker, the redelivery path and the sweep's two passes are unchanged. Store moved the
code around them so that each decision has one place. Paths below are under
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/`.

1. **One service records what the payment provider reports.** The webhook, the direct verify, the
   checkout resume and the sweep each applied the payment rules themselves, so they could drift.
   `OrderPaymentRecorder` (`Orders/Payments/OrderPaymentRecorder.cs`) now holds them:
   `RecordPaymentAsync` pays an order only on a paid session that `PaymentProof` accepts, and
   `RecordSessionEndedAsync` fails the payment. Each caller keeps how it found the order
   and what it answers. The sweep keeps its hold-ceiling cancel, and the administrator's manual pay
   stays an override outside the recorder.
2. **A late "session expired" event for a shipped or delivered order is acknowledged.** The webhook
   handler used to let such an event reach a transition the order refuses, so the event failed. The
   recorder logs it at Warning and leaves any order that is already paid, shipped or delivered
   unchanged.
3. **One writer places an order.** `OrderPlacement.PlaceAsync`
   (`Orders/Checkout/OrderPlacement.cs`) owns the transaction for the customer and the guest
   checkout: build the order, apply the quoted charges, decrement the stock, start the payment window,
   save, and arm the deadline. Each checkout passes only the delegate that builds its order.
4. **The shipping label is requested after the commit.** The carrier was called inside the checkout
   transaction, with its locks held. The label is now issued right after the commit
   (`OrderPlacement.cs`), and a carrier failure there is logged, not returned to the shopper
   (`Orders/InternalCommands/ShippingLabels/ShippingLabelIssuer.cs`). The retry is the
   `Sales.CreateShippingLabel` internal command
   (`Orders/InternalCommands/ShippingLabels/CreateShippingLabelInternalCommand.cs`), scheduled in
   the checkout transaction to run five minutes later
   (`ShoppingCarts/UseCases/CheckOut/PlacedOrderFinalizer.cs`, the delay). It does
   nothing when the order already has a label, has no shipping address, or was cancelled
   (`ShippingLabelIssuer.cs`).
5. **The in-memory stock restore is gone.** The domain service that validated the increases on a
   snapshot nobody saved, and the `InventoryAdjusted` event nothing consumed, are deleted.
   `OrderCancelledSagaHandler` finds the variants that have an inventory row and moves the stock only
   through the atomic `IncrementAsync` (`Orders/Saga/OrderCancelledSagaHandler.cs`). The marker
   bullet and two trade-offs are rewritten around it.

## Revision (2027-01-01)

Re-verified against current source. The marker, the redelivery path, the sweep's two passes and the
single transaction that places an order are unchanged. What changed: a refunded order has its own way
to be cancelled, the sweep can be held after a restore, the hold ceiling is described with its
exceptions, and the packaged handler base has a production user.

1. **A fully refunded order can be cancelled.** `CancelRefundedOrderHandler`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/CancelRefunded/CancelRefundedOrderHandler.cs`)
   calls `Order.CancelRefunded`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.Cancellation.cs`), which
   accepts only a `Paid` order whose whole payment was refunded. The endpoint is
   `OrderFulfillmentController.CancelRefundedAsync`, behind `SalesPermissions.OrdersManage`. The
   `OrderCancelled` event carries `OrderCancellationReason.Refunded`, which selects its own email
   wording (`SendOrderCancelledEmailInternalCommandHandler.cs`); `OrderCancelledSagaHandler` does not
   look at the reason, so the stock returns as for any other cancellation. The compensation bullet
   records it.
2. **The sweep can be held.** `PaymentReconciliationService` overrides `WorkHold`, and
   `PeriodicBackgroundService.RunLoopAsync` waits before each cycle while
   `BackgroundWorkKinds.Sweeps` is held
   ([ADR-151](151-holding-background-work-back-after-a-restore.md)). The loop paragraph lists the
   override.
3. **The hold ceiling is not an absolute bound.** The bounded-inconsistency trade-off now names
   cases in which an order holds its stock past the ceiling, and the sweep bullet calls the ceiling
   the normal limit.
4. **`SafeDomainEventHandler` has a production subclass.** Helpdesk's
   `NotifyRequesterOfStatusChangeHandler` derives from it. The redelivery bullet no longer says that
   only a test double does.
5. **The order of steps in `OrderPlacement`.** The Revision (2026-12-24) lists the stock decrement before
   the save. `OrderPlacement.WriteAsync` builds the order, applies the charges, checks that the total can
   be charged, starts the payment window and saves, and only then decrements the stock, because the
   stock history names the store-generated order id. It then counts a guest's open orders again and
   arms the deadline. All of it is one transaction, so a refused decrement rolls the order back.

## Related
ADR-003 (the outbox delivery and retry this leans on for compensation redelivery; this record says
what the redelivered handler must do), ADR-006 (which accepts "no cross-database transaction" as a
cost without saying how it is paid; this is the payment), ADR-021 (dedup of broker redeliveries
between services, complementary to the aggregate marker that dedups in-process handler re-runs),
ADR-035 (the `RowVersion` token that serializes concurrent compensations and lets the sweep lose a
race to a webhook), ADR-014 (the command pipeline whose commit compensation runs after), ADR-121
(the ephemeral in-process work queue, which superseded ADR-052; this sweep is a fixed-interval hosted
service beside it, not one of its queues), ADR-013 (the `Result`-returning guarded transitions both the sweep and the
per-order deadline reuse rather than bypassing), ADR-114 (the durable internal-command queue the
per-order unpaid-order deadline is scheduled on), [ADR-086](086-process-manager-deferred.md) (the orchestrated alternative to
the choreography decided here: resolved for state that fits one aggregate by ADR-143, and still
deferred, with its shape and trigger, for state that fits no aggregate, with this record's
reconciliation sweep remaining underneath it), [ADR-143](143-process-manager-primitive.md) (the
behaviour-only process-manager bases Store's unpaid-order deadline and stock compensation ride),
[ADR-151](151-holding-background-work-back-after-a-restore.md) (the hold, off by
default, that an operator can set to keep the sweep from running after a restore).
