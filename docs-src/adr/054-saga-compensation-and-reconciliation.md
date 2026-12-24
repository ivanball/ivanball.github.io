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

## Context
Checkout spans a boundary no transaction covers. One writer, `OrderPlacement`, commits the order insert
and the atomic conditional stock decrements in one local transaction for both checkouts
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Checkout/OrderPlacement.cs:106-151`,
run through `ExecuteInTransactionAsync` at `:59-61`). `CheckOutHandler` calls it with a delegate that
re-reads the cart and marks it checked out inside the same transaction
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs:97-100`, the delegate at `:129-155`), and
`GuestCheckOutHandler` calls it with one that builds the guest order
(`.../Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs:56`, the delegate at `:66-73`),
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
  Both cancel commands run one shared sequence, `OrderCancellation.CancelAsync`
  (`.../Orders/UseCases/Cancel/OrderCancellation.cs:44-69`): `CancelOrderHandler` for the customer and
  the administrator (`.../Cancel/CancelOrderHandler.cs:49`) and `GuestCancelOrderHandler` for the guest
  link (`.../Orders/UseCases/GuestOrders/GuestCancelOrderHandler.cs:68`). Each handler only finds the
  order by its own rule, and their shared base `MutateEntityHandlerBase` saves. The sequence first
  refuses a stale `If-Match` token through `OrderConcurrency.EnsureCurrent`
  (`OrderCancellation.cs:56-60`), so a live session is never expired on behalf of a stale view, and ends
  with the guarded transition (`:68`). Between the two it owns exactly one compensating action itself:
  retiring the payment provider's checkout session
  (`OrderCancellation.cs:62`, `RetirePaymentSessionAsync` at `OrderCancellation.cs:92-133`). That
  call runs only for an order still in `PaymentInitiated` with a session id
  (`OrderCancellation.cs:99-102`); it goes through the shared `PaymentSessionRetirement.RetireAsync`
  (`OrderCancellation.cs:109-110`), which reads the session's authoritative status, expires the
  hosted page, and re-reads the status when the expire fails
  (`.../Orders/PaymentSessionRetirement.cs:49-85`; the same helper serves
  `.../UseCases/Pay/PayOrderHandler.cs:70` and the reconciliation sweep's hold ceiling,
  `PaymentReconciliationService.cs:416`). When either read finds the session already paid, the
  sequence **refuses the cancellation** with
  `OrderCancellationErrorCodes.PaymentAlreadyCompleted` instead of transitioning
  (`OrderCancellation.cs:117-125`, the code at `.../Cancel/OrderCancellationErrorCodes.cs:18`), so
  a paid order is left alone for a refund. Every other outcome (already expired, session gone,
  provider unreachable) is non-fatal and the cancellation proceeds, a failed status read or expire
  being logged at Warning (`OrderCancellation.cs:112-115` and `:127-130`). It sits in the command rather than a
  saga step because a saga step runs *after* the commit and could only discover the money once the
  order was already `Cancelled` and a manual refund was the only remedy left. Everything that
  compensates after the fact is still its own handler: restoring stock is
  `OrderCancelledSagaHandler`, a step of the order process that derives
  `ProcessDomainEventHandlerBase<OrderCancelled, Order, OrderIdentifierType>`
  ([ADR-143](143-process-manager-primitive.md); `.../Orders/Saga/OrderCancelledSagaHandler.cs:48-51`),
  and notifying the customer of a failed payment is `OrderPaymentFailedSagaHandler`, which stays a
  plain `IDomainEventHandler<OrderPaymentFailed>` (`.../Orders/Saga/OrderPaymentFailedSagaHandler.cs:23-25`).
  A new compensating action is a new handler unless it has to decide whether the commit may happen
  at all.
- **Each handler runs in its own DI scope.** Domain-event handlers are registered as singletons
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ModuleScanning.cs:54-56`), so every one
  opens its own scope through `IServiceScopeFactory`: `OrderCancelledSagaHandler` through the step
  base, which opens one async scope per event
  (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessDomainEventHandlerBase.cs:48`),
  `OrderPaymentFailedSagaHandler` itself (`OrderPaymentFailedSagaHandler.cs:32`), and the sweep
  (`.../Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:278,297,343`). The ones that persist
  resolve their own `IUnitOfWork` inside it (`ProcessDomainEventHandlerBase.cs:51`, handed to the step
  as `context.UnitOfWork` at `OrderCancelledSagaHandler.cs:107`;
  `PaymentReconciliationService.cs:279,298,344`). `OrderPaymentFailedSagaHandler` is the exception that
  shows the rule: it resolves the internal-command scheduler, the expiry settings and the clock in its
  scope (`OrderPaymentFailedSagaHandler.cs:33,74,84-85`) and writes no aggregate of its own, because both halves of
  its compensation (the "your payment did not go through" notification and the re-armed payment
  deadline) are queue rows the scheduler persists. Compensation that does write therefore commits on its own, after the originating
  save, rather than joining the transaction it is compensating for.
- **Idempotency is a persisted marker committed in the SAME transaction as the compensating
  writes.** `Order.InventoryRestored` (`.../Domain/Orders/Order.cs:233`) is the marker;
  `MarkInventoryRestored` refuses a non-cancelled order and refuses a second call
  (`.../Domain/Orders/Order.Cancellation.cs:45-68`, the guards at `:47-54` and `:56-63`). The whole restoration runs as the step base's one `ExecuteInTransactionAsync`
  delegate, which loads the order tracked and hands it to the step
  (`ProcessDomainEventHandlerBase.cs:53`), with the order's lines included
  (`OrderCancelledSagaHandler.cs:54`). The step checks the marker first
  (`OrderCancelledSagaHandler.cs:112-116`) and reads the inventory rows without tracking, only to find
  the variants that have one (`OrderCancelledSagaHandler.cs:118-143`). It then saves the
  marker first, so a concurrent delivery fails on the order row before it touches any stock
  (`OrderCancelledSagaHandler.cs:150-159`), and moves the stock through
  `IInventoryAllocationService.IncrementAsync` (`OrderCancelledSagaHandler.cs:161-176`), a relative
  atomic `ExecuteUpdate` (`.../Infrastructure/Inventory/InventoryAllocationService.cs:89,118`). A failed
  `Result` from the delegate rolls the whole unit back, marker included
  (`MMCA.Common/.../DbContexts/Factory/TransactionRunner.cs:98-105`). Same database, one transaction: the marker
  cannot exist without the writes it guards, and the writes cannot land unmarked.
- **Redelivery is the retry mechanism.** A failing in-process handler leaves its outbox row
  unprocessed: the interceptor dispatches each local event of a save alone
  (`MMCA.Common/.../Outbox/Processing/InProcessDispatch.cs:36-74`, the per-event call at `:60`), marks
  only the delivered rows processed and releases the lease on the rest
  (`MMCA.Common/.../Interceptors/DomainEventSaveChangesInterceptor.cs:414-473`, the mark at `:439`, the
  release at `:441-448`), and the `OutboxProcessor` re-dispatches the pure domain event on a later cycle
  (`MMCA.Common/.../Outbox/Processing/OutboxProcessor.Dispatch.cs:148`, `DeliverAsync` at `:189`, the
  dispatch at `:208-209`), with the bounded retries, backoff and dead-lettering ADR-003 already
  defines (`OutboxProcessor.Retry.cs:37,51-54,74-86,148`, `ComputeRetryBackoffSeconds` at
  `:160-161`). The framework packages that failure mode and only that
  one: `SafeDomainEventHandler<TDomainEvent>` runs the subclass inside an exception filter whose
  `LogAndRethrow` writes one error line and always returns `false`, so the exception keeps
  propagating, with `OperationCanceledException` excluded because a host shutdown is not a delivery
  failure (`MMCA.Common/.../DomainEvents/SafeDomainEventHandler.cs:36-74`, the filter at `:46`,
  `LogAndRethrow` at `:65-73`). What it standardizes is
  the log line, not a swallow. No production handler in the four repos derives from it today: its
  only subclass is the test double in its own unit tests
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/DomainEvents/SafeDomainEventHandlerTests.cs:124`).
  A handler whose work is a pure side effect and must not force a redelivery therefore owns that
  decision alone: `OrderPaymentFailedSagaHandler` implements
  `IDomainEventHandler<OrderPaymentFailed>` directly (`OrderPaymentFailedSagaHandler.cs:23-25`) and
  turns each of its two failure modes into a log line rather than a throw: an Error when the
  notification could not be scheduled (`OrderPaymentFailedSagaHandler.cs:39-42`, message at
  `OrderPaymentFailedSagaHandler.cs:106-109`) and a Warning when the payment deadline could not be
  re-armed (`OrderPaymentFailedSagaHandler.cs:92-96`, message at
  `OrderPaymentFailedSagaHandler.cs:114-117`).
- **Concurrent redeliveries are serialized by the `RowVersion` concurrency token.** Every auditable
  entity carries one (`MMCA.Common/.../Entities/AuditableBaseEntity.cs:55`), configured as a
  concurrency token on every non-owned auditable type, a store-generated row version where the engine
  has one and a plain concurrency token otherwise
  (`MMCA.Common/.../DbContexts/ApplicationDbContext.QueryFilters.cs:142`, the row version at `:155`,
  the plain token at `:159`, ADR-035). Two deliveries that both
  pass the marker check carry the same original token into their update: one commits, the other gets
  `DbUpdateConcurrencyException` and its outbox retry then finds the committed marker and skips.
- **A periodic sweep drives the transitions a lost webhook would have, and backstops the orders no
  webhook will ever speak for.** `PaymentReconciliationService`
  (`.../Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:91`) is registered as a
  hosted service by the Sales module's infrastructure (`.../Infrastructure/DependencyInjection.cs:55`)
  and runs two passes per cycle against two cutoffs: the stuck-age cutoff, now minus
  `StuckAgeMinutes`, and a hold-ceiling cutoff, now minus `UnpaidOrderExpiry:MaxHoldMinutes`,
  passed to both passes (`PaymentReconciliationService.cs:147-162`, the cutoffs at `:151` and `:154`).
  The ceiling exists because every failed payment hands the shopper a fresh window, so without it an
  order could hold its stock indefinitely through repeated failures; it is measured from the order's
  creation whatever its window says (`.../Domain/Orders/Order.Checkout.cs:125`, `IsPastPaymentHold`). Both
  passes select the oldest matching orders, ordered, bounded and projected to ids entirely in SQL
  through one shared helper (`PaymentReconciliationService.cs:273-289`) over the index
  `IX_Order_Status_Modified`, keyed on `Status`, `LastModifiedOn` and `CreatedOn` with the soft-delete
  filter (`.../Persistence/EntityConfiguration/OrderConfiguration.cs:162-164`).
  The reconciliation pass takes orders sitting in `PaymentInitiated` with a Stripe session whose last
  transition is older than the stuck-age cutoff or that were created before the hold cutoff
  (`PaymentReconciliationService.cs:189-191`), asks Stripe for the session's authoritative status, and
  applies the matching transition (`PaymentReconciliationService.cs:449-487`): an order past
  the hold ceiling whose session is not paid and is either expired or still open on the provider's
  page goes to `MarkAsCancelled(OrderCancellationReason.PaymentExpired)` (`:458`, the predicate at
  `:494-497`), which is the sweep's own rule. Everything else is `OrderPaymentRecorder`'s
  (`.../Orders/Payments/OrderPaymentRecorder.cs:24`): a paid session that
  `PaymentProof` accepts as payment of this order (amount and currency) to `MarkAsPaid`, an expired one
  to `MarkAsPaymentFailed`, still open to nothing. A past-ceiling
  session still open on the provider's page is first retired through the shared
  `PaymentSessionRetirement.RetireAsync` (`PaymentReconciliationService.cs:369-381`, the helper call
  in `RetireOpenSessionAsync` at `:409-439`), so the page stops taking payment before the cancel. When
  the retirement finds the session paid, the status is re-read and `PaymentProof` decides
  `MarkAsPaid` on the fresh read; a failed re-read leaves the order for the next cycle (`:429-438`). A
  session the provider could not expire and whose state stays unknown is logged at Warning and the
  order is cancelled anyway (`:421-424`, the message at `:499`). The ceiling never cancels an
  order whose session the provider reports paid, or one taken and still settling. A paid session the
  proof refuses changes nothing and is logged at Warning with what an operator needs to reconcile it
  by hand (`OrderPaymentRecorder.cs:85-95`, the message at `:144`).
  The expiry pass takes unpaid orders with no session to ask about, `PendingPayment` or
  `PaymentFailed` whose payment window (`PaymentWindowStartedOn`, falling back to
  `LastModifiedOn ?? CreatedOn` for rows written before that column) started before the stuck-age
  cutoff, or that were created before the hold cutoff (`PaymentReconciliationService.cs:243-244`).
  Those orders hold stock checkout already committed and nothing else can release it. Checkout starts
  that window before its save (`.../CheckOut/PlacedOrderFinalizer.cs:88-97`, called at
  `OrderPlacement.cs:136`), and every failed payment restarts it
  (`Order.Payment.cs:113`, the restart at `:120`). The pass calls no provider: it drives the orders
  to `Cancelled` through `MarkAsCancelled` (`PaymentReconciliationService.cs:317`), the terminal state
  `OrderCancelledSagaHandler` already listens on, so the compensation and its marker return the stock
  exactly once. It passes `OrderCancellationReason.PaymentExpired`, which rides the `OrderCancelled`
  event only (`Order.Cancellation.cs:25,33`, `.../Orders/DomainEvents/OrderCancelled.cs:16`)
  and picks the payment-expired wording of the customer's cancellation email
  (`.../LifecycleEmails/SendOrderCancelledEmailInternalCommandHandler.cs:54`); the stock restoration
  does not depend on it. `Cancelled` rather than `PaymentFailed` because `PaymentFailed` is retryable
  (`PaymentReconciliationService.cs:46-53`), so such an order keeps its stock through its retry
  window, but no longer than the hold ceiling: past it the pass expires the order whatever its
  window says, and a retry is refused because `Order.CanOpenPaymentSession` fails
  (`Order.Checkout.cs:135`, called at
  `.../Orders/UseCases/CreateCheckoutSession/CreateCheckoutSessionHandler.cs:130`). Expiry runs
  before reconciliation in the cycle, but the order no longer decides correctness: an order the
  reconciliation pass moves into `PaymentFailed` has its window restarted at that instant, so the
  window cutoff cannot match it in the same cycle (`PaymentReconciliationService.cs:156-161`). The
  sweep is configuration-gated (`.../Payments/Reconciliation/PaymentReconciliationSettings.cs:31`,
  defaults of a 10-minute interval, a 30-minute stuck age and a 50-order batch, carried in
  `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:120-125`). The ceiling defaults
  to 240 minutes (`appsettings.json:118`, inside `UnpaidOrderExpiry` at `:115-119`) and is bounded only
  by `[Range(30, 10080)]` (`.../Orders/UnpaidOrderExpirySettings.cs:52-53`, validated on start at
  `.../MMCA.Store.Sales.API/SalesModule.cs:62-65`); the settings validator checks only that
  `StuckAgeMinutes` equals `UnpaidOrderExpiry:Minutes` (`PaymentReconciliationSettingsValidator.cs:33`),
  so nothing requires the ceiling to exceed the window.
- **The sweep gets no private path into the aggregate, and loses races on purpose.** It records a
  payment or an ended session through the same `OrderPaymentRecorder`
  (`PaymentReconciliationService.cs:469-473`) as the webhook handler
  (`.../Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:159-162,189`), the
  client-initiated check (`.../Orders/UseCases/VerifyPayment/VerifyPaymentHandler.cs:72`) and the
  checkout that resumes an existing session (`CreateCheckoutSessionHandler.cs:253,272`), so none of
  them accepts what another refuses. The recorder applies the guarded transitions and saves
  (`OrderPaymentRecorder.cs:72-99` for a payment, `:109-125` for an ended session). The administrator's
  manual pay, `PayOrderHandler`, is an override and does not go through it. The webhook
  handler itself pays an order only after re-reading the session from the provider
  (`ProcessPaymentWebhookHandler.cs:140-157`); a failed read returns a failure so the provider
  redelivers, with the sweep as the backstop. Both passes
  reload each order tracked in its own scope and re-check the status under the fresh load
  (`PaymentReconciliationService.cs:356` for reconciliation,
  `PaymentReconciliationService.cs:310` for expiry), and a `DbUpdateConcurrencyException` from a
  webhook or a customer that won the race is logged and skipped, not retried
  (`PaymentReconciliationService.cs:390`, `PaymentReconciliationService.cs:329`).

The loop shape is deliberate and shared, and it lives in the framework rather than in the sweep.
MMCA.Common ships it as an abstract base class, `PeriodicBackgroundService`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs:31`),
whose `ExecuteAsync` owns the enablement gate, the startup delay, the per-cycle `try`/`catch` that
never kills the loop, and every wait through `TimeProvider`
(`PeriodicBackgroundService.cs:81-108`, the loop in `RunLoopAsync` at `:110-142`). The base also owns
an opt-in one-replica-per-interval gate (`:19-27`): a subclass that returns a `CycleLock` (virtual,
`null` by default, `:55`) runs a cycle only while it holds that lock on `CycleLockKey` (`:62-63`),
taken at the start of each cycle with a time-to-live of one `Interval`, so another replica that
wakes inside that window skips; a lock store that cannot be reached runs the cycle anyway
(`CycleTurn` at `:150-209`, the acquire at `:166`, the fail-open catch at `:173-179`, the skip at
`:181-185`). `PaymentReconciliationService` derives from it
(`PaymentReconciliationService.cs:98`) and overrides only the four parts that are its own:
`Interval`, read from configuration (`PaymentReconciliationService.cs:105`); `CycleLock`, the
injected `IDistributedLock` (`:95`, overridden at `:114`, remarks at `:108-113`), so one replica asks
Stripe per interval; `IsEnabled`, which
checks only the reconciliation toggle and logs its own reason before refusing to run, since a missing
Stripe secret key is `[Required]` and validated on start so the host never runs without one
(`PaymentReconciliationService.cs:122-134`); and `ExecuteCycleAsync`, which delegates to the
internally visible `ReconcileOnceAsync` so one cycle is testable without the timer
(`PaymentReconciliationService.cs:137-138`). It does not override the base's virtual
`LogCycleFailure` (`PeriodicBackgroundService.cs:73-74`), so a failed cycle logs the base's generic
Error line. It is the base class's **only** subclass outside
MMCA.Common. Inside the framework the base also carries Common's own periodic jobs
(`.../Persistence/Outbox/Administration/OutboxCleanupService.cs:58`,
`.../Persistence/Auth/RefreshSessionCleanupService.cs:59`,
`.../Persistence/InternalCommands/Administration/InternalCommandCleanupService.cs:52`,
`.../Persistence/Auth/PermissionGrantRefreshService.cs:38`,
`.../Notifications/NotificationCleanupService.cs:52`,
`.../Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs:20`) and the test double in its own unit tests
(`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Scheduling/PeriodicBackgroundServiceTests.cs:236`).

**Adoption is one module.** This pattern lives in MMCA.Store's Sales module only: the two saga
handlers and the one reconciliation sweep above. MMCA.ADC and MMCA.Helpdesk have no compensating saga
handler and no reconciliation sweep today. The nearest things in ADC are two compensating steps,
not a saga. The first: when a session-asset upload has put its bytes in storage but the row does not follow,
`UploadSessionAssetHandler` schedules the durable `Conference.DeleteSessionAssetBlob.v1` internal
command to remove the orphaned blob
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/SessionAssets/UseCases/UploadFile/UploadSessionAssetHandler.cs:113-117`
and `:125-132`, the schedule at `:178-197`, the command at
`.../SessionAssets/UseCases/DeleteSessionAssetBlob/DeleteSessionAssetBlobInternalCommand.cs:30-32`).
The second is the avatar upload: when an avatar's bytes are in storage but the user row does not
follow, `SetUserAvatarHandler` schedules the durable `DeleteAvatarBlob` internal command for the
orphaned blob (`SetUserAvatarHandler.cs:80` and `:87`, the schedule at `:187`, in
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
  in code: it logs and rethrows (`SafeDomainEventHandler.cs:36-47`), because a swallowing base made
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
- **Inconsistency is bounded, not eliminated.** Between the cancellation commit and the compensation
  commit, stock is held against a cancelled order. Between a dropped webhook and the sweep, an order
  sits in `PaymentInitiated` with stock held for up to the stuck age plus one poll interval (30 plus
  10 minutes at the shipped defaults), and an order that never reaches Stripe at all is cancelled by
  its own scheduled deadline as the window closes, or by the expiry pass up to one poll interval
  later when that deadline was never written. An order that keeps failing payment, or whose
  session stays open, holds its stock no longer than the hold ceiling (240 minutes at the shipped
  default) plus one poll interval. That window is the price of not having a
  distributed transaction.
- **Compensation is best-effort per line, and names what it could not restore.** The step skips an
  order line whose `InventoryItem` row is missing, but the skip is not silent: it collects the
  unmatched variant ids and logs them at Warning naming each one
  (`OrderCancelledSagaHandler.cs:132-143`, message at `OrderCancelledSagaHandler.cs:191-192`). The marker
  still commits anyway, so that quantity is never restored and nothing retries it: withholding the
  marker would re-apply every matched increase on the next redelivery, which is a double restore
  (`OrderCancelledSagaHandler.cs:145-149`). The miss is narrow because the handler reads inventory with
  `ignoreQueryFilters: true` (`OrderCancelledSagaHandler.cs:129`), so a soft-deleted row still counts
  and a missing row means the row never existed. The stock is still lost, but the loss is recorded
  rather than invisible.
- **A refused step abandons the compensation instead of retrying it.** A refused
  `MarkInventoryRestored` returns early with nothing saved and its codes in a Warning
  (`OrderCancelledSagaHandler.cs:150-155`, message at `OrderCancelledSagaHandler.cs:197-198`). A failed
  `IncrementAsync` after the marker save also
  returns a failed `Result` with a Warning (`OrderCancelledSagaHandler.cs:171-175`, message at
  `OrderCancelledSagaHandler.cs:194-195`), which rolls the
  marker back with the transaction (`TransactionRunner.cs:98-105`). Both are returns, not throws:
  after the rollback the step base hands the failure to `OnStepFailed`
  (`ProcessDomainEventHandlerBase.cs:76`), whose default throws so the outbox redelivers
  (`ProcessDomainEventHandlerBase.cs:122-124`), and `OrderCancelledSagaHandler` overrides it to return
  normally (`OrderCancelledSagaHandler.cs:82-86`), so the event counts as handled and its outbox row
  is marked processed. Nothing redelivers it, and that order's
  stock stays unrestored until someone acts on the Warning.
- **Redelivery re-runs every handler of the event, not the failed one.** The dispatcher iterates
  handlers sequentially with no per-handler isolation
  (`MMCA.Common/.../Services/Events/DomainEventDispatcher.cs:115-124`), so one throwing handler also
  skips the handlers after it, and a redelivery re-runs the ones that already succeeded. The blast
  radius stops at the event: the interceptor dispatches each local event of a save alone and marks
  the delivered ones processed (`InProcessDispatch.cs:47-71`,
  `DomainEventSaveChangesInterceptor.cs:439`), so only the failed event is redelivered, together
  with any later event of the same save that shares its ordering key, which is held back unattempted
  so that key is not delivered out of order (`InProcessDispatch.cs:52-56` and `:68-69`). The whole
  save's local rows go back to the processor only when the dispatch is cancelled or the finalize
  itself fails (`DomainEventSaveChangesInterceptor.cs:455-467`); the delivered rows are marked only
  after every event has been dispatched (`:439`), so in that case the sibling events already
  delivered by the save run their handlers again. Every handler on a shared event must therefore be
  idempotent against a repeat of its own event and, in that rare whole-save case, of a sibling event
  raised by the same save
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/SafeDomainEventHandler.cs:30-32`),
  or must swallow its failures itself.
- **The sweep runs on one replica per interval, and that gate fails open.** The outbox processor
  claims rows with a lease before working them (ADR-003); the sweep instead takes the base's cycle
  lock for one `Interval` (`PaymentReconciliationService.cs:114`,
  `PeriodicBackgroundService.cs:150-188`), so at the configured `maxReplicas: 2`
  (`MMCA.Store/infra/main.bicep:2898`, the scale block of `salesApp` at `:2725`) the second replica
  skips the cycle rather than ask Stripe about the same stuck orders. In production the lock is
  Redis-backed: `IDistributedLock` resolves to `RedisDistributedLock` when a Redis connection is
  registered (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:118-126`),
  the service host adds Redis caching
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:91`), and
  `salesApp` receives `ConnectionStrings__redis` (`main.bicep:2821`). Two replicas can still spend a
  Stripe status call each on the same order when the lock store is unreachable (the cycle runs
  anyway, `PeriodicBackgroundService.cs:173-179`) or when a cycle outlasts one `Interval` and the
  lock lapses under it. Correctness never depended on the lock: it holds through the concurrency
  token, and the duplicated external call does not deduplicate.
- **Every compensating action needs its own marker.** There is no generic mechanism: the ADR-021
  inbox dedups broker messages between services, not in-process handler re-runs. A second compensating
  action means a second persisted marker or a naturally idempotent operation, decided by the author.

## Revision (2026-09-11): the unpaid-order deadline moves onto the order, and the sweep becomes its backstop

Expiring an unpaid order is no longer something a scan notices. Every order now arms its own
deadline, and the sweep's expiry pass stays exactly where it was, underneath.

`CheckOutHandler` arms one `ExpireUnpaidOrderInternalCommand(orderId)`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/InternalCommands/ExpireUnpaidOrderInternalCommand.cs:23-24`)
to run at `now` plus `UnpaidOrderExpirySettings.Minutes`, through `IInternalCommandScheduler`
(`MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs:16`,
ADR-114's queue), from inside the same transaction that inserts the order and commits the stock: the
transaction delegate calls its `CheckOutDeadlineScheduler` collaborator
(`.../ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs:167-171`), whose `ArmAsync` does the
scheduling (`.../CheckOut/CheckOutDeadlineScheduler.cs:49-72`, the schedule at `:57-60`). Inside, not
after: "there is an order" and "there is a deadline for it" have to be one fact, or a crash between
two commits leaves stock held with nothing scheduled to release it. The arming happens after the save
within the delegate (`CheckOutHandler.cs:165`), because the order id is store-generated, and it is
followed by a second `SaveChangesAsync` (`CheckOutDeadlineScheduler.cs:68-71`), because
`ExecuteInTransactionAsync` commits without flushing pending changes first: the scheduler only
enrolled its row on the enlisted context, so without that save the deadline would be discarded at
commit. A scheduling failure is a Warning and nothing further (`CheckOutDeadlineScheduler.cs:62-66`,
message at `CheckOutDeadlineScheduler.cs:33-36`); it never
fails the checkout, because the deadline is an optimization over a sweep that still runs, and losing
a completed checkout over an unwritten queue row would trade a slow stock release for a lost sale.

`OrderPaymentFailedSagaHandler` re-arms the same command from now after every failed payment attempt
(`.../Orders/Saga/OrderPaymentFailedSagaHandler.cs:67-93`, the schedule at `:81-84`), so a customer
whose card was declined gets the whole window again rather than the remainder of the old one. The
earlier row armed at checkout stays in the queue and runs as a no-op, because the due instant is
re-derived rather than trusted.

`ExpireUnpaidOrderInternalCommandHandler` is where that re-derivation lives
(`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs:41-98`). It reloads the
order and returns success untouched if the order is gone or has left `PendingPayment`/`PaymentFailed`
(`:55-65`), then recomputes the deadline as `(LastModifiedOn ?? CreatedOn)` plus `Minutes` and does
nothing if that instant is still in the future (`:67-74`). That is the sweep's own rule applied to a
single order, and it is why the payload is the order id alone: a row armed half an hour ago says
nothing about what the order is doing now, so what is stored decides. When the order is genuinely due
the handler calls the same guarded `MarkAsCancelled` the sweep calls (`:78-83`), and
`OrderCancelledSagaHandler` returns the stock through the marker this record already describes. A
concurrency conflict on the save is a lost race to a webhook that moved the order between the load
and the save, so the row completes successfully rather than retrying into the same conflict
(`:85-93`), and the provider exception is classified through `IConcurrencyConflictDetector` because
the Application layer references no data provider.

Both paths are configuration-gated and are meant to agree. `UnpaidOrderExpirySettings`
(`.../Orders/UnpaidOrderExpirySettings.cs:25-43`, `Enabled` defaulting to true and `Minutes` to 30)
is bound and validated on start beside the sweep's own settings
(`.../MMCA.Store.Sales.API/SalesModule.cs:59-67`), and `PaymentReconciliation:StuckAgeMinutes` carries
the same 30 (`PaymentReconciliationSettings.cs:48`,
`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:96-105`). Turning `Enabled` off
falls back to the sweep alone, which is slower and still correct.

**The sweep stays, and its expiry pass is unchanged.** A deadline is a row, and a row can fail to be
written (a scheduling failure at checkout is logged, never fatal), can be dead-lettered by the
internal-command processor, or can simply never have existed for an order created before the
mechanism did. Those cases are rare, which is precisely the argument for a backstop rather than
against one: one bounded, indexed query per cycle covers all three without anyone having to decide in
advance which one occurred. The Stripe half of the sweep is untouched and could not become a deadline
anyway, because its work is a live provider call whose answer is only knowable at the moment it is
made, and the failure it exists for (a prolonged webhook outage) strands a backlog, which is the
shape batching is right for (`PaymentReconciliationService.cs:50-59`). Both paths converge on the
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
delegate (`OrderCancelledSagaHandler.cs:55-57`), saves the marker first so a concurrent delivery fails
on the order row before any stock moves (`:130-139`), and moves the stock through
`IInventoryAllocationService.IncrementAsync`, a relative atomic `ExecuteUpdate`
(`:141-156`, `InventoryAllocationService.cs:97,127`). `InventoryRestorationDomainService` still
decides which lines match and whether every increase is allowed, but its in-memory increase lands on
a non-tracking snapshot and is never saved (`OrderCancelledSagaHandler.cs:93-108`). The Decision
bullet and the matching Rationale bullet are corrected. A new trade-off case follows: an
`IncrementAsync` failure returns a failed `Result`, which rolls the marker back
(`MMCA.Common/.../DbContexts/Factory/DbContextFactory.cs:644-650`), but the handler discards that
`Result` (`OrderCancelledSagaHandler.cs:55`), so the event is not redelivered, although the code
comment at `:53-54` says a later delivery can still restore.

Three other statements moved. `CancelOrderHandler` retires the session through the shared
`PaymentSessionRetirement.RetireAsync` (`PaymentSessionRetirement.cs:49-85`), which adds a re-read on a
failed expire, so a session paid in that window is also refused. The reconciliation pass marks a paid
session paid only when `PaymentProof` accepts it for this order, and logs a refused one at Warning
(`PaymentReconciliationService.cs:350-400`). `PeriodicBackgroundService` moved to
`Hosting/Background/` and Common's own periodic jobs now derive from it, so the sweep is its only
subclass outside MMCA.Common rather than in all four repos.

Two statements in the Revision (2026-09-11) above no longer hold and are left there as the record of
that date, and its citations keep the line numbers of that date and are not re-anchored. `CheckOutDeadlineScheduler` performs no second `SaveChangesAsync`
(`ArmAsync` at `CheckOutDeadlineScheduler.cs:47-64`): Common's `ExecuteInTransactionAsync` now saves the
enrolled internal-command rows just before the commit (`DbContextFactory.cs:654,705-731`), as the
scheduler's remarks state (`CheckOutDeadlineScheduler.cs:14-19`). And the sweep's stuck age no longer
merely is meant to agree with the unpaid-order window: `PaymentReconciliationSettingsValidator`,
registered at `.../MMCA.Store.Sales.API/SalesModule.cs:73-74` beside `ValidateOnStart`
(`SalesModule.cs:66-69`), refuses to boot unless `StuckAgeMinutes` equals `UnpaidOrderExpiry:Minutes`
(`PaymentReconciliationSettingsValidator.cs:33-37`). Every other citation in the current-state sections
is re-anchored (`CheckOutHandler`, `OrderCancelledSagaHandler`, `CancelOrderHandler`,
`PaymentReconciliationService`, `appsettings.json`, `ProcessPaymentWebhookHandler`,
`VerifyPaymentHandler`, `DomainEventSaveChangesInterceptor`, `OutboxProcessor`, `ApplicationDbContext`,
`maxReplicas`, `UploadSessionAssetHandler`).

## Revision (2026-10-06)

No behaviour changed; this pass only re-anchors.

- Current-state citations moved for `CancelOrderHandler` (`MutateAsync` now `:60-81`, retirement
  `:104-140`), `PayOrderHandler` (`:69`), `ProcessPaymentWebhookHandler` (`:110,175`),
  `DbContextFactory` (the failed-`Result` rollback now `:615-621`), `OutboxProcessor`,
  `PeriodicBackgroundService`, `OutboxCleanupService`, `InternalCommandCleanupService` and
  `maxReplicas` (`main.bicep:1860`); the avatar orphan delete also cites its schedule
  (`SetUserAvatarHandler.cs:187`).
- Facts the earlier Revisions record that still hold, at their current locations: the enrolled
  internal-command rows are flushed before commit by `FlushEnrolledCommandsBeforeCommitAsync`
  (called at `DbContextFactory.cs:625`, defined at `:681-707`); `UnpaidOrderExpirySettings` is bound
  and validated on start at `SalesModule.cs:61-64`, `PaymentReconciliationSettings` at `:66-69`, and
  `PaymentReconciliationSettingsValidator` is registered at `:74`.
- Every other citation in the current-state sections was re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. No behaviour changed: a failing in-process handler still leaves
its local outbox rows unprocessed, the interceptor still dispatches every local event of a save in one
call before marking any row processed, and the `OutboxProcessor` still re-dispatches with bounded
retries, backoff and dead-lettering. Only the Common line numbers moved.

1. Anchors re-verified against current source: `DomainEventSaveChangesInterceptor` (`FlushStateAsync`
   now `:369-400`, the catch that logs, releases the local lease and signals at `:383-394`, the
   dispatch and `OutboxFinalizer.MarkProcessedAsync` at `:373-378`) and `OutboxProcessor` (the
   per-row `DeliverAsync` call at `:520`, its `dispatcher.DispatchAsync` at `:694`, the retry
   increment and backoff re-lease at `:534-544`, the retries-exhausted dead-letter metric at
   `:568-578`, `ComputeRetryBackoffSeconds` at `:858-859`). The Revision (2026-09-11) citations of
   `CheckOutHandler` keep the line numbers of that date, as the Revision (2026-10-01) states.

## Revision (2026-10-21)

Re-verified against current source. No behaviour changed: a failed `Result` from the transaction
delegate still rolls the whole unit back, the enrolled internal-command rows are still flushed just
before the commit, the `OutboxProcessor` still redelivers with bounded retries, backoff and
dead-lettering, the shipped defaults are unchanged (unpaid-order window 30 minutes, a 10-minute poll,
a 30-minute stuck age, a 50-order batch), and `maxReplicas` is still 2. Only line numbers moved.

1. Anchors re-verified against current source: `DbContextFactory` (the failed-`Result` rollback now
   `:641-647`, `FlushEnrolledCommandsBeforeCommitAsync` called at `:651` and defined at `:713`),
   `OutboxProcessor` (the per-row `DeliverAsync` call at `:579`, its `dispatcher.DispatchAsync` at
   `:790`, the retry increment and backoff re-lease at `:593-603`, the retries-exhausted dead-letter
   metric at `:627-636`, `ComputeRetryBackoffSeconds` at `:1062-1063`), the Sales.Service
   `appsettings.json` (`UnpaidOrderExpiry` at `:101-104`, `PaymentReconciliation` at `:105-110`),
   `maxReplicas: 2` in the `salesApp` scale block (`main.bicep:1954`), `SalesModule`
   (`UnpaidOrderExpirySettings` bound at `:61-64`, `PaymentReconciliationSettings` at `:66-69`,
   `PaymentReconciliationSettingsValidator` registered at `:73-74`, its equality check at
   `PaymentReconciliationSettingsValidator.cs:33-37`) and `CheckOutHandler` (the transaction at
   `:80`, `deadlineScheduler.ArmAsync` at `:180`). The citations inside the dated Revisions above
   keep the line numbers of their dates.

## Revision (2026-10-26)

Re-verified against current source. No behaviour changed: a failing in-process handler still leaves
its local outbox rows unprocessed (the interceptor marks them processed only after the dispatch
succeeds, and its catch logs, releases the local lease and signals), the `OutboxProcessor` still
redelivers with bounded retries, backoff and dead-lettering, the shipped defaults are unchanged
(unpaid-order window 30 minutes, a 10-minute poll, a 30-minute stuck age, a 50-order batch),
`maxReplicas` is still 2, and the sweep still calls the same guarded transitions as the webhook and
the client-initiated check. Only line numbers moved.

1. Anchors re-verified against current source: `DomainEventSaveChangesInterceptor`
   (`FlushStateAsync` now `:371-406`, the dispatch at `:375-381`,
   `OutboxFinalizer.MarkProcessedAsync` at `:385`, the catch at `:390-401`), `OutboxProcessor` (the
   per-row `DeliverAsync` call at `:581`, its `dispatcher.DispatchAsync` at `:792`, the retry
   increment and backoff re-lease at `:593-605`, the retries-exhausted dead-letter metric at
   `:629-638`, `ComputeRetryBackoffSeconds` at `:1067-1068`), the Sales.Service `appsettings.json`
   (`UnpaidOrderExpiry` at `:100-103`, `PaymentReconciliation` at `:104-109`), `maxReplicas: 2` in
   the `salesApp` scale block (`MMCA.Store/infra/main.bicep:1960`), `CheckOutHandler` (`WriteAsync`
   at `:122-181`, the transaction still at `:80-82`, `deadlineScheduler.ArmAsync` at `:178`),
   `ProcessPaymentWebhookHandler` (`MarkAsPaid` at `:106`, `MarkAsPaymentFailed` at `:169`) and
   `VerifyPaymentHandler` (`MarkAsPaid` at `:71`). The citations inside the dated Revisions above
   keep the line numbers of their dates.

## Revision (2026-10-28)

Re-verified against current source. No compensation, marker or redelivery behaviour changed: the
checkout write phase is still one transaction delegate, the unpaid-order deadline is still armed
inside it after the save, the stock restoration is untouched, and the sweep's settings validator
still refuses to boot unless `StuckAgeMinutes` equals `UnpaidOrderExpiry:Minutes`. What moved is who
arms the deadline, the reason both expiry paths now attach to the cancellation, and the line numbers.

1. `CheckOutHandler` no longer calls `CheckOutDeadlineScheduler` itself. After the save its write
   phase hands the new order to `PlacedOrderFinalizer.FinalizeAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/ShoppingCarts/UseCases/CheckOut/CheckOutHandler.cs:210`),
   which attaches the shipping label (a label that cannot be issued is a Warning, not a failed
   checkout) and then calls `deadlineScheduler.ArmAsync`
   (`.../CheckOut/PlacedOrderFinalizer.cs:29-50`, the call at `:49`; `ArmAsync` defined at
   `CheckOutDeadlineScheduler.cs:47`). The guest checkout runs the same finalizer inside its own
   transaction (`.../Orders/UseCases/GuestCheckout/GuestCheckOutHandler.cs:122`), so a guest order
   also gets its deadline. The Revision (2026-09-11) statement that the transaction delegate calls
   the scheduler directly no longer holds and is left there as the record of that date. The Context
   now names the guest checkout's transaction beside the customer one
   (`GuestCheckOutHandler.cs:79-125`, `ExecuteInTransactionAsync` at `:65-67`).
2. Both expiry paths cancel with an explicit reason. The sweep's expiry pass calls
   `order.MarkAsCancelled(OrderCancellationReason.PaymentExpired)`
   (`PaymentReconciliationService.cs:274`), and so does the scheduled deadline
   (`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs:78`); any other caller
   gets the default `Requested` (`Order.cs:879`). The reason is not stored: it travels on
   `OrderCancelled` (`Order.cs:887`, `OrderCancelled.cs:16`) and selects the payment-expired email
   (`SendOrderCancelledEmailInternalCommandHandler.cs:54`). `OrderCancelledSagaHandler` restores stock
   the same way for either reason. The sweep bullet records it.
3. Anchors re-verified against current source: `CheckOutHandler` (`WriteAsync` at `:148-213`,
   `ExecuteInTransactionAsync` at `:104-106`), `Order` (`InventoryRestored` at `Order.cs:190`,
   `MarkInventoryRestored` at `:899-922`), the hosted-service registration
   (`.../Infrastructure/DependencyInjection.cs:50`), the sweep's filtered index
   `IX_Order_Status_Modified` (`OrderConfiguration.cs:149-151`), `SalesModule`
   (`UnpaidOrderExpirySettings` bound at `.../MMCA.Store.Sales.API/SalesModule.cs:62-65`,
   `PaymentReconciliationSettings` at `:77-80`, `PaymentReconciliationSettingsValidator` registered
   at `:84-85`, its equality check at `PaymentReconciliationSettingsValidator.cs:33`) and ADC's
   `UploadSessionAssetHandler` (the orphan-cleanup calls at `:114` and `:129`, inside `:112-116`
   and `:124-131`, `ScheduleOrphanCleanupAsync` at `:176-193`). The citations inside the dated
   Revisions above keep the line numbers of their dates.

## Revision (2026-11-12): the deadline and the compensation ride the process-manager bases

The order is now its own process aggregate under MMCA.Common's behaviour-only process-manager
primitive, recorded in [ADR-143](143-process-manager-primitive.md). The saga state is unchanged:
`Order` derives `ProcessManagerAggregateRoot<OrderIdentifierType>`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:47`), its remarks still name
`Status` plus `InventoryRestored` as the payment saga's state (`Order.cs:40-43`), and the base declares
no property and no field (`MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs:10-11`).

1. **The "still unpaid and due" re-derivation lives on the aggregate.** `Order.DecideTimeout`
   (`Order.cs:984-1004`) answers not-applicable for any other timeout name or for an order no longer in
   `PendingPayment`/`PaymentFailed` (`:988-992`), not-yet-due while the window measured from the last
   stored transition is still open (`:994-998`), and otherwise cancels with
   `OrderCancellationReason.PaymentExpired` (`:1000-1003`). `ExpireUnpaidOrderInternalCommandHandler`
   derives `ProcessTimeoutHandlerBase<ExpireUnpaidOrderInternalCommand, Order, OrderIdentifierType>`
   (`.../Orders/InternalCommands/ExpireUnpaidOrderInternalCommandHandler.cs:39-48`), supplies the
   window from `UnpaidOrderExpirySettings.Minutes` (`:51-52`) and maps each outcome to its log line
   (`:60-93`). The base loads the order, asks it to decide at the clock's now, completes the row with
   success for every outcome but a save fault, and treats a concurrency conflict as a lost race
   (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutHandlerBase.cs:53-97`).
   The Revision (2026-09-11) statement that the re-derivation lives in the handler at
   `ExpireUnpaidOrderInternalCommandHandler.cs:41-98`, its sub-anchors, and the Revision (2026-10-28)
   anchor `ExpireUnpaidOrderInternalCommandHandler.cs:78` no longer hold and are left as the record of
   their dates.
2. **The queued payload is unchanged.** The command is still
   `ExpireUnpaidOrderInternalCommand(OrderIdentifierType OrderId)` under
   `[InternalCommandName("Sales.ExpireUnpaidOrder")]` (`ExpireUnpaidOrderInternalCommand.cs:32-33`); it
   implements `IProcessTimeoutCommand<OrderIdentifierType>.ProcessId` explicitly (`:36`), which is not
   serialized, so the stored payload stays the order id alone (`:23-28`). The Revision (2026-09-11)
   anchor `ExpireUnpaidOrderInternalCommand.cs:23-24` now falls inside those remarks.
3. **Both arming sites construct the timeout scheduler rather than resolving it.**
   `CheckOutDeadlineScheduler` builds `new ProcessTimeoutScheduler(...)` over its injected
   `IInternalCommandScheduler` and `TimeProvider` (`.../CheckOut/CheckOutDeadlineScheduler.cs:31-37`)
   and arms through it (`ArmAsync` at `:55-72`, the arm at `:63-66`); `OrderPaymentFailedSagaHandler`
   does the same over its scope's services (`OrderPaymentFailedSagaHandler.cs:82-89`). Neither
   resolves the `IProcessTimeoutScheduler` that the Sales Application DI registers through
   `AddProcessManagers()` (`.../MMCA.Store.Sales.Application/DependencyInjection.cs:55`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/DependencyInjection.ProcessManagers.cs:26`). The
   scheduler makes one `ScheduleAsync` call at the clock's now plus the window
   (`MMCA.Common/Source/Core/MMCA.Common.Application/ProcessManagers/ProcessTimeoutScheduler.cs:38`),
   the same row a direct call wrote. `OrderPaymentFailedSagaHandler` remains a plain
   `IDomainEventHandler<OrderPaymentFailed>` (`OrderPaymentFailedSagaHandler.cs:23-25`) and does not
   derive the step base; its re-arm is `:68-98`.
4. **The compensation is a process step.** `OrderCancelledSagaHandler` derives
   `ProcessDomainEventHandlerBase<OrderCancelled, Order, OrderIdentifierType>`
   (`OrderCancelledSagaHandler.cs:49-52`); the base owns the scope and the one transaction
   (`ProcessDomainEventHandlerBase.cs:47-71`), and the override of `OnStepFailed` that returns normally
   (`OrderCancelledSagaHandler.cs:83-87`) keeps a failed restoration handled, as the discarded
   transaction `Result` did before. The Decision and Trade-offs bullets are re-anchored.
5. **No migration and no new table.** The primitive is "no table, no migration and no configuration
   key" (`MMCA.Common/UPGRADING.md:241`), and the Store change set adds no file under its migrations
   projects.
6. **The reconciliation sweep is unchanged.** `PaymentReconciliationService` is not part of this
   change, so its citations in the sweep bullets hold. `Order` anchors are re-anchored
   (`InventoryRestored` at `Order.cs:216`, `MarkInventoryRestored` at `:942-965`, `MarkAsCancelled` at
   `:922`, the `OrderCancelled` event at `:930`), as are the `OrderPaymentFailedSagaHandler` log
   anchors.

## Revision (2026-11-23): the hold ceiling bounds every unpaid order

Re-verified against current source. The compensation, the marker, the redelivery path, the
`RowVersion` serialization, the shipped sweep defaults (10-minute poll, 30-minute stuck age,
50-order batch), `maxReplicas: 2` and the unleased sweep are unchanged. What moved is how long an
unpaid order may hold stock: a hold ceiling now bounds it, the payment window has its own stored
start, and the line numbers moved with both.

1. **A hold ceiling bounds every unpaid order.** `UnpaidOrderExpiry:MaxHoldMinutes` (default 240,
   `[Range(30, 10080)]`, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UnpaidOrderExpirySettings.cs:52-53`;
   `appsettings.json:116`) is measured from the order's creation by `Order.IsPastPaymentHold`
   (`.../Domain/Orders/Order.cs:593`). Each sweep cycle computes a second cutoff from it
   (`PaymentReconciliationService.cs:133`) and both passes widen their queries with
   `CreatedOn < holdCutoff` (`:170`, `:222`). The reconciliation pass cancels an order past the
   ceiling whose session is not paid and is expired or still open
   (`PaymentReconciliationService.cs:380,405-408`), and never one the provider reports paid or one
   taken and still settling. `Order.CanOpenPaymentSession` refuses a new payment session past the
   ceiling (`Order.cs:603-610`, called at `CreateCheckoutSessionHandler.cs:100-102`). The sweep
   bullet and the bounded-inconsistency trade-off record it. The ceiling does not govern the
   per-order deadline: `Order.DecideTimeout` (`Order.cs:1115-1135`) never consults it, and its
   handler supplies only `Minutes` (`ExpireUnpaidOrderInternalCommandHandler.cs:53`). Nothing
   requires `MaxHoldMinutes` to exceed `Minutes`: the settings validator compares only
   `StuckAgeMinutes` with `Minutes` (`PaymentReconciliationSettingsValidator.cs:33`).
2. **The payment window has a stored start.** Both checkouts call
   `PlacedOrderFinalizer.StartPaymentWindow` before the save (`CheckOutHandler.cs:206`,
   `GuestCheckOutHandler.cs:120`, `PlacedOrderFinalizer.cs:36-45`, setting the column at
   `Order.cs:579`), and `MarkAsPaymentFailed(failedOn)` restarts it (`Order.cs:819-826`; the webhook
   passes the clock's now at `ProcessPaymentWebhookHandler.cs:182`). The expiry pass measures from
   `PaymentWindowStartedOn ?? LastModifiedOn ?? CreatedOn` (`PaymentReconciliationService.cs:222`),
   and `Order.DecideTimeout` measures from `PaymentWindowStartedOn ?? GetLastTransitionOn()`
   (`Order.cs:1125`) rather than from the last stored transition alone, as the Revision (2026-11-12)
   records for its date. Because a failed payment restarts the window, running expiry first no longer
   decides correctness (`PaymentReconciliationService.cs:135-140`); the sweep bullet says so.
3. **`IsEnabled` checks only the toggle.** It no longer distinguishes a missing Stripe
   configuration, because the Stripe secret key is `[Required]` and validated on start
   (`PaymentReconciliationService.cs:97-114`). The loop paragraph is corrected, and it records that
   the sweep does not override the base's new virtual `LogCycleFailure`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs:45-46`).
4. **The index key does not carry the window column.** `IX_Order_Status_Modified` is keyed on
   `Status`, `LastModifiedOn` and `CreatedOn` (`OrderConfiguration.cs:161-163`), while the expiry
   predicate coalesces `PaymentWindowStartedOn` first (mapped at `OrderConfiguration.cs:126-127`).
   The sweep bullet no longer calls the index dedicated to the predicate.
5. Anchors re-verified against current source: `CheckOutHandler` (transaction `:106-108`, `WriteAsync`
   `:150-216`, `FinalizeAsync` `:213`), `GuestCheckOutHandler` (transaction `:65-67`, `WriteAsync`
   `:79-126`, `FinalizeAsync` `:123`), `PlacedOrderFinalizer.FinalizeAsync` (`:51`, the arm at `:71`),
   `CheckOutDeadlineScheduler.ArmAsync` (`:55`), `PaymentReconciliationService` (class `:81`, base
   `:87`, `Interval` `:94`, `ReconcileOnceAsync` `:126-141`, helper `:251-267`, scopes
   `:256,275,321`, `IUnitOfWork` `:257,276,322`, queries `:167-172` and `:220-224`, re-checks `:333`
   and `:288`, expiry `MarkAsCancelled` `:295`, catches `:356` and `:307`, `TryApplyTransition`
   `:373-398`, proof refusal `:415-435`, rationale `:44-50`), the hosted-service registration
   (`.../Infrastructure/DependencyInjection.cs:54`), `PaymentReconciliationSettings.Enabled` (`:31`),
   the Sales.Service `appsettings.json` (`UnpaidOrderExpiry` `:113-117`, `PaymentReconciliation`
   `:118-123`), `SalesModule` (`UnpaidOrderExpirySettings` `:67-70`, `PaymentReconciliationSettings`
   `:82-85`, validator `:89-90`), `Order` (derivation `:48`, `InventoryRestored` `:232`,
   `MarkInventoryRestored` `:1068-1091`, `MarkAsCancelled` `:1048`, `OrderCancelled` `:1056`),
   `InventoryAllocationService` (`IncrementAsync` `:96`, `ExecuteUpdateAsync` `:126`),
   `ProcessPaymentWebhookHandler` (`MarkAsPaid` `:119`, `MarkAsPaymentFailed` `:182`),
   `OrderPaymentFailedSagaHandler` (scope services `:33,74,84-85`, Error message `:106-109`, Warning
   `:92-96` and message `:114-117`), `DbContextFactory` (failed-`Result` rollback `:642-649`,
   `FlushEnrolledCommandsBeforeCommitAsync` called at `:652`, defined at `:716`),
   `DomainEventSaveChangesInterceptor` (`FlushStateAsync` `:370-408`, dispatch `:379`,
   `MarkProcessedAsync` `:384`, catch `:390-402`), `OutboxProcessor` (`DeliverAsync` called at `:584`,
   defined at `:810`, dispatch `:830`, retry increment `:644`, backoff re-lease `:658-661`,
   dead-letter `:681-691` and `:1089-1098`, `ComputeRetryBackoffSeconds` `:1107-1108`),
   `AuditableBaseEntity.RowVersion` (`:55`), `ApplicationDbContext.ConfigureConcurrencyTokens`
   (`:737-757`), `PeriodicBackgroundService.ExecuteAsync` (`:53-97`), `OutboxCleanupService` (`:50`)
   and `maxReplicas: 2` in the `salesApp` scale block (`MMCA.Store/infra/main.bicep:2311`). The
   citations inside the dated Revisions above keep the line numbers of their dates.

## Revision (2026-12-06)

Re-verified against current source. The compensation, the marker, the `RowVersion` serialization,
the hold ceiling, the shipped sweep defaults (10-minute poll, 30-minute stuck age, 50-order batch,
240-minute ceiling) and `maxReplicas: 2` are unchanged. What moved: the sweep now takes a cycle
lock, a past-ceiling open session is retired before the cancel, in-process dispatch isolates each
local event, and the line numbers moved with all three.

1. **The sweep runs on one replica per interval.** `PeriodicBackgroundService` gained an opt-in
   `CycleLock` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Hosting/Background/PeriodicBackgroundService.cs:55`,
   remarks `:19-27`), taken per cycle on `CycleLockKey` (`:62-63`) with a time-to-live of one
   `Interval` and fail-open when the store is unreachable (`:150-188`).
   `PaymentReconciliationService` overrides it with the injected `IDistributedLock`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:94,113`),
   which is Redis-backed in production (`DependencyInjection.Caching.cs:118-126`,
   `ServiceHostBuilderExtensions.cs:91`, `MMCA.Store/infra/main.bicep:2771`). The loop paragraph
   lists the override, and the trade-off formerly titled "The sweep is not replica-leased" now
   records that duplicate Stripe calls remain only under a fail-open lock or a cycle longer than one
   interval.
2. **A past-ceiling open session is retired before the cancel.** The reconciliation pass retires a
   still-open session of an order past the hold ceiling through `PaymentSessionRetirement.RetireAsync`
   (`PaymentReconciliationService.cs:367-379`, `RetireOpenSessionAsync` at `:410-440`): a session
   found paid is re-read and `PaymentProof` decides `MarkAsPaid` (`:430-439`), a failed re-read leaves
   the order for the next cycle, and an unretirable session is logged at Warning and cancelled anyway
   (`:422-424`, message `:518`). The sweep is now a third caller of the helper beside
   `CancelOrderHandler` and `PayOrderHandler`; the compensation and sweep bullets record it.
3. **A failed handler redelivers its own event, not the whole save.** The interceptor dispatches
   each local event alone through `InProcessDispatch.DispatchBackedAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/InProcessDispatch.cs:36-74`),
   marks only the delivered rows processed (`DomainEventSaveChangesInterceptor.cs:439`) and releases
   the lease on the failed event and the later events sharing its ordering key (`:441-448`); its
   catch (`:455-467`) is reached only by cancellation or a failed finalize. Within one event the
   dispatcher still runs handlers sequentially with no per-handler isolation
   (`DomainEventDispatcher.cs:115-124`). The redelivery bullet and the blast-radius trade-off are
   corrected; the sibling-event idempotency requirement now applies only to that whole-save
   fallback, where no row has yet been marked processed (`SafeDomainEventHandler.cs:30-32`).
4. **Two more Common subclasses of the loop base.** `NotificationCleanupService`
   (`.../Notifications/NotificationCleanupService.cs:52`) and `PostgreSqlDeadLetterCleanupService`
   (`.../Messaging/Transports/PostgreSql/PostgreSqlDeadLetterCleanupService.cs:20`) join the list;
   `PaymentReconciliationService` is still the only subclass outside MMCA.Common.
5. Anchors re-verified against current source: `PaymentReconciliationService` (class `:90`, base
   `:97`, `Interval` `:104`, `IsEnabled` `:121-133`, `ExecuteCycleAsync` `:136-137`,
   `ReconcileOnceAsync` `:146-161`, cutoffs `:150` and `:153`, expiry-first comment `:155-158`,
   helper `:272-288`, queries `:188-190` and `:242-243`, scopes `:277,296,342`, `IUnitOfWork`
   `:278,297,343`, re-checks `:354` and `:309`, expiry `MarkAsCancelled` `:316`, catches `:391` and
   `:328`, `TryApplyTransition` `:451-476`, ceiling cancel `:458`, `IsPastHoldAndUnpaid` `:483-486`,
   `IsProvenPayment` `:493-513`, refusal message `:515`, rationale `:45-52`),
   `PeriodicBackgroundService` (class `:31`, `LogCycleFailure` `:73-74`, `ExecuteAsync` `:81-108`,
   `RunLoopAsync` `:110-142`), the Common loop subclasses (`OutboxCleanupService` `:58`,
   `RefreshSessionCleanupService` `:59`, `InternalCommandCleanupService` `:52`,
   `PermissionGrantRefreshService` `:38`, test double `PeriodicBackgroundServiceTests.cs:236`), the
   Sales.Service `appsettings.json` (`UnpaidOrderExpiry` `:115-119`, `MaxHoldMinutes` `:118`,
   `PaymentReconciliation` `:120-125`), `maxReplicas: 2` in the `salesApp` scale block
   (`MMCA.Store/infra/main.bicep:2844`, resource at `:2676`), `Order` (derivation `:49`,
   `InventoryRestored` `:240`, `MarkInventoryRestored` `:1079-1102`, `MarkAsCancelled` `:1059`,
   `OrderCancelled` `:1067`, `IsPastPaymentHold` `:605`, `CanOpenPaymentSession` `:615`,
   `DecideTimeout` `:1128-1148` with the window coalesce at `:1138`, `MarkAsPaymentFailed` `:830`
   restarting the window at `:837`, `StartPaymentWindow` setting the column at `:591`),
   `PlacedOrderFinalizer` (`StartPaymentWindow` `:81-90`, `FinalizeAsync` `:96-117`, the arm at
   `:116`), `GuestCheckOutHandler` (`WriteAsync` `:79-133`, which also checks
   `EnsureGuestHoldWithinCapAsync` at `:126-128` inside the transaction, `FinalizeAsync` `:130`),
   `CreateCheckoutSessionHandler.cs:118`, `OutboxProcessor` (`DeliverAsync` called at `:698`,
   defined at `:926`, dispatch `:946`, retry increment `:758`, backoff `:775`, dead-letter
   `:798-802` and `:1204-1219`, `ComputeRetryBackoffSeconds` `:1244-1245`),
   `DomainEventSaveChangesInterceptor.FlushStateAsync` (`:414-473`),
   `ApplicationDbContext.ConfigureConcurrencyTokens` (`:834`), `ProcessDomainEventHandlerBase`
   (scope `:48`, `IUnitOfWork` `:51`, `ExecuteInTransactionAsync` `:53`, `OnStepFailed` call `:76`,
   default throw `:122-124`), `SafeDomainEventHandler` (`:36-74`), `InventoryAllocationService`
   (`IncrementAsync` `:89`, `ExecuteUpdateAsync` `:118`), `SalesModule` (`UnpaidOrderExpirySettings`
   `:62-65`, `PaymentReconciliationSettings` `:77-80`, validator `:84-85`), the hosted-service
   registration (`.../Infrastructure/DependencyInjection.cs:55`), `IX_Order_Status_Modified`
   (`OrderConfiguration.cs:162-164`) and `ProcessPaymentWebhookHandler` (`MarkAsPaid` `:134`,
   `MarkAsPaymentFailed` `:197`). The citations inside the dated Revisions above keep the line
   numbers of their dates.

## Revision (2026-12-08)

Re-verified against current source. No behaviour changed: the marker and its two guards, the
`RowVersion` serialization, the outbox's bounded retries, backoff and dead-lettering, the hold
ceiling, the window restart on a failed payment and ADC's orphan-blob delete all hold as recorded.
What moved is where the code lives: `Order`, `OutboxProcessor` and `ApplicationDbContext` are now
partial classes split across files, so their citations point at the files that hold each member.

1. Anchors re-verified against current source: `Order` (`InventoryRestored` at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:233`;
   `MarkAsCancelled` at `Order.Cancellation.cs:25`, raising `OrderCancelled` at `:33`;
   `MarkInventoryRestored` at `Order.Cancellation.cs:45-68` with the not-cancelled guard at `:47-54`
   and the already-restored guard at `:56-63`; `IsPastPaymentHold` at `Order.Checkout.cs:125`;
   `CanOpenPaymentSession` at `Order.Checkout.cs:135`; `MarkAsPaymentFailed` at
   `Order.Payment.cs:113`, restarting the window at `:120`), `OutboxProcessor` (the per-row
   `DeliverAsync` call at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs:144`,
   defined at `:185`, the pure domain event handed to `IDomainEventDispatcher` at `:204-205`; the
   retry increment at `OutboxProcessor.Retry.cs:37`, the backoff re-lease at `:51-54`, the
   retries-exhausted dead-letter and metric at `:74-86`, `DeadLetter` at `:148`,
   `ComputeRetryBackoffSeconds` at `:160-161`), `ApplicationDbContext.ConfigureConcurrencyTokens`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:142`,
   the row version at `:155`, the plain token at `:159`) and ADC's `UploadSessionAssetHandler`
   (the refusal branch at `:113-117`, the save-failure catch at `:125-132`,
   `ScheduleOrphanCleanupAsync` at `:178-197`) with `DeleteSessionAssetBlobInternalCommand.cs:29-30`.
   The citations inside the dated Revisions above keep the line numbers of their dates.

## Revision (2026-12-18)

Re-verified against current source. The compensation, the marker, the redelivery path and
`maxReplicas: 2` are unchanged, and retiring the payment session is still the one compensating action
that runs before the commit. What moved: that action now lives in a sequence two cancel commands share,
the webhook handler confirms a payment with the provider before recording it, and line numbers.

1. **One cancellation sequence, two callers.** `OrderCancellation.CancelAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellation.cs:44-69`)
   holds the session retirement (`:92-133`), the already-paid refusal (`:117-125`) and the guarded
   transition (`:68`). `CancelOrderHandler` (`CancelOrderHandler.cs:48`) and the guest link's
   `GuestCancelOrderHandler` (`.../UseCases/GuestOrders/GuestCancelOrderHandler.cs:65`) both call it,
   so a guest cancel retires the session and refuses a paid order the same way. The compensation
   bullet is rewritten around it.
2. **A stale view is refused before the provider is called.** `OrderConcurrency.EnsureCurrent`
   (`OrderCancellation.cs:56-60`) checks the caller's `If-Match` token first. The compensation bullet
   records it.
3. **The webhook handler re-reads the session before paying.** After the event itself passes
   `PaymentProof`, the handler reads the session from the provider and applies the proof again
   (`.../Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:153-166`). A failed
   read returns a failure so the event is redelivered; a session that does not prove payment leaves
   the order untouched. The sweep bullet records it.
4. Anchors re-verified against current source: `CheckOutHandler` (`ExecuteInTransactionAsync`
   `:105-107`, `WriteAsync` `:149-212`, `StartPaymentWindow` `:202`),
   `ProcessPaymentWebhookHandler` (`MarkAsPaid` `:168`, `MarkAsPaymentFailed` `:231`),
   `VerifyPaymentHandler` (`MarkAsPaid` `:79`), `CreateCheckoutSessionHandler`
   (`CanOpenPaymentSession` `:128`), `OutboxProcessor.Dispatch.cs` (`DeliverAsync` called at `:148`,
   defined at `:189`, dispatch `:208-209`), `salesApp` in `MMCA.Store/infra/main.bicep` (resource
   `:2723`, `ConnectionStrings__redis` `:2819`, `maxReplicas: 2` `:2896`) and ADC's
   `DeleteSessionAssetBlobInternalCommand.cs:30-32`. The citations inside the dated Revisions above
   keep the line numbers of their dates.

## Revision (2026-12-24)

The saga, the marker, the redelivery path and the sweep's two passes are unchanged. Store moved the
code around them so that each decision has one place. Paths below are under
`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/`.

1. **One service records what the payment provider reports.** The webhook, the direct verify, the
   checkout resume and the sweep each applied the payment rules themselves, so they could drift.
   `OrderPaymentRecorder` (`Orders/Payments/OrderPaymentRecorder.cs:24`) now holds them:
   `RecordPaymentAsync` (`:72-99`) pays an order only on a paid session that `PaymentProof` accepts, and
   `RecordSessionEndedAsync` (`:109-125`) fails the payment. Each caller keeps how it found the order
   and what it answers. The sweep keeps its hold-ceiling cancel, and the administrator's manual pay
   stays an override outside the recorder.
2. **A late "session expired" event for a shipped or delivered order is acknowledged.** The webhook
   handler used to let such an event reach a transition the order refuses, so the event failed. The
   recorder logs it at Warning and leaves any order that is already paid, shipped or delivered
   unchanged (`:118-122`).
3. **One writer places an order.** `OrderPlacement.PlaceAsync`
   (`Orders/Checkout/OrderPlacement.cs:51-71`) owns the transaction for the customer and the guest
   checkout: build the order, apply the quoted charges, decrement the stock, start the payment window,
   save, and arm the deadline. Each checkout passes only the delegate that builds its order.
4. **The shipping label is requested after the commit.** The carrier was called inside the checkout
   transaction, with its locks held. The label is now issued right after the commit
   (`OrderPlacement.cs:63-68`), and a carrier failure there is logged, not returned to the shopper
   (`Orders/InternalCommands/ShippingLabels/ShippingLabelIssuer.cs:57-74`). The retry is the
   `Sales.CreateShippingLabel` internal command
   (`Orders/InternalCommands/ShippingLabels/CreateShippingLabelInternalCommand.cs:17-19`), scheduled in
   the checkout transaction to run five minutes later
   (`ShoppingCarts/UseCases/CheckOut/PlacedOrderFinalizer.cs:107-116`, the delay at `:48`). It does
   nothing when the order already has a label, has no shipping address, or was cancelled
   (`ShippingLabelIssuer.cs:29-47`).
5. **The in-memory stock restore is gone.** The domain service that validated the increases on a
   snapshot nobody saved, and the `InventoryAdjusted` event nothing consumed, are deleted.
   `OrderCancelledSagaHandler` finds the variants that have an inventory row and moves the stock only
   through the atomic `IncrementAsync` (`Orders/Saga/OrderCancelledSagaHandler.cs:118-176`). The marker
   bullet and two trade-offs are rewritten around it.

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
behaviour-only process-manager bases Store's unpaid-order deadline and stock compensation ride).
