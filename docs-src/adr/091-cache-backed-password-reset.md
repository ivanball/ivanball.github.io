# ADR-091: Cache-Backed Password Reset

## Status
Accepted (2026-08-22). Extends [ADR-029](029-authentication-brute-force-protection.md) (the
cache-backed login-protection idiom this record reuses) and [ADR-032](032-password-hashing.md) (which
decided how a password is stored, never how a user who has lost one gets a new one). The existing
authentication chain is untouched: this is an additive sibling, not a revision. Revised 2026-10-01
(redemption serialized under a distributed lock, a reset revokes refresh sessions,
and the link carries the token in the URL fragment; see Revision below).
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: session revocation is saved before the new password is applied and stands even
when the aggregate rejects it, and the reset email is localized (English and Spanish).
Revised 2026-10-26: anchors refreshed after the v1.261.0 release.
Revised 2026-10-28: anchors refreshed after the v1.265.1 release.
Revised 2026-11-23: both AppHosts now set `PasswordReset__ResetUrl` through the shared `WithUiLinks`
helper, not MMCA.ADC's alone, and anchors are refreshed.
Revised 2026-12-06: the forgot-password send runs as a retried internal command off the request
path (closing the timing oracle; its retries are bounded by the per-address throttle), the request
throttle is an atomic `ICounterStore` counter, cache keys carry an address digest, and the forgot
base no longer declares an abstract account lookup.
Revised 2026-12-08: anchors refreshed (`EmailIdentity.KeySegment` and MMCA.ADC's
`PasswordReset__ResetUrl` bicep entry moved).
Revised 2026-12-18: a successful reset clears the per-account and unknown-network lockouts but not a
lockout on a known client network, MMCA.Store's Android app declares the reset link (not yet
verified, as far as its repo shows), and anchors are refreshed.
Revised 2026-12-28 (MMCA.Common v1.359.0): an app without password reset can take the links to it off the sign-in page;
see Decision item 6.
Revised 2027-01-01: MMCA.Store's iOS app and its web host now both declare the reset link as a
Universal Link, so only its Android link is still unable to verify, as far as the repo shows.

## Context
Both consumer apps shipped authenticated password *change* (`PUT /Auth/password`) and nothing for a
user who cannot sign in at all. The recorded fallback in MMCA.ADC's specification was for an organizer
to delete the account so the attendee could re-register, which is a support burden, destroys the
user's engagement history, and is not a posture a second consumer (MMCA.Store, where an account owns
orders) can adopt at all.

Three shapes were available for the reset credential:

1. **Database columns on the user row** (`ResetTokenHash`, `ResetTokenExpiresAt`, `ResetAttempts`):
   the conventional choice, and the one that costs a migration in every consumer, adds three columns
   to the hottest entity in the system, and needs a sweeper to reap expired rows because expiry is
   not a property the store enforces.
2. **A self-contained signed payload** (an ASP.NET Core Data Protection token, or a short-lived JWT):
   no storage at all, but single-use is then unimplementable without a store anyway, since a signed
   token that has not expired stays valid however many times it is redeemed. Bolting a revocation
   list back on reintroduces the store while keeping the payload's opacity problems.
3. **A cache record keyed by the address**, which is exactly the substrate
   [ADR-029](029-authentication-brute-force-protection.md) already chose for login lockout and
   registration caps, and [ADR-026](026-caching-strategy.md) already guarantees is present in every
   host.

The endpoint contract carried its own decision. A naive forgot-password endpoint that answers 404 for
an unknown address is an account-enumeration oracle: an attacker with a list of addresses learns
which ones are registered, at any rate the anonymous limiter allows. So does a 400 on a throttled
address, and so does a 500 when the SMTP hop is down.

## Decision
1. **The reset token is a cache record, not a schema change.** `IPasswordResetTokenService`
   (`Source/Core/MMCA.Common.Application/Auth/IPasswordResetTokenService.cs`) is two methods,
   `IssueAsync(email, userId)`, returning `Result<string>` (the raw token), and
   `ValidateAndConsumeAsync(email, token)`, returning `Result<UserIdentifierType>`
   (`IPasswordResetTokenService.cs`). The implementation
   (`Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`) writes one
   `pwdreset:token:{key}` record through `ICacheService` and counts requests in one
   `pwdreset:req:{key}` counter through `ICounterStore`, where `{key}` is
   `EmailIdentity.KeySegment(email)`, a 64-character hex SHA-256 digest of the normalized address
   (`EmailIdentity.cs`), so no address appears in a key. It deliberately mirrors
   `LoginProtectionService` down to the address normalization and the key-builder shape. The request
   throttle is an atomic fixed-window counter whose window opens on the first request and is never
   extended (`ICounterStore.cs`); a throttled `IssueAsync` returns
   `Error.TooManyRequests` (`Auth.ResetThrottled`) with the window as its `RetryAfter`
   (`PasswordResetTokenService.cs`). Redemption is serialized: `ValidateAndConsumeAsync` takes
   an `IDistributedLock` on `lock:{tokenKey}` (10-second TTL and 5-second wait) and reads through `GetFromSharedStoreAsync`, so two concurrent
   redemptions of one token cannot both succeed, and a redemption that cannot take the lock is
   answered as an invalid token. Expiry is the cache TTL: there is no sweeper and no reaper job,
   because there is no row to reap.
2. **The token's security properties are in the service, not in the caller.** 256 bits from
   `RandomNumberGenerator`, Base64Url-encoded; only its SHA-256 is stored, so a cache dump hands out
   no working links; comparison is `CryptographicOperations.FixedTimeEquals`; issuing overwrites, so
   one address has at most one live token; a wrong guess increments an attempt counter and rewrites
   the record with its **remaining** lifetime rather than a fresh one, so guessing cannot extend the
   window; the record is discarded at `MaxValidationAttempts`. Every bound lives in
   `PasswordResetSettings` (section `PasswordReset`, `[Range]`-validated and `ValidateOnStart` per
   [ADR-070](070-fail-fast-configuration-contract.md)): 30-minute TTL, 5 validation attempts, 3
   requests per address per 60-minute window (a retried send counts as a request, Decision 5), plus
   an optional `ResetUrl`.
3. **The anti-enumeration contract lives in the handler base, where it cannot be forgotten.**
   `ForgotPasswordHandlerBase` splits the workflow in two
   (`Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`).
   The inline dispatch from the anonymous endpoint never looks the address up: it schedules the
   command as an internal command ([ADR-114](114-internal-commands-durable-job-queue.md)) and
   answers `Result.Success()`, so neither the response nor its timing depends on whether
   the address is registered. The handler's only failure is a failure to write the queue
   row, an infrastructure fault independent of the address, which the controller maps
   through `HandleFailure` (`PasswordResetAuthControllerBase.cs`). The endpoint's other non-202
   answers depend on no account either: the `auth-ip` limiter's 429, a 400 from
   `ForgotPasswordRequestValidator` (`Source/Core/MMCA.Common.Application/Auth/Validation/`), which
   inspects only the shape of the address (`ForgotPasswordHandlerBase.cs`), and the idempotency
   filter's 409/422 (`PasswordResetAuthControllerBase.cs`). The scheduled execution resolves the
   account and sends: a malformed address, no account and a throttled request each log a reason and
   complete without an email (`ForgotPasswordHandlerBase.cs`), and a
   failed send propagates so the row is retried. `ResetPasswordHandlerBase`
   collapses every rejection (unknown, expired, mismatched, attempt-capped token, and an account that
   no longer resolves) into one `Auth.InvalidResetToken` error, which the edge maps to 401. Once a
   token is redeemed and the account resolves, the handler revokes and saves every live refresh
   session on the account before it applies the new password, and that revocation stands even when
   the aggregate then rejects the password
   ([ADR-097](097-multi-device-refresh-sessions.md); `Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`). After the save it clears the account-wide login
   lockout and the one for attempts from an unknown network (called with
   `clientIpAddress: null`); a lockout tripped from a known client network is not lifted and expires
   on its own ([ADR-029](029-authentication-brute-force-protection.md); `Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`). A
   consumer therefore inherits the property rather than re-deriving it. The forgot base declares no
   abstract member: it finds the account through the framework's internal `FindUntrackedByEmailAsync`
   extension (`Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs`, called at
   `ForgotPasswordHandlerBase.cs`), which requires the app's `User` to implement
   `IEmailIdentifiedUser`, so the app supplies only the command record and, optionally, the
   email wording.
4. **The endpoints ship as an opt-in sibling controller base.** `PasswordResetAuthControllerBase`
   (`Source/Presentation/MMCA.Common.API/Controllers/`) exposes `POST forgot-password` (202) and
   `POST reset-password` (204), both `[AllowAnonymous]`, both `[Idempotent]`, both under the `auth-ip`
   per-IP policy from [ADR-019](019-rate-limiting.md). It is a sibling of `AuthControllerBase` rather
   than two more actions on it because both apps' `AuthController` already occupies that single
   inheritance chain; a consumer routes the new controller to the same `Auth` prefix, so the existing
   gateway route forwards it with no gateway change. Nothing about the existing auth chain changes,
   so adopting this is additive.
5. **The email is composed in the handler, with overridable hooks, and delivered through the
   internal-command queue.**
   `ComposeSubject`, `ComposeBody` and `ComposeResetLink` are `protected virtual`. The default body
   carries the reset link **and** the raw token, because a client that does not receive the link as a
   deep link needs the token typed into the reset page. MMCA.Store declares
   `/reset-password` as an app link, in its Android intent filter (MMCA.Store
   `Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs`) and in the Apple association
   file its web host serves (`Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). The Android link cannot
   verify yet, as far as its repo shows: the served `AndroidCertFingerprints` default to an empty
   list (`Program.cs`) and no Store configuration sets them. On iOS both halves of the Universal Link
   are declared: the served `AppleAppId` defaults to the app's own id (`Program.cs`), and the app's
   associated-domains entitlement names the web host
   (`Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/Entitlements.plist`, signed in through
   `CodesignEntitlements` in `Source/Hosts/UI/MMCA.Store.UI/MMCA.Store.UI.csproj`). A device build
   also needs a provisioning profile with the Associated Domains capability, which the repo does not
   show (see [ADR-043](043-mobile-deep-links-and-native-oauth-callback.md)). MMCA.ADC does not declare
   that path (MMCA.ADC `Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`,
   `Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`). So in MMCA.ADC and in MMCA.Store on Android the link
   opens in the browser by default, and the token is what works inside the app; on iOS the MMCA.Store
   link opens the app only in a build signed with that capability. A blank `ResetUrl` degrades to the token
   alone rather than shipping a broken link. Subject and body come from `UserEmailResources` and are
   composed in the recipient's stored preferred culture when the account has one, otherwise in the
   culture of the forgot-password request (`ForgotPasswordHandlerBase.cs`; `UserEmailResources.cs`), with
   English and Spanish shipped (`UserEmailResources.es.resx`). The send runs in the scheduled
   execution and is not wrapped: a failed send propagates and the row is retried with backoff
   (`ForgotPasswordHandlerBase.cs`). Each retry calls `IssueAsync` again, so it issues a fresh
   token and also spends one of the address's request allowance (`PasswordResetTokenService.cs`).
   With the shipped defaults (3 requests per 60-minute window, `PasswordResetSettings.cs`; 5 attempts with a 10-second doubling backoff, MMCA.Common
   `Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs`) a send that keeps failing is throttled at the fourth attempt, well inside the window, and
   the row completes without an email (`ForgotPasswordHandlerBase.cs`) rather than
   dead-lettering; it is dead-lettered only when the attempt cap does not exceed the address's
   remaining allowance.
6. **Consumers opt in with thin wiring.** An app that does not opt in sets `SignIn:OfferPasswordReset` to `false`
   (default `true`; `MMCA.Common/Source/Presentation/MMCA.Common.UI/Common/Settings/SignInSettings.cs`), which takes
   "Forgot your password?" and the reset button of the existing-account notice off the sign-in page. The
   `/forgot-password` page stays routable. MMCA.Helpdesk's website does so. Each app that opts in adds a `ForgotPasswordCommand` /
   `ResetPasswordCommand` record, a handler that is a constructor call on the base, and a sealed
   `PasswordResetController` supplying the two command factories. The forgot command is also an
   `IInternalCommand` carrying an `[InternalCommandName]` (MMCA.ADC
   `Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordCommand.cs`),
   and each forgot handler passes an `IInternalCommandScheduler` to the base (MMCA.ADC
   `ForgotPasswordHandler.cs`, MMCA.Store `ForgotPasswordHandler.cs`). Configuration is one
   key (`PasswordReset:ResetUrl`) in each Identity service's `appsettings.json` (MMCA.ADC
   `Source/Services/MMCA.ADC.Identity.Service/appsettings.json`, MMCA.Store
   `Source/Services/MMCA.Store.Identity.Service/appsettings.json`) and as `PasswordReset__ResetUrl`
   in `infra/main.bicep` for production (MMCA.ADC, MMCA.Store). Both Aspire AppHosts
   also set it for local runs through the shared `WithUiLinks` helper, which derives the link from the
   UI resource's https endpoint
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/IdentityLinkExtensions.cs`; MMCA.ADC `Source/Hosting/MMCA.ADC.AppHost/Program.cs`, MMCA.Store
   `Source/Hosting/MMCA.Store.AppHost/Program.cs`), so the `appsettings.json` default serves only
   a standalone run outside the AppHost. MMCA.ADC and MMCA.Store both adopted it in v1.160.0.

## Rationale
- **No migration is the whole point.** A reset credential is short-lived by nature, and the
  expiry semantics a reset needs (a TTL, a single use, an attempt cap) are native to a cache and
  bolted on to a relational table. Choosing the cache means the feature ships to both production apps
  (MMCA.ADC and MMCA.Store) without touching a schema, and the "expired token" state is enforced by the
  store instead of by a query filter someone can forget to write.
- **Reusing the login-protection idiom is a correctness argument, not a style one.** The address
  normalization in particular is load-bearing and easy to get wrong: keys built from raw request
  input give `User@x.com` and `user@x.com` independent tokens and independent counters while
  resolving to one account. Reusing the proven method removes that class of bug rather than
  re-litigating it.
- **A contract that must hold on every path belongs in the base.** Anti-enumeration is the kind of
  property that survives review and dies in the second consumer's copy of the handler. Making the
  inline dispatch a schedule-only step that never looks the address up, and whose handler fails only
  when the queue row cannot be written, means a subclass cannot leak the distinction even by accident:
  every outcome that depends on the address happens in the scheduled execution, after the response.
- **Single-use is what rules out the signed-payload option.** The cheap-looking alternative, a Data
  Protection token with no server state, cannot express "redeemable once" without adding server
  state, at which point it has the storage cost of this design plus an opaque payload.

## Trade-offs
- **Cache eviction invalidates outstanding tokens.** A Redis restart, an eviction under memory
  pressure, or a fall back to the in-memory store on a different replica all silently kill live reset
  links. Accepted: re-requesting a link costs the user one page and one email, the failure mode is
  self-explanatory ("the link is invalid or has expired, request a new one"), and the same
  reasoning already governs login lockout state.
- **The email arrives after the response, not with it.** The send is off the request path: the
  inline dispatch writes one queue row and the internal-command processor
  ([ADR-114](114-internal-commands-durable-job-queue.md)) does the lookup, token issue and send
  later (`ForgotPasswordHandlerBase.cs`). That closes the timing difference between
  a registered and an unregistered address, and it lets a transient send failure clear: the row is
  retried with backoff, each retry issuing a fresh token. The cost is that the email no
  longer leaves within the request, delivery depends on a host draining the internal-command queue,
  and the retries are bounded by the per-address throttle rather than by the queue: each one spends
  a request from the address's allowance, so with the shipped defaults a send that keeps failing
  completes silently at its fourth attempt instead of dead-lettering (Decision 5), and the user
  who re-requests within the window may find the allowance already spent.
  [ADR-024](024-push-notifications.md) still places `IEmailSender` itself outside the durable notification channel; durability here comes from the
  internal-command row, not from the sender.
- **A throttled request completes silently.** Every scheduled row comes from an anonymous request,
  so a throttle refusal completes the row without an email rather than retrying it
  (`ForgotPasswordHandlerBase.cs`); the user sees the same 202 either way, and the
  `Auth.ResetThrottled` 429 the token service returns (`PasswordResetTokenService.cs`) never
  reaches HTTP on this path.
- **The per-address limit loosens when counting is per process.** With no Redis registered the
  counter store is process-local, and when Redis faults the Redis store counts in each process until
  it answers again (`ICounterStore.cs`; `RedisCounterStore.cs`), so on a
  multi-replica host the 3-per-window limit applies per replica. Accepted: the store never fails the
  request or switches the limit off, and the `auth-ip` per-IP limit still applies.
- **The token is consumed before the password is written.** A password change that fails a later
  aggregate invariant burns the token, costing the user one more request. The alternative, holding
  the token live until the write succeeds, opens a replay window, which is the worse of the two.
- **The email speaks only the shipped cultures.** The copy is resource-backed and written in the
  recipient's stored preferred culture, or the request culture when none is stored
  ([ADR-027](027-multi-locale-i18n.md)), but only English and Spanish resources
  ship, so a culture outside those two reads the English fallback.

## Revision (2026-10-01)
Three behaviors changed after acceptance, and four statements are corrected: one was omitted at
acceptance, two were wrong as written, and one had drifted from a later revision of ADR-024.

- **Redemption is serialized.** `ValidateAndConsumeAsync` now runs its read, compare and remove under
  an `IDistributedLock` on `lock:{tokenKey}`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`, TTL and
  wait) and reads through `GetFromSharedStoreAsync`, so two concurrent
  redemptions of one token cannot both succeed; a contended redemption is answered as an invalid
  token. The constructor requires the lock, a breaking change recorded in
  `MMCA.Common/CHANGELOG.md`. Only the `IncrementAsync` request throttle keeps the
  read-modify-write race, so Decision 1 no longer claims the service mirrors that race end to end.
- **A successful reset revokes refresh sessions.** It also clears the login lockout, which it has
  done since acceptance and the original record omitted. `ResetPasswordHandlerBase`
  takes a required `IRefreshSessionStore`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`)
  and, after the save, revokes every live session on the account (per
  [ADR-097](097-multi-device-refresh-sessions.md)) and calls `ResetFailedAttemptsAsync`.
  Decision 3 records both.
- **The reset link carries the address and token in the URL fragment.** The default
  `ComposeResetLink` builds `{ResetUrl}#email=...&token=...`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`),
  so the live token is never sent to a server and stays out of ingress logs.
- **Corrections.** `PasswordReset:ResetUrl` is set by MMCA.ADC's AppHost only
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`); MMCA.Store's local runs rely on its
  `appsettings.json` default. MMCA.Helpdesk has not adopted password reset, so the Rationale names the
  two production apps only. The Trade-offs line on [ADR-024](024-push-notifications.md) now matches
  that record's 2026-08-31 revision, which no longer calls `IEmailSender` an app-level-only primitive
  while keeping it outside the channel model.

## Revision (2026-10-06)
No behavior changed.

- The code references in this ADR were re-checked against the source.
- The breaking `IDistributedLock` constructor change and its fix, recorded above at
  `MMCA.Common/CHANGELOG.md`, now sit under `[1.213.0]`.

## Revision (2026-10-07)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed lock on
redemption, the refresh-session revocation and the URL-fragment link all hold as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the anti-enumeration contract and the URL-fragment link are unchanged. Two statements moved: the
ordering of session revocation against the password save, and the language of the reset email.

1. **Session revocation precedes the password write.** `ResetPasswordHandlerBase` revokes and saves
   every live refresh session (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`)
   before it hashes and applies the new password and before the unit-of-work save; a password the aggregate rejects fails the check and returns with the revocation already standing.
   Only the lockout clear follows the save. Recorded in `MMCA.Common/CHANGELOG.md`
   (M240, under `[1.247.0]`). Decision 3 now says this; the 2026-10-01 wording "after the save" no
   longer describes the handler.
2. **The reset email is localized.** `ForgotPasswordHandlerBase` composes subject and body under
   `UserEmailResources.InRecipientCulture`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`)
   from resource keys, and
   `MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.es.resx` ships
   Spanish (`MMCA.Common/CHANGELOG.md`, under `[1.243.0]`). Decision 5 and the Trade-offs bullet
   no longer say the copy is English only.
3. The code references in this ADR were re-checked against the source. The MMCA.Store AppHost still sets no
   `PasswordReset` key.

## Revision (2026-10-26)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the session revocation ahead of the password write, the anti-enumeration
contract, the URL-fragment link and the localized email all hold as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the session revocation ahead of the password write, the anti-enumeration
contract, the URL-fragment link and the localized email all hold as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the session revocation ahead of the password write, the anti-enumeration contract, the URL-fragment
link and the localized email all hold as recorded. One statement moved: how local runs get the
reset link.

1. **Both AppHosts set the reset link.** The `WithUiLinks` extension in
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/IdentityLinkExtensions.cs` sets
   `PasswordReset__ResetUrl` from the UI resource's https endpoint, and both
   MMCA.ADC (`Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and MMCA.Store
   (`Source/Hosting/MMCA.Store.AppHost/Program.cs`) call it; neither AppHost names the key
   literally. Decision 6 now says this; the earlier statement that only MMCA.ADC's AppHost sets the
   key, kept as written in the 2026-10-01 and 2026-10-21 revisions, no longer describes MMCA.Store.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the session revocation ahead of the password write, the URL-fragment link and the localized email
all hold as recorded. Four statements moved: how the forgot-password email is delivered, how the
request throttle counts, what a cache key contains, and what an app supplies to the forgot base.

1. **The send is an internal command, off the request path.** `ForgotPasswordHandlerBase` branches
   on `InternalCommandExecution.IsActive`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs`):
   the inline dispatch only schedules the command and answers success, the handler
   returning a failure only when the queue row cannot be written (mapped by `HandleFailure`
   at `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs`; the endpoint's validator 400 and `auth-ip` 429, inspect no account).
   The scheduled execution returns success for a malformed address, no account and a throttled
   request, and a failed send propagates so the row is retried
   with backoff. Each retry spends a request from the address's allowance
   (`PasswordResetTokenService.cs`), so with the shipped defaults a send that keeps failing is
   throttled at its fourth attempt and completes without an email rather than dead-lettering
   (`PasswordResetSettings.cs`; `InternalCommandsSettings.cs`). The constructor
   takes an `IInternalCommandScheduler` (`ForgotPasswordHandlerBase.cs`). Recorded in `MMCA.Common/CHANGELOG.md` under
   `[1.325.0]`. Decision 3, Decision 5, the Rationale bullet on the base, and the
   Trade-offs now say this: the timing-oracle and "no outbox and no retry" trade-offs no longer
   describe the workflow, and the work links [ADR-114](114-internal-commands-durable-job-queue.md).
2. **The request throttle is atomic.** `ICacheService.IncrementAsync` was removed; the throttle
   counts through `ICounterStore` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`), an atomic fixed-window counter
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs`),
   recorded in `MMCA.Common/CHANGELOG.md` under `[1.325.0]`. The read-modify-write race kept by
   the 2026-10-01 revision no longer holds; Decision 1 now describes the atomic throttle and its
   `Auth.ResetThrottled` error (`PasswordResetTokenService.cs`), which the forgot handler turns
   into a silent completion, so no client sees it as a 429. The limit still loosens when counting
   falls back to per process (no Redis, or a Redis fault: `ICounterStore.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs`), which
   a Trade-offs bullet now records.
3. **Keys carry an address digest, not the address.** The token and counter keys are
   `pwdreset:token:{...}` and `pwdreset:req:{...}` over `EmailIdentity.KeySegment(email)`
   (`PasswordResetTokenService.cs`), a 64-character hex digest of the normalized address
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/EmailIdentity.cs`), recorded in
   `MMCA.Common/CHANGELOG.md` under `[1.253.0]`. Only the token record goes
   through `ICacheService`. Decision 1 also states the two methods' result types
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IPasswordResetTokenService.cs`).
4. **The forgot base declares no abstract member.** `FindUntrackedByEmailAsync` is the framework's
   internal extension (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs`, called at `ForgotPasswordHandlerBase.cs`), and `TUser` must implement `IEmailIdentifiedUser`; recorded as breaking in `MMCA.Common/CHANGELOG.md` under `[1.327.0]`. Each app's forgot command is also an `IInternalCommand` with an `[InternalCommandName]`
   (MMCA.ADC `Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordCommand.cs`)
   and each handler passes the scheduler (MMCA.ADC `ForgotPasswordHandler.cs`, MMCA.Store
   `ForgotPasswordHandler.cs`). Decisions 3 and 6 now say this.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed lock on
redemption, the session revocation ahead of the password write, the internal-command send, the atomic request
throttle, the address digest in keys, the URL-fragment link and the localized email all hold as recorded.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The cache-backed token, the distributed lock on redemption, the
session revocation ahead of the password write, the internal-command send, the atomic request
throttle, the address digest in keys, the URL-fragment link and the localized email all hold as
recorded. Two statements moved: which login lockouts a reset clears, and which apps declare the
reset link as an app link.

1. **A reset does not lift a lockout on a known client network.** Login lockout is scoped per account
   and client network, plus a per-account ceiling
   ([ADR-029](029-authentication-brute-force-protection.md); `MMCA.Common/CHANGELOG.md` under
   `[1.343.0]`). The reset command carries no client address, so
   `ResetPasswordHandlerBase` passes `clientIpAddress: null`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`),
   which clears the unknown-network bucket and the per-account scope
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs`).
   A lockout on a known network expires on its own, after at most `MaxLockoutSeconds` (default 300, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionSettings.cs`).
   Decision 3 now says this.
2. **MMCA.Store declares the reset link, but it does not verify yet.** `/reset-password` is among the
   `AutoVerify` path prefixes of its Android app (MMCA.Store
   `Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs`) and the applinks
   components in the Apple association file its web host serves
   (`Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). As far as the repo shows, neither platform
   can verify it: `AndroidCertFingerprints` falls back to an empty array (`Program.cs`) and
   `AppleAppId` to a `TODO-apple-team-id` literal, no Store configuration sets
   `AppAssociation` (the release script only instructs adding the fingerprint, `publish-android-release.ps1`), and Universal Links stay inert until the iOS app declares the
   associated-domains entitlement (`Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/SceneDelegate.cs`).
   A value supplied outside the repo is not determinable from source. MMCA.ADC's lists
   omit the path (MMCA.ADC `Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs`, `Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`). The raw token in the email therefore still
   matters in both apps. Decision 5 now says this.
3. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The cache-backed token, the distributed lock on redemption, the
session revocation ahead of the password write, the internal-command send, the atomic request
throttle, the address digest in keys, the URL-fragment link and the localized email are unchanged.
One statement moved: whether MMCA.Store's reset link can open its iOS app.

1. **MMCA.Store declares both halves of the iOS Universal Link.** The web host's `AppleAppId` defaults
   to the app's own team-prefixed bundle id instead of a placeholder, and its
   `AppleAppLinkComponents` include `/reset-password*` (MMCA.Store
   `Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`). The iOS app declares
   `com.apple.developer.associated-domains` for that host
   (`Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/Entitlements.plist`), and
   `Source/Hosts/UI/MMCA.Store.UI/MMCA.Store.UI.csproj` sets `CodesignEntitlements` to it for the iOS
   target. Whether a signed build carries a matching provisioning profile is not determinable from
   source. The Android half is unchanged: `AndroidCertFingerprints` still defaults to an empty list
   and no Store configuration sets `AppAssociation`. Decision 5 now says this; the 2026-12-18
   revision's statement that neither platform can verify the link no longer describes iOS.
