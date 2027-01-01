# ADR-084: Stripe Webhook Ingress (Acceptance-Coded Responses and Startup Self-Registration)

## Status
Accepted (2026-08-14). Revised 2026-09-03.
Revised 2026-09-07 (the webhook action carries its own request size limit, the auto-minted signing
secret is shared through the distributed cache, cancelling a payable order expires the provider
session, and reconciliation sweeps stranded unpaid orders).
Revised 2026-10-01 (current-state sections re-anchored and the shared signing secret described).
Revised 2026-10-06: the minted signing secret is never printed (an operator reveals it in the Stripe Dashboard), and the paid-order short-circuit covers every status past `Paid`.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: webhook verification accepts either the runtime or the configured signing secret, and the startup reconcile runs under an ADR-108 distributed lock so, with Redis present as in production, one replica mints at a time.
Revised 2026-10-26: anchors refreshed after the Store Sales, Gateway and `main.bicep` edits and the Common edge rate-limiting kit changes since 2026-10-21.
Revised 2026-10-28: anchors refreshed after the Store Sales, Gateway and `main.bicep` edits and the Common caching registration changes since 2026-10-26.
Revised 2026-11-23: the handler also records refunds and disputes and registration subscribes six event types, adding missing ones to an existing endpoint; a host holding a live key with no usable webhook secret and no `WebhookBaseUrl` refuses to start, and the earlier text that registration skips an empty `SecretKey` (and that the Stripe settings stand outside ADR-070) was corrected, since `[Required]` with `ValidateOnStart` already refused that at startup; only a `whsec_`-prefixed value counts as a signing secret; and the shared secret is stored protected when the Data Protection key ring is shared.
Revised 2026-12-06: an accepted refund or dispute event that arrives within an hour of its creation for a payment intent no order carries yet is answered 503 so Stripe redelivers it (the one failed result past acceptance the endpoint deliberately answers non-200), the Sales service itself now meters `/Payments` per replica on its anonymous hub partition (so a burst can draw a 429), and the remaining anchors were refreshed.
Revised 2026-12-08: anchors refreshed after the Common gateway rate-limiting kit and the `StripeWebhookSecretProvider` lines moved.
Revised 2026-12-18: a completed checkout pays its order only after the session is re-read from Stripe and confirms the payment, a failed re-read being a second post-acceptance case answered 503 (with no time window); a signed event that Stripe contradicts logs at `Error`; and the `Critical` rejection line is written at most once per code per minute on each replica, carrying the folded count.
Revised 2026-12-24 (MMCA.Common v1.353.0): the payment rules and their save moved from the webhook handler to `OrderPaymentRecorder`, shared with the other payment paths, and an expired session for a shipped or delivered order is acknowledged with a `Warning` instead of failing; see Revision (2026-12-24).
Revised 2027-01-01: a completed checkout that matches no order is answered 503 for an hour like an early refund or dispute, a payment nobody can match to its order raises its own log alert, a plain-text shared secret is refused on a host with a shared key ring, and a transport fault while deleting a stale endpoint is recorded as ending the startup reconcile.
## Context
Four ADRs already cover how a message crosses a boundary in this workspace. ADR-003 decides how an
event leaves a service (outbox, at-least-once). ADR-021 decides how a redelivered broker message is
recognized on the way in (consumer inbox). ADR-017 decides how a retried HTTP client request is
deduped at the inbound edge (`Idempotency-Key`). ADR-054 decides what happens when a message that was
supposed to arrive never does (a reconciliation sweep). None of them decides the case Store Sales
actually runs in production: **an inbound call from a third party we do not control**.

Stripe is that caller, and it fits none of the existing shapes. It cannot authenticate as an
application user (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`),
so the endpoint has to be anonymous. It does not send an `Idempotency-Key`, so ADR-017 does not apply,
and the endpoint states that exemption in code with `[NonIdempotent(...)]` from
`MMCA.Common.API.Idempotency` (`PaymentsController.cs`, attribute at
`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/NonIdempotentAttribute.cs`): its
justification names both the absent header and why caching a 200 would be wrong here, since the status
code is the retry signal. It does not go through the broker, so ADR-021's inbox never sees it. And it
treats the HTTP status code as a **delivery protocol**, not as an application result: a non-2xx response makes Stripe retry
the event and, if failures persist, disable the endpoint entirely, which silently stops every payment
status update for the whole store.

Two production incidents shaped this, and the source records the mechanism behind each one. Rejections
were logged at `Warning` for weeks while the configured signing secret did not match the live endpoint.
The mechanism is recorded where the rejection is logged: when no candidate secret matches the live
endpoint's, 100% of deliveries answer 400, and at `Warning` nothing would surface it
(`PaymentsController.cs`). Separately,
between 2026-06-12 and 2026-07-30 a disabled-but-still-present endpoint caused a second endpoint to be
created at the same URL with a brand-new signing secret, invalidating the configured one; 507
deliveries failed in the final week alone. The mechanism is recorded on `IsStaleAutoRegistered`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`).
Both were failures of the *ingress contract*, not of payment logic.

## Decision
Treat third-party webhook ingress as its own contract with two halves: **an acceptance-coded endpoint**
and **a self-registering, self-provisioning endpoint registration at startup**.

- **One anonymous, raw-body endpoint.** `POST /Payments/webhook` is `[AllowAnonymous]`
  (`PaymentsController.cs`). The body is read straight off `HttpContext.Request.Body` with S6932
  suppressed, because signature verification needs the unmodified payload and model binding would
  destroy it (`PaymentsController.cs`); the `Stripe-Signature` header is read alongside it. The Gateway forwards `/Payments/{**catch-all}` to Sales over plain HTTP/1.1: the route is
  declared in the Gateway's `ReverseProxy` configuration rather than in code
  ([ADR-089](089-gateway-topology-owned-by-configuration.md)), as the `sales-payments` route
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`) on a `sales` cluster that
  carries no `HttpRequest` block at all, so `Version` and `VersionPolicy` stay unset
  (`appsettings.json`), unlike `catalog` and `identity` which pin
  `Version` 2 with `RequestVersionExact`; the reasoning is at
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`, which also notes that the shared
  cluster default deliberately carries no version pair so it can never reach the sales cluster and
  downgrade the webhook path. That is why Sales keeps the ADR-012 mixed-endpoint profile: its
  container app's ingress stays `transport: 'http'` for REST plus this webhook
  (`MMCA.Store/infra/main.bicep`), with a TCP-passthrough `additionalPortMappings` entry carrying
  the h2c gRPC port alongside it.
- **The status code encodes ACCEPTED, not PROCESSED.** Five error codes return 400, held in a
  `FrozenSet` named `RejectionCodes`: `SignatureVerificationFailed`, `ParseFailed`, `SecretMissing`,
  `PayloadMissing` and `SignatureMissing` (`PaymentsController.cs`, defined in
  `PaymentWebhookErrorCodes` at
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs`).
  The last two are **shape rejections raised one stage ahead of the handler**:
  `ProcessPaymentWebhookCommandValidator` refuses a delivery that arrived with no body or no
  `Stripe-Signature` header and tags each rule with the matching code
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookCommandValidator.cs`),
  so the Validating decorator short-circuits before any verification runs. Shape only is the point:
  authenticity is still decided by the provider signature check, and no validation rule stands in for
  it (`ProcessPaymentWebhookCommandValidator.cs`). They belong in the rejection set for the same
  reason the parse failures do: nothing was verified, so answering 200 would report a delivery as
  accepted that never was and would suppress the retry a genuinely broken caller still needs. Outside
  the set, a body-less or signature-less delivery gets a silent 200 instead of the 400 the caller has
  to see (`PaymentsController.cs`).
  Everything past acceptance returns 200, **including an order that cannot be found**, because
  retrying those would fail identically forever (`PaymentsController.cs`), with
  **two exceptions**, held in a second `FrozenSet` named `RedeliveryCodes`. An accepted
  refund, dispute or completed-checkout event that is recent and matches no order yet fails with
  `OrderNotYetKnown` (`IPaymentService.cs`), and an accepted completed checkout whose session could not be re-read
  from Stripe to confirm the payment fails with `SessionNotConfirmed` (`IPaymentService.cs`).
  The endpoint answers either **503** so Stripe redelivers it (`PaymentsController.cs`, declared with `[ProducesResponseType(503)]`). Both codes sit outside `RejectionCodes`, so
  neither logs a `Critical` line. These are the coded outcomes: an exception thrown after acceptance
  (a failed `SaveChangesAsync`, for example: the payment saves at `OrderPaymentRecorder.cs`, the
  refund and dispute saves at `ProcessPaymentWebhookHandler.cs`) is
  rethrown by the Logging decorator
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`)
  and not caught by the action (`PaymentsController.cs`), so it surfaces as a 5xx that Stripe
  also retries.
- **Verification and parsing are separate steps, so the three provider-side reasons stay distinguishable.**
  `ParseWebhookEvent`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`)
  verifies the signature first (`EventUtility.ValidateSignature`) and returns
  `SignatureVerificationFailed` when it fails, then runs `EventUtility.ParseEvent` with
  `throwOnApiVersionMismatch: false`, so an account whose API version rolled ahead of the pinned
  library does not reject a correctly signed event. A missing secret is named as its own
  deployment gap rather than reported as a bad signature. The method's remarks record
  why one combined `ConstructEvent` call is not used: it reports an API-version mismatch or an
  unparseable body as a signature failure, and the controller names the missing secret
  as the third cause that read the same way (`PaymentsController.cs`).
- **A rejection logs at `Critical`, at most once per code per minute; the endpoint's own line for
  anything else is a `Warning`.** `LogWebhookRejected` is a source-generated `Critical` message that
  names the code, the message, and the operational consequence
  (`PaymentsController.cs`). `Critical` is deliberate: it clears the production
  Azure Monitor log floor (`Logging__OpenTelemetry__LogLevel__Default=Warning`) with room to spare. The line is bounded by the singleton `WebhookRejectionLogGate`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs`, registered
  at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/DependencyInjection.cs`): the first
  rejection with a given code is written in full, later ones with that code inside the one-minute
  `Window` (`WebhookRejectionLogGate.cs`) are only counted, and the next full line carries the
  folded count. The gate is per replica and per code, so one cause never hides behind another, and it
  changes only the log: every rejection still answers 400 (`PaymentsController.cs`). One line is
  enough for the log alert, which fires on any matching line in an hour
  (`MMCA.Store/infra/main.bicep`). It matches only the three `Payment.*` codes (signature
  verification failed, parse failed, secret missing), so a body-less or signature-less delivery
  (`PaymentWebhook.*`) never fires it, and the rule is provisioned only when
  `enableSecuritySignalAlerts` is true (default `false`).
  A post-acceptance failure logs `Warning` and still returns 200 (`PaymentsController.cs`).
  A second log alert covers money rather than delivery: `paymentReviewAlert`
  (`MMCA.Store/infra/main.bicep`), which has no provisioning flag, checks every 15 minutes for a log
  line at `Warning` or above containing `PaymentReview.Phrase` ("Payment needs review",
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/PaymentReview.cs`).
  The lines that carry the phrase are a payment for a cancelled or failed order, a second payment
  intent on a paid order, a paid session whose amount or currency is not the order's, a paid session
  that no order carries once the retry window has passed, and a signed event that Stripe contradicts.
  The two 503s return before the endpoint's own post-acceptance `Warning`, but are not silent: the
  Common Logging decorator, a standard step of the command pipeline Sales boots through `AddMmcaServiceHost`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), logs every failed `Result`
  at `Warning` with its error codes (`LoggingCommandDecorator.cs`). Ahead of that, the
  handler logs `OrderNotYetKnown` at `Information`, and for `SessionNotConfirmed` the failed Stripe
  read itself logs at `Error` (`StripePaymentService.cs`).
- **Processing idempotency lives in the handler, not in the transport.** The handler routes six event
  types (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
  Exactly two move an order through payment: `checkout.session.completed` pays it and
  `checkout.session.expired` fails it, while `payment_intent.payment_failed` is recorded and nothing
  else.
  A completed session that matches no order goes through `UnmatchedCompletedSession`: created no more
  than `UnmatchedEventRetryWindow` ago (one hour), it fails with `OrderNotYetKnown` and logs at
  `Information`, because the checkout that opened the session may still be saving it on its order. Past
  the window, or with no creation time, it is acknowledged: a paid one logs a `Warning` for payment
  review, an unpaid one only an `Information` line. An expired session that matches no order fails with
  not found, which the endpoint answers 200.
  For a session that matches, the handler decides whether to ask Stripe; whether the order's state may change,
  and the save, belong to `OrderPaymentRecorder`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/OrderPaymentRecorder.cs`),
  which the direct verify, the checkout resume and the reconciliation sweep also use
  ([ADR-054](054-saga-compensation-and-reconciliation.md)).
  A completed session for an order whose payment is already decided short-circuits to success before
  Stripe is asked anything (`ProcessPaymentWebhookHandler.cs`, `OrderPaymentRecorder.IsSettled`
  at `OrderPaymentRecorder.cs`). An order that is `Paid`, `Shipped` or `Delivered` logs for a refund
  when the event carries a different payment intent than the one stored (`OrderPaymentRecorder.cs`),
  and a cancelled or failed one logs that the payment may need a refund. An expired session
  (`RecordSessionEndedAsync`) leaves an already failed or cancelled order alone, and is logged and ignored for an order that is `Paid`, `Shipped` or `Delivered`. Those three lines are `Warning` messages.
  A completed session is not by itself proof of payment: `PayIfProvenAsync`
  (`ProcessPaymentWebhookHandler.cs`) applies two
  checks before the order is paid. First, unless `PaymentProof.IsPaymentForOrder` confirms from the
  event a paid session for this order's total and currency, the event is acknowledged with success
  and the order is left unchanged. Only a session reported as paid is raised for an operator, as a
  payment-review `Warning`; one with any other payment status took no money and logs a plain
  `Warning` (`LogUnverifiedPayment`). Second, the session is **re-read from
  Stripe** through `GetCheckoutSessionStatusAsync`, because the signing secret is all that stands
  behind the event. A read that fails returns `SessionNotConfirmed`, hence the 503 above. A session Stripe does not report as paid for this order's total and currency is
  acknowledged with the order unchanged, and logged at `Error` because a correctly signed event that
  Stripe contradicts may mean the signing secret leaked; the message tells the operator to rotate it. The recorder then marks the order paid and saves it. The payment
  intent stored on the order is the one on the re-read session, falling back to the event's.
  The other three record what happened to the money after payment, and find the order by its stored
  payment intent rather than by session: `charge.refunded` records the refunded total
  through `order.RecordRefund`, a full refund holding the order from shipping (a
  refund in a currency other than the order's is acknowledged and logged, not recorded),
  and `charge.dispute.created` and `charge.dispute.closed` record the dispute through
  `RecordDisputeOpened` and `RecordDisputeClosed`, a won dispute releasing the hold and a lost one
  keeping it. A refund or dispute event that matches no order goes through
  `UnmatchedEvent`. While the event carries a payment intent and was
  created no more than `UnmatchedEventRetryWindow` ago (one hour), it fails with
  `OrderNotYetKnown` and logs at `Information` (the pipeline's failed-command
  line adds a `Warning`, see above), so the endpoint answers 503 and
  Stripe redelivers it after `checkout.session.completed` has stored the intent (a dispute can open
  seconds after the charge). Past the window, or with no creation time or no intent, it is
  acknowledged with a `Warning` and never retried.
  Unhandled event types return success. The command is deliberately **not** `ITransactional`
  (`ProcessPaymentWebhookCommand.cs`).
- **The provider-side endpoint registers itself at startup.** `StripeWebhookRegistrationService` is a
  `BackgroundService` (`StripeWebhookRegistrationService.cs`) registered by
  `AddModuleSalesInfrastructure`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/DependencyInjection.cs`). It
  skips entirely when `WebhookBaseUrl` is empty, which is the local-development path where the Stripe
  CLI forwards instead (logged at `Debug`). It has no `SecretKey` skip: an
  empty `SecretKey` never reaches it, because `StripeSettings.SecretKey` is `[Required]`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettings.cs`)
  and the settings are bound with `ValidateDataAnnotations().ValidateOnStart()`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`), so the host refuses to
  start. `StripeSettingsValidator` (registered at `SalesModule.cs`) also refuses to start a host
  holding a live key when `Stripe:WebhookSecret` is not a usable signing secret and `WebhookBaseUrl`
  is empty, since no webhook could then ever be verified
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettingsValidator.cs`).
  The expected URL is `WebhookBaseUrl` plus the constant `/Payments/webhook`; production
  injects `Stripe__WebhookBaseUrl` as the Gateway FQDN (`main.bicep`), so the registered endpoint
  is the Gateway route above. It subscribes six event types: the three that drive payment plus
  `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`. An existing
  endpoint missing any of them is updated to the union of what it already has and what is missing,
  which leaves its signing secret unchanged, while a wildcard endpoint is left alone
  (`EnsureEventTypesAsync`). The addition logs at `Information`; only an update that fails with a
  `StripeException` logs the `Warning` naming the missing types.
- **One replica reconciles at a time.** Listing, deleting and creating endpoints is check-then-act on
  Stripe's state, so two replicas booting together with no shared secret could each mint a different
  secret. The reconcile therefore runs under the `IDistributedLock` primitive of
  [ADR-108](108-distributed-lock-primitive.md), keyed `stripe:webhook-registration:`
  plus the expected URL, with a 2-minute time to live as a crash guard and a
  30-second wait. Once the lock is held the shared store is read again, so a replica that
  waited behind a sibling's mint adopts that secret instead of minting another. A replica
  that cannot take the lock within the wait reads the shared store once more, logs
  `LogRegistrationNotClaimed` and leaves Stripe alone. The lock
  spans replicas only when Redis is present: Common registers `RedisDistributedLock` when an
  `IConnectionMultiplexer` is registered and a process-local `InProcessDistributedLock` otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`).
  Production Sales is given `ConnectionStrings__redis` (`MMCA.Store/infra/main.bicep`); without
  it, two replicas booting together can still each mint.
- **It deletes only endpoints it created itself.** Every auto-created endpoint carries the description
  prefix `Auto-registered by MMCA`. `IsStaleAutoRegistered` returns `false` for any
  endpoint without that prefix, so an operator-created endpoint is never touched, and
  `true` for an auto-registered one whose URL no longer matches or whose status is not `enabled`, which is what collapses the disabled same-URL duplicate that caused the 2026 incident. Cleanup is isolated per endpoint for errors
  Stripe itself returns: `RemoveStaleEndpointsAsync` catches `StripeException` around each delete, logs
  a `Warning` and continues with the others and the reconcile. A transport fault is not isolated (see
  Trade-offs).
- **The signing secret is minted once, shared across replicas, and never printed.**
  Before anything else the service adopts a secret already minted for the same URL from the shared
  `IStripeWebhookSecretStore`. Stripe returns a signing secret
  only at creation time, so the created value is written first to that shared store and then to the singleton `StripeWebhookSecretProvider`, a volatile-backed holder
  (`StripeWebhookSecretProvider.cs`). The shared entry is stored protected under its own Data
  Protection purpose when the host registers `SharedDataProtectionKeyRing`
  ([ADR-069](069-shared-data-protection-key-ring.md)), and as the plain secret otherwise, with one
  `Information` line saying so; an entry this host cannot unprotect is treated as absent with a
  `Warning`. So is a plain signing secret found by a host that has the shared key ring: that host never
  writes one, and accepting it would let anyone able to write the cache choose the secret webhooks are
  verified against
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs`; `AddDataProtection` at `DependencyInjection.cs`). On every incoming event `StripePaymentService`
  builds its candidate secrets from the runtime value and then the configured `Stripe:WebhookSecret`,
  keeping the distinct ones that are usable signing secrets, meaning non-blank and carrying the
  `whsec_` prefix, so the committed `SET-VIA-USER-SECRETS` placeholder counts as no secret
  (`StripeSettings.cs`, applied at `StripePaymentService.cs`), and accepts the signature
  when EITHER candidate validates; `SecretMissing` is returned only when
  no candidate is usable. The creation is announced at `Critical` with the endpoint id
  only (`StripeWebhookRegistrationService.cs`), and that message tells the operator to
  reveal the endpoint's signing secret in the Stripe Dashboard and save it in `Stripe:WebhookSecret`;
  the secret itself is never written to a log or a console stream. When a usable
  secret is *already* configured and a new endpoint still has to be created, a second `Critical`
  states that the configured value is now provably stale.
- **An existing enabled endpoint plus a known secret is trusted without validation.** When either the
  adopted shared secret or the configured secret is a usable signing secret, that path only
  ensures event types and returns, and its log deliberately does not say "verified",
  because Stripe never re-reveals a secret and a stale one is undetectable here: it surfaces only as
  the `Critical` rejection on the first delivery. When the endpoint exists but no usable
  secret is known anywhere, the endpoint is deleted and recreated to obtain a fresh one.

Adoption is **Store Sales only**. It is the workspace's single inbound third-party webhook, and nothing
in this decision has been generalized into MMCA.Common; recording a single-application pattern as an ADR
follows the ADR-072 precedent (a decision that is ADC-only). The two halves are covered by unit tests
that pin the contract rather than the implementation. The controller's outcome mapping is pinned in
three `[Theory]` methods covering seven cases: the 200 after acceptance whether the handler succeeds
or fails, the 400 for `SignatureVerificationFailed` and both shape rejections, and the 503 with no
`Critical` log for `OrderNotYetKnown` and `SessionNotConfirmed`
(`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs`; no case pins the 400 for `ParseFailed` or `SecretMissing`). Four `[Fact]` methods pin that a
post-acceptance failure is logged on one line with CR and LF replaced, that a rejection
flood writes one `Critical` line per code per minute and then reports the folded count,
that different codes are each logged, and the action's request size limit.
The deletion predicate is pinned in two `[Theory]` methods with six rows,
including the operator-created endpoint that must never be stale
(`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs`).
Three more methods in that class pin the shared-secret and lock contract: the shared secret is adopted
ahead of the configured one, a replica that does not acquire the lock makes no Stripe call, and a secret shared by the time the lock is held creates no new endpoint. Three pin
the event-type subscription (an existing endpoint gains the refund and dispute events, a wildcard one
is left alone, a new one is created with them:), and two pin the usable-secret rule (a
configured placeholder alone mints a fresh secret, a real one is trusted and writes nothing:).

## Rationale
- **The caller's protocol decides the response vocabulary.** Stripe reads a status code as "keep
  retrying" or "stop", not as "this succeeded" or "this failed". Mapping every application failure to
  400 would be locally honest and globally catastrophic: it costs the endpoint, and with it every
  payment status update. Encoding acceptance is the only mapping that keeps the caller's retry machine
  pointed at the cases a retry can actually fix. The two 503s are the only failed results past
  acceptance coded that way (a thrown exception also surfaces as a 5xx), and both are cases a later
  delivery can fix: a refund, dispute or completed checkout that outran its order is recorded by a
  later delivery, while acknowledging a refund or dispute would lose it for good, since Stripe never
  sends it again (`ProcessPaymentWebhookHandler.cs`), and a completed checkout that could not be confirmed is
  confirmed once Stripe answers the read.
- **An order is paid on Stripe's own record, not on the event alone.** The signing secret is all that
  stands behind an event, so anyone holding a leaked one could forge a paid session. Re-reading the
  session through the authenticated API means a forged event pays nothing, and the `Error` it leaves
  behind tells the operator the secret may be compromised
  (`ProcessPaymentWebhookHandler.cs`).
- **Three named rejection reasons beat one.** A tampered payload, an unparseable body and a missing
  signing secret need three different responses from a human, and the collapsed version sent on-call
  after the wrong thing (`StripePaymentService.cs`, `PaymentsController.cs`).
- **`Critical` is the level this environment can see.** The production log floor is `Warning`
  (`PaymentsController.cs`), and a total payment-status outage that logs at `Warning` is
  indistinguishable from noise. The level was one of two reasons the outage went unnoticed for weeks;
  the other was that the service hosts' log lines did not reach Application Insights at the time.
- **Self-registration removes a manual step the platform keeps invalidating.** The public URL is a
  Container Apps default domain, so it changes on a region move; a hand-registered endpoint drifts and
  a dead one keeps firing failing-webhook alerts (`StripeWebhookRegistrationService.cs`).
- **Marker-scoped deletion is what makes automated deletion acceptable.** The service is allowed to
  delete only endpoints it can prove it created, so the worst case of a buggy predicate is a
  re-registration, never the removal of an operator's endpoint.
- **The runtime secret provider keeps the very first boot working.** Without it, an auto-created
  endpoint would reject every delivery until a human copied the secret into configuration and
  redeployed (`StripePaymentService.cs`).
- **Accepting either candidate secret keeps an operator's roll from breaking delivery.** The shared
  entry outranks configuration only for a secret this service minted, and it lives 365 days, so after
  an operator rolls the signing secret in Stripe or re-creates the endpoint by hand and updates the
  configuration, the adopted value is stale while the configured one is current. Trying both keeps
  deliveries verifying through that window, and widens nothing, since each candidate is a secret this
  deployment trusts (`StripePaymentService.cs`).
- **The lock makes the shared secret hold under a simultaneous scale-out.** Sharing the minted secret
  only helps a replica that reads it after the mint; two replicas reconciling at once could both mint.
  Serializing the reconcile and re-reading the store under the lock turns the second replica into an
  adopter (`StripeWebhookRegistrationService.cs`), provided the lock is the Redis one
  (`DependencyInjection.Caching.cs`) and the holder publishes within the 30-second wait
  (`StripeWebhookRegistrationService.cs`).

## Trade-offs
- **A startup service that writes to a live third-party account.** Booting a Sales replica creates and
  deletes webhook endpoints in the real Stripe account, and updates the event types of an existing one
  (`StripeWebhookRegistrationService.cs`).
  The blast radius is bounded by the description marker and by the `WebhookBaseUrl` guard, with an empty `SecretKey` refused at startup before the service runs
  (`SalesModule.cs`), but this is still automated mutation of an external system at boot, and a
  misconfigured `WebhookBaseUrl` registers a wrong endpoint rather than failing. Nor does a
  placeholder key fail fast: the committed `SET-VIA-USER-SECRETS` `SecretKey`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`) satisfies `[Required]`,
  and `StripeSettingsValidator` checks only live keys
  (`StripeSettingsValidator.cs`), so with a `WebhookBaseUrl` set the host starts and the
  registration call fails against Stripe, caught and logged at `Error`
  (`StripeWebhookRegistrationService.cs`).
- **A transport fault during stale cleanup ends the whole reconcile.** The per-endpoint catch in
  `RemoveStaleEndpointsAsync` takes `StripeException` only, while a network fault surfaces as
  `HttpRequestException` and a timeout as `TaskCanceledException`. Either one skips the remaining
  deletes and everything after them: the current endpoint is not checked, created or given missing
  event types. The last-resort catch in `ExecuteAsync` logs it as a `Warning`
  (`LogRegistrationFailed`) and the host keeps running, but nothing tries again until the next start
  (`StripeWebhookRegistrationService.cs`).
- **A replica that loses the lock race does not reconcile.** It adopts whatever the shared store holds
  and leaves Stripe alone, so if the holder fails mid-reconcile, the endpoint is checked
  again only on a later start; the 2-minute time to live bounds how long a dead holder blocks the key. Nor does it look at the shared store again: the store is read only during
  registration, and verification reads only the in-process provider and the
  configured value (`StripePaymentService.cs`). A replica that gives up before the holder
  publishes (the holder outlasts the 30-second wait, or crashes) therefore runs on the
  configured value alone until it restarts, answering `SecretMissing` when that value is not a usable
  secret (`StripePaymentService.cs`) or rejecting signatures when it is stale.
- **Persisting a minted secret takes an operator trip to the Stripe Dashboard.** The secret is never
  written to a log or a console stream, because container stdout and stderr land in Log Analytics; the `Critical` creation log names only the endpoint id and tells the operator to reveal
  that endpoint's secret in the Dashboard. Zero-touch provisioning still holds for the
  running deployment through the shared store and the runtime provider: a replica already running
  keeps its in-memory secret (`StripeWebhookSecretProvider.cs`), and a restart with no usable
  configured value and no shared entry deletes the endpoint and mints again
  (`StripeWebhookRegistrationService.cs`). The lasting gap is a stale configured
  value: until a human saves the revealed value into `Stripe:WebhookSecret`, a restart whose shared
  entry is gone takes the trusted path on that stale value and rejects every delivery.
- **A stale shared entry is tolerated, not evicted.** After an operator rolls the secret or
  re-creates the endpoint by hand, the shared entry can hold a superseded secret for up to its 365-day
  lifetime; verification still succeeds against the configured value because either candidate is
  accepted (`StripePaymentService.cs`). Nothing removes the stale entry automatically: the
  `Critical` rejection log tells the operator that both candidates were tried and to evict the shared
  entry and restart when the configured value is right
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`). The
  registration service still adopts the stale shared value as its runtime secret at startup
  (`StripeWebhookRegistrationService.cs`).
- **200 hides processing failures from Stripe by design.** A post-acceptance failure is invisible in
  the Stripe dashboard's delivery view, so it has to surface through our own telemetry: the `Warning`
  log (`PaymentsController.cs`), the payment-review alert for money that cannot be matched to its
  order (`paymentReviewAlert`, `main.bicep`) and, for an order left stuck because no webhook ever
  completed the work, the ADR-054 reconciliation sweep (`PaymentReconciliationService`,
  `DependencyInjection.cs`). The alert does not cover a refund or dispute that matches no order, nor a
  refund in another currency: each leaves only a plain `Warning`. The 200 for a post-acceptance failure is itself pinned by test
  (`PaymentsControllerTests.cs`).
- **A configured secret is trusted, never validated.** A stale `Stripe:WebhookSecret` cannot be
  detected at startup and is discovered only on the first rejected delivery
  (`StripeWebhookRegistrationService.cs`). This is a
  provider constraint (the secret is never re-revealed), not a choice, but it means startup can log a
  reassuring "endpoint found" line while the deployment is already broken.
- **Losing the shared secret costs one re-mint.** A restart adopts the shared secret and takes the
  trusted path (`StripeWebhookRegistrationService.cs`), so it does not mint again. The
  no-secret path deletes and recreates the endpoint to mint a fresh one only when no usable secret is
  configured and the shared entry is gone or cannot be used. It is gone after a cache flush or
  replacement, or at the end of its 365-day lifetime. It cannot be used when the cache read fails, when
  this host cannot unprotect it, or when it is plain text on a host with the shared key ring
  (`SharedCacheStripeWebhookSecretStore.cs`). With no distributed cache configured, the
  in-memory fallback degrades to per-process behavior, so a restart there mints a new
  secret that supersedes the previous one until a human saves a value into configuration.
- **A refund, dispute or completed checkout ahead of its order is answered non-2xx for up to an
  hour.** Inside the retry window every delivery of such an event is a 503
  (`ProcessPaymentWebhookHandler.cs`, `PaymentsController.cs`), the kind of
  response that, if failures persist, leads Stripe to disable the endpoint, so the window is kept
  short. The handler's own line is only `Information` (`ProcessPaymentWebhookHandler.cs`),
  below the production `Warning` floor; what clears that floor on each delivery is the pipeline's
  generic failed-command `Warning`, which names the command and the
  `Order.PaymentEvent.NotYetKnown` code
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`),
  and, past the window, the handler's unmatched-event `Warning` for a refund or dispute, or its
  payment-review `Warning` for a paid checkout (`ProcessPaymentWebhookHandler.cs`). An unpaid
  checkout past the window logs only `Information`.
- **Paying an order by webhook depends on a live Stripe read, and its 503 has no time window.** The
  session re-read is an outbound call inside the webhook request, so while it fails (a Stripe outage,
  an open circuit breaker, a bad API key) every `checkout.session.completed` delivery that passes the
  event check for an order still awaiting payment answers 503
  (`ProcessPaymentWebhookHandler.cs`). Unlike the case of an event ahead of its order, nothing bounds
  this by the event's age, so a long read failure is the persistent non-2xx that can lead Stripe to
  disable the endpoint. The price is accepted so that an order is never paid on an unconfirmed event;
  the reconciliation sweep is the backstop (`IPaymentService.cs`), and each failed read is
  visible in production as an `Error` (`StripePaymentService.cs`).
- **The endpoint is anonymous, internet-reachable and exempt from the edge rate limiter.** Signature
  verification is the only authentication (`StripePaymentService.cs`); an unsigned or wrongly
  signed request reaches the handler pipeline before it is rejected. The long `Critical` line a
  hostile caller can provoke is capped at one per rejection code per minute on each replica
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs`), but the
  gate covers only that line. Every rejected request still writes the pipeline's failed-command
  `Warning` (`LoggingCommandDecorator.cs`), and a request that reaches verification adds an
  ungated line from `StripePaymentService`: a `Warning` for a bad signature
  (`StripePaymentService.cs`), or an `Error` when no usable signing secret exists, which any anonymous caller sending a body and a signature header provokes while
  that gap lasts. The `Error` for an unparseable payload is ungated too, but only
  a correctly signed request reaches it. Nothing meters the requests at the Gateway:
  `GatewayRateLimiting.BypassPathPrefixes` lists `/Payments`
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`), which exempts the whole
  prefix from both edge limiters, the per-client-IP fixed window and the replica-wide concurrency
  ceiling
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`).
  The exemption is deliberate and stated where the kit is wired up
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`): a 429 is a non-2xx, so throttling
  Stripe buys the retry storm and the disabled endpoint this whole ADR exists to avoid. The meter
  moved one hop in instead: the Sales service lists `/Payments` in `RateLimiting:HubPathPrefixes`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`, reasoning),
  so an anonymous request there takes the framework's anonymous hub partition, a fixed window keyed
  by `ClientAddressKey.For(httpContext.Connection.RemoteIpAddress)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`, key) at `AnonymousHubPermitLimit`, default 60
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`), which
  Sales does not override. The window is per replica: Sales leaves `Distributed` off
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`, matched by the AppHost
  at `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). Whether that address is
  Stripe's (or an attacker's) or a proxy hop is not settled by the code alone: Sales is reached
  through the Gateway and the internal ingress, and the framework's forwarded-headers options clear
  the known proxies but leave `ForwardLimit` at its default of one
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs`), so the
  partition may in practice be one bucket shared by all webhook traffic. That meter bounds the
  per-request log volume, as the gate above bounds the `Critical` lines, at a price: a genuine
  Stripe burst above the limit draws a 429, the same non-2xx the Gateway exemption avoids, accepted
  because Stripe retries it and `PaymentReconciliationService` backstops any status it never delivers
  (`appsettings.json`).
- **Single-module adoption.** None of this lives in MMCA.Common, so a second inbound webhook (in this
  or another repo) starts from a copy of `PaymentsController` and `StripeWebhookRegistrationService`
  rather than from a framework contract.

## Revision (2026-09-07)
Four changes from the 2026-09-07 security review. The ingress contract (raw body, signature verified
before parsing, anonymous endpoint) is unchanged.

1. **The webhook action bounds its own request body** (SEC-Store-15). Signature verification requires
   buffering the whole body before anything is known about the caller, on an anonymous endpoint, in a
   service that runs at 0.5 GiB. `[RequestSizeLimit(1_000_000)]`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`) is
   enforced by Kestrel at the transport layer, so an oversized body is rejected before it is
   read rather than after.
2. **The auto-minted signing secret is shared across replicas** (SEC-Store-35).
   `SharedCacheStripeWebhookSecretStore`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs`)
   keeps the secret under `stripe:webhook-signing-secret:` plus the endpoint URL (read, written). Held in one replica's memory, a scaled-out Sales rejected every event
   that landed on a replica which had not minted it. The endpoint URL is part of the key so a public
   URL change does not read a stale secret. The rationale for the cache over the database or Key
   Vault is recorded on the type: the app identity holds only get and list on Key Vault,
   so it cannot write there.
3. **Cancelling a payable order expires the provider session** (SEC-Store-34). `CancelOrderHandler`
   acts only on an order that is `PaymentInitiated` and carries a session id
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs`).
   If the provider says the session is already paid, the cancel is refused with
   `OrderCancellationErrorCodes.PaymentAlreadyCompleted` (constant at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellationErrorCodes.cs`)
   rather than cancelling an order the customer has paid for. Otherwise it expires the hosted session, because a cancelled order whose checkout page stays payable takes money for something
   nothing will fulfil. A failure to read or expire is logged with the manual-refund consequence
   spelled out and does not block the cancel.
4. **Reconciliation sweeps stranded unpaid orders** (SEC-Store-61). Beside the existing class of
   `PaymentInitiated` orders it asks the provider about, the service now takes `PendingPayment` and
   `PaymentFailed` orders older than `StuckAgeMinutes` (default 30, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs`)
   straight to `Cancelled`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`).
   It asks the provider nothing for this class, because a `PendingPayment` order may have no session
   at all. `Cancelled` rather than `PaymentFailed` is deliberate: `PaymentFailed` is retryable, and
   only `Cancelled` is the terminal state the `OrderCancelled` compensation listens on to return the
   committed stock. Checkout commits stock, so without this an abandoned checkout held
   inventory forever and repeating it was a denial-of-service on availability.

## Revision (2026-10-01)
The ingress contract (acceptance-coded status codes, anonymous raw-body endpoint, startup
self-registration with marker-scoped deletion) is unchanged. This revision brings the current-state
sections in line with the code:

1. **The Decision now describes the shared signing secret it already uses.** The bullet that said the
   minted secret is "held in memory" now states that the service first adopts the secret shared for
   the same URL (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`),
   writes a newly minted one to the shared store before the in-process provider, and
   trusts an existing endpoint when either secret is known.
2. **Two trade-offs were restated.** The `Critical` creation log carries only the endpoint id; the raw
   secret goes to stderr alone. The restart loop that re-minted a secret on every
   boot now happens only after the shared entry is lost or expires, or when no distributed cache is
   configured
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs`).
3. **Two handler behaviors are now recorded.** A completed session that `PaymentProof` does not
   confirm as payment of the order is acknowledged and left for an operator, and a second payment
   intent on a `Paid` order is logged for a refund
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
4. **The stranded-unpaid sweep from the 2026-09-07 revision is now a backstop.** Each order arms its
   own `Sales.ExpireUnpaidOrder` internal command at checkout, and the reconciliation class two covers
   only the cases that command cannot
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs`).

All other `path:line` citations in Context, Decision, Rationale and Trade-offs were re-anchored to
the current `PaymentsController`, `IPaymentService`, `StripePaymentService`,
`StripeWebhookRegistrationService`, `DependencyInjection`, the Gateway `appsettings.json`,
`main.bicep`, `GatewayRateLimitingExtensions` and the two test classes.

## Revision (2026-10-06)
The ingress contract is unchanged. Corrections to the current-state sections:

1. **The minted signing secret is never printed.** The Decision and Trade-offs no longer say the raw
   secret goes to stderr (item 2 of the 2026-10-01 revision is superseded on this point). The
   `Critical` creation log names only the endpoint id and tells the operator to reveal the secret in
   the Stripe Dashboard
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`),
   and the type states that the secret is never written to a log or a console stream. The
   stderr trade-off was replaced by the Dashboard step it now costs.
2. **The paid-order short-circuit covers every status past `Paid`.** `Shipped` and `Delivered` are
   acknowledged the same way as `Paid`, including the refund log for a different payment intent
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
   The failure side is narrower: only a `Paid` order on the expiry path logs an anomaly;
   a `Shipped` or `Delivered` one returns the `MarkAsPaymentFailed` refusal as a failure.
3. **The controller test class has a fifth method** that pins the request size limit
   (`PaymentsControllerTests.cs`); the accept-versus-reject mapping is still four methods.
4. **The 2026-09-07 cancel behavior now lives in one helper.** The guard, the
   `PaymentAlreadyCompleted` refusal and the expiry with its failure logs are in
   `CancelOrderHandler.RetirePaymentSessionAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs`:
   refusal, expiry through `PaymentSessionRetirement.RetireAsync`, failure logs).

The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the Trade-offs are
unchanged.

1. The code references in this ADR were re-checked against the source. `StuckAgeMinutes` defaults to 30
   (range `[Range(5, 10080)]`,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs`).

## Revision (2026-10-21)
Re-verified against current source. The ingress contract (acceptance-coded status codes, anonymous
raw-body endpoint, verification before parsing, marker-scoped deletion) is unchanged. Two behaviors
moved since the 2026-10-07 revision, which therefore no longer describes the current state: webhook
verification accepts either candidate secret, and the startup reconcile runs under a distributed lock.

1. **Verification accepts either candidate secret** (M249). The Decision and Rationale no longer say
   `StripePaymentService` prefers the runtime secret over the configured one. It builds the non-empty,
   distinct candidates from the runtime value and then `Stripe:WebhookSecret`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`),
   accepts the signature when either validates, and reports `SecretMissing` only
   when both are empty; the reasoning is a 365-day shared entry outliving an operator's roll or re-create. A
   Rationale bullet and a stale-shared-entry trade-off were added, the
   latter citing the rejection log that now tells the operator to evict the stale cache entry
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`).
2. **The startup reconcile is serialized across replicas** ([ADR-108](108-distributed-lock-primitive.md)).
   `StripeWebhookRegistrationService` takes an `IDistributedLock`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`)
   keyed on the expected URL, with a 2-minute time to live and a 30-second
   wait, re-reads the shared store under the lock, and on a lost race adopts the
   shared secret and leaves Stripe alone. The lock spans replicas only when Redis is
   registered; otherwise it is process-local
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), and
   production Sales is given `ConnectionStrings__redis` (`MMCA.Store/infra/main.bicep`). A
   Decision bullet, a Rationale bullet, a trade-off (including that a replica giving up the wait
   does not read the shared store again) and the ADR-108 entry in Related were added.
3. **The registration tests cover the new contract.** Besides the five deletion-predicate methods,
   three methods pin shared-secret adoption and the lock
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the Trade-offs are
unchanged: verification still tries the runtime then the configured secret and accepts either, the handler's
idempotency and anomaly paths behave as described, Sales keeps the mixed `http` ingress with a TCP-passthrough
gRPC port, and `/Payments` is still exempt from both edge limiters.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the Trade-offs are
unchanged: verification still builds the runtime then the configured candidate, returns `SecretMissing` only
when both are empty and checks the signature before `ParseEvent`; the reconcile lock is still Redis-backed
when a multiplexer is registered; Sales keeps the mixed `http` ingress.

1. The code references in this ADR were re-checked against the source. The `AddMmcaGateway` version-pair
   reasoning still holds: the shared default carries no version pair.

## Revision (2026-11-23)
Re-verified against current source. The ingress contract is unchanged: acceptance-coded status codes with the
same five rejection codes, an anonymous raw-body endpoint, verification before parsing with either candidate
secret accepted, marker-scoped deletion, a minted secret that is shared and never printed, and a reconcile
serialized by the ADR-108 lock. Four behaviors moved (items 1, 2, 4 and 5), item 3 adds one startup check and
corrects an earlier misdescription, and Context, Decision, Rationale, Trade-offs and Related were corrected in
place.

1. **The handler records refunds and disputes.** Besides the two payment transitions and the
   recorded decline, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` are
   routed, found by the stored payment intent, and recorded on the order; an event for no known
   order is acknowledged with a `Warning`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
2. **Registration subscribes six event types and adds missing ones.** `WebhookEventTypes` holds the
   three payment events plus the refund and dispute events
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`),
   and an existing endpoint missing any is updated to the union rather than only warned about; the
   `Warning` now fires only when that update fails.
3. **A live key with no way to verify webhooks refuses to start, and the empty-`SecretKey` text
   was corrected.** The new check is `StripeSettingsValidator` (registered at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs`), which fails a host
   holding a live key whose webhook secret is not usable and whose `WebhookBaseUrl` is empty
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettingsValidator.cs`).
   The earlier Decision text that registration skips with a `Warning` when `SecretKey` is empty,
   and the Related entry that placed this startup path outside the ADR-070 fail-fast contract, were
   wrong rather than outdated: `StripeSettings.SecretKey` is `[Required]`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettings.cs`)
   under `ValidateDataAnnotations().ValidateOnStart()` (`SalesModule.cs`), so an empty value
   already refused to start and that skip was unreachable; the registration service no longer
   carries it (`StripeWebhookRegistrationService.cs`). Only an empty `WebhookBaseUrl` skips.
   A non-empty placeholder `SecretKey` such as the committed `SET-VIA-USER-SECRETS`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`) passes both checks.
4. **Only a `whsec_`-prefixed value counts as a signing secret.** `IsUsableWebhookSecret`
   (`StripeSettings.cs`) filters the verification candidates
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`),
   the registration trust check (`StripeWebhookRegistrationService.cs`) and the stale-config
   check, so the committed placeholder is treated as no secret.
5. **The shared secret is stored protected when the key ring is shared** (ADR-069), plaintext with
   a one-time `Information` line otherwise, and an unreadable entry is treated as absent
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs`).
6. **The test description was corrected.** The controller mapping is two `[Theory]` methods over
   five cases plus a size-limit `[Fact]`, with no case for `ParseFailed` or `SecretMissing`
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs`);
   the deletion predicate is two `[Theory]` methods with six rows, and event-type and usable-secret
   tests were added
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs`).
7. The code references in this ADR were re-checked against the source. `StuckAgeMinutes` defaults to 30
   (range `[Range(5, 10080)]`,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs`),
   and the `SharedCacheStripeWebhookSecretStore` entry keeps its 365-day lifetime.

## Revision (2026-12-06)
Re-verified against current source. The ingress contract is otherwise unchanged: the same five rejection codes
answer 400 and log `Critical`, the endpoint stays anonymous and raw-body, verification still precedes parsing
with either candidate secret accepted, deletion stays marker-scoped, and the reconcile stays under the ADR-108
lock. Two behaviors moved (items 1 and 2), the test description gained the new case (item 3), and Context,
Decision, Rationale and Trade-offs were corrected in place.

1. **A refund or dispute ahead of its order is answered 503.** The Decision sentence that every
   post-acceptance outcome returns 200, and the one that an unmatched refund or dispute is never
   retried, were no longer true. `UnmatchedEvent` fails an event that carries a payment intent and
   was created within `UnmatchedEventRetryWindow` (one hour) with `OrderNotYetKnown`, logging at
   `Information` (the Common Logging decorator adds its failed-command `Warning`, `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs`);
   older events, or ones with no creation time or intent, are still acknowledged with
   a `Warning`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
   The code is defined at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs`,
   and the controller answers it 503 outside `RejectionCodes`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`).
   A Rationale sentence and a trade-off (an hour of non-2xx answers, visible in production only
   through the generic failed-command `Warning`) were added. The Decision also notes that an
   exception thrown after acceptance is not mapped and surfaces as a 5xx (`PaymentsController.cs`).
2. **The Sales service meters `/Payments`.** The trade-off that the rejection-log path is bounded
   only by the caller's sending rate was replaced: `RateLimiting:HubPathPrefixes` lists `/Payments`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json`), so the
   anonymous hub partition meters it, per replica since `Distributed` stays off, on a key
   taken from the connection's remote address (which may be a proxy hop rather than the caller, `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs`), at
   `AnonymousHubPermitLimit` (default 60, `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`; partition at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`),
   and a genuine burst above it draws a 429. The Gateway bypass is unchanged
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`, `Program.cs`).
3. **The controller tests pin the 503.** The two `[Theory]` methods are unchanged (two
   cases; three cases; still none for `ParseFailed` or `SecretMissing`); a new `[Fact]`
   pins the 503 with no `Critical` log
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs`).
4. The code references in this ADR were re-checked against the source. The Context incident dates and delivery
   count no longer appear in `StripeWebhookRegistrationService.cs`; the Context now cites the mechanism remarks.

## Revision (2026-12-08)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the Trade-offs are
unchanged: `/Payments` is still exempt from both edge limiters through `BypassPathPrefixes`
(`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json`), and the runtime secret provider is still a
volatile-backed singleton.

1. The code references in this ADR were re-checked against the source. The trusted-caller branch of
   `ClientIpPartition` also returns no limiter on a bypassed path.

## Revision (2026-12-18)
Re-verified against current source. The acceptance contract is otherwise unchanged: the same five rejection
codes answer 400, the endpoint stays anonymous and raw-body, verification still precedes parsing with either
candidate secret accepted, deletion stays marker-scoped, and the reconcile stays under the ADR-108 lock. Two
behaviors moved (items 1 and 2), the test description was updated (item 3), and Context, Decision, Rationale
and Trade-offs were corrected in place.

1. **A completed checkout is confirmed with Stripe before the order is paid** (STRIDE T-002). After
   the `PaymentProof` check over the event, `PayIfProvenAsync` re-reads the session from Stripe
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`).
   A failed read fails with the new `SessionNotConfirmed`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs`),
   which the controller answers 503 beside `OrderNotYetKnown` through `RedeliveryCodes`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs`),
   so the 2026-12-06 statement that `OrderNotYetKnown` is the one such result no longer holds. A
   session that contradicts the event leaves the order unchanged and logs at `Error`
   (`ProcessPaymentWebhookHandler.cs`). A Rationale bullet and a trade-off (the 503
   has no time window, and paying by webhook needs an outbound Stripe call) were added.
2. **The `Critical` rejection line is bounded** (STRIDE D-001). `WebhookRejectionLogGate` writes at
   most one full line per code per minute on each replica and reports the folded count on the next
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs`, called at
   `PaymentsController.cs`). Every rejection still answers 400. The trade-off that a hostile
   caller can generate `Critical` volume was rewritten: the other lines written for each rejected
   request are not gated (the pipeline's `Warning`, plus a `Warning` for a bad signature or an `Error`
   for a missing secret or an unparseable signed payload, `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`),
   and the hub-partition meter is what bounds them. The Decision also states which codes the log alert
   matches and the flag that provisions it (`MMCA.Store/infra/main.bicep`).
3. **The controller tests cover both changes.** Three `[Theory]` methods pin the 200, 400 and 503
   outcomes over seven cases, and four `[Fact]` methods pin the one-line `Warning`, the rejection
   flood, the per-code lines and the size limit
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs`).
4. The code references in this ADR were re-checked against the source. The anonymous hub partition
   is in its own partial file,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`.

## Revision (2026-12-24)
The ingress contract is unchanged: the rejection and redelivery codes, the anonymous raw-body endpoint,
the re-read from Stripe before an order is paid, and the startup registration. Two things changed behind
it, and the Decision, Rationale and Trade-offs are corrected in place.

1. **The payment rules live in one service.** The webhook, the direct verify, the checkout resume and
   the reconciliation sweep each applied them, so they could drift. `OrderPaymentRecorder`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/OrderPaymentRecorder.cs`)
   now holds them for all four, with the save. The webhook handler keeps the event routing, the
   order lookup, both proof checks and the refund and dispute handling.
2. **An expired session for a shipped or delivered order is acknowledged.** The guard covered only
   `Paid`, so such an event reached a transition the order refuses and came back as a failure. The
   recorder now logs a `Warning` and leaves any paid, shipped or delivered order unchanged
   (`OrderPaymentRecorder.cs`). Stripe sees 200 either way.

## Revision (2027-01-01)
Re-verified against current source. The acceptance contract is otherwise unchanged: the same five
rejection codes answer 400, the same two redelivery codes answer 503, an order is paid only after the
session is re-read from Stripe, deletion stays marker-scoped, and the reconcile stays under the ADR-108
lock. Three behaviors are newly recorded (items 1 to 3), one description was wrong (item 4), and the Decision,
Rationale and Trade-offs are corrected in place.

1. **A completed checkout that matches no order is redelivered while recent.**
   `UnmatchedCompletedSession`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`)
   fails it with `OrderNotYetKnown` for one hour after the event's creation, so the endpoint answers
   503. Before, it was acknowledged at once. Past the window it is acknowledged, and a paid one is
   raised for review.
2. **A payment that needs a person raises an alert.** The lines that report money the store cannot
   match to its order share `PaymentReview.Phrase`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/PaymentReview.cs`),
   and `paymentReviewAlert` (`MMCA.Store/infra/main.bicep`) fires on them. For an
   order still awaiting payment, a completed session that took no money logs a plain `Warning`
   instead, outside the alert.
3. **A plain-text shared secret is refused on a host with the shared key ring.**
   `SharedCacheStripeWebhookSecretStore`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs`)
   treats it as absent with a `Warning`.
4. **Stale cleanup is isolated only for errors Stripe returns.** The earlier text said a failed delete
   never aborts the reconcile. A network fault or a timeout does abort it, until the next start
   (`RemoveStaleEndpointsAsync` and `ExecuteAsync` in
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`).
   A trade-off records it.
5. **The cancel rule of the 2026-09-07 and 2026-10-06 revisions lives in a shared helper.**
   `OrderCancellation.RetirePaymentSessionAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellation.cs`)
   holds the guard, the `PaymentAlreadyCompleted` refusal and the session expiry, and both
   `CancelOrderHandler` and `GuestCancelOrderHandler` go through it.
6. **The Rationale no longer blames the log level alone** for the webhook outage going unnoticed: the
   service hosts' log lines were not reaching Application Insights either.

## Related
ADR-003 (outbound at-least-once delivery, the other end of the same family), ADR-021 (broker-side
inbound dedup, which never sees a webhook), ADR-017 (client-supplied idempotency keys, which a third
party does not send), ADR-054 (the reconciliation backstop for the order a webhook never completed),
ADR-012 (the Sales mixed-endpoint profile that keeps an HTTP/1.1 surface for this webhook), ADR-069
(the shared key ring that protects the stored signing secret), ADR-070 (the fail-fast configuration
contract the Stripe settings follow: an empty `SecretKey`, or a live key with no way to verify
webhooks, refuses to start, and only an empty `WebhookBaseUrl` still skips registration, for the
local Stripe CLI path; a non-empty placeholder `SecretKey` is not caught at startup), ADR-072 (precedent for recording a single-application decision), ADR-108
(the distributed lock that serializes the startup reconcile across replicas).
