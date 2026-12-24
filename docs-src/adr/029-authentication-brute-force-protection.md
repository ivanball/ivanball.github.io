# ADR-029: Authentication Brute-Force Protection and Registration Throttling

## Status
Accepted (2026-06-27). Updated 2026-07-02 (the check/increment/reset call sequence was hoisted
into `AuthenticationServiceBase<TUser>`; the adoption note and the "convention the consumer must
call" trade-off were rewritten to match). Updated 2026-07-25 (the backoff formula now shows the
clamped shift exponent; the counter-atomicity claim was corrected to the accepted non-atomic
read-modify-write, and the native-counter window claim was dropped). Updated 2026-08-01 (the premise
that login and registration carry no rate limiter at all is stale: ADR-019's `auth-ip` per-IP window
now sits on both endpoints by default, so the context and the ADR-019 comparison were corrected to
describe the layering instead; the lockout decision itself is unchanged).
Revised 2026-09-07 (the account-state gate runs after the password check, a credential-less account
cannot authenticate, and every login branch pays the same key-derivation cost).
Updated 2026-09-19 (ADR-019's anonymous exemption now has one metered exception, the real-time hub
paths counted per client IP, and the `auth-ip` window's algorithm is configurable with fixed as the
default; a third `ICacheService` implementation, the opt-in `HybridCacheService`, also overrides
`IncrementAsync`; and `ResetPasswordHandlerBase` is a second framework call site, clearing the
failed-attempt counter after a password reset).
Revised 2026-10-01 (change-password is a third framework call site, with a principal-keyed counter; every ADC and Store service host calls `AddCommonHybridCacheWhenRedisConfigured`, so with Redis configured the counters run through `HybridCacheService.IncrementAsync`; see Revision below).
Revised 2026-10-03 (the counters fail open with a Warning log when the cache is unavailable, instead of
answering 500; see Revision below).
Revised 2026-10-07: a login or change-password lockout answers 429 `Auth.TooManyAttempts` (an
`Error.TooManyRequests`, since Common 1.219.0) rather than a uniform 401, while the registration throttle
still answers 401; see Revision below.
Revised 2026-10-21: the timing burn for an address with no usable credential is a discarded hash rather than a decoy verify, a wrong second-factor code also increments the login counter, change-password rejects a credential-less account before its lockout check, and the hybrid-cache checks read past L1; anchors refreshed.
Revised 2026-10-26: the password verifier accepts a legacy 64-byte hash or a versioned header-plus-hash (not a 64-byte hash only); the login branches no longer all pay the same key-derivation cost, since a legacy record verifies at 600,000 iterations while the burn hashes at the current 210,000 (the gap ADR-133 accepts); a successful sign-in now ends with a best-effort password rehash; and the live anchors were refreshed.
Revised 2026-10-28: anchors refreshed after Common #615 and ADC #298 moved them.
Revised 2026-11-04 (Common v1.277.0 removed `DistributedCacheService`, so `HybridCacheService` is the only
shared-store implementation the counters run on; see Revision below).
Revised 2026-11-07: a login lockout now logs one Warning when it first trips, carrying a 12-character
prefix of the key's SHA-256 and the lockout seconds, never the email; see Revision (2026-11-07).
Revised 2026-11-23: the burn now derives at the legacy 600,000 iterations, so a legacy record is no
longer timing-distinguishable but a current-format record now verifies faster than the burn; a lockout
carries `RetryAfter` and answers with a `Retry-After` header, and a reset clears three keys; failed
attempts now log per attempt (an Information line on each counter increment, and a Warning on each
failed sign-in); the two-factor
management bases are three more principal-keyed call sites; `auth-ip` covers more endpoints; hosts
reach the hybrid cache through `AddMmcaServiceHost`; anchors refreshed.
Revised 2026-12-02: the registration throttle answers 429 `Auth.RegistrationRateLimitExceeded` with a
`Retry-After` header instead of 401, and the password-reset, email-confirmation and sign-in-link
request throttles answer the same way; a user lock answers 503 `UserAdministration.LockMarkerNotWritten`
when the deleted-or-locked marker cannot be confirmed in the shared store; both passkey ceremonies
require user verification; see Revision (2026-12-02).
Revised 2026-12-06: the counters are atomic in a fixed window on `ICounterStore` since Common v1.325.0,
reversing the non-atomic read-modify-write decision and its Alternatives rejected entry, while the
lockout flag stays in `ICacheService`; a Redis fault drops the counters to per-replica counting rather
than failing open; the timing burn derives at the current 210,000 iterations again; an account claim
is a sixth framework call site; `auth-ip` covers two OAuth endpoints; see Revision (2026-12-06).
Revised 2026-12-08: anchors refreshed after Common #870 split `AuthenticationServiceBase` into
partial files.
Revised 2026-12-18: the login lockout counts each failure in two scopes since Common v1.343.0, the account
on one client network (`MaxFailedAttempts`, 5) and the account on every network
(`MaxFailedAttemptsPerAccount`, 50), so a lockout tripped from one network no longer refuses another; a
counter-store marker lets lockouts keep applying per replica through a cache outage; the lockout meter
is tagged by scope; a password reset no longer lifts a lockout on a known network;
ADR-019's global limiter meters anonymous callers per address by default; see Revision (2026-12-18).

Revised 2026-12-24 (MMCA.Common v1.354.0): a wrong second-factor code of an outside sign-in counts like one of a
password sign-in, and a locked account is refused before the code is looked at; see Revision (2026-12-24).

## Context
ADR-019's global rate limiter caps requests per authenticated principal and, by framework default,
anonymous requests per client address: `RateLimiting:AnonymousPermitLimit`, 300 a minute, with null or 0
turning that window off
(`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:128`,
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.AnonymousRateLimiting.cs:53-83`).
That window is sized for browsing, not for credential guessing, and every ADC and Store service sets it
to 0 because it is reached only through the gateway (`MMCA.ADC/infra/main.bicep:2776`,
`MMCA.Store/infra/main.bicep:2194`), so it is no answer to credential stuffing, password spraying or
registration spam on the highest-value anonymous surface, the login and registration endpoints. ADR-019
puts a second, narrower limiter directly on those two endpoints: the named `RateLimitPolicyAuthIp`
(`"auth-ip"`) policy, a one-minute window keyed on the client IP (default 30 requests, `429` on
overage), which `AuthControllerBase` applies to login and register by default. That window is
fixed by default and sliding when `RateLimiting:Algorithm` selects it, so the counting shape is
configuration, not a constant. Both windows cap how fast *one source address* can hammer the auth
surface; neither caps guesses against *one account*, since an attacker spreading a run across addresses
gets a fresh bucket per address, and their response is a middleware `429` rather than an auth outcome.
Two of those defences also cannot live in a per-principal limiter at all:
at login time there is **no principal yet**, so account lockout must key on the *submitted* identity
(email) and the client IP, not on an authenticated user. We needed a small, always-available service
that the Identity flow calls to throttle these pre-authentication paths.

## Decision
Provide a framework `ILoginProtectionService` (`MMCA.Common.Application.Auth`) with a single
implementation `LoginProtectionService` (`MMCA.Common.Infrastructure.Auth`), registered unconditionally
by `AddInfrastructure` (`services.TryAddScoped<ILoginProtectionService, LoginProtectionService>()`), so
every host that wires infrastructure has it. Its state lives in two stores, never in a table: the
failed-attempt and registration counters in `ICounterStore`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs:23`), and the lockout
flag and its expiry in `ICacheService` (ADR-026), with a marker for each lockout kept in the counter
store as well
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:15-16`, `:27-33`,
constructor `:44-49`). The lockout half of the class is the partial file
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`.

- **Login lockout, in two scopes.** `IncrementFailedAttemptsAsync(email, clientIpAddress)` counts every
  failure twice (`LoginProtectionService.Lockout.cs:87-88`), and each scope locks on its own threshold:
  - **Network scope**: the account on one client network, locked after `MaxFailedAttempts` (default 5,
    `LoginProtectionSettings.cs:20`). A network is an IPv4 /24 or an IPv6 /64, and an IPv4-mapped
    address counts as its IPv4 form (`LoginProtectionService.Lockout.cs:318-344`). A lockout here refuses
    only that network, so knowing an address is not enough to keep its owner out from elsewhere. A
    missing or unparseable address counts in one "unknown network" bucket per account, which never
    stands in for a known network (`:14-18`).
  - **Account scope**: the account on every network, locked after `MaxFailedAttemptsPerAccount` (default
    50, `LoginProtectionSettings.cs:29-30`), the backstop against guessing spread across many networks.

  Both scopes share the rest of the model. Failures count in a fixed window anchored to the first one
  (`FailedAttemptWindowMinutes`, default 30; `LoginProtectionService.Lockout.cs:212-215`). At the
  threshold (`:217`) the scope locks with **exponential backoff**
  `Math.Min(1 << Math.Min(excessAttempts, 30), MaxLockoutSeconds)` (cap default 300s, `:238`). The inner
  clamp on the exponent is load-bearing: C# masks int shift counts to 5 bits, so an unclamped `1 << 31` is
  negative and `1 << 32` wraps back to 1, silently shrinking (or negating) the lockout TTL for a
  sufficiently persistent attacker. `1 << 30` already exceeds any permitted `MaxLockoutSeconds`, so deep
  excess always lands on the cap. Each lockout writes three records with the same lifetime: a marker
  counter in `ICounterStore` first, then the flag and the lockout-until instant in `ICacheService`
  (`:244-251`).
- **The check and the reset cover the same two scopes.** `CheckLockoutAsync(email, clientIpAddress)` reads
  the network scope, then the account scope (`LoginProtectionService.Lockout.cs:45-58`), and returns
  `Result.Failure(Error.TooManyRequests("Auth.TooManyAttempts", ...))` while either is locked
  (`:70-74`), which the edge answers as `429`. A scope is locked when its flag or its marker says so
  (`:161`). The error carries a `RetryAfter` computed from the lockout-until key (`:148-152`,
  `:187-196`); a lockout known only from its marker (the cache is down or answered a miss) has no
  `RetryAfter`. `ResetFailedAttemptsAsync(email, clientIpAddress)`, called on a successful login, clears
  four keys in each of two scopes, the caller's own network and the account (`:113-114`): the attempts
  counter and the marker through `ICounterStore.ResetAsync`, the flag and lockout-until through
  `ICacheService.RemoveAsync` (`:268-271`). A lockout on another network is not lifted; it expires on
  its own, within `MaxLockoutSeconds`.
- **The first lockout of a window is counted, once per scope.** The attempt that first reaches a scope's threshold
  adds one to the `mmca.auth.lockout` meter counter (`LoginProtectionService.cs:67-70`), tagged
  `mmca.auth.lockout.scope` = `network` or `account` and nothing that identifies a person
  (`LoginProtectionService.Lockout.cs:256-260`).
- **Email-only overloads are obsolete.** The `ILoginProtectionService` members without
  `clientIpAddress` are `[Obsolete]`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ILoginProtectionService.cs:32`, `:59`, `:81`);
  on `LoginProtectionService` they forward a null address. The address-taking overloads default to the
  email-only ones (`:47-49`, `:70-72`, `:96-98`), so an implementation written against the earlier
  interface compiles and keeps its email-only behavior.
- **Registration throttle (IP-keyed).** `CheckRegistrationRateLimitAsync(ip)` fails with
  `Error.TooManyRequests("Auth.RegistrationRateLimitExceeded", ...)` (`LoginProtectionService.cs:100-103`,
  so `429`) once `MaxRegistrationsPerIpPerHour`
  (default 10) registrations from one IP land inside `RegistrationRateLimitWindowMinutes` (default 60).
  The error carries that whole window as its `RetryAfter` (`:105`), not the time left in it, so the
  `Retry-After` header never tells a client to come back too early.
  `IncrementRegistrationCountAsync(ip)` bumps the per-IP counter in a fixed window anchored to the
  first registration (`:118-124`). The key carries a SHA-256 of the client's partition key, never the
  address, and that partition key counts an IPv6 address as its /64 (`:132-148`). A missing/empty IP
  is a deliberate **no-op (fail-open)** in both the check and the increment (`:79-82`, `:113-116`).
- **Keyed by submitted email / client IP, not by principal**, so it works before authentication: the
  gap a per-principal limiter cannot fill. The principal-keyed uses are the authenticated flows. The
  change-password flow keys its counter on `password-change:{userId}`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs:146-147`)
  because the user has no address to key on there, and a separate key keeps a change-password lockout
  from locking the owner out of sign-in. The three two-factor management flows share a second
  principal key, `two-factor:{userId}`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/TwoFactorAttemptKey.cs:20-21`).
- **The email key is the normalized address, not the raw request string.** Keys route through the same
  `Email` value-object normalization (trim, lowercase) the user lookup uses, so every spelling that
  resolves to one account shares one set of counters and lockouts. Building keys from raw input made the
  backoff bypassable by varying capitalization or padding: `User@x.com`, `user@x.com` and a padded
  variant targeted the same account but got three independent counters. A malformed address, which
  never matches a user but still increments a counter, falls back to the same trim-and-lowercase shape
  so its variants collapse too.
- **Counter increments are atomic, in a fixed window.** Since Common v1.325.0
  (`MMCA.Common/CHANGELOG.md:578`, heading `:572`) the counters run on `ICounterStore`, whose
  `IncrementAsync(key, window)` (`ICounterStore.cs:34`) returns the new count and lets only the
  increment that creates a counter set its lifetime, so later increments never extend the window
  (`:11-13`). This reverses the earlier decision to keep the counters a non-atomic read-modify-write
  through `ICacheService.IncrementAsync`, a member that no longer exists (see Alternatives rejected).
  `AddCaching` registers the store the way it registers the distributed lock: `RedisCounterStore` when
  an `IConnectionMultiplexer` is registered, `InMemoryCounterStore` otherwise
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:137-149`).
  `RedisCounterStore`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:36`) keeps one
  plain Redis string per counter under its own `ctr:` keyspace, never an `IDistributedCache` hash
  (`:17-21`), and increments it with one Lua script shared with the distributed rate limiter
  (`:90-91`): `INCRBY`, plus `EXPIRE` only on the creating increment
  (`MMCA.Common/Source/Build/Redis/RedisCounterScript.cs:24-27`). A burst of genuinely concurrent
  guesses therefore counts every guess, and a caller who keeps hitting a counter cannot hold its
  window open. `HybridCacheService` keeps no counters at all
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:43-44`). The
  checks read the shared state: the lockout flag and lockout-until through
  `GetFromSharedStoreAsync` (`LoginProtectionService.Lockout.cs:145`, `:150`), which never answers from L1
  (`HybridCacheService.cs:265`), and the lockout marker and the registration count through
  `ICounterStore.GetAsync` (`LoginProtectionService.Lockout.cs:174`, `LoginProtectionService.cs:88`).
- **State is TTL-bounded.** The counters expire when their window ends and the lockout flag, marker and
  lockout-until expire with the lockout's TTL, so a lockout is inherently ephemeral and expiry *is*
  the reset. The counters and the marker are shared across replicas when Redis is registered and
  process-local otherwise; the lockout flag rides the swappable `ICacheService` substrate of ADR-026
  (in-process memory in the monolith, the two-level cache when Redis is wired).
- **Returns `Result` (ADR-013)**, so the HTTP edge maps each failure by its error type without the
  endpoint special-casing it: `AuthenticationServiceBase` passes the lockout error through unchanged
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs:46`,
  returned through `SignInFailed` at `:49`) and
  `ApiControllerBase.HandleFailure`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:47`) builds the
  answer through `ErrorHttpMapping.BuildFailure` (`:59`), whose status is the most severe error type's
  (`ErrorHttpMapping.cs:57-58`, `:70`), so a login or change-password lockout and the registration throttle
  both answer `429`
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:36`). A `429` whose
  `TooManyRequests` error carries a `RetryAfter` also gets a `Retry-After` header
  (`ErrorHttpMapping.cs:81`, `:95-118`), so a locked-out client normally learns when the lockout ends
  (a marker-only lockout, or one whose expiry is missing, already passed or unreadable, carries no
  header: `LoginProtectionService.Lockout.cs:148-157`, `:187-196`); the same method sends the header on a
  `503` whose `Unavailable` error carries one (`ErrorHttpMapping.cs:102-105`).
- **Centralized in framework code, not in consumer code.** The login and registration call sequence
  lives in `AuthenticationServiceBase<TUser>` (`MMCA.Common.Application.Auth`, a partial class whose
  login, sign-in-gate and registration parts sit in `AuthenticationServiceBase.Login.cs`,
  `AuthenticationServiceBase.SignInGates.cs` and `AuthenticationServiceBase.Registration.cs`):
  `CheckLockoutAsync` before credential validation, `IncrementFailedAttemptsAsync` on each failed
  attempt (a wrong password, and also a wrong second-factor code, `TwoFactorInvalidCode`, which bumps
  the same two counters: `AuthenticationServiceBase.SignInGates.cs:70`, check `:79`, increment
  `:81`), `ResetFailedAttemptsAsync` on a successful login (`AuthenticationServiceBase.Login.cs:144`),
  every one of them with the client address,
  and `CheckRegistrationRateLimitAsync` / `IncrementRegistrationCountAsync` around sign-up
  (`AuthenticationServiceBase.Registration.cs:41`, `:104`). The password branch treats a machine
  client's service account (ADR-140) like an account with no stored credential: burn, count, generic
  `401` (`AuthenticationServiceBase.Login.cs:70`, burn `:72`, increment `:73`,
  `CanSignInWithPassword` `:180`); a wrong password increments at `:83`. Six further framework call sites
  sit outside that base. None of them has a client address to pass, so each passes
  `clientIpAddress: null` and acts on its key's unknown-network bucket plus the account scope.
  `ResetPasswordHandlerBase` takes `ILoginProtectionService` as a constructor
  dependency (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:46`)
  and calls `ResetFailedAttemptsAsync` once the new credential is persisted (`:122`). That lifts an
  account-wide lockout; a lockout on the user's own known network is not lifted and expires within
  `MaxLockoutSeconds` (`:120-121`).
  `AccountClaimService` takes it too
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs:22`):
  its current-password proof runs an email-keyed `CheckLockoutAsync` (`:39`) and
  `IncrementFailedAttemptsAsync` on a wrong password (`:50`), and its `ClearFailedAttemptsAsync`
  calls `ResetFailedAttemptsAsync` (`:88-89`), with the same limit on what it lifts.
  `ChangePasswordHandlerBase` takes it as well (`ChangePasswordHandlerBase.cs:60`) and runs the full
  sequence on its own key: `CheckLockoutAsync` before the current-password verify (`:104`),
  `IncrementFailedAttemptsAsync` on a wrong current password (`:112`) and `ResetFailedAttemptsAsync`
  on a correct one (`:117`), so the endpoint is not an unthrottled password oracle for anyone holding
  a session. Ahead of the lockout check it rejects an account with no stored credential with
  `Auth.InvalidCurrentPassword` and no counter increment (`:95-99`), since such an account has no
  current password to prove. Store and ADC `ChangePasswordHandler` subclass it and inject the
  service. The three two-factor management bases run the same check, increment and reset sequence
  on `two-factor:{userId}`: `ConfirmTwoFactorEnrollmentHandlerBase` (constructor `:43`, sequence
  `:78-93`), `DisableTwoFactorHandlerBase` (`:39`, `:57-84`) and `RegenerateRecoveryCodesHandlerBase`
  (`:40`, `:60-85`), all under `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/`.
  Store subclasses all three (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/UseCases/TwoFactor/`);
  ADC subclasses none of them. Store and ADC
  `AuthenticationService` are sealed
  subclasses that inject `ILoginProtectionService` into the base constructor and inherit those calls;
  neither app invokes the protection methods directly. Settings bind from the `"LoginProtection"`
  section.

## Rationale
- **Complements ADR-019 rather than duplicating it.** ADR-019 carries two limiter layers and this is
  the third on top of them: its global limiter caps *throughput* per principal (and per address for
  anonymous callers, where that window is on), its `auth-ip` policy caps *request rate per source IP*
  on login and register, and this caps *failed attempts against one account*, per client network and
  across all networks, plus signups per IP over an hour rather than a minute. Only the account scope
  holds however many networks the attempts come from. The keys differ and so does the
  response shape: the limiters reject at the middleware with `429` and no auth outcome, while these
  checks return a `Result` failure carrying an auth error code (`Auth.TooManyAttempts` and
  `Auth.RegistrationRateLimitExceeded`, both answered `429`). Three mechanisms by design, not one.
- **Two scopes, because one cannot serve both ends.** A low threshold on the account alone lets anyone
  who knows an address keep its owner out; a low threshold per network alone lets a guesser spread
  across networks run without end. The low threshold therefore applies where the failures came from,
  and the account-wide one sits well above it.
- **Counter store and cache, no new table.** The counters and lockout markers ride `ICounterStore` and
  the lockout flag ADR-026's substrate, both chosen by registration (Redis when wired, in-process
  otherwise), so the protection scales from monolith to distributed with no schema and no per-handler
  branching, and a lockout's natural lifetime is a TTL, not a row to clean up.
- **Exponential backoff** frustrates automated guessing (each excess attempt doubles the wait) while a
  legitimate user's brief lockout self-heals within the cap.

## Trade-offs
- **State weakens under scale-out without Redis.** Without Redis the counters and the lockout flag
  are per-replica and evaporate on restart, so a multi-replica deployment that did not wire Redis does
  not aggregate an attacker hitting different replicas. The answer is the same as ADR-026: wire Redis
  once scaled out. Both apps do: every ADC and Store service host calls `AddMmcaServiceHost` (for
  example `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:76`,
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:38`), which calls
  `AddRedisCaching`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:91`), registering
  the `IConnectionMultiplexer` that selects `RedisCounterStore` for the counters
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:78`), and then
  `AddCommonHybridCacheWhenRedisConfigured` (`ServiceHostBuilderExtensions.cs:97`; helper
  `DependencyInjection.Caching.cs:264`, guard `:270`, call `:272`), which puts the lockout flag in the
  two-level cache. A host that registers a distributed cache without that cache service fails when
  `ICacheService` resolves (`DependencyInjection.Caching.cs:94-97`).
- **A Redis fault degrades the protection to per-replica enforcement.**
  `RedisCounterStore` never fails the caller: it counts in an in-process `InMemoryCounterStore` until
  Redis answers again (`RedisCounterStore.cs:24-28`, `:96-100`), so counting continues per replica
  through an outage. The lockout holds the same way: the check honors the counter-store marker when the
  cache answers a miss or throws (`LoginProtectionService.Lockout.cs:159-163`), and the marker is
  written before the flag, so a flag write that throws still leaves a lockout (`:241-245`). The limit is
  that a marker written to Redis before the fault is not in any replica's in-process store, so a
  replica applies only the lockouts it records itself during the outage. Only when the counter store
  fails too does the check fail open (`:166-180`). An unlocked check costs one extra counter-store read
  per scope.
- **Normalization widens the DoS lever slightly.** Collapsing every spelling onto one key is what
  makes the lockout enforceable, and it also means an attacker no longer needs to guess the exact
  spelling the victim uses to lock them out. That is the same targeted-DoS trade below, not a new one:
  the alternative was a lockout that did not hold at all.
- **The account-wide ceiling is a targeted-DoS lever, much reduced.** Five failures lock only the network
  they came from, so an attacker elsewhere cannot cheaply lock a *known* account out. Two levers
  remain: 50 failures inside the window, from any networks, lock the account everywhere
  (`LoginProtectionSettings.cs:25-27` says so), and an attacker inside the victim's own /24 or /64 shares
  the victim's network bucket. The short backoff cap (default 300s) bounds the harm of both; it is an
  accepted availability-for-security trade.
- **A guesser spread across networks gets more guesses.** Each new /24 or /64 starts a fresh count of 5,
  so it is the ceiling of 50, not the threshold of 5, that bounds a distributed run against one account
  before the account-wide backoff begins.
- **IP-keyed registration throttle is coarse.** Shared NAT/proxy IPs throttle innocents together, and
  per-attacker IP rotation evades it; it is fail-open on a missing IP. It raises the cost of bulk signup,
  it does not stop a determined distributed attacker.
- **Protection rides on the shared base class, not on the HTTP edge.** Because the login and
  registration call sequence is
  centralized in `AuthenticationServiceBase<TUser>`, a consumer whose `AuthenticationService`
  subclasses it inherits the lockout and registration-throttle checks automatically (both apps do), so
  it is no longer a per-flow convention that a subclass can forget. What the framework still does not do
  is intercept the HTTP endpoints: an Identity flow written *without* the base class (calling
  `ILoginProtectionService` by hand, or not at all) remains unprotected. That residual is the same
  audit-the-inventory caveat as the other opt-in capabilities (ADR-019/020/021/026).

## Revision (2026-09-07)
The lockout model is unchanged. Three things about the order and cost of the login path changed, all
from the 2026-09-07 security review.

1. **The account-state gate runs after the password check** (SEC-Common-05).
   `AuthenticationServiceBase.LoginAsync` verifies the password
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:159`) and only
   then calls the app's `ValidateLoginCandidateAsync` gate (`:170`, hook declared at `:559`).
   Reaching the gate therefore proves the caller owns the account, so the gate's distinct message
   (a deactivated account, say) is told to the owner rather than to anyone sweeping addresses. It
   also closes a counting hole: a wrong password against a gated account now increments the
   failed-attempt counter (`:160-163`) instead of short-circuiting ahead of it.
2. **An account with no stored credential cannot authenticate** (SEC-Common-01). `HasStoredCredential`
   (`:758`) is checked before the verify (`:151`), and `PasswordHasher.VerifyPassword`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:43`) rejects credential
   material it never produced, meaning anything other than a `HashSize` 64-byte hash over a
   `SaltSize` 32-byte salt (`:18`, `:15`). This is what makes an external-OAuth account
   (ADR-036), which carries empty hash and salt, unreachable by password login rather than
   verifiable against any password.
3. **Timing is equalized for an address with no usable credential** (SEC-Common-78). The
   unknown-address and no-credential branch runs one throwaway verification before answering:
   `BurnPasswordVerificationCost` (`:766`, the verify at `:775`), called at `:153`. Without it the
   401 for an address with no account came back in a fraction of the time a real check takes, which
   is a membership oracle that no amount of response-body sameness closes. The generic
   `Auth.InvalidCredentials` answer (`:156`, `:163`) is unchanged.

## Revision (2026-10-01)
The login lockout and registration throttle are unchanged. Two current-state statements were
corrected. First, `ResetPasswordHandlerBase` is no longer the only framework call site outside
`AuthenticationServiceBase<TUser>`: `ChangePasswordHandlerBase` injects `ILoginProtectionService`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs:47`)
and runs check, increment and reset around the current-password verify (`:89`, `:97`, `:102`), so a
signed-in session cannot guess the current password without hitting the same exponential lockout.
Its counter is keyed `password-change:{userId}` (`:128-129`), a principal key rather than an email,
so the "keyed by submitted email / client IP" bullet now names this one exception. Second, the
scale-out path is the hybrid cache rather than `DistributedCacheService` alone (and since Common v1.277.0
the hybrid cache only: `DistributedCacheService` is removed, see the Revision (2026-11-04)): every ADC and Store
service host calls the guarded `AddCommonHybridCacheWhenRedisConfigured`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:200-212`), so with
Redis configured the counters run through `HybridCacheService.IncrementAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:253`), the same
non-atomic read-modify-write with L1 bypassed. The line anchors inside the 2026-09-07 Revision record
the code as it stood then and are left as written.

## Revision (2026-10-03)
Decision added: **the counters fail open when the cache is unavailable.** Before this revision no
behavior was decided for a cache outage, and the observed result was neither open nor closed: with
Redis stopped, the lockout check read nothing and let the attempt through, while the failed-attempt
increment and the post-login reset rethrew the cache failure, so `POST /Auth/login` answered 500 for
a right and a wrong password alike (ADC Local Test Run 3). `LoginProtectionService` now catches a
cache failure in every check, increment and reset (login lockout and registration throttle), logs it
at Warning, and continues as if no counter state exists: a check answers success and an increment or
reset is a no-op. Caller cancellation still propagates.

Fail open was chosen over fail closed for three reasons. `CacheSettings` already promises that a
cache outage never becomes an error, and login is the one path where breaking that promise locks
every user out of every service at once. The counters are ephemeral by design (expiry is the reset),
so an outage only shortens a lockout that would have lapsed anyway. And guessing is still bounded
while the cache is down, because ADR-019's `auth-ip` per-IP window on login and register keeps its
own in-process state and is unaffected by the outage (it is deliberately never Redis-backed). It is
also the posture the framework already takes for the distributed request limiter,
`RedisFixedWindowRateLimiter`, which permits the request and logs a warning on a Redis fault. The cost is that a lockout already in force is
not enforced during the outage; the Warning log makes that window visible.

## Revision (2026-10-06)
No behavior changed; this pass corrected anchors only.

- The Trade-offs examples of a host calling `AddCommonHybridCacheWhenRedisConfigured` now point at
  `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:138` and
  `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:102`.
- The login-path order recorded in the 2026-09-07 Revision still holds (credential check, verify,
  gate); its anchors in
  `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs` have moved and
  now read: `HasStoredCredential` check `:153` (defined `:607`), `BurnPasswordVerificationCost` call
  `:155` (defined `:615`, throwaway verify `:624`), password verify `:161`, failed-attempt increment
  `:163`, `Auth.InvalidCredentials` `:158` and `:165`, `ValidateLoginCandidateAsync` gate call `:172`
  (hook declared `:581`).
- Every other live anchor (`ChangePasswordHandlerBase.cs`, `DependencyInjection.Caching.cs`,
  `HybridCacheService.cs`, `PasswordHasher.cs`) was re-verified against current source and is
  unchanged.

## Revision (2026-10-07)
Re-verified against current source. The lockout model, the backoff formula, the registration
throttle, the non-atomic counters and the fail-open posture are unchanged. What moved is the HTTP
answer to a lockout, which the 2026-10-03 and 2026-10-06 revisions did not record.

1. **A lockout answers `429`, not `401`.** `CheckLockoutAsync` fails with
   `Error.TooManyRequests("Auth.TooManyAttempts", ...)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:68`); the error
   code is unchanged, the error type is not (Common 1.219.0, `MMCA.Common/CHANGELOG.md:286`).
   `AuthenticationServiceBase.LoginAsync` returns that error unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:139`), as does
   `ChangePasswordHandlerBase` (`ChangePasswordHandlerBase.cs:89-92`), and
   `ApiControllerBase.HandleFailure` resolves the status through `ErrorHttpMapping`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:48`), which maps
   `TooManyRequests` to `429` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:31`).
   The Decision, the "Returns `Result`" bullet, the ADR-019 comparison in Rationale and the
   targeted-DoS trade-off were corrected: the edge no longer maps every failure to one uniform `401`.
2. **The registration throttle still answers `401`.** `CheckRegistrationRateLimitAsync` fails with
   `Error.Unauthorized("Auth.RegistrationRateLimitExceeded", ...)` (`LoginProtectionService.cs:150`),
   mapped to `401` (`ErrorHttpMapping.cs:26`).
3. **The `auth-ip` list in Related is complete.** Besides login and register
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:72`, `:96`) and
   the password-reset pair (`PasswordResetAuthControllerBase.cs:78`, `:102`), the policy also sits on
   the two email-confirmation endpoints (`EmailConfirmationControllerBase.cs:81`, `:109`).
4. Anchors re-verified against current source: `HybridCacheService.IncrementAsync` is declared at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:264` (the
   Decision anchor was re-pointed; `:253` falls inside its remarks), with both legs still past L1
   (the read at `:271` through `SharedStoreReadOptions`, `:86-90`; the write at `:280`). The `:253` anchor in the 2026-10-01 Revision and the "unchanged" note in the 2026-10-06
   Revision record those passes as written.

## Revision (2026-10-21)
Re-verified against current source. The lockout model, the backoff formula, the registration
throttle, the non-atomic counters, the fail-open posture and the `429` / `401` answers are
unchanged. Three behaviors the earlier revisions did not record were added (items 2 to 4), one
recorded behavior was corrected (item 1), and the live anchors
were re-pointed. Anchors inside the dated revisions above (including the "one throwaway
verification" wording and the `:615` / `:624` anchors of the 2026-09-07 and 2026-10-06 passes, and
`MMCA.Common/CHANGELOG.md:286` in the 2026-10-07 pass) record those passes as written.

1. **The timing burn is a discarded hash, not a decoy verify.** `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:623`, called at
   `:155`) returns early for a blank password (`:625-628`) and otherwise runs
   `passwordHasher.HashPassword` and discards the result (`:630`). Its remarks (`:615-622`) give the
   reason: hashing and verifying each run the hasher's key derivation once, while a verify against
   fixed decoy material is answered instantly by a hasher that rejects wrong-sized material, which
   reopens the timing gap. Every login branch still pays the same key-derivation cost.
2. **A wrong second-factor code counts as a failed attempt.** `ChallengeSecondFactorCountingFailuresAsync`
   (`AuthenticationServiceBase.cs:548`) increments the same email-keyed counter when the challenge
   fails with `TwoFactorInvalidCode` (`:557`), so the second factor cannot be guessed outside the
   lockout. The Decision's call-sequence bullet now says so.
3. **Change-password rejects a credential-less account before the lockout check.**
   `ChangePasswordHandlerBase` answers `Auth.InvalidCurrentPassword` without touching the counter
   when the stored hash or salt is empty
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs:96-100`),
   then builds its key (`:102`) and runs check, increment and reset as before.
4. **The hybrid-cache checks bypass L1 too, not only the increment.** `LoginProtectionService` reads the
   lockout flag and the registration count through `GetFromSharedStoreAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:59`, `:141`),
   which `HybridCacheService` implements against the shared store only (`HybridCacheService.cs:216`).
5. Anchors re-verified against current source: `ChangePasswordHandlerBase.cs` constructor dependency
   `:61`, `CheckLockoutAsync` `:103` (lockout returned unchanged at `:104-107`), increment `:111`,
   reset `:116`, `password-change:{userId}` key `:145-146`; `HybridCacheService.IncrementAsync`
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:326`, read leg
   through `SharedStoreReadOptions` at `:333` (defined `:89-94`), write leg with both L1 flags at
   `:342`; `AddCommonHybridCacheWhenRedisConfigured` at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:139` and
   `MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:103`; the Common 1.219.0 entry
   moving the lockout to `TooManyRequests` at `MMCA.Common/CHANGELOG.md:605` (heading `:593`).
   `LoginProtectionService.cs:68`, `:150` and `AuthenticationServiceBase.cs:139` are unchanged.

## Revision (2026-10-26)
Re-verified against current source. The lockout model, the backoff formula, the registration
throttle, the non-atomic counters, the fail-open posture and the `429` / `401` answers are
unchanged, and the login steps still run in the recorded order (lockout check, credential check,
verify, app gate, email-confirmation gate, second factor). Two recorded statements were corrected
(items 1 and 2), one step the earlier revisions did not record was added (item 3), and the live
anchors were re-pointed. Text and anchors inside the dated revisions above (including
`MMCA.Common/CHANGELOG.md:605` and its heading `:593` in the 2026-10-21 pass, and the "same
key-derivation cost" wording of the 2026-09-07 and 2026-10-21 passes) record those passes as written.

1. **The verifier accepts two hash shapes, not one.** The 2026-09-07 Revision says
   `PasswordHasher.VerifyPassword` rejects anything other than a 64-byte hash over a 32-byte salt.
   It now accepts a `SaltSize` salt (32 bytes,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:25`) with either a
   legacy `HashSize` hash (64 bytes, `:28`) or a versioned hash of `VersionedHashSize` (a header
   plus the 64-byte hash, `:46`) whose header reads back as valid, and rejects every other shape
   (`VerifyPassword` `:77`, the guard at `:90`, `TryReadIterations` `:122`). The point the
   2026-09-07 item makes still holds: an external-OAuth account (ADR-036) carries an empty hash and
   salt, matches neither shape, and is unreachable by password login. The versioned work factor
   itself is ADR-133's decision.
2. **Login branches no longer all pay the same key-derivation cost.** The 2026-09-07 Status line and
   the 2026-10-21 Revision (item 1) say every branch pays one cost. The burn for an unknown or
   credential-less address hashes at the current work factor (`Iterations` 210,000,
   `PasswordHasher.cs:34`, used by `HashPassword` at `:66`; the discarded hash at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:655`), while a
   legacy 64-byte record verifies at `LegacyIterations` 600,000 (`PasswordHasher.cs:37`, read back by
   `TryReadIterations` at `:122-127`). The code states the gap (`AuthenticationServiceBase.cs:643-645`):
   a legacy account is distinguishable from a missing address by timing until its owner signs in once.
   ADR-133 accepts that as a trade-off (its Trade-offs section, "Legacy accounts are distinguishable by
   timing until they sign in once"). A current-format record and the burn still cost the same.
3. **A successful sign-in ends with a best-effort rehash.** After the counter reset (`:224`) and token
   issue (`:230`), `LoginAsync` calls `RehashPasswordIfNeededAsync` (`:237`), which upgrades an
   outdated hash when the user implements `IPasswordRehashableUser`; a failure is logged and never
   fails the sign-in (Common 1.252.0, `MMCA.Common/CHANGELOG.md:183`, heading `:171`). It runs after
   every protection check, so it adds no lockout behavior. The email-confirmation gate,
   `CheckEmailConfirmed` (`:199`), sits between the app gate and the second factor.
4. Anchors re-verified against current source: `LoginProtectionService.cs` lockout failure
   `Error.TooManyRequests` `:70`, registration failure `Error.Unauthorized` `:152`, shared-store reads
   `:61` (lockout flag) and `:143` (registration count);
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs` lockout check
   and pass-through `:153-156`, `HasStoredCredential` check `:170` (defined `:627`),
   `BurnPasswordVerificationCost` call `:172` (defined `:648`, discarded `HashPassword` `:655`),
   verify `:178`, failed-attempt increment `:180`, `Auth.InvalidCredentials` `:175` and `:182`,
   `ValidateLoginCandidateAsync` gate call `:189` (hook declared `:601`),
   `ChallengeSecondFactorCountingFailuresAsync` `:568` with its increment at `:577`;
   `HybridCacheService.IncrementAsync`
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/HybridCacheService.cs:327`, read leg
   through `SharedStoreReadOptions` at `:334` (defined `:90-95`), write leg with both L1 flags at
   `:343`, `GetFromSharedStoreAsync` `:217`; `AddCommonHybridCacheWhenRedisConfigured` in every
   service host, four in ADC (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:145`,
   Conference `:210`, Engagement `:122`, Notification `:125`) and three in Store
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:109`, Catalog `:114`, Sales
   `:120`); the Common 1.219.0 entry moving the lockout to `TooManyRequests` at
   `MMCA.Common/CHANGELOG.md:820` (heading `:808`). `ChangePasswordHandlerBase.cs` (`:61`, `:96-100`,
   `:103`, `:111`, `:116`, `:145-146`), `DependencyInjection.Caching.cs:202-214`,
   `ApiControllerBase.cs:48` and `ErrorHttpMapping.cs:26`, `:31` are unchanged.

## Revision (2026-10-28)
Re-verified against current source. No behavior changed: the lockout model, the backoff formula,
the registration throttle, the non-atomic counters, the fail-open posture, the `429` / `401` answers
and the login step order are as the 2026-10-26 Revision records them. Two live anchors moved after
Common #615 and ADC #298; the anchors inside the dated revisions above (including the "unchanged"
note on `DependencyInjection.Caching.cs:202-214`, `Program.cs:145` and the `MMCA.Common/CHANGELOG.md`
lines of the 2026-10-26 pass) record those passes as written.

1. Anchors re-verified against current source: the guarded
   `AddCommonHybridCacheWhenRedisConfigured` now runs
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:218-230`
   (declaration `:218`, connection-string guard `:224`, the `AddCommonHybridCache` call `:226`;
   `:202-214` is now its XML doc comment, and `AddCommonHybridCache` itself is declared at `:157`),
   and the ADC Identity host calls it at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:146`. The Decision and Trade-offs
   anchors were re-pointed. For the record, the CHANGELOG entries cited by the 2026-10-26 pass now sit
   at `MMCA.Common/CHANGELOG.md:863` (Common 1.219.0 lockout to `TooManyRequests`, heading `:851`)
   and `:226` (Common 1.252.0 best-effort rehash, heading `:214`).

## Revision (2026-11-04)
Common v1.277.0 (Common PR #668) removed `DistributedCacheService`. No behavior of this record changed:
the counters stay a non-atomic read-modify-write with both legs on L2, and every ADC and Store host
already ran them on `HybridCacheService`. What changed is that the hybrid cache is now the only
shared-store implementation: a host that registers a distributed cache without `AddCommonHybridCache`
fails when `ICacheService` resolves, rather than falling back to a per-replica store
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:80-91`). The same
release folds prefix-invalidation generation tokens into every stored key; on a failed token read, a
boundary the process never saw reads as the shared baseline, so the lockout flag and the failure counters
stay in the keyspace every replica shares during a Redis outage
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/CachePrefixGenerations.cs:52-58`). The
Decision and Alternatives rejected entries now name `HybridCacheService.IncrementAsync`
(`HybridCacheService.cs:342`) and the guarded helper at `DependencyInjection.Caching.cs:221-233`; the
dated revisions above that name `DistributedCacheService` record the code as it stood then.

## Revision (2026-11-07)
A lockout is no longer silent. The lockout model, the backoff formula, the thresholds, the answers and
the fail-open posture are unchanged; what changed is that an operator now sees an account lock.

1. **One Warning when the lockout first trips.** `IncrementFailedAttemptsAsync` sets the lockout flag
   whenever the counter is at or above `MaxFailedAttempts`, and logs only when the counter equals it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:99`, `:108`,
   `:110-115`): "Login protection lockout tripped for key {KeyHash}; locked out for {LockoutSeconds}s"
   (`:224-225`). A stuffing run that keeps guessing past the threshold extends the lockout but adds no
   lines, so the log carries one line per locked account rather than one per attempt. The check reads
   the same non-atomic counter the Alternatives below accept, so two truly concurrent attempts that read
   the same prior value can both reach the threshold and log twice; that is the same narrow window that
   lets such a burst slip under the threshold.
2. **A hashed key, never the email.** `{KeyHash}` is the first 12 hex characters (48 bits,
   `LogKeyHashLength`, `:35-36`) of the key segment the lockout cache entry already uses
   (`LogKeyHash`, `:211-217`): `EmailIdentity.KeySegment`, the SHA-256 of the normalized address
   (`.../Infrastructure/Auth/EmailIdentity.cs:25-26`). A full unsalted digest of a guessable address can
   be reversed by hashing candidates; a 48-bit prefix matches too many addresses to name one, while still
   correlating repeated lockouts of the same account (`:212-216`). No IP address or user agent is logged.
3. The refresh-token reuse Warning that pairs with it on the session side is recorded in
   [ADR-097](097-multi-device-refresh-sessions.md)'s Amendment (2026-11-07). Failed attempts are still
   not stored in a table.

## Revision (2026-11-23)
Re-verified against current source. The lockout model, the backoff formula, the thresholds, the
registration throttle, the non-atomic counters, the fail-open posture, the `429` / `401` answers and
the login step order are unchanged. Six behaviors moved since the earlier revisions and are
recorded below; the live Decision, Trade-offs, Alternatives and Related text was corrected to match.
Text and anchors inside the dated revisions above (including the 210,000 burn and "A current-format
record and the burn still cost the same" of the 2026-10-26 pass, the "one line per locked account"
of the 2026-11-07 pass, and the `MMCA.Common/CHANGELOG.md` lines) record those passes as written.

1. **The burn derives at the most expensive work factor, which inverts the timing gap.**
   `PasswordHasher` sets `BurnIterations` to the larger of `Iterations` (210,000) and
   `LegacyIterations` (600,000)
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:34`, `:37`, `:64`) and
   implements `IPasswordHasher.BurnVerificationCost` at that count over a fresh salt (`:114-119`; the
   interface default, a plain `HashPassword`, is
   `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/IPasswordHasher.cs:39`).
   `BurnPasswordVerificationCost`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:955`) calls it
   at `:962`. A legacy record is therefore no longer distinguishable from a missing address. A
   current-format record, though, is written and verified at 210,000 (`PasswordHasher.cs:72`,
   `:102`), so an unknown or credential-less address now costs roughly 2.9 times a wrong password on
   an existing current-format account. No padding or delay equalizes the two branches. The gap the
   2026-10-26 Revision records as closed for current-format accounts is open in the other direction;
   it stays open until the burn and the current verify cost the same.
2. **A lockout carries its expiry.** The trip writes a lockout-until key beside the flag with the same
   TTL (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:69`,
   `:162-166`), `CheckLockoutAsync` reads it only when locked (`:86-90`) and attaches the remaining
   time as `RetryAfter` (`:107`), and `ApiControllerBase` turns it into a `Retry-After` header on the
   `429` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:74`,
   `:87-99`). `ResetFailedAttemptsAsync` now removes three keys, not two (`LoginProtectionService.cs:187-189`).
3. **Every failed attempt now logs, not only the trip.** `IncrementFailedAttemptsAsync` writes an
   Information line, "Login protection recorded a failed attempt for key {KeyHash}; {AttemptCount} in
   the current window", on every increment (`LoginProtectionService.cs:145-149`, message `:283`), and
   `AuthenticationServiceBase` writes a Warning "Password sign-in failed ({Outcome}) for address hash
   {EmailHash}" for every failed sign-in, the locked-out outcome included
   (`AuthenticationServiceBase.cs:979`, message `:1059`). The lockout-tripped Warning still fires once
   per locked account (`LoginProtectionService.cs:170-173`), but a stuffing run now adds log lines
   per attempt. Both lines carry a truncated hash, never the address.
4. **Three more principal-keyed call sites.** `ConfirmTwoFactorEnrollmentHandlerBase`,
   `DisableTwoFactorHandlerBase` and `RegenerateRecoveryCodesHandlerBase` run check, increment and
   reset on `two-factor:{userId}`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/TwoFactor/TwoFactorAttemptKey.cs:20-21`).
   Store subclasses all three; ADC subclasses none. The login password branch also rejects an ADR-140
   service account like a credential-less one (`AuthenticationServiceBase.cs:197-210`, `:938-939`).
5. **The `auth-ip` list grew.** Besides login and register
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:78`, `:103`), the
   password-reset pair and the email-confirmation pair, the policy sits on
   `MachineClients/MachineTokenControllerBase.cs:48`, `OAuthControllerBase.cs:176`,
   `Passkeys/PasskeysControllerBase.cs:232`, `:257` and `SignInLinks/SignInLinkControllerBase.cs:83`,
   `:111`. The Related entry was corrected.
6. **Hosts reach the hybrid cache through the service-host builder.** No ADC or Store host calls
   `AddCommonHybridCacheWhenRedisConfigured` directly; `AddMmcaServiceHost` does
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:95`), and all
   seven hosts call it (ADC Conference `Program.cs:82`, Engagement `:58`, Identity `:82`,
   Notification `:58`; Store Catalog `:32`, Identity `:37`, Sales `:51`).
7. Anchors re-verified against current source: `LoginProtectionService.cs` `TooManyRequests` `:103`,
   `Unauthorized` `:221`, shared-store reads `:82`, `:88`, `:212`, trip `:151`, `LogKeyHashLength`
   `:45`, `LogKeyHash` `:276` (doc `:270-275`), lockout-tripped message `:287`;
   `ErrorHttpMapping.cs` `401` `:29`, `429` `:34`, most-severe ranking `:54-55`;
   `ApiControllerBase.cs` `HandleFailure` `:49`, status `:62`; `HybridCacheService.cs`
   `IncrementAsync` `:362` (read leg `:369`, write leg with both L1 flags `:378`),
   `SharedStoreReadOptions` `:92-96`, `GetFromSharedStoreAsync` `:266`; `DependencyInjection.Caching.cs`
   guarded helper `:226` (guard `:232`, call `:234`), `AddCommonHybridCache` `:162`, the throw in the
   `ICacheService` factory when an L2 is registered without the hybrid service over it `:79-93` (message `:89-92`); `AuthenticationServiceBase.cs`
   request validation `:170-177`, lockout check `:180` (passed through `:186`), credential check
   `:201`, burn `:203`, verify `:212`, increments `:204` and `:214`, app gate `:226` (hook `:906`),
   `CheckEmailConfirmed` `:239` (defined `:829`), second factor `:248` (defined `:873`, increment
   `:880-882`), reset `:274`, rehash `:295` (defined `:1001`), registration check `:322` and increment
   `:385`; `ChangePasswordHandlerBase.cs` `:60`, `:95-99`, `:101`, `:102`, `:110`, `:115`,
   `:144-145`.

## Revision (2026-12-02)
Re-verified against current source for the behaviors below. The lockout model, the backoff formula,
the thresholds, the non-atomic counters and the fail-open posture are unchanged. Three behaviors
moved; the live Status, Decision (the registration bullet and the "Returns `Result`" bullet) and
Rationale were corrected to match. The `401` for the registration throttle that the 2026-10-07
Revision (item 2) records as kept, and that the 2026-10-21 to 2026-11-23 passes restate, is reversed;
those passes record the code as it stood then.

1. **Every pre-authentication request throttle answers `429` with a `Retry-After` header.**
   `CheckRegistrationRateLimitAsync` fails with `Error.TooManyRequests("Auth.RegistrationRateLimitExceeded", ...)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.cs:218-219`)
   carrying the registration window as `RetryAfter` (`:223`); the error code is unchanged, the
   error type is not. The three emailed-token request throttles take the same shape, each with its
   `RequestWindowMinutes` as `RetryAfter`: password reset
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs:77`,
   `RetryAfter` `:82`), email confirmation (`.../Infrastructure/Auth/EmailConfirmationTokenService.cs:67`,
   `:72`) and sign-in link (`.../Infrastructure/Auth/SignInLinks/SignInLinkTokenService.cs:73`, `:78`).
   `ErrorHttpMapping` maps `TooManyRequests` to `429`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Middleware/ErrorHttpMapping.cs:33`), and a
   `TooManyRequests` error carrying `RetryAfter` gets the `Retry-After` header the Decision describes
   for a lockout. The `RetryAfter` is the full window, not the time left in it: a client may wait
   longer than it strictly needs to, never less. A throttled caller now gets the status and header a
   locked-out one gets, rather than the status a wrong credential gets.
2. **A lock whose marker cannot be confirmed answers `503`.** `SoftDeletedUserCache.MarkDeletedForAsync`
   writes the deleted-or-locked marker, reads it back through `GetFromSharedStoreAsync` (the read the
   middleware makes), retries once, and throws `InvalidOperationException` when the shared store still
   does not hold it
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/SoftDeletedUserCache.cs:97`, loop
   `:106-113`, read-back `:109`, throw `:115`). The read-back exists because a two-level cache does
   not report a failed shared-store write (`:89-96`), the same L1 trap the counters avoid by reading
   past L1. `UserAdministrationServiceBase.SetLockedAsync` keeps the lock it already saved
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs:136`),
   writes the marker (`:142`), revokes the refresh sessions regardless (`:143`), and when the marker
   was not confirmed answers `Error.Unavailable` with code `UserAdministration.LockMarkerNotWritten`
   (`:146-149`, code constant `:74`, error `:284-288`), mapped to `503` (`ErrorHttpMapping.cs:34`).
   The account's already-issued access tokens keep working until they expire, so the administrator is
   told to lock again rather than shown a success; a failed marker clear on an unlock stays best
   effort, since it only keeps tokens refused longer (`UserAdministrationServiceBase.cs:27-33`). The
   lock is an administrator action, not a throttle; it is recorded here because it rides the same
   shared-store read discipline as the counters.
3. **Passkey ceremonies require user verification.** `Fido2PasskeyCeremony` sets
   `UserVerification = UserVerificationRequirement.Required` on both ceremonies, registration and
   sign-in (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/Fido2PasskeyCeremony.cs:40`, `:89`), so an
   authenticator response that proves presence without verification (no PIN or biometric) is refused
   at both. The two passkey endpoints stay under `auth-ip` as the 2026-11-23 Revision (item 5) records.

## Revision (2026-12-06)
Re-verified against current source. **This revision reverses the earlier decision that the counters
stay a non-atomic read-modify-write**, recorded in the Decision, in the Alternatives rejected entry
and as "unchanged" in every revision from 2026-10-07 to 2026-12-02: Common v1.325.0 removed
`ICacheService.IncrementAsync` and moved the counters to an atomic, fixed-window `ICounterStore`
(`MMCA.Common/CHANGELOG.md:401`, heading `:395`). The email-keyed lockout, the backoff formula, the
thresholds, the per-IP registration throttle, the `429` answers with `Retry-After` and the login
step order are unchanged. The live Status, Decision, Rationale, Trade-offs, Alternatives rejected and
Related text was corrected; the dated revisions above record the code as it stood then.

1. **The counters are atomic and their windows are fixed.** `ICounterStore.IncrementAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs:34`) sets a
   counter's lifetime only on the increment that creates it (`:11-13`). `RedisCounterStore`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:36`) runs
   `INCRBY` plus a first-increment `EXPIRE` as one Lua script (`:90-91`;
   `MMCA.Common/Source/Build/Redis/RedisCounterScript.cs:24-27`) on plain strings under `ctr:`
   (`:17-21`), and `InMemoryCounterStore`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/InMemoryCounterStore.cs:24`) serves a
   host without Redis (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:137-149`).
   `LoginProtectionService` takes the store (`LoginProtectionService.cs:44`) and increments at `:155`
   and `:260`. A parallel burst of guesses no longer undercounts, and the attempt and registration
   windows no longer slide on every write. Both remedies the 2026-07-25 pass declined (a Lua script,
   and moving the counters off `IDistributedCache`) are what shipped.
2. **The state is split across two stores.** The counters live in `ICounterStore`; the lockout flag
   and lockout-until stay in `ICacheService` (`LoginProtectionService.cs:16-17`) and are still read
   through `GetFromSharedStoreAsync` (`:104`, `:110`). The registration count is read through
   `ICounterStore.GetAsync` (`:227`), not through the cache, and the reset clears the attempts counter
   through `ICounterStore.ResetAsync` (`:205`) and the two cache keys through `RemoveAsync`
   (`:206-207`). `HybridCacheService` keeps no counters (`HybridCacheService.cs:43-44`).
3. **A Redis fault no longer fails the counters open.** `RedisCounterStore` falls back to its
   in-process store (`RedisCounterStore.cs:24-28`, `:96-100`), so counting continues per replica
   through an outage (`LoginProtectionService.cs:29-31`). The fail-open posture the 2026-10-03
   Revision records now applies to the lockout-flag read and write only (`:114-118`, `:194-197`).
   Hosts select `RedisCounterStore` through the multiplexer that `AddRedisCaching` registers
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs:91`;
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Caching/RedisCachingExtensions.cs:78`), not through
   `HybridCacheService`.
4. **The timing burn derives at the current work factor again.** `PasswordHasher.BurnIterations` is
   `Iterations`, 210,000
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordHasher.cs:34`, `:61-67`), and
   `BurnVerificationCost` derives at it (`:117-122`). An unknown or credential-less address now costs
   what a current-format account costs, and a legacy record (`LegacyIterations` 600,000, `:37`)
   answers slower until its first sign-in re-derives it, which is the state the 2026-10-26 Revision
   records and ADR-133 accepts. The roughly 2.9 times gap of the 2026-11-23 Revision (item 1) is gone.
5. **An account claim is a sixth framework call site.** `AccountClaimService`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs:22`)
   runs an email-keyed `CheckLockoutAsync` (`:36`) and `IncrementFailedAttemptsAsync` (`:47`) around
   its current-password proof and resets the counter from `ClearFailedAttemptsAsync` (`:85-86`).
6. **Two behaviors the earlier revisions did not record.** A lockout trip adds one to the untagged
   `mmca.auth.lockout` meter counter (`LoginProtectionService.cs:64-67`, added at `:190`), and the
   registration key hashes the client's partition key, which counts an IPv6 address as its /64
   (`:271-287`).
7. **`auth-ip` covers two OAuth endpoints, not one.** The policy sits on
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:178` and
   `:316`, which makes 13 endpoints in all. The Related entry was corrected.
8. **The `Retry-After` header also answers a `503`.** `ApiControllerBase` sends it for a `503` whose
   `Unavailable` error carries a `RetryAfter`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/ApiControllerBase.cs:96-98`), as well
   as for the `429` the Decision describes.
9. Anchors re-verified against current source: `LoginProtectionService.cs` `TooManyRequests`
   `:125-128`, `RetryAfter` `:129`, `LockoutUntilKey` `:91`, backoff `:174`, trip writes `:176-181`,
   registration failure `:239-242` with `RetryAfter` `:244`, missing-IP no-ops `:218-221` and
   `:252-255`, `LogKeyHashLength` `:50`, `LogKeyHash` `:302`, Information message `:309-310` (written
   at `:160-164`), lockout Warning `:313-314` (written at `:187-191`); `AuthenticationServiceBase.cs`
   lockout check `:174` (returned at `:177`), credential-less branch `:198` (burn `:200`, increment
   `:201`), wrong-password increment `:211`, app gate `:223` (hook `:914`), `CheckEmailConfirmed`
   `:236`, second factor `:245` (method `:881`, check `:888`, increment `:890`), reset `:272`, rehash
   `:293` (defined `:1009`), registration check `:320` and increment `:383`, `CanSignInWithPassword`
   `:946`, `BurnPasswordVerificationCost` `:963`, `SignInFailed` `:981`, failed-sign-in Warning
   message `:1067`; `ResetPasswordHandlerBase.cs:46`, `:120`; `ApiControllerBase.cs` `HandleFailure`
   `:50`, status `:63`, `SetRetryAfter` call `:75`, method `:89-112`; `ErrorHttpMapping.cs` `429`
   `:33`, most-severe ranking `:54-55`; `DependencyInjection.Caching.cs` `ICacheService` factory
   `:84-105` (throw `:94-97`), `AddCommonHybridCache` `:198`, guarded helper `:264` (guard `:270`,
   call `:272`); `HybridCacheService.cs` `GetFromSharedStoreAsync` `:265`;
   `ServiceHostBuilderExtensions.cs` `AddCommonHybridCacheWhenRedisConfigured` `:97`;
   `AddMmcaServiceHost` in every service host, four in ADC (Conference `Program.cs:88`, Engagement
   `:59`, Identity `:76`, Notification `:58`) and three in Store (Catalog `:33`, Identity `:38`, Sales
   `:52`); `EmailIdentity.cs` `KeySegment` `:25-26`, trim-and-lowercase fallback `:43`.
   `ChangePasswordHandlerBase.cs` (`:60`, `:95-99`, `:102`, `:110`, `:115`, `:144-145`), the three
   two-factor bases and `TwoFactorAttemptKey.cs:20-21` are unchanged.

## Revision (2026-12-08)
Re-verified against current source. No behavior changed: the atomic fixed-window counters, the
email-keyed lockout, the backoff formula, the thresholds, the per-IP registration throttle, the `429`
answers with `Retry-After` and the login step order are as the 2026-12-06 Revision records them. What
moved is the file layout: Common #870 split `AuthenticationServiceBase<TUser>` into partial files by
concern, so the login, sign-in-gate and registration steps now sit in
`AuthenticationServiceBase.Login.cs`, `AuthenticationServiceBase.SignInGates.cs` and
`AuthenticationServiceBase.Registration.cs`. The live Decision anchors were re-pointed; the anchors
inside the dated revisions above (including the `AuthenticationServiceBase.cs` lines and
`MMCA.Common/CHANGELOG.md:401` of the 2026-12-06 pass and the `SoftDeletedUserCache.cs` lines of the
2026-12-02 pass) record those passes as written.

1. Anchors re-verified against current source:
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs` lockout
   check `:46` (returned through `SignInFailed` at `:49`), credential-less branch `:70` (burn `:72`,
   increment `:73`), wrong-password increment `:83`, app gate call `:95`, `CheckEmailConfirmed` call
   `:108`, second-factor call `:117`, reset `:144`, rehash call `:165` (defined `:243`),
   `CanSignInWithPassword` `:180`, `BurnPasswordVerificationCost` `:197`, `SignInFailed` `:215`;
   `AuthenticationServiceBase.SignInGates.cs` `CheckEmailConfirmed` `:24`,
   `ChallengeSecondFactorCountingFailuresAsync` `:68` (`TwoFactorInvalidCode` check `:75`, increment
   `:77`), `ValidateLoginCandidateAsync` hook `:101`; `AuthenticationServiceBase.Registration.cs`
   registration check `:41` and increment `:104`; the failed-sign-in Warning message stays in
   `AuthenticationServiceBase.cs:184`. The Common 1.325.0 entry moving the counters to `ICounterStore`
   is at `MMCA.Common/CHANGELOG.md:470` (heading `:464`); the Decision and Alternatives rejected
   anchors were re-pointed.

## Revision (2026-12-18)
Re-verified against current source. The atomic fixed-window counters, the backoff formula and its cap,
the failed-attempt window, the per-IP registration throttle, the `429` answers and the login step order
are unchanged. What moved is what a lockout is counted against: Common v1.343.0
(`MMCA.Common/CHANGELOG.md:74`, heading `:50`) replaced the single email-keyed lockout with two scopes,
and the same release made lockouts keep applying, per replica, through a cache outage. The live Context, Decision, Rationale,
Trade-offs, Alternatives rejected and Related text was corrected; the dated revisions above, including
the fail-open lockout flag and the "untagged" meter counter of the 2026-12-06 pass, record the code as
it stood then.

1. **The lockout counts in two scopes.** Each failure counts against the account on the client's network
   (IPv4 /24, IPv6 /64, threshold `MaxFailedAttempts`, default 5) and against the account on every
   network (threshold `MaxFailedAttemptsPerAccount`, a new setting, range 1 to 100000, default 50)
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs:87-88`,
   scopes `:285-310`, network key `:318-344`;
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionSettings.cs:20`, `:29-30`). A
   network lockout refuses only that network. The unknown-network bucket keeps the earlier key shape,
   `login:attempts:{account}`; a known network appends `:net:{hash}`, and the account scope has
   `login:account-*` keys of its own. ADC, Store and Helpdesk override neither threshold.
2. **The targeted-DoS trade-off narrows and the distributed-guessing bound rises.** Locking an owner out
   from another network now takes 50 failures, not 5; in exchange, a guesser spread across networks
   is bounded by 50, not 5. The Rationale's claim that the low threshold holds however many addresses
   the attempts come from was corrected.
3. **The interface takes the client address.** `ILoginProtectionService` gained `clientIpAddress`
   overloads and marked the email-only ones `[Obsolete]`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/ILoginProtectionService.cs:32`, `:47`, `:59`,
   `:70`, `:81`, `:96`). The login path passes the address; change-password, password reset, account
   claim and the three two-factor bases pass null.
4. **A password reset or an account claim no longer lifts every lockout.** Both clear the account scope
   and the unknown-network bucket; a lockout on a known network expires on its own
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:120-122`,
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/EmailConfirmation/AccountClaimService.cs:88-89`).
5. **Lockouts keep applying through a cache outage, per replica.** A lockout is also recorded as a marker counter in `ICounterStore`,
   and the check honors either record (`LoginProtectionService.Lockout.cs:159-163`, `:170-180`, written
   at `:244-245`; `MMCA.Common/CHANGELOG.md:76`). On a Redis fault the marker is read from the
   replica's in-process store, so a lockout recorded in Redis before the fault is not carried over
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:104-124`). The
   check fails open only when the counter store fails too. A reset therefore clears
   four keys per scope (`LoginProtectionService.Lockout.cs:268-271`), and a lockout known only from its
   marker answers `429` without a `Retry-After` header.
6. **The lockout signals carry the scope.** `mmca.auth.lockout` is tagged `mmca.auth.lockout.scope`
   (`LoginProtectionService.Lockout.cs:33-35`, `:259`), and the lockout Warning ends with
   `({LockoutScope} scope)` (`LoginProtectionService.cs:174`). Both fire once per scope at its threshold,
   so one account can produce one line per locked network plus one for the account. The per-attempt
   Information line carries the network-scope count, and is skipped when that count is unavailable
   (`LoginProtectionService.Lockout.cs:94-100`).
7. **ADR-019's global limiter meters anonymous callers.** It counts them per client address at
   `RateLimiting:AnonymousPermitLimit`, 300 a minute by framework default
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:128`;
   `MMCA.Common/CHANGELOG.md:72`); ADC and Store services set it to 0
   (`MMCA.ADC/infra/main.bicep:2776`, `MMCA.Store/infra/main.bicep:2194`). The Context and Related text
   that called anonymous traffic exempt was corrected.
8. Anchors re-verified against current source: `LoginProtectionService.cs` store split `:15-16`,
   constructor `:44-49`, `LogKeyHashLength` `:52`, meter `:67-70`, registration check `:77-108`,
   registration increment `:111-130`, registration key `:132-148`, `LogKeyHash` `:163`;
   `LoginProtectionService.Lockout.cs` check `:45-75`, shared-store reads `:145` and `:150`, window
   `:212-215`, backoff `:238`, lockout writes `:244-251`, reset `:268-271`;
   `AuthenticationServiceBase.SignInGates.cs` `:69`, `:77`, `:79`; `ChangePasswordHandlerBase.cs` check
   `:104`, increment `:112`, reset `:117`, key `:146-147`; `AccountClaimService.cs` `:39`, `:50`,
   `:88-89`; the two-factor sequences `ConfirmTwoFactorEnrollmentHandlerBase.cs:78-93`,
   `DisableTwoFactorHandlerBase.cs:57-84` and `RegenerateRecoveryCodesHandlerBase.cs:60-85`; the Common
   1.325.0 counter entry `MMCA.Common/CHANGELOG.md:578` (heading `:572`).
   `AuthenticationServiceBase.Login.cs` (`:46`, `:73`, `:83`, `:144`) is unchanged.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The counters, their scopes and the numbers are unchanged; one more path uses them. An outside
sign-in of an account with a second factor takes the code now ([ADR-036](036-external-oauth-login.md)), so
`IssueTokensAsync` runs it under this lockout: the check comes before the code is looked at, a wrong code increments
both counters, and only a factor that verified resets them
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.SignInGates.cs:114-137`). A refused
call that brought no code counts nothing. One outside sign-in also ends at its own fifth wrong code. The status and
the `Retry-After` header are built in `ErrorHttpMapping.BuildFailure`, which the OAuth controller shares, so a
lockout answers the same 429 there.

## Alternatives rejected
- **Keeping the counters a non-atomic read-modify-write on `ICacheService`.** The counters were a get,
  add one, set through `ICacheService.IncrementAsync` (decided in Common v1.125.2, PR #119, and
  re-affirmed on 2026-07-25), because an earlier Redis `INCR` wrote a Redis **string** into a keyspace
  where `StackExchangeRedisCache` stores every entry as a Redis **hash**, so the next read returned
  `WRONGTYPE` and answered 500. That shape let a burst of concurrent guesses overwrite each other's
  increments and stay under `MaxFailedAttempts`, and it slid every window forward on each write.
  Common v1.325.0 rejected it in favor of both remedies the 2026-07-25 pass had declined: the
  counters left `IDistributedCache` for their own `ctr:` keyspace of plain Redis strings, and the
  increment became a Lua script (`MMCA.Common/CHANGELOG.md:578`;
  `MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs:4-8`;
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:10-13`). Because
  the counter keys never meet a cache entry, the `WRONGTYPE` failure that motivated the
  read-modify-write cannot recur.

## Related
ADR-019 (the layered limiter: a global cap per principal and, where its anonymous window is on, per
client address, plus the per-IP `auth-ip` window that
now sits on these two endpoints, on the password-reset pair, the two email-confirmation endpoints,
the machine-token endpoint, two OAuth endpoints, two passkey endpoints and the two sign-in-link
endpoints),
ADR-026 (the `ICacheService` substrate the lockout flag lives in; the counters and lockout markers live
in `ICounterStore`),
ADR-013 (the `Result` / `Error` the checks return),
ADR-022 (the browser session-cookie auth flow these endpoints sit behind).
