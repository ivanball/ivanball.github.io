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
  `ClaimTypes.NameIdentifier`,
  `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:27-29`) or,
  unauthenticated, `anon:{remote address}` (`anon:unknown` when there is no address,
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs:548-549`). Keying on the bare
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
  (`IdempotencyFilter.cs:380-388`, fields at `IdempotencyRecord.cs:31-32`); `Location` is resolved
  for `Created`, `CreatedAtRoute` and `CreatedAtAction` results (`IdempotencyFilter.cs:509-530`).
- **The key is bound to the request body and the concrete request target.** Every record carries a
  SHA-256 `RequestBodyHash` and a SHA-256 `RequestTargetHash` of the path plus query string exactly as
  received (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs:27-33`,
  computed at `IdempotencyFilter.cs:143-145` and `:209-213`). The cache key holds only the route
  template, so the target hash is what tells `PUT /orders/1` from `PUT /orders/2`. A request reusing a
  key with a different body, or against a different target, is not replayed: it gets **422** with an
  "Idempotency-Key reuse" `ProblemDetails` (body check `IdempotencyFilter.cs:358-364`, target check
  `:368-375`; results `IdempotencyFilter.Refusals.cs:46-55`, `:64-73`), a status distinct from the in-flight 409 because the
  client must pick a new key rather than retry. Each refusal increments `idempotency.conflict` tagged
  `kind=body_mismatch` or `kind=target_mismatch` (`IdempotencyMetrics.cs:24`, `:29`).
- **The lock spans execute-and-store, and it is an `IDistributedLock` when one is registered.** The
  filter takes a fast-path cache read (no lock), then holds a lock across the re-check, the action, and
  the store, so a duplicate cannot slip in between the action finishing and its response reaching the
  cache. The lock is whatever `IDistributedLock` DI resolves, and `AddInfrastructure` -> `AddCaching`
  registers one unconditionally: `RedisDistributedLock` when an `IConnectionMultiplexer` is present,
  the process-local `InProcessDistributedLock` (which warns once that it is degraded) otherwise. The
  Redis lock is the single-instance `SET key token NX PX ttl` acquire with a compare-and-delete release
  script, held for a 30s time-to-live with a 5s wait for the current holder
  (`IdempotencyFilter.cs:101`, `:108`). The lease is not renewed: an action that runs longer than 30s
  is no longer exclusive for the rest of its run, so a duplicate arriving after the lease lapses
  executes too (`IdempotentAttribute.cs:15-18`). Idempotent actions are expected to be short. A duplicate that cannot
  acquire within that wait, and finds nothing cached when it gives up, gets **409 Conflict** with a
  retry-with-the-same-key `ProblemDetails`: the original is still running somewhere, so executing would
  be the double write this filter exists to prevent (`IdempotencyFilter.cs:281-290`). That 409 carries the
  error code `Idempotency.RequestInFlight` and the header `X-Idempotency-Status: in-flight`
  (`IdempotencyFilter.Refusals.cs:19-34`), because it is the one 409 a client answers by sending the same
  request again.
- **Infrastructure faults fail open.** When the lock backend throws, the action runs without the lock
  (`IdempotencyFilter.cs:273-279`); a cache read fault counts as a miss (`:348-353`) and a store fault
  is logged and swallowed (`:449-453`). Each increments the `idempotency.degraded` counter
  (`IdempotencyMetrics.cs:52`, `RecordDegraded` at `:74`).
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
  headers, only `Location` and `ETag` are part of the record (`IdempotencyRecord.cs:31-32`); any other
  header the original wrote is not replayed.
- **A lock or cache outage removes the guard rather than the endpoint.** Failing open
  (`IdempotencyFilter.cs:273-279`) keeps writes available when Redis is down, at the price that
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
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/NonIdempotentAttribute.cs:23`,
`[AttributeUsage(AttributeTargets.Method)]` at `:22`) takes a `justification` as its only constructor
argument and exposes it as `Justification` (`:28`). It is inert at runtime: it changes no behavior,
registers no filter, and exists only to be read by the gate below and by whoever is looking at the
action. The justification is positionally required by the compiler and **not otherwise validated**, so
`[NonIdempotent("")]` compiles and passes.

### The gate: every POST declares an intent
`ArchitectureRules.PostActionsDeclareIdempotencyIntent`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Idempotency.cs:44`)
flags any action carrying `[HttpPost]` that has neither `[Idempotent]` nor `[NonIdempotent]`
(`:67-74`). Consumers inherit it through `IdempotencyConventionTestsBase`
(`.../Bases/Cqrs/IdempotencyConventionTestsBase.cs:10`), whose single `[Fact]`
`PostActions_ShouldDeclare_IdempotencyIntent` (`:14-16`) is the whole body, in the ADR-015 pattern.

Three scope facts matter for reading a green result correctly. The lookup is **inherit-aware**
(`GetCustomAttributes(inherit: true)`, `:80-82`), so a consumer overriding a shared controller action
inherits the base's declaration rather than silently losing it, which is the same question ADR-019 had
to settle empirically for `[EnableRateLimiting]`. Only **concrete** classes are scanned (`:49`), so an
abstract base's declaration is checked where it is used rather than twice. And both the HTTP verb and
the two markers are matched by attribute **simple name** (`:39-41`), which keeps the rule free of a
reference to `MMCA.Common.API` and means a differently-named lookalike attribute does not count.

### The shared auth controllers declare both ways, and the split is the interesting part
`AuthControllerBase` marks register `[Idempotent]`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:93-94`), which is
the canonical double-submit: a user pressing the button twice should get one account and one response.
Login (`:69-70`), refresh (`:117-118`) and revoke (`:144-145`, with the per-session revoke at
`:207-208`) are `[NonIdempotent]`, as is the OAuth code exchange
(`.../Controllers/OAuthControllerBase.cs:149-150`). Token issuance must never be replay-cached,
and the sharpest case is refresh: [ADR-050](050-jwt-refresh-token-rotation.md) rotates the stored
refresh token on every use, so a cached replay would hand a client a token pair that has already been
rotated away and revoked, turning this filter's safety feature into an authentication failure. The
OAuth `complete` action is a `[HttpGet]` (`OAuthControllerBase.cs:87`) and is therefore outside the
gate's scope rather than unmarked.

### The no-op-without-a-key contract is now pinned by tests
The Decision has always said an absent or blank `Idempotency-Key` means the action runs normally. That
is now asserted rather than asserted-about: the filter returns `next()` untouched at the action stage
with no key (`.../Idempotency/IdempotencyFilter.cs:132-136`), only enables request buffering when a key
is present (`:121-122`), and treats blank as absent (`:163-170`), with
`Tests/Presentation/MMCA.Common.API.Tests/Idempotency/IdempotencyFilterPassthroughTests.cs:46`, `:68`
and `:85` covering the missing-header, blank-header and unbuffered-body cases. That matters because it
is the premise of adopting `[Idempotent]` widely: annotating an existing endpoint cannot change what an
existing client sees, since a client that sends no key is guaranteed the old path.

### What this revision costs
- **The gate covers POST only.** The Context above names POST, PUT and PATCH as the verbs exposed to
  client retries; the rule keys on `[HttpPost]` (`ArchitectureRules.Idempotency.cs:39-41`). A `PUT` or
  `PATCH` that should be deduplicated still gets no prompting, so two thirds of the stated problem is
  outside the gate.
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
The cache-key subject is `FindUserIdValue()` (`sub`, then `ClaimTypes.NameIdentifier`,
`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:26-28`), not a
`user_id` claim, with `anon:unknown` when there is no remote address
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.cs:541-542`). A key
is bound to a SHA-256 of the request body (`IdempotencyRecord.cs:24`), and reuse with a different body
is refused with 422 instead of replayed (`IdempotencyFilter.cs:373-379`, `:323-332`), which is why the
resource stage buffers the body when a key is present. Replays re-emit `Location` and `ETag`
(`IdempotencyRecord.cs:25-26`, `IdempotencyFilter.cs:386-392`, `:507-528`), so the earlier "a replayed
201 does not carry the original `Location`" no longer holds. Lock, cache-read and cache-store faults
fail open and increment `idempotency.degraded` (`IdempotencyFilter.cs:254-259`, `:363-368`,
`:452-456`), which qualifies the mutual-exclusion Trade-off.

The shared auth split described in the Revision (2026-08-18) has also moved: register is now
`[NonIdempotent]` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:93-94`;
a retry hits the email-exists 409 rather than a replayed token pair), so every POST on
`AuthControllerBase` and `OAuthControllerBase` is `[NonIdempotent]`, and the shared `[Idempotent]`
actions are forgot-password and reset-password
(`.../Controllers/PasswordResetAuthControllerBase.cs:75-76`, `:99-100`). The OAuth exchange is now at
`OAuthControllerBase.cs:177-178` and `complete` at `:97`; the filter's buffering guard is at
`IdempotencyFilter.cs:122-123` and `ReadIdempotencyKey` at `:164-171`; the gate's simple-name remark
spans `ArchitectureRules.Idempotency.cs:38-41`. That earlier section is left as written.

## Revision (2026-10-06)
- No content change. Two anchors recorded in the earlier Revisions have moved: the per-session revoke
  (`[HttpPost("revoke/{sessionId:guid}")]` plus `[NonIdempotent]`) is at
  `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:208-209`, and the
  OAuth exchange is at `.../Controllers/OAuthControllerBase.cs:186-187` with `complete` at `:106`. The
  exchange is still the only `[HttpPost]` on `OAuthControllerBase`, so every POST on the shared auth
  controllers remains `[NonIdempotent]` (register, login, refresh and revoke at `AuthControllerBase.cs:93-94`,
  `:69-70`, `:117-118`, `:144-145`), and the 2026-08-18 statement that register is `[Idempotent]` stays
  superseded by the Revision (2026-10-01).
- Anchors in Status, Context, Decision, Rationale and Trade-offs were re-verified against current source
  and are unchanged.

## Revision (2026-10-07)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged and every
anchor in them still lands on the code it names. What needs correcting is the inventory of shared
declarations recorded in the earlier Revisions (incomplete when written, and since extended), and several
of their anchors. Those sections are left as written.

1. **The shared `[Idempotent]` actions are more than the password-reset pair.** The Revision
   (2026-10-01) lists forgot-password and reset-password
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs:75-76`,
   `:99-100`, both still exact) as the shared `[Idempotent]` actions. The shared
   `EmailConfirmationControllerBase` (ADR-116) also marks send-email-confirmation and confirm-email
   `[Idempotent]` (`.../Controllers/EmailConfirmationControllerBase.cs:78-79`, `:106-107`). Outside
   auth, the shared bases declare it on the entity create POST
   (`.../Controllers/AggregateRootEntityControllerBase.cs:59-60`), the entity update PUT
   (`.../Controllers/CrudEntityControllerBase.cs:88-89`) and the legal-acceptance POST
   (`.../Controllers/Legal/LegalAcceptanceControllerBase.cs:93-94`), and the shipped concrete
   `NotificationsController` (`.../Controllers/Notifications/NotificationsController.cs:30`) declares
   it on its POST (`:43-44`). Every POST on
   `AuthControllerBase` and `OAuthControllerBase` remains `[NonIdempotent]`.
2. **Not every shared base declares its POSTs.** `UsersAdminControllerBase` carries neither marker
   on its lock and unlock POSTs
   (`.../Controllers/Administration/UsersAdminControllerBase.cs:128`, `:148`). The gate still holds,
   because it scans concrete classes only and both consumers override the two actions with
   `[NonIdempotent]` (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersAdminController.cs:33`,
   `:42`; `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs:38`,
   `:46`), but a new consumer of that base has to supply the declaration itself rather than inherit it.
3. Anchors re-verified against current source: in `AuthControllerBase.cs`, login `:69-70` and
   register `:93-94` are unchanged, refresh is at `:123-124`, revoke at `:151-152` and the per-session
   revoke at `:215-216`; the OAuth exchange (still the only `[HttpPost]` on `OAuthControllerBase`, the
   other verbs at `:103`, `:113`, `:126` being `[HttpGet]`) is at `OAuthControllerBase.cs:230-231`
   with `complete` at `:145`; in `IdempotencyFilter.cs` the no-key `next()` is at `:132-136`, the
   buffering guard at `:122-123` and `ReadIdempotencyKey` at `:164-171` (blank to null at `:170`);
   the passthrough tests remain at `IdempotencyFilterPassthroughTests.cs:46`, `:68` and `:85`.

## Revision (2026-10-21)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and the
inventory recorded in the Revision (2026-10-07) still holds in substance: every POST on
`AuthControllerBase` is `[NonIdempotent]`, the shared bases listed there declare `[Idempotent]`,
`UsersAdminControllerBase` still carries neither marker on lock and unlock, and both consumers still
override those two actions with `[NonIdempotent]`. Only anchors moved. That section is left as written.

1. Anchors re-verified against current source: in
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`, login `:69-70`
   and register `:93-94` are unchanged, refresh is at `:124-125`, revoke at `:152-153` and the
   per-session revoke at `:216-217`; the entity create POST is at
   `.../Controllers/AggregateRootEntityControllerBase.cs:75-76`; the `UsersAdminControllerBase` lock
   and unlock POSTs are at `.../Controllers/Administration/UsersAdminControllerBase.cs:103` and `:123`;
   the consumer overrides are at
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersAdminController.cs:34` and
   `:43`, and
   `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs:103`
   and `:111`. `NotificationsController` has a single `[Idempotent]`, on its POST
   (`.../Controllers/Notifications/NotificationsController.cs:43-44`); the separate `:30` anchor
   recorded earlier names no declaration and is dropped.

## Revision (2026-10-28)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and the
anchors recorded in the Revision (2026-10-21) still hold. What moved is how the Status reads: its
2026-08-18 sentence ("the shared auth controllers declare their intent both ways") pointed at a
register/token split inside `AuthControllerBase` that no longer exists, and the 2026-10-01 Status
summary did not say so. The sentence stays true only read across the shared auth bases, and the Status
now carries that reading in its 2026-10-28 clause. The earlier sections are left as written.

1. **Register is `[NonIdempotent]`; "both ways" now holds across four of the shared auth bases,
   not within one.**
   Every POST on `AuthControllerBase` is `[NonIdempotent]`: login, register, refresh, revoke and the
   per-session revoke
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:69-70`,
   `:93-94`, `:124-125`, `:152-153`, `:216-217`), as is the only POST on `OAuthControllerBase`, the
   code exchange (`.../Controllers/OAuthControllerBase.cs:230-231`). The shared auth `[Idempotent]`
   actions are forgot-password and reset-password
   (`.../Controllers/PasswordResetAuthControllerBase.cs:75-76`, `:99-100`) and
   send-email-confirmation and confirm-email
   (`.../Controllers/EmailConfirmationControllerBase.cs:78-79`, `:106-107`). The fifth shared auth
   base, `UserAccountAuthControllerBase`, declares no POST at all (its write verbs are the `[HttpPut]`
   password and preferences actions at `.../Controllers/UserAccountAuthControllerBase.cs:87` and
   `:113`), so it is outside the gate's scope. The Revision
   (2026-08-18) claim that register is `[Idempotent]` has been superseded since the Revision
   (2026-10-01).
2. Anchors re-verified against current source: the auth anchors in item 1; OAuth `complete` is the
   `[HttpGet]` at `OAuthControllerBase.cs:145`; in `IdempotencyFilter.cs` the buffering guard is at
   `:122-123`, blank-to-null at `:170`, the 422 reuse title at `:327`, the `ETag` replay at `:391-392`
   and the anonymous subject at `:541-542`; `idempotency.degraded` is at `IdempotencyMetrics.cs:46-47`
   and the record's `ETag` at `IdempotencyRecord.cs:26`.

## Revision (2026-11-23)
Re-verified against current source. The Decision, Rationale and Trade-offs are unchanged, and every
POST on `AuthControllerBase` and `OAuthControllerBase` is still `[NonIdempotent]`. What moved is the
user-admin declaration: `UsersAdminControllerBase` now declares its own POSTs, so the Revision
(2026-10-07) item 2 and the Revision (2026-10-21) consumer-override reading no longer hold, and the
Revision (2026-10-28) statement that the 2026-10-21 anchors still hold is stale. The earlier sections
are left as written.

1. **The shared user-admin base declares its POSTs; consumers inherit them.**
   `UsersAdminControllerBase` marks all three of its POSTs `[NonIdempotent]` with a justification:
   view-as
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Administration/UsersAdminControllerBase.cs:159`,
   `:161`), lock (`:213-214`) and unlock (`:245-246`). Neither consumer overrides them: the ADC
   `UsersAdminController` is a sealed subclass whose remarks say the base declares the intent and
   nothing is overridden
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/UsersAdminController.cs:19-21`,
   `:27`), and the Store `AdminUsersController`
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.API/Controllers/AdminUsersController.cs:35`)
   carries no `[HttpPost]` or `[NonIdempotent]` of its own. A new consumer of that base that does
   not override these actions passes without supplying a declaration: the gate reflects the
   derived type's public instance methods
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Cqrs/ArchitectureRules.Idempotency.cs:69`),
   which for an inherited action is the base's own method carrying the marker (`:31-33`); the
   `inherit: true` lookup (`:81`) matters only when a consumer overrides one.
2. **`AuthControllerBase` has seven POSTs, not five.** Besides login, register, refresh, revoke and
   the per-session revoke, `revoke/current`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:219-220`) and
   `view-as/end` (`:370`, `[NonIdempotent]` at `:372`) are POSTs, and both are `[NonIdempotent]`, so
   "every POST on `AuthControllerBase` is `[NonIdempotent]`" still holds.
3. Anchors re-verified against current source: in `AuthControllerBase.cs`, login `:75-76`, register
   `:100-101`, refresh `:164-165`, revoke `:189-190` and the per-session revoke `:423-424`; the OAuth
   exchange (still the only `[HttpPost]` on `OAuthControllerBase`) is at
   `.../Controllers/OAuthControllerBase.cs:289-290`, with `complete` the `[HttpGet]` at `:204` and the
   other `[HttpGet]` verbs at `:115`, `:125`, `:138`, `:154` and `:174`; the entity create POST is
   still at `.../Controllers/AggregateRootEntityControllerBase.cs:75-76`, and the entity update PUT is
   at `.../Controllers/CrudEntityControllerBase.cs:89-90`.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The opt-in, the caller-scoped cache key, the lock and the fail-open posture are
unchanged. Two points are now part of the Decision above, and the auth POST inventory grows by one.

1. **The stored record binds the concrete target (owner decision Q2 C).** `IdempotencyRecord` gains a
   trailing `RequestTargetHash`, the lowercase hex SHA-256 of the path plus query string
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyRecord.cs:21-33`,
   `IdempotencyFilter.cs:208-212`). A key reused against another resource behind the same route
   template is answered with the existing 422 reuse `ProblemDetails` and counted as
   `idempotency.conflict` with `kind=target_mismatch` (`IdempotencyFilter.cs:421-428`,
   `IdempotencyMetrics.cs:29`). The hash is its own field, not mixed into the body hash, so a record
   stored before the field existed carries `null` and is matched on its body alone
   (`IdempotencyFilter.cs:419-422`). That is stored-data tolerance, not a compatibility shim: it lets
   an offline-queue retry that spans the deploy replay instead of receiving a 422 the queue would treat
   as permanent, and such records age out within the `IdempotencySettings.CacheExpirationHours`
   retention (24h default, `IdempotencyFilter.cs:83`).
2. **The 30s lock lease is not renewed.** `IdempotentAttribute` documents the bound
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotentAttribute.cs:15-18`): past
   30s an action is no longer exclusive, so a long-running idempotent action must either stay short or
   be naturally idempotent. Renewal was considered and not adopted.
3. **`AuthControllerBase` has an eighth POST.** `session/end`, the anonymous token-only sign-out the
   Blazor web head calls from `DELETE /auth/session-cookie` (ADR-022), is `[NonIdempotent]`, because
   replaying a cached 204 would report a session as ended when the store was never touched
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:201-202`), so
   every POST on `AuthControllerBase` is still `[NonIdempotent]`.

## Revision (2026-12-06)
Re-verified against current source. The opt-in, the caller-scoped cache key, the body and target
binding, the 30s lock lease with its 5s wait, the 24h default retention, the 409 for an in-flight
duplicate and the fail-open posture are unchanged; the anchors in the Decision and Trade-offs moved
and are re-pointed in place. The shared declaration inventory recorded in the earlier Revisions is
incomplete, and their anchors are stale. Those sections are left as written.

1. **The shared `[Idempotent]` inventory is wider than the Revision (2026-10-07) lists.** Besides
   forgot-password and reset-password, send-email-confirmation and confirm-email, the entity create
   POST and update PUT, the legal-acceptance POST and the `NotificationsController` POST, three more
   shared bases declare it: `MachineClientsControllerBase` on promote and revoke
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/MachineClients/MachineClientsControllerBase.cs:133-134`,
   `:158-159`), `SignInLinkControllerBase` on the sign-in-link POST
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs:86-87`), and
   `WebhookSubscriptionsControllerBase` on disable and enable
   (`.../Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs:155-156`, `:176-177`).
2. **The shared `[NonIdempotent]` declarations hold.** Every POST on `AuthControllerBase` and the
   only POST on `OAuthControllerBase` is still `[NonIdempotent]`; `UsersAdminControllerBase` still
   declares its view-as, lock and unlock POSTs `[NonIdempotent]` itself, and neither the ADC
   `UsersAdminController` nor the Store `AdminUsersController` declares an `[HttpPost]` or
   `[NonIdempotent]` of its own; `UserAccountAuthControllerBase` still declares no POST. The earlier
   Revisions also leave out the other shared `[NonIdempotent]` POSTs, each of which returns a
   secret, a token pair or a single-use challenge: `MachineClientsControllerBase` create and rotate
   (`.../Controllers/MachineClients/MachineClientsControllerBase.cs:75`, `:106`), the
   `MachineTokenControllerBase` token POST (`.../Controllers/MachineClients/MachineTokenControllerBase.cs:46`),
   four `PasskeysControllerBase` POSTs (`.../Controllers/Passkeys/PasskeysControllerBase.cs:63`,
   `:111`, `:230`, `:255`), the `SignInLinkControllerBase` redeem POST
   (`.../Controllers/SignInLinks/SignInLinkControllerBase.cs:115`), four `TwoFactorControllerBase`
   POSTs (`.../Controllers/TwoFactor/TwoFactorControllerBase.cs:121`, `:152`, `:192`, `:221`) and
   `WebhookSubscriptionsControllerBase` create and rotate-secret
   (`.../Controllers/Webhooks/WebhookSubscriptionsControllerBase.cs:80`, `:135`). So
   `SignInLinkControllerBase`, `MachineClientsControllerBase` and
   `WebhookSubscriptionsControllerBase` each declare both ways within one base.
3. Anchors re-verified against current source: in `IdempotencyFilter.cs` the 24h default is at
   `:84` (applied at `:497`), the lock time-to-live and wait at `:101` and `:108`, the buffering
   guard at `:125-126`, the no-key `next()` at `:135-140`, `ReadIdempotencyKey` blank-to-null at
   `:175`, the lock fault at `:273-279`, the lock-wait 409 path at `:281-290`, the 422 titles at
   `:346` and `:364`, the cache read fault at `:402-407`, the body and target checks at `:412-418`
   and `:422-429` (null-tolerant for old records at `:420-422`), the replay headers at `:434-442`,
   the store fault at `:503-507`, `ResolveLocation` at `:563-584` and the anonymous subject at
   `:602-603`; `idempotency.degraded` is at `IdempotencyMetrics.cs:52` with `RecordDegraded` at
   `:74`, and the conflict kinds remain at `:24` and `:29`; the record's `Location` and `ETag` are
   at `IdempotencyRecord.cs:31-32`; `FindUserIdValue` is at
   `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/ClaimsPrincipalExtensions.cs:27-29`. In
   `.../Controllers/AuthControllerBase.cs`, login `:76-77`, register `:101-102`, refresh
   `:165-166`, `session/end` `:202-203`, revoke `:224-225`, `revoke/current` `:254-255`,
   `view-as/end` `:405-407` and the per-session revoke `:458-459`; the OAuth exchange is at
   `.../Controllers/OAuthControllerBase.cs:313-314`; in
   `.../Controllers/Administration/UsersAdminControllerBase.cs`, view-as `:160` (`[NonIdempotent]`
   at `:162`), lock `:224-225` and unlock `:257-258`; the `UserAccountAuthControllerBase` PUTs are
   at `.../Controllers/UserAccountAuthControllerBase.cs:85` and `:111`; forgot-password and
   reset-password at `.../Controllers/PasswordResetAuthControllerBase.cs:80-81` and `:104-105`;
   send-email-confirmation and confirm-email at
   `.../Controllers/EmailConfirmationControllerBase.cs:85-86` and `:113-114`; the entity create
   POST at `.../Controllers/AggregateRootEntityControllerBase.cs:75-76`, the entity update PUT at
   `.../Controllers/CrudEntityControllerBase.cs:89-90`, the legal-acceptance POST at
   `.../Controllers/Legal/LegalAcceptanceControllerBase.cs:93-94` and the `NotificationsController`
   POST at `.../Controllers/Notifications/NotificationsController.cs:43-44`. The passthrough tests
   remain at `IdempotencyFilterPassthroughTests.cs:46`, `:68` and `:85`.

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
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Http/IdempotentRequestInFlight.cs:25-59`) is now the wire
contract for it: the Problem Details `errors` array carries the code `Idempotency.RequestInFlight`, and the
response carries the header `X-Idempotency-Status: in-flight` for a retry rule that does not read the body
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Idempotency/IdempotencyFilter.Refusals.cs:19-34`). The
status, title and detail are the same as before.

What a client does now: on this 409 it sends the same request again under the same `Idempotency-Key`, and
gets the first attempt's response or, when that attempt failed, runs the write. Every other 409 is final.
Common's own clients follow the rule. The retry policy of `AuthenticatedServiceBase` resends the request
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Api/AuthenticatedServiceBase.cs:300-301`), and
the offline queue keeps the write for its next pass ([ADR-144](144-offline-writes-and-delta-reads.md)).

The filter's three refusal answers moved to `IdempotencyFilter.Refusals.cs`; the anchors in the Decision
are re-pointed.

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
