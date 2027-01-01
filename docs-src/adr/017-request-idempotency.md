# ADR-017: HTTP Request Idempotency via Client-Supplied Keys

## Status
Accepted. Revised 2026-08-01: the guard around execute-and-store is now an `IDistributedLock` resolved
from DI (Redis-backed wherever a connection multiplexer is registered, which is every deployed service
host), with the striped semaphore kept only as the no-lock-registered fallback, and body-less 2xx
results (204/`NoContent()`) are cached and replayed as well as `ObjectResult` bodies. See Decision and
Trade-offs. Revised 2026-08-18: the filter is still opt-in, but **the opt-in is no longer silent**. A
`[NonIdempotent(justification)]` attribute joins `[Idempotent]`, and a fitness gate
(`IdempotencyConventionTestsBase`) fails any `[HttpPost]` action that declares neither, so the last
Trade-off below ("an action that should be idempotent but is missing `[Idempotent]` gets no
protection") becomes a declared decision rather than an oversight. The shared auth controllers declare
their intent both ways. See the Revision (2026-08-18) at the end. Revised 2026-10-01 (keys are bound
to the request body with a 422 on reuse, replays carry `Location` and `ETag`, and lock or cache faults
fail open; see Revision below). Revised 2026-10-07: the shared `[Idempotent]` inventory is
corrected (email confirmation, entity create and update, notifications and legal acceptance carry
it too, not only the password-reset pair) and the shared admin lock/unlock POSTs are recorded as
declared by each consumer override rather than by the base. Revised 2026-10-21: anchors refreshed
after the shared auth, entity-create and user-admin controller declarations moved; no content change.
Revised 2026-10-28: the 2026-08-18 statement that register is `[Idempotent]` is recorded as
superseded since 2026-10-01 (every POST on `AuthControllerBase` and `OAuthControllerBase` is
`[NonIdempotent]`; the shared auth `[Idempotent]` actions live in the password-reset and
email-confirmation bases, so "both ways" holds across the shared auth bases rather than within one).
Revised 2026-11-23: the shared admin lock, unlock and view-as POSTs are now declared
`[NonIdempotent]` by `UsersAdminControllerBase` itself and inherited by both consumers, which no longer
override them (the 2026-10-07 statement that each consumer override declares them is recorded as
superseded); the auth POST inventory adds `revoke/current` and `view-as/end`, and anchors are
refreshed. Revised 2026-12-03 (MMCA.Common v1.331.0): the stored record also binds the concrete path
and query, so a key reused against another resource behind the same route template gets the same
422, and the 30-second lock lease is recorded as not renewed; see Revision (2026-12-03).
Revised 2026-12-06: the shared `[Idempotent]` inventory adds the machine-client promote and revoke,
sign-in-link and webhook-subscription disable and enable POSTs, the shared `[NonIdempotent]`
inventory adds the machine-client, machine-token, passkey, sign-in-link redeem, two-factor and
webhook-subscription secret POSTs, and anchors are refreshed; see Revision (2026-12-06).
Revised 2026-12-23 (MMCA.Common v1.352.0): while Redis is disconnected a lock attempt fails at once instead
of after the client timeout, and the filter fails open as before; see Revision (2026-12-23).
Revised 2026-12-24 (MMCA.Common v1.353.0): the 409 for a request still running names itself with an error
code and a header, so a client can tell it from a real conflict; see Revision (2026-12-24).
Revised 2027-01-01: the gate also covers every PUT with `[SupportsIfMatch]`, and a successful keyed
`ObjectResult` answer with a value is JSON (both since MMCA.Common v1.357.0, see Revision
(2026-12-26)); the shared `[Idempotent]` inventory adds the removed-entity restore POST and the shared
`[NonIdempotent]` inventory adds the admin two-factor removal POST; see Revision (2027-01-01).

## Context
Write endpoints (POST / PUT / PATCH) are exposed to **client retries and double-submits**: a flaky
network, an impatient user double-clicking, or a resilience pipeline re-issuing a request can cause the
same logical operation to execute twice (e.g. two orders, two payments). The `Result` pattern (ADR-013)
and domain invariants stop *invalid* states, but they do not stop a *valid* operation from being applied
twice when the second call is a genuine duplicate of the first.

This is a different concern from the **handler idempotency** of ADR-003: that is about domain-event
*consumers* tolerating at-least-once delivery from the outbox. ADR-017 is about the **inbound HTTP edge**
deduplicating *client* requests before the use case runs at all.

## Decision
Provide opt-in, client-driven request idempotency as an MVC action filter in `MMCA.Common.API`.

- **Opt-in per action.** `[Idempotent]` (`IdempotentAttribute`, a `ServiceFilterAttribute` resolving
  `IdempotencyFilter` from DI) marks an action. Nothing is deduplicated unless the action declares it.
- **Client supplies the key.** The caller sends an `Idempotency-Key` header. If the header is absent or
  blank, the action runs normally with **no** deduplication: the key is the client's assertion that "two
  requests with this key are the same operation."
- **The key is scoped to the caller and the endpoint, not taken bare.** The cache key is
  `idempotency:{SHA-256(subject | method | route template | client key)}`, where the subject is the
  caller's user id from `FindUserIdValue()` (the `sub` claim, falling back to
  `ClaimTypes.NameIdentifier`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`) or,
  unauthenticated, `anon:{remote address}` (`anon:unknown` when there is no address, `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`). Keying on the bare
  client-supplied value made the key space global: two callers who happened to choose the same value
  shared an entry, so one user's serialized response body was replayed to another, and because
  services can share a single cache instance the collision also reached across endpoints and across
  services. Hashing keeps the stored key bounded regardless of what the client sends.
- **Cache-backed replay.** The first response (status code + serialized body) is stored via
  `ICacheService` for a bounded window (default 24h, configurable via
  `IdempotencySettings.CacheExpirationHours`). `ICacheService` resolves to the distributed (Redis) store
  when the host wires one and otherwise to an in-process memory cache (ADR-026), so cross-instance /
  cross-restart replay holds only when a distributed backing is configured. A later request with the same
  key replays the cached response and adds an `X-Idempotent-Replay: true` header so clients can tell a
  replay from a fresh execution. The replay also re-emits the stored `Location` and `ETag` headers
  (`IdempotencyFilter.cs`, fields at `IdempotencyRecord.cs`); `Location` is resolved
  for `Created`, `CreatedAtRoute` and `CreatedAtAction` results (`IdempotencyFilter.cs`).
- **The key is bound to the request body and the concrete request target.** Every record carries a
  SHA-256 `RequestBodyHash` and a SHA-256 `RequestTargetHash` of the path plus query string exactly as
  received (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs`, computed at `IdempotencyFilter.cs`). The cache key holds only the route
  template, so the target hash is what tells `PUT /orders/1` from `PUT /orders/2`. A request reusing a
  key with a different body, or against a different target, is not replayed: it gets **422** with an
  "Idempotency-Key reuse" `ProblemDetails` (body check `IdempotencyFilter.cs`, target check; results `IdempotencyFilter.Refusals.cs`), a status distinct from the in-flight 409 because the
  client must pick a new key rather than retry. Each refusal increments `idempotency.conflict` tagged
  `kind=body_mismatch` or `kind=target_mismatch` (`IdempotencyMetrics.cs`).
- **The lock spans execute-and-store, and it is an `IDistributedLock` when one is registered.** The
  filter takes a fast-path cache read (no lock), then holds a lock across the re-check, the action, and
  the store, so a duplicate cannot slip in between the action finishing and its response reaching the
  cache. The lock is whatever `IDistributedLock` DI resolves, and `AddInfrastructure` -> `AddCaching`
  registers one unconditionally: `RedisDistributedLock` when an `IConnectionMultiplexer` is present,
  the process-local `InProcessDistributedLock` (which warns once that it is degraded) otherwise. The
  Redis lock is the single-instance `SET key token NX PX ttl` acquire with a compare-and-delete release
  script, held for a 30s time-to-live with a 5s wait for the current holder
  (`IdempotencyFilter.cs`). The lease is not renewed: an action that runs longer than 30s
  is no longer exclusive for the rest of its run, so a duplicate arriving after the lease lapses
  executes too (`IdempotentAttribute.cs`). Idempotent actions are expected to be short. A duplicate that cannot
  acquire within that wait, and finds nothing cached when it gives up, gets **409 Conflict** with a
  retry-with-the-same-key `ProblemDetails`: the original is still running somewhere, so executing would
  be the double write this filter exists to prevent (`IdempotencyFilter.cs`). That 409 carries the
  error code `Idempotency.RequestInFlight` and the header `X-Idempotency-Status: in-flight`
  (`IdempotencyFilter.Refusals.cs`), because it is the one 409 a client answers by sending the same
  request again.
- **Infrastructure faults fail open.** When the lock backend throws, the action runs without the lock
  (`IdempotencyFilter.cs`); a cache read fault counts as a miss and a store fault
  is logged and swallowed. Each increments the `idempotency.degraded` counter
  (`IdempotencyMetrics.cs`, `RecordDegraded`).
- **The striped semaphore is the fallback for a host that registers no lock.** Without an
  `IDistributedLock` the filter serializes on a striped `SemaphoreSlim` (`KeyedSemaphoreStripe`, the
  same double-check pattern), which is correct for a single replica and for tests. Striping is
  deliberate: a dictionary of one semaphore per key forces a choice between two defects, since removing
  the entry when the last holder releases lets a caller wait on a semaphore no longer in the table while
  a second creates a fresh one (both then execute, defeating the lock), and never removing it lets a
  caller-supplied key grow the table without bound. A fixed stripe width has neither problem.
- **Only cache deterministic success shapes.** A **2xx** response is cached when it is representable as
  a status code plus an optional JSON body: an `ObjectResult` (200/201/202 with a payload), or a
  body-less `StatusCodeResult` such as the 204 from `NoContent()`, which is stored with an empty body
  and replayed as a bare status code rather than as JSON with no content. Redirects, file results, and
  failures are not replayed. Caching a failure would replay it for the whole retention window, so a
  client retrying the same key after a transient 500 would keep receiving that 500 for 24 hours instead
  of the retry actually executing. The body-less case was originally skipped, which left every command
  answering `NoContent()` with nothing stored at all: the writes most likely to be retried were the ones
  idempotency did not actually cover.

## Rationale
- **Safety at the edge, not in every handler.** Deduplication lives in one filter, so a handler stays a
  thin use case (ADR-014) and does not grow ad-hoc "did I already do this?" checks.
- **Client owns the identity of an operation.** Only the caller knows that a retry is the *same*
  operation; a server-generated key cannot distinguish a retry from a legitimately-similar new request.
- **Distributed-cache backing (when configured)** makes replays work across instances and across a
  service restart within the window, matching the database-per-service / multi-host deployment (ADR-006,
  ADR-008); with the in-memory fallback (ADR-026) the replay is per-instance and lost on restart.
- **Invariant-friendly default.** Absent header ⇒ no behavior change, so adding `[Idempotent]` is a safe,
  additive annotation.

## Trade-offs
- **Cross-instance mutual exclusion follows Redis, so it is a deployment property, not a guarantee.**
  Every ADC and Store service host registers a Redis `IConnectionMultiplexer` when a `redis` connection
  string is present, and the Azure templates inject one into every service container, so the deployed
  lock is the Redis one and two simultaneous duplicates landing on *different* replicas are genuinely
  serialized. A host with no multiplexer (Helpdesk, a single-replica local run, tests) falls back to the
  process-local lock or the striped semaphore, and there duplicates on different instances can both miss
  the cache and execute, with a configured distributed cache making the *replay* consistent afterward
  but not providing mutual exclusion. Even with Redis the lock is best-effort by design (one instance,
  not Redlock, and a section that outruns the 30s time-to-live is no longer exclusive for the remainder),
  so for exactly-once the operation itself should still be naturally idempotent or guarded by a unique
  constraint.
- **Bounded window.** Replays only work within the retention window (default 24h); a duplicate after
  expiry re-executes.
- **Response-shape coupling.** Only a 2xx `ObjectResult` or a body-less 2xx `StatusCodeResult` is cached,
  and the cached body is the serialized value, so an endpoint whose response depends on per-request state
  (other than the body) will replay the original, not a freshly-computed response. Of the response
  headers, only `Location` and `ETag` are part of the record (`IdempotencyRecord.cs`); any other
  header the original wrote is not replayed.
- **A lock or cache outage removes the guard rather than the endpoint.** Failing open
  (`IdempotencyFilter.cs`) keeps writes available when Redis is down, at the price that
  duplicates arriving during the outage are not serialized; `idempotency.degraded` is the signal that
  this is happening.
- **A key is only ever replayed to the caller that produced it.** Scoping to the subject means a
  client that retries under a different identity (a rotated anonymous address, or a token exchange
  between the first attempt and the retry) misses the cache and re-executes. That is the correct
  trade against replaying one caller's response to another.
- **Opt-in.** An action that should be idempotent but is missing `[Idempotent]` gets no protection: the
  same audit-the-inventory caveat as ADR-005's `IAnonymizable`.

## Revision (2026-08-18)
The last Trade-off above is the one this revision addresses, and it does so by changing what is
required. **Nothing here makes an endpoint idempotent.** What it requires is that every `[HttpPost]`
action *declare which it is*, so the absence of `[Idempotent]` stops being indistinguishable from
having forgotten it.

### `[NonIdempotent]` is the other half of the annotation
`NonIdempotentAttribute`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/NonIdempotentAttribute.cs`, `[AttributeUsage(AttributeTargets.Method)]`) takes a `justification` as its only constructor
argument and exposes it as `Justification`. It is inert at runtime: it changes no behavior,
registers no filter, and exists only to be read by the gate below and by whoever is looking at the
action. The justification is positionally required by the compiler and **not otherwise validated**, so
`[NonIdempotent("")]` compiles and passes.

### The gate: every POST declares an intent
`ArchitectureRules.PostActionsDeclareIdempotencyIntent`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Idempotency.cs`)
flags any action carrying `[HttpPost]` that has neither `[Idempotent]` nor `[NonIdempotent]`. Consumers inherit it through `IdempotencyConventionTestsBase`
(`.../Bases/Cqrs/IdempotencyConventionTestsBase.cs`), whose single `[Fact]`
`PostActions_ShouldDeclare_IdempotencyIntent` is the whole body, in the ADR-015 pattern.

Three scope facts matter for reading a green result correctly. The lookup is **inherit-aware**
(`GetCustomAttributes(inherit: true)`), so a consumer overriding a shared controller action
inherits the base's declaration rather than silently losing it, which is the same question ADR-019 had
to settle empirically for `[EnableRateLimiting]`. Only **concrete** classes are scanned, so an
abstract base's declaration is checked where it is used rather than twice. And both the HTTP verb and
the two markers are matched by attribute **simple name**, which keeps the rule free of a
reference to `MMCA.Common.API` and means a differently-named lookalike attribute does not count.

### The shared auth controllers declare both ways, and the split is the interesting part
`AuthControllerBase` marks register `[Idempotent]`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`), which is
the canonical double-submit: a user pressing the button twice should get one account and one response.
Login, refresh and revoke (with the per-session revoke) are `[NonIdempotent]`, as is the OAuth code exchange
(`.../Controllers/OAuthControllerBase.cs`). Token issuance must never be replay-cached,
and the sharpest case is refresh: [ADR-050](050-jwt-refresh-token-rotation.md) rotates the stored
refresh token on every use, so a cached replay would hand a client a token pair that has already been
rotated away and revoked, turning this filter's safety feature into an authentication failure. The
OAuth `complete` action is a `[HttpGet]` (`OAuthControllerBase.cs`) and is therefore outside the
gate's scope rather than unmarked.

### The no-op-without-a-key contract is now pinned by tests
The Decision has always said an absent or blank `Idempotency-Key` means the action runs normally. That
is now asserted rather than asserted-about: the filter returns `next()` untouched at the action stage
with no key (`.../Idempotency/IdempotencyFilter.cs`), only enables request buffering when a key
is present, and treats blank as absent, with
`Tests/Presentation/MMCA.Common.API.Tests/Idempotency/IdempotencyFilterPassthroughTests.cs`
and covering the missing-header, blank-header and unbuffered-body cases. That matters because it
is the premise of adopting `[Idempotent]` widely: annotating an existing endpoint cannot change what an
existing client sees, since a client that sends no key is guaranteed the old path.

### What this revision costs
- **The gate covers POST and conditional PUT.** A `PATCH`, or a `PUT` without `[SupportsIfMatch]`, gets no
  prompting (`ArchitectureRules.Idempotency.cs`; the PUT rule since the Revision 2026-12-26).
- **A justification is required to exist, not to be a reason.** `[NonIdempotent("")]` satisfies the
  compiler and the rule. The gate raises the cost of not thinking from zero to one string.
- **Declared intent is not verified intent.** An action marked `[NonIdempotent]` because someone did
  not want to reason about caching is indistinguishable to the gate from one marked after analysis.
  What is bought is a reviewable diff at the moment of the decision, which is the same trade
  ADR-015's public-API baselines make.
- **Adoption is per repo, like every other fitness base.** A consumer that never subclasses
  `IdempotencyConventionTestsBase` gets exactly the previous posture.

## Revision (2026-10-01)
The Decision and Trade-offs are corrected to the filter as it runs today. Four statements had drifted.
The cache-key subject is `FindUserIdValue()` (`sub`, then `ClaimTypes.NameIdentifier`, `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs`), not a
`user_id` claim, with `anon:unknown` when there is no remote address
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs`). A key
is bound to a SHA-256 of the request body (`IdempotencyRecord.cs`), and reuse with a different body
is refused with 422 instead of replayed (`IdempotencyFilter.cs`), which is why the
resource stage buffers the body when a key is present. Replays re-emit `Location` and `ETag`
(`IdempotencyRecord.cs`, `IdempotencyFilter.cs`), so the earlier "a replayed
201 does not carry the original `Location`" no longer holds. Lock, cache-read and cache-store faults
fail open and increment `idempotency.degraded` (`IdempotencyFilter.cs`), which qualifies the mutual-exclusion Trade-off.

The shared auth split described in the Revision (2026-08-18) has also moved: register is now `[NonIdempotent]`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`; a retry hits the
email-exists 409 rather than a replayed token pair), so every POST on `AuthControllerBase` and
`OAuthControllerBase` is `[NonIdempotent]`, and the shared `[Idempotent]` actions are forgot-password and
reset-password (`.../Controllers/PasswordResetAuthControllerBase.cs`). The OAuth exchange and `complete` are
in `OAuthControllerBase.cs`; the filter's buffering guard and `ReadIdempotencyKey` are in
`IdempotencyFilter.cs`; the gate's simple-name remark is in `ArchitectureRules.Idempotency.cs`. That earlier
section is left as written.

## Revision (2026-10-06)
- No content change. The per-session revoke (`[HttpPost("revoke/{sessionId:guid}")]` plus `[NonIdempotent]`)
  is at `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`, and the OAuth
  exchange and `complete` are in `.../Controllers/OAuthControllerBase.cs`. The exchange is still the only
  `[HttpPost]` on `OAuthControllerBase`, so every POST on the shared auth controllers remains
  `[NonIdempotent]` (register, login, refresh and revoke at `AuthControllerBase.cs`), and the 2026-08-18
  statement that register is `[Idempotent]` stays superseded by the Revision (2026-10-01).
- Anchors in Status, Context, Decision, Rationale and Trade-offs were re-verified against current source
  and are unchanged.

## Revision (2026-10-07)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged and every citation in
them still lands on the code it names. What needs correcting is the inventory of shared declarations recorded
in the earlier Revisions (incomplete when written, and since extended). Those sections are left as written.

1. **The shared `[Idempotent]` actions are more than the password-reset pair.** The Revision
   (2026-10-01) lists forgot-password and reset-password
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs`, both still exact) as the shared `[Idempotent]` actions. The shared
   `EmailConfirmationControllerBase` (ADR-116) also marks send-email-confirmation and confirm-email
   `[Idempotent]` (`.../Controllers/EmailConfirmationControllerBase.cs`). Outside
   auth, the shared bases declare it on the entity create POST
   (`.../Controllers/AggregateRootEntityControllerBase.cs`), the entity update PUT
   (`.../Controllers/CrudEntityControllerBase.cs`) and the legal-acceptance POST
   (`.../Controllers/Legal/LegalAcceptanceControllerBase.cs`), and the shipped concrete
   `NotificationsController` (`.../Controllers/Notifications/NotificationsController.cs`) declares
   it on its POST. Every POST on
   `AuthControllerBase` and `OAuthControllerBase` remains `[NonIdempotent]`.
2. **Not every shared base declares its POSTs.** `UsersAdminControllerBase` carries neither marker
   on its lock and unlock POSTs
   (`.../Controllers/Administration/UsersAdminControllerBase.cs`). The gate still holds,
   because it scans concrete classes only and both consumers override the two actions with
   `[NonIdempotent]` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersAdminController.cs`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs`), but a new consumer of that base has to supply the declaration itself rather than inherit it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and the inventory
recorded in the Revision (2026-10-07) still holds in substance: every POST on `AuthControllerBase` is
`[NonIdempotent]`, the shared bases listed there declare `[Idempotent]`, `UsersAdminControllerBase` still
carries neither marker on lock and unlock, and both consumers still override those two actions with
`[NonIdempotent]`. That section is left as written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and the Revision
(2026-10-21) still holds. What moved is how the Status reads: its 2026-08-18 sentence ("the shared auth
controllers declare their intent both ways") pointed at a register/token split inside `AuthControllerBase`
that no longer exists, and the 2026-10-01 Status summary did not say so. The sentence stays true only read
across the shared auth bases, and the Status now carries that reading in its 2026-10-28 clause. The earlier
sections are left as written.

1. **Register is `[NonIdempotent]`; "both ways" now holds across four of the shared auth bases,
   not within one.**
   Every POST on `AuthControllerBase` is `[NonIdempotent]`: login, register, refresh, revoke and the
   per-session revoke
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`), as is the only POST on `OAuthControllerBase`, the
   code exchange (`.../Controllers/OAuthControllerBase.cs`). The shared auth `[Idempotent]`
   actions are forgot-password and reset-password
   (`.../Controllers/PasswordResetAuthControllerBase.cs`) and
   send-email-confirmation and confirm-email
   (`.../Controllers/EmailConfirmationControllerBase.cs`). The fifth shared auth
   base, `UserAccountAuthControllerBase`, declares no POST at all (its write verbs are the `[HttpPut]`
   password and preferences actions at `.../Controllers/UserAccountAuthControllerBase.cs`), so it is outside the gate's scope. The Revision
   (2026-08-18) claim that register is `[Idempotent]` has been superseded since the Revision
   (2026-10-01).
2. OAuth `complete` is the `[HttpGet]` in `OAuthControllerBase.cs`; `idempotency.degraded` is in
   `IdempotencyMetrics.cs` and the record's `ETag` in `IdempotencyRecord.cs`.

## Revision (2026-11-23)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and every POST on
`AuthControllerBase` and `OAuthControllerBase` is still `[NonIdempotent]`. What moved is the user-admin
declaration: `UsersAdminControllerBase` now declares its own POSTs, so the Revision (2026-10-07) item 2 and
the Revision (2026-10-21) consumer-override reading no longer hold, and the Revision (2026-10-28) statement
that the 2026-10-21 reading still holds is stale. The earlier sections are left as written.

1. **The shared user-admin base declares its POSTs; consumers inherit them.**
   `UsersAdminControllerBase` marks all three of its POSTs `[NonIdempotent]` with a justification:
   view-as
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs`), lock and unlock. Neither consumer overrides them: the ADC
   `UsersAdminController` is a sealed subclass whose remarks say the base declares the intent and
   nothing is overridden
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersAdminController.cs`), and the Store `AdminUsersController`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs`)
   carries no `[HttpPost]` or `[NonIdempotent]` of its own. A new consumer of that base that does
   not override these actions passes without supplying a declaration: the gate reflects the
   derived type's public instance methods
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Idempotency.cs`),
   which for an inherited action is the base's own method carrying the marker; the
   `inherit: true` lookup matters only when a consumer overrides one.
2. **`AuthControllerBase` has seven POSTs, not five.** Besides login, register, refresh, revoke and
   the per-session revoke, `revoke/current`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`) and
   `view-as/end` (`[NonIdempotent]`) are POSTs, and both are `[NonIdempotent]`, so
   "every POST on `AuthControllerBase` is `[NonIdempotent]`" still holds.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The opt-in, the caller-scoped cache key, the lock and the fail-open posture are
unchanged. Two points are now part of the Decision above, and the auth POST inventory grows by one.

1. **The stored record binds the concrete target (owner decision Q2 C).** `IdempotencyRecord` gains a
   trailing `RequestTargetHash`, the lowercase hex SHA-256 of the path plus query string
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs`, `IdempotencyFilter.cs`). A key reused against another resource behind the same route
   template is answered with the existing 422 reuse `ProblemDetails` and counted as
   `idempotency.conflict` with `kind=target_mismatch` (`IdempotencyFilter.cs`, `IdempotencyMetrics.cs`). The hash is its own field, not mixed into the body hash, so a record
   stored before the field existed carries `null` and is matched on its body alone
   (`IdempotencyFilter.cs`). That is stored-data tolerance, not a compatibility shim: it lets
   an offline-queue retry that spans the deploy replay instead of receiving a 422 the queue would treat
   as permanent, and such records age out within the `IdempotencySettings.CacheExpirationHours`
   retention (24h default, `IdempotencyFilter.cs`).
2. **The 30s lock lease is not renewed.** `IdempotentAttribute` documents the bound
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotentAttribute.cs`): past
   30s an action is no longer exclusive, so a long-running idempotent action must either stay short or
   be naturally idempotent. Renewal was considered and not adopted.
3. **`AuthControllerBase` has an eighth POST.** `session/end`, the anonymous token-only sign-out the
   Blazor web head calls from `DELETE /auth/session-cookie` (ADR-022), is `[NonIdempotent]`, because
   replaying a cached 204 would report a session as ended when the store was never touched
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`), so
   every POST on `AuthControllerBase` is still `[NonIdempotent]`.

## Revision (2026-12-06)
Re-verified against current source. The opt-in, the caller-scoped cache key, the body and target binding, the
30s lock lease with its 5s wait, the 24h default retention, the 409 for an in-flight duplicate and the
fail-open posture are unchanged. The shared declaration inventory recorded in the earlier Revisions is
incomplete. Those sections are left as written.

1. **The shared `[Idempotent]` inventory is wider than the Revision (2026-10-07) lists.** Besides
   forgot-password and reset-password, send-email-confirmation and confirm-email, the entity create
   POST and update PUT, the legal-acceptance POST and the `NotificationsController` POST, three more
   shared bases declare it: `MachineClientsControllerBase` on promote and revoke
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineClientsControllerBase.cs`), `SignInLinkControllerBase` on the sign-in-link POST
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs`), and
   `WebhookSubscriptionsControllerBase` on disable and enable
   (`.../Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`).
2. **The shared `[NonIdempotent]` declarations hold.** Every POST on `AuthControllerBase` and the
   only POST on `OAuthControllerBase` is still `[NonIdempotent]`; `UsersAdminControllerBase` still
   declares its view-as, lock and unlock POSTs `[NonIdempotent]` itself, and neither the ADC
   `UsersAdminController` nor the Store `AdminUsersController` declares an `[HttpPost]` or
   `[NonIdempotent]` of its own; `UserAccountAuthControllerBase` still declares no POST. The earlier
   Revisions also leave out the other shared `[NonIdempotent]` POSTs, each of which returns a
   secret, a token pair or a single-use challenge: `MachineClientsControllerBase` create and rotate
   (`.../Controllers/MachineClients/MachineClientsControllerBase.cs`), the
   `MachineTokenControllerBase` token POST (`.../Controllers/MachineClients/MachineTokenControllerBase.cs`),
   four `PasskeysControllerBase` POSTs (`.../Controllers/Passkeys/PasskeysControllerBase.cs`), the `SignInLinkControllerBase` redeem POST
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs`), four `TwoFactorControllerBase`
   POSTs (`.../Controllers/TwoFactor/TwoFactorControllerBase.cs`) and
   `WebhookSubscriptionsControllerBase` create and rotate-secret
   (`.../Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs`). So
   `SignInLinkControllerBase`, `MachineClientsControllerBase` and
   `WebhookSubscriptionsControllerBase` each declare both ways within one base.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-23)
The decision is unchanged: a lock or cache outage removes the guard, not the endpoint. What changes is how
long that takes. The lock now shares the connection's outage circuit (ADR-026, Revision 2026-12-23), so
after the first fault a lock attempt over a lost connection fails at once with the exception an
unreachable server raises, and the filter proceeds unguarded without waiting. While the client is
connected every attempt is sent, so one slow command does not remove the guard.

## Revision (2026-12-24)
The decision is unchanged: a repeat that arrives while its first attempt still runs is told 409 and runs
nothing. That 409 looked like every other conflict, so a client had to treat it as final, and the offline
write queue dropped a write it should have kept.

`IdempotentRequestInFlight`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/IdempotentRequestInFlight.cs`) is now the wire
contract for it: the Problem Details `errors` array carries the code `Idempotency.RequestInFlight`, and the
response carries the header `X-Idempotency-Status: in-flight` for a retry rule that does not read the body
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.Refusals.cs`). The
status, title and detail are the same as before.

What a client does now: on this 409 it sends the same request again under the same `Idempotency-Key`, and
gets the first attempt's response or, when that attempt failed, runs the write. Every other 409 is final.
Common's own clients follow the rule. The retry policy of `AuthenticatedServiceBase` resends the request
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs`), and
the offline queue keeps the write for its next pass ([ADR-144](144-offline-writes-and-delta-reads.md)).

The filter's three refusal answers moved to `IdempotencyFilter.Refusals.cs`; the citations in the Decision are
updated.

## Revision (2026-12-26)
Two changes in Common v1.357.0.

1. **A conditional PUT declares its intent too.** A PUT that states a version through `If-Match` moves that
   version when it succeeds. If the answer is lost and the client's retry policy sends the request again,
   the repeat meets the moved version and is refused, for a change that was saved.
   `IdempotencyConventionTestsBase.ConditionalPutActions_ShouldDeclare_IdempotencyIntent` therefore requires
   `[Idempotent]` or `[NonIdempotent(justification)]` on every PUT action with `[SupportsIfMatch]`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/IdempotencyConventionTestsBase.cs`).
   The attribute alone changes nothing: the client must send a key that stays the same on a retry.
2. **A keyed request is answered in JSON.** The stored answer is JSON, so the first answer and its replay now
   have the same format whatever the `Accept` header asks for. A request without a key still negotiates.

## Revision (2027-01-01)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged. What the
earlier Revisions record about the gate, the JSON answer and the shared declaration inventory is
incomplete. Those sections are left as written.

1. **The gate has two facts, not one.** The Revision (2026-08-18) calls
   `PostActions_ShouldDeclare_IdempotencyIntent` the whole body of `IdempotencyConventionTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Cqrs/IdempotencyConventionTestsBase.cs`).
   `ConditionalPutActions_ShouldDeclare_IdempotencyIntent` stands beside it, and its rule
   `ArchitectureRules.ConditionalPutActionsDeclareIdempotencyIntent`
   (`.../Rules/Cqrs/ArchitectureRules.Idempotency.cs`) takes `[SupportsIfMatch]` from the action or from
   its controller. `[NonIdempotent]` is therefore read on those PUT actions as well as on POSTs.
2. **Only a successful keyed answer is held to JSON.** The Revision (2026-12-26) says a keyed request is
   answered in JSON. `AnswerInJson`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.JsonAnswer.cs`) sets
   that format on a 2xx `ObjectResult` with a value. An error answer keeps its own content type, because
   it is never stored.
3. **The shared `[Idempotent]` inventory adds restore.** `RemovedEntityControllerBase`
   (`.../Controllers/Restore/RemovedEntityControllerBase.cs`) declares it on the `{id}/restore` POST,
   `RestoreAsync`, which brings a soft-deleted row back ([ADR-005](005-soft-delete-vs-erasure.md)).
4. **`UsersAdminControllerBase` declares four POSTs, not three.** Besides view-as, lock and unlock, the
   `{userId}/two-factor/remove` POST
   (`.../Controllers/Administration/UsersAdminControllerBase.cs`) is `[NonIdempotent]`: a second removal
   finds no second factor and answers 409, and a replayed response would report a removal that the
   person may have undone by enrolling again. Every POST on that base is still `[NonIdempotent]`.

## Related
ADR-003 (handler idempotency for outbox/event consumers, a distinct concern), ADR-013 (Result is the
response the filter caches/replays), ADR-014 (the filter keeps the handler thin), ADR-009 (the resilience
pipeline that re-issues requests is the main source of the duplicates this filter absorbs), ADR-026 (the
`ICacheService` substrate whose distributed-vs-memory backing determines cross-instance replay),
[ADR-015](015-architecture-fitness-functions.md) (the fitness-function suite the new convention gate
joins, and whose invariant-over-discipline posture it applies to this record's opt-in trade-off),
[ADR-050](050-jwt-refresh-token-rotation.md) (the refresh-token rotation that makes replay-caching a
token response actively harmful, which is why the auth endpoints declare `[NonIdempotent]`),
[ADR-035](035-optimistic-concurrency.md) (the mirror-image concern, two distinct edits racing, whose
`If-Match` precondition surface sits at the same edge).
