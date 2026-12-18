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
   (`IPasswordResetTokenService.cs:23`, `:36`). The implementation
   (`Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs`) writes one
   `pwdreset:token:{key}` record through `ICacheService` (`:95`) and counts requests in one
   `pwdreset:req:{key}` counter through `ICounterStore` (`:69`), where `{key}` is
   `EmailIdentity.KeySegment(email)`, a 64-character hex SHA-256 digest of the normalized address
   (`:55`, `:57`; `EmailIdentity.cs:25-26`), so no address appears in a key. It deliberately mirrors
   `LoginProtectionService` down to the address normalization and the key-builder shape. The request
   throttle is an atomic fixed-window counter whose window opens on the first request and is never
   extended (`ICounterStore.cs:4-7`, `:11-13`); a throttled `IssueAsync` returns
   `Error.TooManyRequests` (`Auth.ResetThrottled`) with the window as its `RetryAfter`
   (`PasswordResetTokenService.cs:77-83`). Redemption is serialized: `ValidateAndConsumeAsync` takes
   an `IDistributedLock` on `lock:{tokenKey}` (`:38`, `:112`; 10-second TTL and 5-second wait at
   `:43` and `:45`) and reads through `GetFromSharedStoreAsync` (`:133`), so two concurrent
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
   (`Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:86-88`).
   The inline dispatch from the anonymous endpoint never looks the address up: it schedules the
   command as an internal command ([ADR-114](114-internal-commands-durable-job-queue.md)) and
   answers `Result.Success()` (`:92-102`), so neither the response nor its timing depends on whether
   the address is registered (`:26-30`). The handler's only failure is a failure to write the queue
   row (`:95-99`), an infrastructure fault independent of the address, which the controller maps
   through `HandleFailure` (`PasswordResetAuthControllerBase.cs:95-97`). The endpoint's other non-202
   answers depend on no account either: the `auth-ip` limiter's 429 (`:83`, `:86`), a 400 from
   `ForgotPasswordRequestValidator` (`Source/Core/MMCA.Common.Application/Auth/Validation/`), which
   inspects only the shape of the address (`ForgotPasswordHandlerBase.cs:28-29`), and the idempotency
   filter's 409/422 (`PasswordResetAuthControllerBase.cs:74-78`). The scheduled execution resolves the
   account and sends: a malformed address, no account and a throttled request each log a reason and
   complete without an email (`ForgotPasswordHandlerBase.cs:110-111`, `:120-121`, `:127-128`), and a
   failed send propagates so the row is retried (`:131-136`). `ResetPasswordHandlerBase`
   collapses every rejection (unknown, expired, mismatched, attempt-capped token, and an account that
   no longer resolves) into one `Auth.InvalidResetToken` error, which the edge maps to 401. Once a
   token is redeemed and the account resolves, the handler revokes and saves every live refresh
   session on the account before it applies the new password, and that revocation stands even when
   the aggregate then rejects the password
   ([ADR-097](097-multi-device-refresh-sessions.md);
   `Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:48`,
   `:106`, `:110`, `:112`). After the save (`:117`) it clears the account-wide login
   lockout and the one for attempts from an unknown network (`:122`, called with
   `clientIpAddress: null`); a lockout tripped from a known client network is not lifted and expires
   on its own ([ADR-029](029-authentication-brute-force-protection.md);
   `Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs:111-114`). A
   consumer therefore inherits the property rather than re-deriving it. The forgot base declares no
   abstract member: it finds the account through the framework's internal `FindUntrackedByEmailAsync`
   extension (`Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs:38`, called at
   `ForgotPasswordHandlerBase.cs:116`), which requires the app's `User` to implement
   `IEmailIdentifiedUser` (`:70`), so the app supplies only the command record and, optionally, the
   email wording (`:43-46`).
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
   `Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs:38`) and in the Apple association
   file its web host serves (`Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:107`), but the link does
   not verify yet, as far as its repo shows: the served Android certificate fingerprints default to
   an empty list and the Apple app id to a placeholder (`Program.cs:105`, `:106`), no Store
   configuration sets either, and the iOS app declares no associated-domains entitlement
   (`Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/SceneDelegate.cs:20-21`; see
   [ADR-043](043-mobile-deep-links-and-native-oauth-callback.md)). MMCA.ADC does not declare that
   path (MMCA.ADC `Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:35`,
   `Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:145`). So in both apps the link opens in the browser
   by default and the token is what works inside the app. A blank `ResetUrl` degrades to the token
   alone rather than shipping a broken link. Subject and body come from `UserEmailResources` and are
   composed in the recipient's stored preferred culture when the account has one, otherwise in the
   culture of the forgot-password request (`ForgotPasswordHandlerBase.cs:133`, `:148`, `:163` to `:168`;
   `UserEmailResources.cs:32-35`), with
   English and Spanish shipped (`UserEmailResources.es.resx`). The send runs in the scheduled
   execution and is not wrapped: a failed send propagates and the row is retried with backoff
   (`ForgotPasswordHandlerBase.cs:131-136`). Each retry calls `IssueAsync` again, so it issues a fresh
   token and also spends one of the address's request allowance (`PasswordResetTokenService.cs:69-84`).
   With the shipped defaults (3 requests per 60-minute window, `PasswordResetSettings.cs:40`, `:44`;
   5 attempts with a 10-second doubling backoff, MMCA.Common
   `Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/Administration/InternalCommandsSettings.cs:41`,
   `:80`) a send that keeps failing is throttled at the fourth attempt, well inside the window, and
   the row completes without an email (`ForgotPasswordHandlerBase.cs:124-128`) rather than
   dead-lettering; it is dead-lettered only when the attempt cap does not exceed the address's
   remaining allowance.
6. **Consumers opt in with thin wiring.** Each app adds a `ForgotPasswordCommand` /
   `ResetPasswordCommand` record, a handler that is a constructor call on the base, and a sealed
   `PasswordResetController` supplying the two command factories. The forgot command is also an
   `IInternalCommand` carrying an `[InternalCommandName]` (MMCA.ADC
   `Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordCommand.cs:20-23`),
   and each forgot handler passes an `IInternalCommandScheduler` to the base (MMCA.ADC
   `ForgotPasswordHandler.cs:28`, MMCA.Store `ForgotPasswordHandler.cs:28-31`). Configuration is one
   key (`PasswordReset:ResetUrl`) in each Identity service's `appsettings.json` (MMCA.ADC
   `Source/Services/MMCA.ADC.Identity.Service/appsettings.json:165`, MMCA.Store
   `Source/Services/MMCA.Store.Identity.Service/appsettings.json:120`) and as `PasswordReset__ResetUrl`
   in `infra/main.bicep` for production (MMCA.ADC `:2843`, MMCA.Store `:2502`). Both Aspire AppHosts
   also set it for local runs through the shared `WithUiLinks` helper, which derives the link from the
   UI resource's https endpoint
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/IdentityLinkExtensions.cs:74`, `:84`;
   MMCA.ADC `Source/Hosting/MMCA.ADC.AppHost/Program.cs:480`, MMCA.Store
   `Source/Hosting/MMCA.Store.AppHost/Program.cs:382`), so the `appsettings.json` default serves only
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
  later (`ForgotPasswordHandlerBase.cs:21-22`, `:26-30`). That closes the timing difference between
  a registered and an unregistered address, and it lets a transient send failure clear: the row is
  retried with backoff, each retry issuing a fresh token (`:131-136`). The cost is that the email no
  longer leaves within the request, delivery depends on a host draining the internal-command queue,
  and the retries are bounded by the per-address throttle rather than by the queue: each one spends
  a request from the address's allowance, so with the shipped defaults a send that keeps failing
  completes silently at its fourth attempt instead of dead-lettering (Decision 5), and the user
  who re-requests within the window may find the allowance already spent.
  [ADR-024](024-push-notifications.md) still places `IEmailSender` itself outside the durable notification channel; durability here comes from the
  internal-command row, not from the sender.
- **A throttled request completes silently.** Every scheduled row comes from an anonymous request,
  so a throttle refusal completes the row without an email rather than retrying it
  (`ForgotPasswordHandlerBase.cs:34-36`, `:127-128`); the user sees the same 202 either way, and the
  `Auth.ResetThrottled` 429 the token service returns (`PasswordResetTokenService.cs:77-83`) never
  reaches HTTP on this path.
- **The per-address limit loosens when counting is per process.** With no Redis registered the
  counter store is process-local, and when Redis faults the Redis store counts in each process until
  it answers again (`ICounterStore.cs:16-20`; `RedisCounterStore.cs:85`, `:99`), so on a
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
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs:107`, TTL and
  wait at `:41` and `:43`) and reads through `GetFromSharedStoreAsync` (`:128`), so two concurrent
  redemptions of one token cannot both succeed; a contended redemption is answered as an invalid
  token. The constructor requires the lock (`:36`), a breaking change recorded in
  `MMCA.Common/CHANGELOG.md:86` and `:91`. Only the `IncrementAsync` request throttle (`:68`) keeps the
  read-modify-write race, so Decision 1 no longer claims the service mirrors that race end to end.
- **A successful reset revokes refresh sessions.** It also clears the login lockout, which it has
  done since acceptance and the original record omitted. `ResetPasswordHandlerBase`
  takes a required `IRefreshSessionStore`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:47`)
  and, after the save, revokes every live session on the account (`:106`, per
  [ADR-097](097-multi-device-refresh-sessions.md)) and calls `ResetFailedAttemptsAsync` (`:110`).
  Decision 3 records both.
- **The reset link carries the address and token in the URL fragment.** The default
  `ComposeResetLink` builds `{ResetUrl}#email=...&token=...`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:155`),
  so the live token is never sent to a server and stays out of ingress logs.
- **Corrections.** `PasswordReset:ResetUrl` is set by MMCA.ADC's AppHost only
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:470`); MMCA.Store's local runs rely on its
  `appsettings.json` default. MMCA.Helpdesk has not adopted password reset, so the Rationale names the
  two production apps only. The Trade-offs line on [ADR-024](024-push-notifications.md) now matches
  that record's 2026-08-31 revision, which no longer calls `IEmailSender` an app-level-only primitive
  while keeping it outside the channel model.

## Revision (2026-10-06)
No behavior changed; only line anchors moved.

- Decision 6 anchors updated: MMCA.ADC Identity `appsettings.json:114`, MMCA.ADC `infra/main.bicep:1790`,
  and the MMCA.ADC AppHost key at `Source/Hosting/MMCA.ADC.AppHost/Program.cs:462` (the AppHost
  anchor recorded as `:470` in the 2026-10-01 Corrections bullet now sits at `:462`).
- The breaking `IDistributedLock` constructor change and its fix, recorded above at
  `MMCA.Common/CHANGELOG.md:86` and `:91`, now sit at `:427` and `:432` under `[1.213.0]`.
- All other anchors (`PasswordResetTokenService.cs`, `ResetPasswordHandlerBase.cs`,
  `ForgotPasswordHandlerBase.cs`, MMCA.Store `appsettings.json:105` and `infra/main.bicep:1551`)
  were re-verified against current source and hold.

## Revision (2026-10-07)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the refresh-session revocation and the URL-fragment link all hold as recorded;
only line anchors moved.

1. Anchors re-verified against current source: MMCA.ADC `infra/main.bicep:1822`
   (`PasswordReset__ResetUrl`, was `:1790`) and the MMCA.ADC AppHost key at
   `Source/Hosting/MMCA.ADC.AppHost/Program.cs:465` (was `:462`; the `:470` recorded in the
   2026-10-01 Corrections bullet is now the email-confirmation comment). The breaking
   `IDistributedLock` constructor change and its fix sit at `MMCA.Common/CHANGELOG.md:452` and `:457`
   under `[1.213.0]` (heading `:448`), not the `:427` and `:432` recorded on 2026-10-06. Unchanged and
   holding: `PasswordResetTokenService.cs:36`, `:41`, `:43`, `:68`, `:107`, `:128`;
   `ResetPasswordHandlerBase.cs:47`, `:106`, `:110`; `ForgotPasswordHandlerBase.cs:155`; MMCA.ADC
   Identity `appsettings.json:114`; MMCA.Store Identity `appsettings.json:105` and
   `infra/main.bicep:1551`.

## Revision (2026-10-21)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the anti-enumeration contract and the URL-fragment link are unchanged. Two statements moved: the
ordering of session revocation against the password save, and the language of the reset email.

1. **Session revocation precedes the password write.** `ResetPasswordHandlerBase` revokes and saves
   every live refresh session (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:106`)
   before it hashes and applies the new password (`:110`, `:111`) and before the unit-of-work save
   (`:117`); a password the aggregate rejects fails the check at `:112` and returns at `:114` with the revocation already standing.
   Only the lockout clear (`:120`) follows the save. Recorded in `MMCA.Common/CHANGELOG.md:75`
   (M240, under `[1.247.0]`). Decision 3 now says this; the 2026-10-01 wording "after the save" no
   longer describes the handler.
2. **The reset email is localized.** `ForgotPasswordHandlerBase` composes subject and body under
   `UserEmailResources.InRecipientCulture`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:85`)
   from resource keys (`:117`, `:132` to `:137`), and
   `MMCA.Common/Source/Core/MMCA.Common.Application/Users/Emails/UserEmailResources.es.resx` ships
   Spanish (`MMCA.Common/CHANGELOG.md:197`, under `[1.243.0]`). Decision 5 and the Trade-offs bullet
   no longer say the copy is English only.
3. Anchors re-verified against current source: `ResetPasswordHandlerBase.cs:48` (the required
   `IRefreshSessionStore`, was `:47`) and `:120` (`ResetFailedAttemptsAsync`, was `:110`, which is
   now `HashPassword`); MMCA.ADC Identity `appsettings.json:115` and MMCA.Store Identity
   `appsettings.json:115` (the `ResetUrl` key, was `:114` and `:105`); MMCA.ADC `infra/main.bicep:1978`
   (was `:1822`) and MMCA.Store `infra/main.bicep:1640` (was `:1551`); the MMCA.ADC AppHost key at
   `Source/Hosting/MMCA.ADC.AppHost/Program.cs:504` (was `:465`; the email-confirmation comment is
   now `:507`), and the MMCA.Store AppHost still sets no `PasswordReset` key. The `IDistributedLock`
   breaking change and its fix sit at `MMCA.Common/CHANGELOG.md:771` and `:776` under `[1.213.0]`
   (heading `:767`). Holding: `PasswordResetTokenService.cs:36`, `:41`, `:43`, `:68`, `:107`, `:128`;
   `ResetPasswordHandlerBase.cs:106`; `ForgotPasswordHandlerBase.cs:155`.

## Revision (2026-10-26)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the session revocation ahead of the password write, the anti-enumeration
contract, the URL-fragment link and the localized email all hold as recorded; only line anchors
moved.

1. Anchors re-verified against current source: `ForgotPasswordHandlerBase.cs:82` (the
   `UserEmailResources.InRecipientCulture` call, was `:85`, which is now `emailSender.SendAsync`),
   `:114` (`ForgotPassword.Subject`, was `:117`) and `:129` to `:134` (`ForgotPassword.LinkText`,
   `Intro`, `Code` and `Ignore` in `ComposeBody`, recorded as `:132` to `:137` on 2026-10-21);
   MMCA.Store Identity `appsettings.json:114` (the `ResetUrl` key, was `:115`); MMCA.ADC
   `infra/main.bicep:2014` (was `:1978`) and MMCA.Store `infra/main.bicep:1646` (was `:1640`); the
   MMCA.ADC AppHost email-confirmation comment at `Source/Hosting/MMCA.ADC.AppHost/Program.cs:508`
   (recorded as `:507` on 2026-10-21). In `MMCA.Common/CHANGELOG.md`: M240 at `:290` under
   `[1.247.0]` (heading `:260`), the localized-email entry at `:412` under `[1.243.0]` (heading
   `:380`), and the `IDistributedLock` breaking change and its fix (L91) at `:986` and `:991` under
   `[1.213.0]` (heading `:982`). Holding: `PasswordResetTokenService.cs:36`, `:41`, `:43`, `:68`,
   `:107`, `:128`; `ResetPasswordHandlerBase.cs:48`, `:106`, `:110`, `:112`, `:117`, `:120`;
   `ForgotPasswordHandlerBase.cs:155`; `UserEmailResources.cs:32-35`; MMCA.ADC Identity
   `appsettings.json:115`; the MMCA.ADC AppHost key at `Source/Hosting/MMCA.ADC.AppHost/Program.cs:504`.

## Revision (2026-10-28)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the session revocation ahead of the password write, the anti-enumeration
contract, the URL-fragment link and the localized email all hold as recorded; only line anchors
moved.

1. Anchors re-verified against current source: MMCA.ADC `infra/main.bicep:2011`
   (`PasswordReset__ResetUrl`, was `:2014`) and MMCA.Store `infra/main.bicep:1647` (was `:1646`).
   In `MMCA.Common/CHANGELOG.md`: M240 at `:333` under `[1.247.0]` (heading `:303`), the
   localized-email entry at `:455` under `[1.243.0]` (heading `:423`), and the `IDistributedLock`
   breaking change and its fix (L91) at `:1029` and `:1034` under `[1.213.0]` (heading `:1025`).
   Holding: `PasswordResetTokenService.cs:36`, `:41`, `:43`, `:68`, `:107`, `:128`;
   `ResetPasswordHandlerBase.cs:48`, `:106`, `:110`, `:112`, `:117`, `:120`;
   `ForgotPasswordHandlerBase.cs:82`, `:114`, `:129` to `:134`, `:155`.

## Revision (2026-11-23)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the session revocation ahead of the password write, the anti-enumeration contract, the URL-fragment
link and the localized email all hold as recorded. One statement moved: how local runs get the
reset link.

1. **Both AppHosts set the reset link.** The `WithUiLinks` extension in
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/IdentityLinkExtensions.cs:74` sets
   `PasswordReset__ResetUrl` from the UI resource's https endpoint (`:84`, `:85`), and both
   MMCA.ADC (`Source/Hosting/MMCA.ADC.AppHost/Program.cs:474`) and MMCA.Store
   (`Source/Hosting/MMCA.Store.AppHost/Program.cs:381`) call it; neither AppHost names the key
   literally. Decision 6 now says this; the earlier statement that only MMCA.ADC's AppHost sets the
   key, kept as written in the 2026-10-01 and 2026-10-21 revisions, no longer describes MMCA.Store.
2. Anchors re-verified against current source: MMCA.ADC Identity `appsettings.json:168` (the
   `ResetUrl` key, was `:115`) and MMCA.Store Identity `appsettings.json:118` (was `:114`);
   MMCA.ADC `infra/main.bicep:2288` (was `:2011`) and MMCA.Store `infra/main.bicep:1961` (was
   `:1647`). In `MMCA.Common/CHANGELOG.md`: M240 at `:1270` under `[1.247.0]` (heading `:1240`),
   the localized-email entry at `:1392` under `[1.243.0]` (heading `:1360`), and the
   `IDistributedLock` breaking change and its fix (L91) at `:1966` and `:1971` under `[1.213.0]`
   (heading `:1962`). Holding: `PasswordResetTokenService.cs:36`, `:41`, `:43`, `:68`, `:107`,
   `:128`; `ResetPasswordHandlerBase.cs:48`, `:106`, `:110`, `:112`, `:117`, `:120`;
   `ForgotPasswordHandlerBase.cs:82`, `:114`, `:129` to `:134`, `:155`;
   `UserEmailResources.cs:32-35`.

## Revision (2026-12-06)
Re-verified against current source. The cache-backed token, the distributed lock on redemption,
the session revocation ahead of the password write, the URL-fragment link and the localized email
all hold as recorded. Four statements moved: how the forgot-password email is delivered, how the
request throttle counts, what a cache key contains, and what an app supplies to the forgot base.

1. **The send is an internal command, off the request path.** `ForgotPasswordHandlerBase` branches
   on `InternalCommandExecution.IsActive`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ForgotPassword/ForgotPasswordHandlerBase.cs:86-88`):
   the inline dispatch only schedules the command and answers success (`:92-102`), the handler
   returning a failure only when the queue row cannot be written (`:95-99`; mapped by `HandleFailure`
   at `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/PasswordResetAuthControllerBase.cs:95-97`;
   the endpoint's validator 400 and `auth-ip` 429, `:83`, `:86`, inspect no account).
   The scheduled execution returns success for a malformed address, no account and a throttled
   request (`:110-111`, `:120-121`, `:127-128`), and a failed send propagates so the row is retried
   with backoff (`:131-136`). Each retry spends a request from the address's allowance
   (`PasswordResetTokenService.cs:69-84`), so with the shipped defaults a send that keeps failing is
   throttled at its fourth attempt and completes without an email rather than dead-lettering
   (`PasswordResetSettings.cs:40`, `:44`; `InternalCommandsSettings.cs:41`, `:80`). The constructor
   takes an `IInternalCommandScheduler` (`ForgotPasswordHandlerBase.cs:67`). Recorded in `MMCA.Common/CHANGELOG.md:405` under
   `[1.325.0]` (heading `:395`). Decision 3, Decision 5, the Rationale bullet on the base, and the
   Trade-offs now say this: the timing-oracle and "no outbox and no retry" trade-offs no longer
   describe the workflow, and the work links [ADR-114](114-internal-commands-durable-job-queue.md).
2. **The request throttle is atomic.** `ICacheService.IncrementAsync` was removed; the throttle
   counts through `ICounterStore` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/PasswordResetTokenService.cs:36`,
   `:69`), an atomic fixed-window counter
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/ICounterStore.cs:4-7`, `:11-13`),
   recorded in `MMCA.Common/CHANGELOG.md:401` under `[1.325.0]`. The read-modify-write race kept by
   the 2026-10-01 revision no longer holds; Decision 1 now describes the atomic throttle and its
   `Auth.ResetThrottled` error (`PasswordResetTokenService.cs:77-83`), which the forgot handler turns
   into a silent completion, so no client sees it as a 429. The limit still loosens when counting
   falls back to per process (no Redis, or a Redis fault: `ICounterStore.cs:16-20`;
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/RedisCounterStore.cs:85`, `:99`), which
   a Trade-offs bullet now records.
3. **Keys carry an address digest, not the address.** The token and counter keys are
   `pwdreset:token:{...}` and `pwdreset:req:{...}` over `EmailIdentity.KeySegment(email)`
   (`PasswordResetTokenService.cs:55`, `:57`), a 64-character hex digest of the normalized address
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/EmailIdentity.cs:24-25`), recorded in
   `MMCA.Common/CHANGELOG.md:1760` under `[1.253.0]` (heading `:1744`). Only the token record goes
   through `ICacheService` (`:95`). Decision 1 also states the two methods' result types
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IPasswordResetTokenService.cs:23`, `:36`).
4. **The forgot base declares no abstract member.** `FindUntrackedByEmailAsync` is the framework's
   internal extension (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UserEmailLookup.cs:38`,
   called at `ForgotPasswordHandlerBase.cs:116`), and `TUser` must implement `IEmailIdentifiedUser`
   (`:70`); recorded as breaking in `MMCA.Common/CHANGELOG.md:327` under `[1.327.0]` (heading
   `:323`). Each app's forgot command is also an `IInternalCommand` with an `[InternalCommandName]`
   (MMCA.ADC `Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/ForgotPassword/ForgotPasswordCommand.cs:19-21`)
   and each handler passes the scheduler (MMCA.ADC `ForgotPasswordHandler.cs:28`, MMCA.Store
   `ForgotPasswordHandler.cs:28-31`). Decisions 3 and 6 now say this.
5. Anchors re-verified against current source: `PasswordResetTokenService.cs:38` (the
   `IDistributedLock` constructor parameter, was `:36`, which is now `ICounterStore`), `:43` and
   `:45` (lock TTL and wait, were `:41` and `:43`), `:112` (`TryAcquireAsync`, was `:107`), `:133`
   (`GetFromSharedStoreAsync`, was `:128`); `ForgotPasswordHandlerBase.cs:133`
   (`InRecipientCulture`, was `:82`), `:148` (`ForgotPassword.Subject`, was `:114`), `:163` to
   `:168` (`LinkText`, `Intro`, `Code`, `Ignore`, were `:129` to `:134`) and `:186` with the fragment
   URL at `:189` (`ComposeResetLink`, was `:155`); MMCA.ADC Identity `appsettings.json:165` (was
   `:168`) and MMCA.Store Identity `appsettings.json:120` (was `:118`); MMCA.ADC
   `infra/main.bicep:2759` (was `:2288`) and MMCA.Store `infra/main.bicep:2462` (was `:1961`); the
   MMCA.ADC `WithUiLinks` call at `Source/Hosting/MMCA.ADC.AppHost/Program.cs:480` (was `:474`,
   which is now the comment introducing it). In `MMCA.Common/CHANGELOG.md`: M240 at `:1882` under
   `[1.247.0]` (heading `:1852`), the localized-email entry at `:2004` under `[1.243.0]` (heading
   `:1972`), and the `IDistributedLock` breaking change and its fix (L91) at `:2578` and `:2583`
   under `[1.213.0]` (heading `:2574`). Holding: `ResetPasswordHandlerBase.cs:48`, `:106`, `:110`,
   `:112`, `:117`, `:120`; `UserEmailResources.cs:32-35`; `IdentityLinkExtensions.cs:74`, `:84`;
   MMCA.Store `Source/Hosting/MMCA.Store.AppHost/Program.cs:381`.

## Revision (2026-12-08)
Re-verified against current source. No behavior changed: the cache-backed token, the distributed
lock on redemption, the session revocation ahead of the password write, the internal-command send,
the atomic request throttle, the address digest in keys, the URL-fragment link and the localized
email all hold as recorded; only line anchors moved.

1. Anchors re-verified against current source: `EmailIdentity.KeySegment` at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/EmailIdentity.cs:25-26` (signature and
   SHA-256 hex body, recorded as `:24-25`, where `:24` is now the `<returns>` doc line); MMCA.ADC
   `infra/main.bicep:2778` (`PasswordReset__ResetUrl`, was `:2759`). Holding: MMCA.Store
   `infra/main.bicep:2462`.

## Revision (2026-12-18)
Re-verified against current source. The cache-backed token, the distributed lock on redemption, the
session revocation ahead of the password write, the internal-command send, the atomic request
throttle, the address digest in keys, the URL-fragment link and the localized email all hold as
recorded. Two statements moved: which login lockouts a reset clears, and which apps declare the
reset link as an app link.

1. **A reset does not lift a lockout on a known client network.** Login lockout is scoped per account
   and client network, plus a per-account ceiling
   ([ADR-029](029-authentication-brute-force-protection.md); `MMCA.Common/CHANGELOG.md:74` under
   `[1.343.0]`, heading `:50`). The reset command carries no client address, so
   `ResetPasswordHandlerBase` passes `clientIpAddress: null`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:119-122`),
   which clears the unknown-network bucket and the per-account scope
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionService.Lockout.cs:111-114`).
   A lockout on a known network expires on its own, after at most `MaxLockoutSeconds` (default 300,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/LoginProtectionSettings.cs:36`).
   Decision 3 now says this.
2. **MMCA.Store declares the reset link, but it does not verify yet.** `/reset-password` is among the
   `AutoVerify` path prefixes of its Android app (MMCA.Store
   `Source/Hosts/UI/MMCA.Store.UI/Platforms/Android/MainActivity.cs:38-39`) and the applinks
   components in the Apple association file its web host serves
   (`Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:107`). As far as the repo shows, neither platform
   can verify it: `AndroidCertFingerprints` falls back to an empty array (`Program.cs:105`) and
   `AppleAppId` to a `TODO-apple-team-id` literal (`:106`), no Store configuration sets
   `AppAssociation` (the release script only instructs adding the fingerprint,
   `publish-android-release.ps1:28`), and Universal Links stay inert until the iOS app declares the
   associated-domains entitlement (`Source/Hosts/UI/MMCA.Store.UI/Platforms/iOS/SceneDelegate.cs:20-21`).
   A value supplied outside the repo is not determinable from source. MMCA.ADC's lists
   omit the path (MMCA.ADC `Source/Hosts/UI/MMCA.ADC.UI/Platforms/Android/MainActivity.cs:35`,
   `Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:145`). The raw token in the email therefore still
   matters in both apps. Decision 5 now says this.
3. Anchors re-verified against current source: `ResetPasswordHandlerBase.cs:122`
   (`ResetFailedAttemptsAsync`, was `:120`); MMCA.ADC `ForgotPasswordCommand.cs:20-23` (the
   `[InternalCommandName]` attribute and the record, was `:19-21`); MMCA.ADC
   `infra/main.bicep:2843` (`PasswordReset__ResetUrl`, was `:2778`) and MMCA.Store
   `infra/main.bicep:2502` (was `:2462`); the MMCA.Store `WithUiLinks` call at
   `Source/Hosting/MMCA.Store.AppHost/Program.cs:382` (was `:381`). Holding:
   `ResetPasswordHandlerBase.cs:106`, `:110`, `:112`, `:117`; MMCA.ADC
   `ForgotPasswordHandler.cs:28` and MMCA.Store `ForgotPasswordHandler.cs:28-31`; MMCA.ADC
   `Source/Hosting/MMCA.ADC.AppHost/Program.cs:480`; MMCA.ADC Identity `appsettings.json:165` and
   MMCA.Store Identity `appsettings.json:120`.
