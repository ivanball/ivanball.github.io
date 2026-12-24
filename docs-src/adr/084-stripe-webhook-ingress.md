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
## Context
Four ADRs already cover how a message crosses a boundary in this workspace. ADR-003 decides how an
event leaves a service (outbox, at-least-once). ADR-021 decides how a redelivered broker message is
recognized on the way in (consumer inbox). ADR-017 decides how a retried HTTP client request is
deduped at the inbound edge (`Idempotency-Key`). ADR-054 decides what happens when a message that was
supposed to arrive never does (a reconciliation sweep). None of them decides the case Store Sales
actually runs in production: **an inbound call from a third party we do not control**.

Stripe is that caller, and it fits none of the existing shapes. It cannot authenticate as an
application user (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:16-17`),
so the endpoint has to be anonymous. It does not send an `Idempotency-Key`, so ADR-017 does not apply,
and the endpoint states that exemption in code with `[NonIdempotent(...)]` from
`MMCA.Common.API.Idempotency` (`PaymentsController.cs:73-80`, attribute at
`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/NonIdempotentAttribute.cs:23`): its
justification names both the absent header and why caching a 200 would be wrong here, since the status
code is the retry signal. It does not go through the broker, so ADR-021's inbox never sees it. And it
treats the HTTP status code as a **delivery protocol**, not as an application result: a non-2xx response makes Stripe retry
the event and, if failures persist, disable the endpoint entirely, which silently stops every payment
status update for the whole store.

Two production incidents shaped this, and the source records the mechanism behind each one. Rejections
were logged at `Warning` for weeks while the configured signing secret did not match the live endpoint.
The mechanism is recorded where the rejection is logged: when no candidate secret matches the live
endpoint's, 100% of deliveries answer 400, and at `Warning` nothing would surface it
(`PaymentsController.cs:122-126`). Separately,
between 2026-06-12 and 2026-07-30 a disabled-but-still-present endpoint caused a second endpoint to be
created at the same URL with a brand-new signing secret, invalidating the configured one; 507
deliveries failed in the final week alone. The mechanism is recorded on `IsStaleAutoRegistered`
(`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:265-279`).
Both were failures of the *ingress contract*, not of payment logic.

## Decision
Treat third-party webhook ingress as its own contract with two halves: **an acceptance-coded endpoint**
and **a self-registering, self-provisioning endpoint registration at startup**.

- **One anonymous, raw-body endpoint.** `POST /Payments/webhook` is `[AllowAnonymous]`
  (`PaymentsController.cs:72,81`). The body is read straight off `HttpContext.Request.Body` with S6932
  suppressed, because signature verification needs the unmodified payload and model binding would
  destroy it (`PaymentsController.cs:97-103`); the `Stripe-Signature` header is read alongside it
  (`:102`). The Gateway forwards `/Payments/{**catch-all}` to Sales over plain HTTP/1.1: the route is
  declared in the Gateway's `ReverseProxy` configuration rather than in code
  ([ADR-089](089-gateway-topology-owned-by-configuration.md)), as the `sales-payments` route
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:159-163`) on a `sales` cluster that
  carries no `HttpRequest` block at all, so `Version` and `VersionPolicy` stay unset
  (`appsettings.json:189-193`), unlike `catalog` (`:171-179`) and `identity` (`:180-188`) which pin
  `Version` 2 with `RequestVersionExact` (`:173-174`, `:182-183`); the reasoning is at
  `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:134-143`, which also notes that the shared
  cluster default deliberately carries no version pair so it can never reach the sales cluster and
  downgrade the webhook path. That is why Sales keeps the ADR-012 mixed-endpoint profile: its
  container app's ingress stays `transport: 'http'` for REST plus this webhook
  (`MMCA.Store/infra/main.bicep:2747`), with a TCP-passthrough `additionalPortMappings` entry carrying
  the h2c gRPC port alongside it (`:2754-2760`).
- **The status code encodes ACCEPTED, not PROCESSED.** Five error codes return 400, held in a
  `FrozenSet` named `RejectionCodes`: `SignatureVerificationFailed`, `ParseFailed`, `SecretMissing`,
  `PayloadMissing` and `SignatureMissing` (`PaymentsController.cs:40-47`, defined in
  `PaymentWebhookErrorCodes` at
  `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs:68,71,74,80,86`).
  The last two are **shape rejections raised one stage ahead of the handler**:
  `ProcessPaymentWebhookCommandValidator` refuses a delivery that arrived with no body or no
  `Stripe-Signature` header and tags each rule with the matching code
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookCommandValidator.cs:28-36`),
  so the Validating decorator short-circuits before any verification runs. Shape only is the point:
  authenticity is still decided by the provider signature check, and no validation rule stands in for
  it (`ProcessPaymentWebhookCommandValidator.cs:10-16`). They belong in the rejection set for the same
  reason the parse failures do: nothing was verified, so answering 200 would report a delivery as
  accepted that never was and would suppress the retry a genuinely broken caller still needs. Outside
  the set, a body-less or signature-less delivery gets a silent 200 instead of the 400 the caller has
  to see (`PaymentsController.cs:32-39`).
  Everything past acceptance returns 200, **including an order that cannot be found**, because
  retrying those would fail identically forever (`PaymentsController.cs:56-61,116,146-152`), with
  **two exceptions**, held in a second `FrozenSet` named `RedeliveryCodes` (`:49-54`). An accepted
  refund or dispute event that arrived ahead of its order fails with `OrderNotYetKnown`
  (`IPaymentService.cs:88-96`), and an accepted completed checkout whose session could not be re-read
  from Stripe to confirm the payment fails with `SessionNotConfirmed` (`IPaymentService.cs:98-104`).
  The endpoint answers either **503** so Stripe redelivers it (`PaymentsController.cs:61-65,139-144`,
  declared with `[ProducesResponseType(503)]` at `:94`). Both codes sit outside `RejectionCodes`, so
  neither logs a `Critical` line. These are the coded outcomes: an exception thrown after acceptance
  (a failed `SaveChangesAsync`, for example: the payment saves at `OrderPaymentRecorder.cs:134`, the
  refund and dispute saves at `ProcessPaymentWebhookHandler.cs:220,239`) is
  rethrown by the Logging decorator
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:71-89`)
  and not caught by the action (`PaymentsController.cs:107-109`), so it surfaces as a 5xx that Stripe
  also retries.
- **Verification and parsing are separate steps, so the three provider-side reasons stay distinguishable.**
  `ParseWebhookEvent`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs:292`)
  verifies the signature first (`:319`, `EventUtility.ValidateSignature` at `:613`) and returns
  `SignatureVerificationFailed` when it fails (`:319-329`), then runs `EventUtility.ParseEvent` with
  `throwOnApiVersionMismatch: false`, so an account whose API version rolled ahead of the pinned
  library does not reject a correctly signed event (`:336`). A missing secret is named as its own
  deployment gap rather than reported as a bad signature (`:306-317`). The method's remarks record
  why one combined `ConstructEvent` call is not used: it reports an API-version mismatch or an
  unparseable body as a signature failure (`:275-281`), and the controller names the missing secret
  as the third cause that read the same way (`PaymentsController.cs:111-115`).
- **A rejection logs at `Critical`, at most once per code per minute; the endpoint's own line for
  anything else is a `Warning`.** `LogWebhookRejected` is a source-generated `Critical` message that
  names the code, the message, and the operational consequence
  (`PaymentsController.cs:131-134,156-160`). `Critical` is deliberate: it clears the production
  Azure Monitor log floor (`Logging__OpenTelemetry__LogLevel__Default=Warning`) with room to spare
  (`:127-128`). The line is bounded by the singleton `WebhookRejectionLogGate`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs:22-59`, registered
  at `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/DependencyInjection.cs:52-53`): the first
  rejection with a given code is written in full, later ones with that code inside the one-minute
  `Window` (`WebhookRejectionLogGate.cs:25`) are only counted, and the next full line carries the
  folded count. The gate is per replica and per code, so one cause never hides behind another, and it
  changes only the log: every rejection still answers 400 (`PaymentsController.cs:136`). One line is
  enough for the log alert, which fires on any matching line in an hour
  (`MMCA.Store/infra/main.bicep:966-1011`). It matches only the three `Payment.*` codes (signature
  verification failed, parse failed, secret missing), so a body-less or signature-less delivery
  (`PaymentWebhook.*`) never fires it (`:973-977,996`), and the rule is provisioned only when
  `enableSecuritySignalAlerts` is true (`:980`, default `false` at `:50`).
  A post-acceptance failure logs `Warning` and still returns 200 (`PaymentsController.cs:146-152`).
  The two 503s return before that line, but are not silent: the Common Logging decorator, a standard
  step of the command pipeline Sales boots through `AddMmcaServiceHost`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:54`), logs every failed `Result`
  at `Warning` with its error codes (`LoggingCommandDecorator.cs:46-50,123-124`). Ahead of that, the
  handler logs `OrderNotYetKnown` at `Information`, and for `SessionNotConfirmed` the failed Stripe
  read itself logs at `Error` (`StripePaymentService.cs:171-181,646-650`).
- **Processing idempotency lives in the handler, not in the transport.** The handler routes six event
  types (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:11-29,37-42,66-75`).
  Exactly two move an order through payment: `checkout.session.completed` pays it and
  `checkout.session.expired` fails it, while `payment_intent.payment_failed` is recorded and nothing
  else (`:16-18,78-99`).
  The handler finds the order and decides whether to ask Stripe; whether the order's state may change,
  and the save, belong to `OrderPaymentRecorder`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/OrderPaymentRecorder.cs:24`),
  which the direct verify, the checkout resume and the reconciliation sweep also use
  ([ADR-054](054-saga-compensation-and-reconciliation.md)).
  A completed session for an order whose payment is already decided short-circuits to success before
  Stripe is asked anything (`ProcessPaymentWebhookHandler.cs:109-114`, `OrderPaymentRecorder.IsSettled`
  at `OrderPaymentRecorder.cs:39-61`). An order that is `Paid`, `Shipped` or `Delivered` logs for a refund
  when the event carries a different payment intent than the one stored (`OrderPaymentRecorder.cs:43-52`),
  and a cancelled or failed one logs that the payment may need a refund (`:54-58`). An expired session
  (`RecordSessionEndedAsync`, `:109-125`) leaves an already failed or cancelled order alone
  (`:113-116`), and is logged and ignored for an order that is `Paid`, `Shipped` or `Delivered`
  (`:118-122`). Those three lines are `Warning` messages (`:138-142,147-148`).
  A completed session is not by itself proof of payment: `PayIfProvenAsync`
  (`ProcessPaymentWebhookHandler.cs:126-163`) applies two
  checks before the order is paid. First, unless `PaymentProof.IsPaymentForOrder` confirms from the
  event a paid session for this order's total and currency, the event is acknowledged with success
  and the order is left unchanged for an operator (`:131-138`). Second, the session is **re-read from
  Stripe** through `GetCheckoutSessionStatusAsync`, because the signing secret is all that stands
  behind the event (`:140-144`). A read that fails returns `SessionNotConfirmed`, hence the 503 above
  (`:145-151`). A session Stripe does not report as paid for this order's total and currency is
  acknowledged with the order unchanged, and logged at `Error` because a correctly signed event that
  Stripe contradicts may mean the signing secret leaked; the message tells the operator to rotate it
  (`:153-157,302-305`). The recorder then marks the order paid and saves it (`:159-162`). The payment
  intent stored on the order is the one on the re-read session, falling back to the event's (`:160`).
  The other three record what happened to the money after payment, and find the order by its stored
  payment intent rather than by session (`:271-278`): `charge.refunded` records the refunded total
  through `order.RecordRefund`, a full refund holding the order from shipping (`:21-23,198-223`; a
  refund in a currency other than the order's is acknowledged and logged, not recorded, `:204-210`),
  and `charge.dispute.created` and `charge.dispute.closed` record the dispute through
  `RecordDisputeOpened` and `RecordDisputeClosed`, a won dispute releasing the hold and a lost one
  keeping it (`:23-24,229-242`). A refund or dispute event that matches no order goes through
  `UnmatchedEvent` (`:201-202,232-233,253-269`). While the event carries a payment intent and was
  created no more than `UnmatchedEventRetryWindow` ago (one hour, `:44-55`), it fails with
  `OrderNotYetKnown` and logs at `Information` (`:256-265,315-316`; the pipeline's failed-command
  line adds a `Warning`, see above), so the endpoint answers 503 and
  Stripe redelivers it after `checkout.session.completed` has stored the intent (a dispute can open
  seconds after the charge). Past the window, or with no creation time or no intent, it is
  acknowledged with a `Warning` and never retried (`:267-268,310-311`).
  Unhandled event types return success (`:74`). The command is deliberately **not** `ITransactional`
  (`ProcessPaymentWebhookCommand.cs:8-17`).
- **The provider-side endpoint registers itself at startup.** `StripeWebhookRegistrationService` is a
  `BackgroundService` (`StripeWebhookRegistrationService.cs:47-54`) registered by
  `AddModuleSalesInfrastructure`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/DependencyInjection.cs:52`). It
  skips entirely when `WebhookBaseUrl` is empty, which is the local-development path where the Stripe
  CLI forwards instead (`:102-106`, logged at `Debug`, `:362-363`). It has no `SecretKey` skip: an
  empty `SecretKey` never reaches it, because `StripeSettings.SecretKey` is `[Required]`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettings.cs:24-25`)
  and the settings are bound with `ValidateDataAnnotations().ValidateOnStart()`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs:43-46`), so the host refuses to
  start. `StripeSettingsValidator` (registered at `SalesModule.cs:48-50`) also refuses to start a host
  holding a live key when `Stripe:WebhookSecret` is not a usable signing secret and `WebhookBaseUrl`
  is empty, since no webhook could then ever be verified
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettingsValidator.cs:33-41`).
  The expected URL is `WebhookBaseUrl` plus the constant `/Payments/webhook` (`:56,134`); production
  injects `Stripe__WebhookBaseUrl` as the Gateway FQDN (`main.bicep:2861`), so the registered endpoint
  is the Gateway route above. It subscribes six event types: the three that drive payment plus
  `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` (`:78-91`). An existing
  endpoint missing any of them is updated to the union of what it already has and what is missing,
  which leaves its signing secret unchanged, while a wildcard endpoint is left alone
  (`EnsureEventTypesAsync`, `:330-359`, called at `:193`). The addition logs at `Information`
  (`:353,395-396`); only an update that fails with a `StripeException` logs the `Warning` naming the
  missing types (`:355-358`, declared at `:392-393`).
- **One replica reconciles at a time.** Listing, deleting and creating endpoints is check-then-act on
  Stripe's state, so two replicas booting together with no shared secret could each mint a different
  secret. The reconcile therefore runs under the `IDistributedLock` primitive of
  [ADR-108](108-distributed-lock-primitive.md) (`:37-45,52`), keyed `stripe:webhook-registration:`
  plus the expected URL (`:147-149,248`), with a 2-minute time to live as a crash guard (`:69`) and a
  30-second wait (`:76`). Once the lock is held the shared store is read again, so a replica that
  waited behind a sibling's mint adopts that secret instead of minting another (`:164`). A replica
  that cannot take the lock within the wait reads the shared store once more, logs
  `LogRegistrationNotClaimed` and leaves Stripe alone (`:151-158`, declared at `:378-379`). The lock
  spans replicas only when Redis is present: Common registers `RedisDistributedLock` when an
  `IConnectionMultiplexer` is registered and a process-local `InProcessDistributedLock` otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:107-132`).
  Production Sales is given `ConnectionStrings__redis` (`MMCA.Store/infra/main.bicep:2819`); without
  it, two replicas booting together can still each mint.
- **It deletes only endpoints it created itself.** Every auto-created endpoint carries the description
  prefix `Auto-registered by MMCA` (`:63,225-229`). `IsStaleAutoRegistered` returns `false` for any
  endpoint without that prefix, so an operator-created endpoint is never touched (`:282-286`), and
  `true` for an auto-registered one whose URL no longer matches or whose status is not `enabled`
  (`:288-289`), which is what collapses the disabled same-URL duplicate that caused the 2026 incident
  (`:265-279`). Cleanup is best-effort and per-endpoint isolated: a failed delete is logged and never
  aborts the others or the reconcile (`:174-179,298-323`, per-endpoint `try`/`catch` at `:310-321`).
- **The signing secret is minted once, shared across replicas, and never printed.**
  Before anything else the service adopts a secret already minted for the same URL from the shared
  `IStripeWebhookSecretStore` (`:143`, implemented at `:254-263`). Stripe returns a signing secret
  only at creation time (`:235-241`), so the created value is written first to that shared store
  (`:242`) and then to the singleton `StripeWebhookSecretProvider` (`:243`), a volatile-backed holder
  (`StripeWebhookSecretProvider.cs:17-27`). The shared entry is stored protected under its own Data
  Protection purpose when the host registers `SharedDataProtectionKeyRing`
  ([ADR-069](069-shared-data-protection-key-ring.md)), and as the plain secret otherwise, with one
  `Information` line saying so; an entry this host cannot unprotect is treated as absent with a
  `Warning`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs:37-43,56,135,151-178,180-187`;
  `AddDataProtection` at `DependencyInjection.cs:36`). On every incoming event `StripePaymentService`
  builds its candidate secrets from the runtime value and then the configured `Stripe:WebhookSecret`,
  keeping the distinct ones that are usable signing secrets, meaning non-blank and carrying the
  `whsec_` prefix, so the committed `SET-VIA-USER-SECRETS` placeholder counts as no secret
  (`StripeSettings.cs:62-63`, applied at `StripePaymentService.cs:298-304`), and accepts the signature
  when EITHER candidate validates (`:319`, loop at `:602-624`); `SecretMissing` is returned only when
  no candidate is usable (`:306-317`). The creation is announced at `Critical` with the endpoint id
  only (`StripeWebhookRegistrationService.cs:245,389-390`), and that message tells the operator to
  reveal the endpoint's signing secret in the Stripe Dashboard and save it in `Stripe:WebhookSecret`;
  the secret itself is never written to a log or a console stream (`:21-25,240-241`). When a usable
  secret is *already* configured and a new endpoint still has to be created, a second `Critical`
  states that the configured value is now provably stale (`:214-217,404-405`).
- **An existing enabled endpoint plus a known secret is trusted without validation.** When either the
  adopted shared secret or the configured secret is a usable signing secret (`:190`), that path only
  ensures event types and returns (`:185-195`), and its log deliberately does not say "verified",
  because Stripe never re-reveals a secret and a stale one is undetectable here: it surfaces only as
  the `Critical` rejection on the first delivery (`:368-372`). When the endpoint exists but no usable
  secret is known anywhere, the endpoint is deleted and recreated to obtain a fresh one (`:197-204`).

Adoption is **Store Sales only**. It is the workspace's single inbound third-party webhook, and nothing
in this decision has been generalized into MMCA.Common; recording a single-application pattern as an ADR
follows the ADR-072 precedent (a decision that is ADC-only). The two halves are covered by unit tests
that pin the contract rather than the implementation. The controller's outcome mapping is pinned in
three `[Theory]` methods covering seven cases: the 200 after acceptance whether the handler succeeds
or fails, the 400 for `SignatureVerificationFailed` and both shape rejections, and the 503 with no
`Critical` log for `OrderNotYetKnown` and `SessionNotConfirmed`
(`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs:42-54,63-76,83-99`;
no case pins the 400 for `ParseFailed` or `SecretMissing`). Four `[Fact]` methods pin that a
post-acceptance failure is logged on one line with CR and LF replaced (`:106-123`), that a rejection
flood writes one `Critical` line per code per minute and then reports the folded count (`:130-153`),
that different codes are each logged (`:155-170`), and the action's request size limit (`:193-207`).
The deletion predicate is pinned in two `[Theory]` methods with six rows,
including the operator-created endpoint that must never be stale
(`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs:358-371`).
Three more methods in that class pin the shared-secret and lock contract: the shared secret is adopted
ahead of the configured one (`:147`), a replica that does not acquire the lock makes no Stripe call
(`:185`), and a secret shared by the time the lock is held creates no new endpoint (`:224`). Three pin
the event-type subscription (an existing endpoint gains the refund and dispute events, a wildcard one
is left alone, a new one is created with them: `:258,271,283`), and two pin the usable-secret rule (a
configured placeholder alone mints a fresh secret, a real one is trusted and writes nothing:
`:296,308`).

## Rationale
- **The caller's protocol decides the response vocabulary.** Stripe reads a status code as "keep
  retrying" or "stop", not as "this succeeded" or "this failed". Mapping every application failure to
  400 would be locally honest and globally catastrophic: it costs the endpoint, and with it every
  payment status update. Encoding acceptance is the only mapping that keeps the caller's retry machine
  pointed at the cases a retry can actually fix. The two 503s are the only failed results past
  acceptance coded that way (a thrown exception also surfaces as a 5xx), and both are cases a later
  delivery can fix: a refund or dispute that outran its order is recorded by a later delivery, while
  acknowledging it would lose it for good, since Stripe never sends it again
  (`ProcessPaymentWebhookHandler.cs:44-55`), and a completed checkout that could not be confirmed is
  confirmed once Stripe answers the read (`:140-151`).
- **An order is paid on Stripe's own record, not on the event alone.** The signing secret is all that
  stands behind an event, so anyone holding a leaked one could forge a paid session. Re-reading the
  session through the authenticated API means a forged event pays nothing, and the `Error` it leaves
  behind tells the operator the secret may be compromised
  (`ProcessPaymentWebhookHandler.cs:140-157,302-305`).
- **Three named rejection reasons beat one.** A tampered payload, an unparseable body and a missing
  signing secret need three different responses from a human, and the collapsed version sent on-call
  after the wrong thing (`StripePaymentService.cs:275-281`, `PaymentsController.cs:111-115`).
- **`Critical` is the level this environment can see.** The production log floor is `Warning`
  (`PaymentsController.cs:127-128`), and a total payment-status outage that logs at `Warning` is
  indistinguishable from noise: that is exactly how it went unnoticed for weeks.
- **Self-registration removes a manual step the platform keeps invalidating.** The public URL is a
  Container Apps default domain, so it changes on a region move; a hand-registered endpoint drifts and
  a dead one keeps firing failing-webhook alerts (`StripeWebhookRegistrationService.cs:174-177`).
- **Marker-scoped deletion is what makes automated deletion acceptable.** The service is allowed to
  delete only endpoints it can prove it created, so the worst case of a buggy predicate is a
  re-registration, never the removal of an operator's endpoint (`:277-278,282-286`).
- **The runtime secret provider keeps the very first boot working.** Without it, an auto-created
  endpoint would reject every delivery until a human copied the secret into configuration and
  redeployed (`:235-243`, `StripePaymentService.cs:298-304`).
- **Accepting either candidate secret keeps an operator's roll from breaking delivery.** The shared
  entry outranks configuration only for a secret this service minted, and it lives 365 days, so after
  an operator rolls the signing secret in Stripe or re-creates the endpoint by hand and updates the
  configuration, the adopted value is stale while the configured one is current. Trying both keeps
  deliveries verifying through that window, and widens nothing, since each candidate is a secret this
  deployment trusts (`StripePaymentService.cs:283-289`).
- **The lock makes the shared secret hold under a simultaneous scale-out.** Sharing the minted secret
  only helps a replica that reads it after the mint; two replicas reconciling at once could both mint.
  Serializing the reconcile and re-reading the store under the lock turns the second replica into an
  adopter (`StripeWebhookRegistrationService.cs:37-45,161-164`), provided the lock is the Redis one
  (`DependencyInjection.Caching.cs:107-132`) and the holder publishes within the 30-second wait
  (`StripeWebhookRegistrationService.cs:76`).

## Trade-offs
- **A startup service that writes to a live third-party account.** Booting a Sales replica creates and
  deletes webhook endpoints in the real Stripe account, and updates the event types of an existing one
  (`StripeWebhookRegistrationService.cs:203-204,232-233,313-314,349-352`).
  The blast radius is bounded by the description marker and by the `WebhookBaseUrl` guard
  (`:102-106`), with an empty `SecretKey` refused at startup before the service runs
  (`SalesModule.cs:43-46`), but this is still automated mutation of an external system at boot, and a
  misconfigured `WebhookBaseUrl` registers a wrong endpoint rather than failing. Nor does a
  placeholder key fail fast: the committed `SET-VIA-USER-SECRETS` `SecretKey`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:107`) satisfies `[Required]`,
  and `StripeSettingsValidator` checks only live keys
  (`StripeSettingsValidator.cs:33-37`), so with a `WebhookBaseUrl` set the host starts and the
  registration call fails against Stripe, caught and logged at `Error`
  (`StripeWebhookRegistrationService.cs:112-114,365-366`).
- **A replica that loses the lock race does not reconcile.** It adopts whatever the shared store holds
  and leaves Stripe alone (`:151-158`), so if the holder fails mid-reconcile, the endpoint is checked
  again only on a later start; the 2-minute time to live bounds how long a dead holder blocks the key
  (`:65-69`). Nor does it look at the shared store again: the store is read only during
  registration (`:143,156,164`), and verification reads only the in-process provider and the
  configured value (`StripePaymentService.cs:298-304`). A replica that gives up before the holder
  publishes (the holder outlasts the 30-second wait at `:76`, or crashes) therefore runs on the
  configured value alone until it restarts, answering `SecretMissing` when that value is not a usable
  secret (`StripePaymentService.cs:306-317`) or rejecting signatures when it is stale.
- **Persisting a minted secret takes an operator trip to the Stripe Dashboard.** The secret is never
  written to a log or a console stream, because container stdout and stderr land in Log Analytics
  (`:21-25`); the `Critical` creation log names only the endpoint id and tells the operator to reveal
  that endpoint's secret in the Dashboard (`:389`). Zero-touch provisioning still holds for the
  running deployment through the shared store and the runtime provider: a replica already running
  keeps its in-memory secret (`StripeWebhookSecretProvider.cs:19`), and a restart with no usable
  configured value and no shared entry deletes the endpoint and mints again
  (`StripeWebhookRegistrationService.cs:197-204,232-245`). The lasting gap is a stale configured
  value: until a human saves the revealed value into `Stripe:WebhookSecret`, a restart whose shared
  entry is gone takes the trusted path on that stale value (`:190`) and rejects every delivery.
- **A stale shared entry is tolerated, not evicted.** After an operator rolls the secret or
  re-creates the endpoint by hand, the shared entry can hold a superseded secret for up to its 365-day
  lifetime; verification still succeeds against the configured value because either candidate is
  accepted (`StripePaymentService.cs:283-289,319`). Nothing removes the stale entry automatically: the
  `Critical` rejection log tells the operator that both candidates were tried and to evict the shared
  entry and restart when the configured value is right
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:159`). The
  registration service still adopts the stale shared value as its runtime secret at startup
  (`StripeWebhookRegistrationService.cs:254-263`).
- **200 hides processing failures from Stripe by design.** A post-acceptance failure is invisible in
  the Stripe dashboard's delivery view, so it has to surface through our own telemetry: the `Warning`
  log (`PaymentsController.cs:146-149`) and, for an order left stuck because no webhook ever completed the
  work, the ADR-054 reconciliation sweep (`PaymentReconciliationService`,
  `DependencyInjection.cs:53-55`). The 200 for a post-acceptance failure is itself pinned by test
  (`PaymentsControllerTests.cs:42-54`).
- **A configured secret is trusted, never validated.** A stale `Stripe:WebhookSecret` cannot be
  detected at startup and is discovered only on the first rejected delivery
  (`StripeWebhookRegistrationService.cs:368-372`). This is a
  provider constraint (the secret is never re-revealed), not a choice, but it means startup can log a
  reassuring "endpoint found" line while the deployment is already broken.
- **Losing the shared secret costs one re-mint.** A restart adopts the shared secret and takes the
  trusted path (`StripeWebhookRegistrationService.cs:143,190`), so it does not mint again. The
  no-secret path deletes and recreates the endpoint to mint a fresh one (`:197-204`) only when the
  shared entry is gone: a cache flush or replacement, or the 365-day entry lifetime
  (`SharedCacheStripeWebhookSecretStore.cs:26-35,74`). With no distributed cache configured, the
  in-memory fallback degrades to per-process behavior (`:32-34`), so a restart there mints a new
  secret that supersedes the previous one until a human saves a value into configuration.
- **A refund or dispute ahead of its order is answered non-2xx for up to an hour.** Inside the
  retry window every delivery of such an event is a 503
  (`ProcessPaymentWebhookHandler.cs:55,253-265`, `PaymentsController.cs:139-144`), the kind of
  response that, if failures persist, leads Stripe to disable the endpoint, so the window is kept
  short. The handler's own line is only `Information` (`ProcessPaymentWebhookHandler.cs:315-316`),
  below the production `Warning` floor; what clears that floor on each delivery is the pipeline's
  generic failed-command `Warning`, which names the command and the
  `Order.PaymentEvent.NotYetKnown` code
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:46-50,123-124`),
  and, past the window, the handler's unmatched-event `Warning`
  (`ProcessPaymentWebhookHandler.cs:310-311`).
- **Paying an order by webhook depends on a live Stripe read, and its 503 has no time window.** The
  session re-read is an outbound call inside the webhook request, so while it fails (a Stripe outage,
  an open circuit breaker, a bad API key) every `checkout.session.completed` delivery that passes the
  event check for an order still awaiting payment answers 503
  (`ProcessPaymentWebhookHandler.cs:140-151`). Unlike the refund and dispute case, nothing bounds
  this by the event's age, so a long read failure is the persistent non-2xx that can lead Stripe to
  disable the endpoint. The price is accepted so that an order is never paid on an unconfirmed event;
  the reconciliation sweep is the backstop (`IPaymentService.cs:98-104`), and each failed read is
  visible in production as an `Error` (`StripePaymentService.cs:646-650`).
- **The endpoint is anonymous, internet-reachable and exempt from the edge rate limiter.** Signature
  verification is the only authentication (`StripePaymentService.cs:292-329`); an unsigned or wrongly
  signed request reaches the handler pipeline before it is rejected. The long `Critical` line a
  hostile caller can provoke is capped at one per rejection code per minute on each replica
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs:39-58`), but the
  gate covers only that line. Every rejected request still writes the pipeline's failed-command
  `Warning` (`LoggingCommandDecorator.cs:46-50`), and a request that reaches verification adds an
  ungated line from `StripePaymentService`: a `Warning` for a bad signature
  (`StripePaymentService.cs:323,626-627`), or an `Error` when no usable signing secret exists
  (`:311,632-633`), which any anonymous caller sending a body and a signature header provokes while
  that gap lasts. The `Error` for an unparseable payload (`:405,413,629-630`) is ungated too, but only
  a correctly signed request reaches it. Nothing meters the requests at the Gateway:
  `GatewayRateLimiting.BypassPathPrefixes` lists `/Payments`
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:16-21`), which exempts the whole
  prefix from both edge limiters, the per-client-IP fixed window and the replica-wide concurrency
  ceiling
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs:86,98-107,204-207,252-255,333-334,395-399`).
  The exemption is deliberate and stated where the kit is wired up
  (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:89-96`): a 429 is a non-2xx, so throttling
  Stripe buys the retry storm and the disabled endpoint this whole ADR exists to avoid. The meter
  moved one hop in instead: the Sales service lists `/Payments` in `RateLimiting:HubPathPrefixes`
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:101`, reasoning at `:93-99`),
  so an anonymous request there takes the framework's anonymous hub partition, a fixed window keyed
  by `ClientAddressKey.For(httpContext.Connection.RemoteIpAddress)`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-65,158-168`,
  key at `:59`) at `AnonymousHubPermitLimit`, default 60
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:97`), which
  Sales does not override. The window is per replica: Sales leaves `Distributed` off
  (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:99`, matched by the AppHost
  at `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:389-396`). Whether that address is
  Stripe's (or an attacker's) or a proxy hop is not settled by the code alone: Sales is reached
  through the Gateway and the internal ingress, and the framework's forwarded-headers options clear
  the known proxies but leave `ForwardLimit` at its default of one
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs:42-53`), so the
  partition may in practice be one bucket shared by all webhook traffic. That meter bounds the
  per-request log volume, as the gate above bounds the `Critical` lines, at a price: a genuine
  Stripe burst above the limit draws a 429, the same non-2xx the Gateway exemption avoids, accepted
  because Stripe retries it and `PaymentReconciliationService` backstops any status it never delivers
  (`appsettings.json:96-98`).
- **Single-module adoption.** None of this lives in MMCA.Common, so a second inbound webhook (in this
  or another repo) starts from a copy of `PaymentsController` and `StripeWebhookRegistrationService`
  rather than from a framework contract.

## Revision (2026-09-07)
Four changes from the 2026-09-07 security review. The ingress contract (raw body, signature verified
before parsing, anonymous endpoint) is unchanged.

1. **The webhook action bounds its own request body** (SEC-Store-15). Signature verification requires
   buffering the whole body before anything is known about the caller, on an anonymous endpoint, in a
   service that runs at 0.5 GiB. `[RequestSizeLimit(1_000_000)]`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:76`) is
   enforced by Kestrel at the transport layer (`:72`), so an oversized body is rejected before it is
   read rather than after.
2. **The auto-minted signing secret is shared across replicas** (SEC-Store-35).
   `SharedCacheStripeWebhookSecretStore`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs:37`)
   keeps the secret under `stripe:webhook-signing-secret:` plus the endpoint URL (`:46`, read at
   `:57`, written at `:75`). Held in one replica's memory, a scaled-out Sales rejected every event
   that landed on a replica which had not minted it. The endpoint URL is part of the key so a public
   URL change does not read a stale secret. The rationale for the cache over the database or Key
   Vault is recorded on the type (`:13-19`): the app identity holds only get and list on Key Vault,
   so it cannot write there.
3. **Cancelling a payable order expires the provider session** (SEC-Store-34). `CancelOrderHandler`
   acts only on an order that is `PaymentInitiated` and carries a session id
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs:92`).
   If the provider says the session is already paid, the cancel is refused with
   `OrderCancellationErrorCodes.PaymentAlreadyCompleted` (`:101-105`; constant at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/OrderCancellationErrorCodes.cs:18`)
   rather than cancelling an order the customer has paid for. Otherwise it expires the hosted session
   (`:116`), because a cancelled order whose checkout page stays payable takes money for something
   nothing will fulfil. A failure to read or expire is logged with the manual-refund consequence
   spelled out (`:140`, `:145`) and does not block the cancel.
4. **Reconciliation sweeps stranded unpaid orders** (SEC-Store-61). Beside the existing class of
   `PaymentInitiated` orders it asks the provider about, the service now takes `PendingPayment` and
   `PaymentFailed` orders older than `StuckAgeMinutes` (default 30,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs:42`)
   straight to `Cancelled`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:28-36`).
   It asks the provider nothing for this class, because a `PendingPayment` order may have no session
   at all. `Cancelled` rather than `PaymentFailed` is deliberate: `PaymentFailed` is retryable, and
   only `Cancelled` is the terminal state the `OrderCancelled` compensation listens on to return the
   committed stock (`:37-42`). Checkout commits stock, so without this an abandoned checkout held
   inventory forever and repeating it was a denial-of-service on availability.

## Revision (2026-10-01)
The ingress contract (acceptance-coded status codes, anonymous raw-body endpoint, startup
self-registration with marker-scoped deletion) is unchanged. This revision brings the current-state
sections in line with the code:

1. **The Decision now describes the shared signing secret it already uses.** The bullet that said the
   minted secret is "held in memory" now states that the service first adopts the secret shared for
   the same URL (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:101-106`),
   writes a newly minted one to the shared store before the in-process provider (`:187-188`), and
   trusts an existing endpoint when either secret is known (`:132`).
2. **Two trade-offs were restated.** The `Critical` creation log carries only the endpoint id; the raw
   secret goes to stderr alone (`:190-193,293`). The restart loop that re-minted a secret on every
   boot now happens only after the shared entry is lost or expires, or when no distributed cache is
   configured
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs:25-32,54`).
3. **Two handler behaviors are now recorded.** A completed session that `PaymentProof` does not
   confirm as payment of the order is acknowledged and left for an operator, and a second payment
   intent on a `Paid` order is logged for a refund
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:84-91,100-107,123-133`).
4. **The stranded-unpaid sweep from the 2026-09-07 revision is now a backstop.** Each order arms its
   own `Sales.ExpireUnpaidOrder` internal command at checkout, and the reconciliation class two covers
   only the cases that command cannot
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationService.cs:52-60`).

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
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:205,308`),
   and the type states that the secret is never written to a log or a console stream (`:21-24`). The
   stderr trade-off was replaced by the Dashboard step it now costs.
2. **The paid-order short-circuit covers every status past `Paid`.** `Shipped` and `Delivered` are
   acknowledged the same way as `Paid`, including the refund log for a different payment intent
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:84-92`).
   The failure side is narrower: only a `Paid` order on the expiry path logs an anomaly (`:168-173`);
   a `Shipped` or `Delivered` one returns the `MarkAsPaymentFailed` refusal as a failure (`:175-177`).
3. **The controller test class has a fifth method** that pins the request size limit
   (`PaymentsControllerTests.cs:82-83`); the accept-versus-reject mapping is still four methods.
4. **The 2026-09-07 cancel behavior now lives in one helper.** The guard, the
   `PaymentAlreadyCompleted` refusal and the expiry with its failure logs are in
   `CancelOrderHandler.RetirePaymentSessionAsync`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs:104-140`:
   refusal `:126-132`, expiry through `PaymentSessionRetirement.RetireAsync` at `:116`, failure logs
   `:121,136`).

All `path:line` citations in Status, Context, Decision, Rationale and Trade-offs were re-verified
against current source and re-anchored where they had moved.

## Revision (2026-10-07)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the
Trade-offs are unchanged, and their citations still hold. Only anchors inside the earlier dated
revisions have moved; those revisions stay as written, and the current locations are recorded here.

1. Anchors re-verified against current source:
   - The 2026-09-07 item 3 cancel behavior: the guard is at
     `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/Cancel/CancelOrderHandler.cs:106`
     inside `RetirePaymentSessionAsync` (`:104-140`), the expiry runs through
     `PaymentSessionRetirement.RetireAsync` (`:116`), the `PaymentAlreadyCompleted` refusal is at
     `:126-132`, and the read and expire failure logs are at `:121` and `:136`; the constant is
     still at `OrderCancellationErrorCodes.cs:18`.
   - The 2026-09-07 item 4 default: `StuckAgeMinutes` defaults to 30 at
     `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs:48`
     (range `[Range(5, 10080)]` at `:47`); the class-two description is at
     `PaymentReconciliationService.cs:29-41` and the Cancelled-over-PaymentFailed reasoning at
     `:43-50`.
   - The 2026-10-01 items 1 to 3: in
     `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs`
     the shared-secret adoption is at `:115-120`, the shared-store write and then the provider
     assignment at `:202-203`, the creation log call and declaration at `:205,308-309`, and the
     existing-endpoint trust check at `:146`; in `ProcessPaymentWebhookHandler.cs` the paid
     short-circuit is at `:84-92`, the `PaymentProof` check at `:101-108` and the refund log for a
     different payment intent at `:124-134`.

## Revision (2026-10-21)
Re-verified against current source. The ingress contract (acceptance-coded status codes, anonymous
raw-body endpoint, verification before parsing, marker-scoped deletion) is unchanged. Two behaviors
moved since the 2026-10-07 revision, which therefore no longer describes the current state: webhook
verification accepts either candidate secret, and the startup reconcile runs under a distributed lock.

1. **Verification accepts either candidate secret** (M249). The Decision and Rationale no longer say
   `StripePaymentService` prefers the runtime secret over the configured one. It builds the non-empty,
   distinct candidates from the runtime value and then `Stripe:WebhookSecret`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs:324-330`),
   accepts the signature when either validates (`:345`, `:597-619`), and reports `SecretMissing` only
   when both are empty (`:332`); the reasoning (a 365-day shared entry outliving an operator's roll or
   re-create) is at `:311-317`. A Rationale bullet and a stale-shared-entry trade-off were added, the
   latter citing the rejection log that now tells the operator to evict the stale cache entry
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:125`).
2. **The startup reconcile is serialized across replicas** ([ADR-108](108-distributed-lock-primitive.md)).
   `StripeWebhookRegistrationService` takes an `IDistributedLock`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:52`)
   keyed on the expected URL (`:143-145,248`), with a 2-minute time to live (`:69`) and a 30-second
   wait (`:76`), re-reads the shared store under the lock (`:160`), and on a lost race adopts the
   shared secret and leaves Stripe alone (`:147-155`). The lock spans replicas only when Redis is
   registered; otherwise it is process-local
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:88-101`), and
   production Sales is given `ConnectionStrings__redis` (`MMCA.Store/infra/main.bicep:1903`). A
   Decision bullet, a Rationale bullet, a trade-off (including that a replica giving up the wait
   does not read the shared store again) and the ADR-108 entry in Related were added.
3. **The registration tests cover the new contract.** Besides the five deletion-predicate methods,
   three methods pin shared-secret adoption and the lock
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs:183,221,260`).
4. Anchors re-verified against current source:
   - `main.bicep`: Sales ingress `transport: 'http'` at `MMCA.Store/infra/main.bicep:1833`,
     `additionalPortMappings` at `:1840-1846`, `Stripe__WebhookBaseUrl` at `:1941`.
   - `StripePaymentService.cs`: `ParseWebhookEvent` at `:320`, the collapsed-call note at
     `:303-309`, the missing-secret branch at `:332-343`, the signature-failure return at `:345-355`,
     `ParseEvent` with `throwOnApiVersionMismatch: false` at `:362`.
   - `StripeWebhookRegistrationService.cs`: class at `:47-54`, `WebhookPath` at `:56`, marker at
     `:63`, event types at `:78-83`, skips at `:94-98` and `:100-104`, expected URL at `:130`, first
     adoption at `:139` (implemented at `:254-263`), existing-endpoint trust check at `:186` (block
     `:181-191`), recreate at `:193-200`, stale-configuration `Critical` at `:214-217` (declared at
     `:380-381`), create call at `:232-233`, shared-store write and provider assignment at
     `:242-243`, creation log at `:245` (declared at `:368-369`), `IsStaleAutoRegistered` at
     `:265-289`, `RemoveStaleEndpointsAsync` at `:298-323` (called at `:170-175`), `VerifyEventTypes`
     at `:325-335`, the not-verified log comment at `:347-352`; the Context incident note is at
     `:205-213`.
   - Deletion-predicate tests at `StripeWebhookRegistrationServiceTests.cs:302,310,324,334,347`.

## Revision (2026-10-26)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the
Trade-offs are unchanged: verification still tries the runtime then the configured secret and
accepts either, the handler's idempotency and anomaly paths behave as described, Sales keeps the
mixed `http` ingress with a TCP-passthrough gRPC port, and `/Payments` is still exempt from both edge
limiters. Only anchors moved. They were re-pointed in Context, Decision, Rationale and Trade-offs;
the anchors inside the earlier dated revisions stay as written, and the current locations are
recorded here.

1. Anchors re-verified against current source:
   - `StripePaymentService.cs`
     (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`):
     `ParseWebhookEvent` at `:318`, candidate secrets at `:322-328`, the missing-secret branch at
     `:330-341`, the `TryValidateSignature` call and signature-failure return at `:343-353`,
     `ParseEvent` with `throwOnApiVersionMismatch: false` at `:357-360` (call `:360`), the
     collapsed-call note at `:302-307`, the either-candidate remarks at `:309-315`,
     `TryValidateSignature` at `:595-617` with `EventUtility.ValidateSignature` at `:606`.
   - `ProcessPaymentWebhookHandler.cs`
     (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs`):
     event-type switch at `:39-45` (unhandled default `:44`), declined-attempt handler at `:63-70`,
     paid short-circuit at `:84-88` (comment `:80-83`), refund log call at `:86` and
     `LogIfPaidByAnotherIntent` at `:120-130`, terminal-order anomaly at `:90-95`, `PaymentProof`
     gate at `:97-104`, failed/cancelled skip at `:156-160`, `Paid`-expiry anomaly at `:162-167`,
     `MarkAsPaymentFailed` refusal at `:169-171`, anomaly messages at `:196-197` and `:205-206`.
   - `MMCA.Store/infra/main.bicep`: Sales ingress `transport: 'http'` at `:1839`,
     `additionalPortMappings` at `:1846-1852`, Sales `ConnectionStrings__redis` at `:1909`,
     `Stripe__WebhookBaseUrl` at `:1947`.
   - `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`: edge-kit wiring and the `/Payments`
     exemption rationale at `:85-93` (bypass sentence `:89-91`), the version-pair reasoning at
     `:128-137`.
   - `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`:
     always-bypassed prefixes at `:87-92`, `IsBypassed` (both limiters) at `:94-113`,
     `IsExemptFromLimiters` at `:205-208`, the per-IP no-limiter branch and fixed window at
     `:233-236` and `:246-253`, the concurrency partition at `:271-278`, the chained global limiter
     at `:330-337`; `BypassPathPrefixes` still lists `/Payments` at
     `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:20`.

## Revision (2026-10-28)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the
Trade-offs are unchanged: verification still builds the runtime then the configured candidate,
returns `SecretMissing` only when both are empty and checks the signature before `ParseEvent`; the
reconcile lock is still Redis-backed when a multiplexer is registered; Sales keeps the mixed `http`
ingress. Only anchors moved. They were re-pointed in Decision, Rationale and Trade-offs; the anchors
inside the earlier dated revisions stay as written, and the current locations are recorded here.

1. Anchors re-verified against current source:
   - `StripePaymentService.cs`
     (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs`):
     `ParseWebhookEvent` at `:332`, remarks at `:314-331` (collapsed-call note `:315-321`,
     either-candidate paragraph `:322-330`), candidate secrets at `:336-342`, the missing-secret
     branch at `:344-355`, the `TryValidateSignature` call and signature-failure return at
     `:357-367`, `ParseEvent` with `throwOnApiVersionMismatch: false` at `:371-374` (call `:374`),
     `TryValidateSignature` at `:633-655` with `EventUtility.ValidateSignature` at `:644`; the
     authentication range is `:332-367`.
   - `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/DependencyInjection.cs`:
     `StripeWebhookRegistrationService` registered at `:47`, `PaymentReconciliationService` comment
     and registration at `:48-50`.
   - `MMCA.Store/infra/main.bicep` (inside `salesApp`, `:1821`): ingress `transport: 'http'` at
     `:1840`, `additionalPortMappings` at `:1847-1853`, `ConnectionStrings__redis` at `:1910`,
     `Stripe__WebhookBaseUrl` at `:1948`.
   - `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`: edge-kit comment at `:88-95` (the
     `/Payments` bypass sentence `:92-94`) and the `AddGatewayRateLimiting` call at `:96`; the
     `AddMmcaGateway` version-pair reasoning at `:131-140` (shared default carries no version pair
     `:139-140`).
   - `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`: the
     `IDistributedLock` registration at `:98-118` (comment `:98-103`, Redis branch `:106-113`,
     in-process fallback `:115-117`).

## Revision (2026-11-23)
Re-verified against current source. The ingress contract is unchanged: acceptance-coded status
codes with the same five rejection codes, an anonymous raw-body endpoint, verification before
parsing with either candidate secret accepted, marker-scoped deletion, a minted secret that is
shared and never printed, and a reconcile serialized by the ADR-108 lock. Four behaviors moved
(items 1, 2, 4 and 5), item 3 adds one startup check and corrects an earlier misdescription, and
Context, Decision, Rationale, Trade-offs and Related were corrected or re-anchored in place; the
anchors inside the earlier dated revisions stay as written.

1. **The handler records refunds and disputes.** Besides the two payment transitions and the
   recorded decline, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` are
   routed, found by the stored payment intent, and recorded on the order; an event for no known
   order is acknowledged with a `Warning`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:50-59,194-253,286-290`).
2. **Registration subscribes six event types and adds missing ones.** `WebhookEventTypes` holds the
   three payment events plus the refund and dispute events
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookRegistrationService.cs:83-91`),
   and an existing endpoint missing any is updated to the union rather than only warned about; the
   `Warning` now fires only when that update fails (`:334-363`).
3. **A live key with no way to verify webhooks refuses to start, and the empty-`SecretKey` text
   was corrected.** The new check is `StripeSettingsValidator` (registered at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/SalesModule.cs:58-60`), which fails a host
   holding a live key whose webhook secret is not usable and whose `WebhookBaseUrl` is empty
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettingsValidator.cs:33-41`).
   The earlier Decision text that registration skips with a `Warning` when `SecretKey` is empty,
   and the Related entry that placed this startup path outside the ADR-070 fail-fast contract, were
   wrong rather than outdated: `StripeSettings.SecretKey` is `[Required]`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeSettings.cs:24-25`)
   under `ValidateDataAnnotations().ValidateOnStart()` (`SalesModule.cs:53-56`), so an empty value
   already refused to start and that skip was unreachable; the registration service no longer
   carries it (`StripeWebhookRegistrationService.cs:98-130`). Only an empty `WebhookBaseUrl` skips.
   A non-empty placeholder `SecretKey` such as the committed `SET-VIA-USER-SECRETS`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:105`) passes both checks.
4. **Only a `whsec_`-prefixed value counts as a signing secret.** `IsUsableWebhookSecret`
   (`StripeSettings.cs:62-63`) filters the verification candidates
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs:299-305`),
   the registration trust check (`StripeWebhookRegistrationService.cs:190`) and the stale-config
   check (`:218`), so the committed placeholder is treated as no secret.
5. **The shared secret is stored protected when the key ring is shared** (ADR-069), plaintext with
   a one-time `Information` line otherwise, and an unreadable entry is treated as absent
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/SharedCacheStripeWebhookSecretStore.cs:37-43,57,133,153-183`).
6. **The test description was corrected.** The controller mapping is two `[Theory]` methods over
   five cases plus a size-limit `[Fact]`, with no case for `ParseFailed` or `SecretMissing`
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs:38-50,59-72,80-94`);
   the deletion predicate is two `[Theory]` methods with six rows, and event-type and usable-secret
   tests were added
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.Infrastructure.Tests/Services/StripeWebhookRegistrationServiceTests.cs:258,271,283,296,308,358-371`).
7. Anchors re-verified against current source:
   - The 2026-10-07 item for the 2026-09-07 item 4 default: `StuckAgeMinutes` defaults to 30 at
     `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Reconciliation/PaymentReconciliationSettings.cs:49`
     (range `[Range(5, 10080)]` at `:48`).
   - The 2026-09-07 item 2 store: `SharedCacheStripeWebhookSecretStore` at `:54`, key prefix at
     `:64`, read at `:107`, write at `:127`, the cache-over-database rationale at `:15-24`, the
     365-day lifetime at `:72`.
   - `PaymentWebhookErrorCodes` at
     `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs:58-80`.
   - `StripePaymentService.cs`: `ParseWebhookEvent` at `:293`, remarks at `:275-292`, `ParseEvent`
     at `:337`, `ParseFailed` returns at `:405-415`, `TryValidateSignature` at `:591-613`.
   - `StripeWebhookRegistrationService.cs`: base-URL skip at `:102-106`, expected URL at `:134`,
     first adoption at `:143`, lock at `:147-149` (key `:252`), not-claimed at `:151-158`, re-read at
     `:164`, incident note at `:209-216`, mint block at `:236-247`.
   - `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/DependencyInjection.cs`:
     registration service at `:51`, reconciliation at `:52-54`.
   - `MMCA.Store/infra/main.bicep` (inside `salesApp`, `:2152`): ingress `transport: 'http'` at
     `:2171`, `additionalPortMappings` at `:2178-2184`, `ConnectionStrings__redis` at `:2241`,
     `Stripe__WebhookBaseUrl` at `:2279`.
   - Gateway: routes and clusters at `appsettings.json:152-186`; `Program.cs` edge-kit comment at
     `:89-96` and version-pair reasoning at `:134-143`.
   - `DependencyInjection.Caching.cs`: the `IDistributedLock` registration at `:101-123`.
   - `GatewayRateLimitingExtensions.cs`: always-bypassed prefixes at `:109`, `IsBypassed` at
     `:121-130`, `IsExemptFromLimiters` at `:222-225`, the chained global limiter at `:412-416`.

## Revision (2026-12-06)
Re-verified against current source. The ingress contract is otherwise unchanged: the same five
rejection codes answer 400 and log `Critical`, the endpoint stays anonymous and raw-body,
verification still precedes parsing with either candidate secret accepted, deletion stays
marker-scoped, and the reconcile stays under the ADR-108 lock. Two behaviors moved (items 1 and 2),
the test description gained the new case (item 3), and Context, Decision, Rationale and Trade-offs
were corrected or re-anchored in place; the anchors inside the earlier dated revisions stay as
written.

1. **A refund or dispute ahead of its order is answered 503.** The Decision sentence that every
   post-acceptance outcome returns 200, and the one that an unmatched refund or dispute is never
   retried, were no longer true. `UnmatchedEvent` fails an event that carries a payment intent and
   was created within `UnmatchedEventRetryWindow` (one hour) with `OrderNotYetKnown`, logging at
   `Information` (the Common Logging decorator adds its failed-command `Warning`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Decorators/LoggingCommandDecorator.cs:46-50,123-124`);
   older events, or ones with no creation time or intent, are still acknowledged with
   a `Warning`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:43-54,265-281,326-332`).
   The code is defined at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs:88-96`,
   and the controller answers it 503 outside `RejectionCodes`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:85,124-129`).
   A Rationale sentence and a trade-off (an hour of non-2xx answers, visible in production only
   through the generic failed-command `Warning`) were added. The Decision also notes that an
   exception thrown after acceptance is not mapped and surfaces as a 5xx (`:71-89`,
   `PaymentsController.cs:98-100`).
2. **The Sales service meters `/Payments`.** The trade-off that the rejection-log path is bounded
   only by the caller's sending rate was replaced: `RateLimiting:HubPathPrefixes` lists `/Payments`
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:93-101`), so the
   anonymous hub partition meters it, per replica since `Distributed` stays off (`:99`), on a key
   taken from the connection's remote address (which may be a proxy hop rather than the caller,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/CommonForwardedHeaders.cs:42-53`), at
   `AnonymousHubPermitLimit` (default 60,
   `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:96`;
   partition at
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:88-98,108-118`),
   and a genuine burst above it draws a 429. The Gateway bypass is unchanged
   (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:16-21`, `Program.cs:89-97`).
3. **The controller tests pin the 503.** The two `[Theory]` methods are unchanged (`:38-50`, two
   cases; `:59-72`, three cases; still none for `ParseFailed` or `SecretMissing`); a new `[Fact]`
   pins the 503 with no `Critical` log
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs:78-92`),
   and the size-limit `[Fact]` is at `:100-114`.
4. Anchors re-verified against current source:
   - `PaymentsController.cs`: `[HttpPost]` at `:63`, `[NonIdempotent]` at `:64-71`,
     `[AllowAnonymous]` at `:72`, size-limit reasoning at `:73-81` (Kestrel transport note
     `:78-79`), `[RequestSizeLimit(1_000_000)]` at `:82`, raw body read at `:90-94` (signature
     `:93`), rejection block at `:111-122` inside the failure block `:108-132` (`LogWebhookRejected` call `:120`, declared at
     `:138-142`), the post-acceptance `Warning` at `:131` and `Ok` at `:134`.
   - `PaymentWebhookErrorCodes` (class at `IPaymentService.cs:65`): `:68,71,74,80,86,96`.
   - `ProcessPaymentWebhookHandler.cs`: remarks `:11-29`, constants `:36-41`, switch `:65-74`
     (unhandled default `:73`), decline `:77-98`, paid short-circuit `:112-116`, terminal anomaly
     `:119-123`, `PaymentProof` gate `:128-132`, `LogIfPaidByAnotherIntent` `:148-158`,
     failed/cancelled skip `:185-188`, `Paid`-expiry anomaly `:191-195`, `MarkAsPaymentFailed`
     refusal `:197-199`, `HandleRefundAsync` `:210-235`, `HandleDisputeAsync` `:241-254`,
     find-by-intent `:283-290`.
   - `StripeWebhookRegistrationService.cs`: stale-configuration check `:214-217`, description
     `:225-229`, create and share `:232-245` (shared-store write `:242`, provider `:243`, creation
     log `:245`), lock key `:248`, `AdoptSharedSecretAsync` `:254-263`, `IsStaleAutoRegistered`
     `:280-290` (remarks `:265-279`), `RemoveStaleEndpointsAsync` `:298-323`,
     `EnsureEventTypesAsync` `:330-359`, log declarations `:362-408`. The Context incident dates
     and delivery count no longer appear in this file; the Context now cites the mechanism remarks.
   - `StripePaymentService.cs`: `ParseWebhookEvent` at `:292` (remarks `:274-291`), candidates
     `:298-304`, missing-secret branch `:306-317`, verification `:319-329`, `ParseEvent` at `:336`,
     `TryValidateSignature` at `:602-624` with `EventUtility.ValidateSignature` at `:613`.
   - `SharedCacheStripeWebhookSecretStore.cs`: class at `:56`, key prefix at `:66`, 365-day
     lifetime at `:74`, protect-on-write at `:135`, read path at `:151-178`.
   - `SalesModule.cs`: `StripeSettings` binding at `:43-46`, `StripeSettingsValidator` at `:48-50`.
   - `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/DependencyInjection.cs`:
     registration service at `:52`, reconciliation comment and registration at `:53-55`;
     `AddDataProtection` still at `:36`.
   - `DependencyInjection.Caching.cs`: the `IDistributedLock` registration at `:107-132` (Redis
     branch `:120-127`, in-process fallback `:129-131`).
   - Gateway `appsettings.json`: `sales-payments` at `:159-163`, `catalog` `:171-179`, `identity`
     `:180-188`, `sales` `:189-193`; `Program.cs:134-143` still holds.
   - `MMCA.Store/infra/main.bicep` (inside `salesApp`, `:2676`): ingress `transport: 'http'` at
     `:2700`, `additionalPortMappings` at `:2707-2713`, `ConnectionStrings__redis` at `:2771`,
     `Stripe__WebhookBaseUrl` at `:2813`.
   - `Sales.Service/appsettings.json`: `SecretKey` at `:107`, `WebhookSecret` at `:108`.

## Revision (2026-12-08)
Re-verified against current source. The ingress contract, the Decision, the Rationale and the
Trade-offs are unchanged: `/Payments` is still exempt from both edge limiters through
`BypassPathPrefixes` (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/appsettings.json:20`), and the
runtime secret provider is still a volatile-backed singleton. Only anchors moved. They were
re-pointed in Decision and Trade-offs; the anchors inside the earlier dated revisions stay as
written.

1. Anchors re-verified against current source:
   - `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Gateway/GatewayRateLimitingExtensions.cs`:
     `AlwaysBypassedPrefixes` at `:86`, `IsBypassed` at `:98-107`, `IsExemptFromLimiters` at
     `:204-207`, the `ClientIpPartition` no-limiter branch at `:252-255` (its trusted-caller branch
     also returns no limiter on a bypassed path, `:236-243`), the `ConcurrencyPartition` exemption
     at `:333-334`, the chained `GlobalLimiter` at `:395-399`.
   - `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripeWebhookSecretProvider.cs`:
     class at `:17-27`, volatile `_secret` field at `:19`, `Secret` property at `:22-26`.

## Revision (2026-12-18)
Re-verified against current source. The acceptance contract is otherwise unchanged: the same five
rejection codes answer 400, the endpoint stays anonymous and raw-body, verification still precedes
parsing with either candidate secret accepted, deletion stays marker-scoped, and the reconcile stays
under the ADR-108 lock. Two behaviors moved (items 1 and 2), the test description was updated
(item 3), and Context, Decision, Rationale and Trade-offs were corrected or re-anchored in place; the
anchors inside the earlier dated revisions stay as written.

1. **A completed checkout is confirmed with Stripe before the order is paid** (STRIDE T-002). After
   the `PaymentProof` check over the event, `PayIfProvenAsync` re-reads the session from Stripe
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/UseCases/ProcessPaymentWebhook/ProcessPaymentWebhookHandler.cs:135-174`).
   A failed read fails with the new `SessionNotConfirmed`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Interfaces/IPaymentService.cs:98-104`),
   which the controller answers 503 beside `OrderNotYetKnown` through `RedeliveryCodes`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/Controllers/PaymentsController.cs:49-54,139-144`),
   so the 2026-12-06 statement that `OrderNotYetKnown` is the one such result no longer holds. A
   session that contradicts the event leaves the order unchanged and logs at `Error`
   (`ProcessPaymentWebhookHandler.cs:162-166,354-357`). A Rationale bullet and a trade-off (the 503
   has no time window, and paying by webhook needs an outbound Stripe call) were added.
2. **The `Critical` rejection line is bounded** (STRIDE D-001). `WebhookRejectionLogGate` writes at
   most one full line per code per minute on each replica and reports the folded count on the next
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.API/WebhookRejectionLogGate.cs:22-59`, called at
   `PaymentsController.cs:131-134`). Every rejection still answers 400. The trade-off that a hostile
   caller can generate `Critical` volume was rewritten: the other lines written for each rejected
   request are not gated (the pipeline's `Warning`, plus a `Warning` for a bad signature or an `Error`
   for a missing secret or an unparseable signed payload,
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Payments/Stripe/StripePaymentService.cs:311,323,405,413`),
   and the hub-partition meter is what bounds them. The Decision also states which codes the log alert
   matches and the flag that provisions it (`MMCA.Store/infra/main.bicep:973-980,996`).
3. **The controller tests cover both changes.** Three `[Theory]` methods pin the 200, 400 and 503
   outcomes over seven cases, and four `[Fact]` methods pin the one-line `Warning`, the rejection
   flood, the per-code lines and the size limit
   (`MMCA.Store/Tests/Modules/Sales/MMCA.Store.Sales.API.Tests/Controllers/PaymentsControllerTests.cs:42-54,63-76,83-99,106-123,130-153,155-170,193-207`).
4. Anchors re-verified against current source:
   - `PaymentsController.cs`: `RejectionCodes` at `:40-47` (remarks `:32-39`), action doc at
     `:56-66`, `[HttpPost]` at `:72`, `[NonIdempotent]` at `:73-80`, `[AllowAnonymous]` at `:81`,
     `[RequestSizeLimit(1_000_000)]` at `:91` (reasoning `:82-90`), raw body read at `:97-103`
     (signature `:102`), handler call at `:107-109`, rejection block at `:119-137` inside the failure
     block `:117-150`, the post-acceptance `Warning` at `:146-149`, `Ok` at `:152`,
     `LogWebhookRejected` declared at `:156-160`.
   - `ProcessPaymentWebhookHandler.cs`: `PaymentProof` gate `:140-147`, `LogIfPaidByAnotherIntent`
     `:182-192`, failed/cancelled skip `:218-222`, `Paid`-expiry anomaly `:224-229`,
     `MarkAsPaymentFailed` refusal `:231-233`, `HandleRefundAsync` `:244-269`, `HandleDisputeAsync`
     `:275-288`, `UnmatchedEvent` `:299-315`, find-by-intent `:317-324`, log declarations
     `:345-385`.
   - `MMCA.Store/infra/main.bicep` (inside `salesApp`, `:2723`): ingress `transport: 'http'` at
     `:2747`, `additionalPortMappings` at `:2754-2760`, `ConnectionStrings__redis` at `:2819`,
     `Stripe__WebhookBaseUrl` at `:2861`.
   - `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`: `AddMmcaServiceHost` at `:54`.
   - The anonymous hub partition is in its own partial file,
     `MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs`:
     `AnonymousPartition` at `:53-83` (hub branch `:55-65`, key `:59`), `IsAnonymousHubRequest` at
     `:158-168`, called from `WebApplicationBuilderExtensions.RateLimiting.cs:134-137`.
   - `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`:
     `AnonymousHubPermitLimit` at `:97`.

## Revision (2026-12-24)
The ingress contract is unchanged: the rejection and redelivery codes, the anonymous raw-body endpoint,
the re-read from Stripe before an order is paid, and the startup registration. Two things changed behind
it, and the Decision, Rationale and Trade-offs are corrected in place.

1. **The payment rules live in one service.** The webhook, the direct verify, the checkout resume and
   the reconciliation sweep each applied them, so they could drift. `OrderPaymentRecorder`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Orders/Payments/OrderPaymentRecorder.cs:24`)
   now holds them for all four, with the save (`:134`). The webhook handler keeps the event routing, the
   order lookup, both proof checks and the refund and dispute handling.
2. **An expired session for a shipped or delivered order is acknowledged.** The guard covered only
   `Paid`, so such an event reached a transition the order refuses and came back as a failure. The
   recorder now logs a `Warning` and leaves any paid, shipped or delivered order unchanged
   (`OrderPaymentRecorder.cs:118-122`). Stripe sees 200 either way.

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
