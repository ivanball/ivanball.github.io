# ADR-050: JWT Access Tokens with a Single Rotating Refresh Token and Reuse Detection

## Status
**Superseded by [ADR-097](097-multi-device-refresh-sessions.md) (2026-09-01).** Originally Accepted (2026-07-21, storage model recorded as superseded 2026-08-26). Revised 2026-10-01: three statements corrected against source. Revised 2026-10-06: the body's "Today" citations now point at `AuthSessionIssuer`, where the refresh workflow's rotation, reuse revocation and lifetime guard live. Revised 2026-10-07: the body's "Today" parentheticals now record the rotation grace window, under which a token rotated moments ago is answered 409 with nothing revoked instead of revoking the user's sessions. The body below is retained as the historical record (its present-tense citations re-verified against current source on 2026-10-07) of the rotation, reuse-detection and sliding-expiry policy this record decided, which ADR-097 keeps and generalizes to a per-user family of per-device sessions hashed at rest; read ADR-097 for what ships today. Its storage, revocation, claim and single-session details no longer describe the code: refresh tokens are gone from `IAuthUser` (`Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`), `UpdateRefreshToken` and `RevokeRefreshToken` are gone from that interface and from both app `User` aggregates, so no production type declares them; neither Domain analyzer ledger mentions them any more (the unshipped ledger holds only `#nullable enable`, `Source/Core/MMCA.Common.Domain/PublicAPI.Unshipped.txt`, and the shipped `IAuthUser` entries list only the type, `IsServiceAccount`, `PasswordHash` and `PasswordSalt`, `PublicAPI.Shipped.txt`), so the removal record survives only in Common's changelog (`MMCA.Common/CHANGELOG.md`). The only callable copies left are on a Common test double (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Users/UserUseCaseTestDoubles.cs`), which is not dead code: `DeleteUserHandlerBaseTests.cs` still calls `UpdateRefreshToken` on it. Beyond that, the user id rides the standard `sub` claim rather than a `user_id` claim (`Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`), the one-token-per-user model is replaced by a per-user family of per-device sessions (`Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`), and revocation on an account-state change moved out of the aggregates into the shared user-administration base (account lock) and the shared delete handler (account erasure, `MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`). Locking an account revokes every live refresh session (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/UserAdministrationServiceBase.cs`), and Store's lock is its `IsActive` deactivation (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/Administration/UserAdministrationService.cs`, `IsLocked`). Changing a role revokes nothing: `SetRolesAsync` saves and logs only (`UserAdministrationServiceBase.cs`), the new role reaches the next refresh because the refresh path mints from the stored role (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs`), and an access token already issued keeps its claims until it expires. The aggregate transitions themselves carry no refresh state (ADC's aggregate overrides no `Delete()`, inheriting the base soft delete at `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`, and its `Anonymize()` is at `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`; Store `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Domain/Users/User.cs`). Revised 2026-10-21: behavior and defaults are unchanged. Revised 2026-10-26: a token presented on a row already revoked as `ReuseDetected` now fails that request alone instead of revoking the user's live sessions again (Common #612, v1.261.0). Revised 2026-10-28: a zero or negative `RefreshTokenExpirationDays` now fails host startup instead of silently reverting to the seven-day default (Common v1.247.0), so the Trade-offs bullet and the Decision's sliding-expiry bullet are corrected. Revised 2026-11-02: opt-in lost-response recovery (Common v1.273.0) can rotate a never-presented successor instead of revoking the family; see Revision below. Revised 2026-12-06: the body now records that login and registration issue through a private core path while the protected `IssueTokensAsync` (ADC's external login) runs a second-factor challenge first, that `ITokenService.RefreshTokenLifetime` has no interface default, that a recovery attempt whose successor was itself just rotated answers 409 with nothing revoked, and that ADC's `User` no longer overrides `Delete()` (it inherits the base soft delete). Revised 2026-12-08: `AuthenticationServiceBase` was split into partial files, and the rotation bullet's false pointer to `RevokeTokenAsync` is removed.

Note (2026-09-03): the body bullet on account deactivation and erasure described shipped code when this
record was written (ADC revoked in `Delete()` and `Anonymize()`, Store in `Deactivate()` and
`Anonymize()`), and stopped describing it on 2026-08-26, when the refresh-sessions sweep removed the
refresh-token members from both aggregates. Neither aggregate transition touches refresh state today;
the administrative lock does, from the application layer (see the Status paragraph
above).

Note (2026-09-19): three content corrections re-verified against current source, with the body's other
line anchors left as they stood. The removed `UpdateRefreshToken` and `RevokeRefreshToken` are recorded
in Common's analyzer ledgers and are still called from a Common test, not merely surviving on a test
double; `RefreshTokenAsync` no longer routes through `IssueTokensAsync`, which within the base now has only
login and registration as callers (ADC's external-login path also calls it, see the Decision); and the constructor wiring of each app's subclass was re-read (its current
shape is recorded in the 2026-09-25 note below).

Note (2026-09-25): four corrections re-verified against current source. Both apps' subclass constructors then took `IOptions<RefreshSessionSettings>` directly and forwarded it unchanged to the base (ADC `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`; Store `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`). An account lock revokes live refresh sessions in both apps and a role change does not (Status paragraph above). The refresh workflow was then not identical across the two apps in one respect: Store alone overrode `CreateRefreshUserMissingError` to answer a vanished user with 404, where ADC kept the base's 401. That difference is gone: see Revision (2026-10-06) at the end.

Revised 2026-12-24 (MMCA.Common v1.354.0): `IssueTokensAsync` takes a second-factor code and runs the challenge
under the sign-in lockout; see Revision (2026-12-24).
Revised 2027-01-01: account erasure is recorded as revoking and anonymizing the user's refresh sessions from
the shared delete handler, and a successor rotated by lost-response recovery is recorded as revoked with the
reason `Recovered`, which counts as a rotation for the grace window but never qualifies for a recovery of its
own.

## Context
Identity issues two credentials on every successful sign-in: a short-lived, stateless JWT access
token that every service validates by signature and expiry (ADR-004), and a long-lived refresh token
the client presents to obtain a fresh access token without re-entering a password. The framework needs
one canonical issuance-and-rotation workflow so the token lifetime, the rotation rule, and the
reuse-detection response are decided once and inherited by every consuming Identity module, rather than
re-implemented per app.

Two forces shape the model. A stateless access token cannot be revoked before it expires, so its
lifetime must stay short to bound exposure, which in turn makes a refresh token necessary for a usable
session. And a refresh token is a bearer credential with a long life: if it is captured, replay must be
detectable and answerable. The workflow lives once in `AuthenticationServiceBase<TUser>`
(`Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, a partial class whose
sign-in, registration and session members sit in sibling `AuthenticationServiceBase.*.cs` files);
the app-specific claim set and account gates stay in each app's sealed subclass (ADR-004 dual-fetch, ADR-032 hashing).

## Decision
Mint a stateless JWT access token plus a single, server-stored refresh token that rotates on every use,
with a token mismatch triggering revocation.

- **Access token is stateless; refresh token is one column on the user row.** The access token is a
  signed JWT carrying the user claims and an `exp` set from
  `JwtSettings.AccessTokenExpirationMinutes` (default 15 minutes, `Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`), written by
  `TokenService.GenerateAccessToken` (`Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs`).
  The refresh token is a single nullable `RefreshToken` string plus its `RefreshTokenExpiry` on
  `IAuthUser` (both members since removed, `Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`), persisted on the app's `User` aggregate.
  There is exactly one stored refresh token per user, not a per-device or per-session set.
- **The refresh token is 64 random bytes, base64-encoded, opaque.** `TokenService.GenerateRefreshToken`
  draws 64 bytes from `RandomNumberGenerator.GetBytes` and base64-encodes them
  (`TokenService.cs`). It carries no claims and is meaningful only by exact match against the
  stored value.
- **Rotation on every issuance.** When this record was written, both login (`AuthenticationServiceBase.cs`) and refresh (`AuthenticationServiceBase.cs`) routed through `IssueTokensAsync` (`AuthenticationServiceBase.cs`), which minted a new access token, generated a new refresh token, and overwrote the stored one via `user.UpdateRefreshToken(...)` before `SaveChangesAsync`. Registration seeded the first refresh token the same way (`AuthenticationServiceBase.cs`). These four references record the pre-2026-08-26 code shape (the class is now split across partial files). `UpdateRefreshToken` set the token and its expiry on each app's `User` aggregate; neither aggregate declares it today (Status). The previous refresh token was therefore invalid the moment a new one was issued. Today no shared entry point serves both paths: login (`AuthenticationServiceBase.Login.cs`) and registration (`AuthenticationServiceBase.Registration.cs`) call the private `IssueTokensCoreAsync` (`AuthenticationServiceBase.Sessions.cs`, which delegates to `sessionIssuer.IssueAsync`), as do the sign-in link (`AuthenticationServiceBase.AlternateSignIn.cs`) and passkey (`AuthenticationServiceBase.AlternateSignIn.cs`) paths. The protected `IssueTokensAsync` (`AuthenticationServiceBase.Sessions.cs`) takes the second-factor code the caller brought, if any, and runs the challenge before calling that core; it has no caller inside the base. `RefreshTokenAsync` (`AuthenticationServiceBase.Sessions.cs`) calls neither, delegating instead to `sessionIssuer.RotateAsync` (`AuthenticationServiceBase.Sessions.cs`). That method (`Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`) runs `ResolveRotatableSessionAsync` (called in `AuthSessionIssuer.cs`) and then `RotateSessionAsync` (called in `AuthSessionIssuer.cs`). (Today that overwrite is a successor session row claimed atomically through `IRefreshSessionStore.TryRotateAsync`, called at `AuthSessionIssuer.cs`.)
- **Refresh binds to the same principal via the expired access token.** `RefreshTokenAsync` requires the
  client to present the expired access token alongside the refresh token and calls
  `TokenService.GetPrincipalFromExpiredToken` (`AuthenticationServiceBase.Sessions.cs`). That method
  validates issuer, audience, signing key, and the pinned algorithm but skips only the lifetime check
  (`TokenService.cs`), so an unsigned, wrong-audience, or algorithm-swapped token
  yields no principal and the refresh fails (`AuthenticationServiceBase.Sessions.cs`). The user id
  claim from that principal (`principal.GetUserId()`, `AuthenticationServiceBase.Sessions.cs`) selects the user
  whose stored refresh credential is then compared. (Today that compare is a lookup by token hash plus
  a user-id match, `AuthSessionIssuer.cs`.)
- **Sliding per-rotation expiry, from a bound setting.** Every issuance (login, refresh, and the first
  token seeded at registration) stamps the stored refresh token's expiry as now plus the
  `RefreshTokenLifetime` property (today private to the session issuer, `AuthSessionIssuer.cs`; stamped when a session opens and on the rotation successor), so the window restarts
  from the moment of each successful rotation rather than staying pinned to the opening login. That
  property reads the value the token service derives from `JwtSettings.RefreshTokenExpirationDays`
  (`JwtSettings.cs`, default 7 days) via `TokenService.RefreshTokenLifetime` (`TokenService.cs`).
  A zero or negative configured value fails host startup (`[Range(1, int.MaxValue)]`, `JwtSettings.cs`), and the issuer still falls back to the BR-205 default of 7 days for a token
  service that reports a non-positive lifetime (`AuthSessionIssuer.cs`; the interface declares
  the member with no default, `ITokenService.cs`). A client that refreshes
  at least once inside each window therefore stays signed in indefinitely; re-login is required only after
  a full lifetime elapses with no successful refresh, or after the token is revoked.
- **Mismatch or expiry revokes the stored token.** On refresh, if the presented token does not equal the
  stored `RefreshToken`, or the stored expiry is in the past, the workflow calls
  `user.RevokeRefreshToken()` and saves before returning a 401. `RevokeRefreshToken` nulls both the
  token and its expiry on each app's `User` aggregate, so a presented token that has already been
  rotated away (the signature of reuse or theft) invalidates the current stored token as well, forcing a
  fresh password login rather than silently reissuing. (Today the equivalent rule runs against session
  rows: a presented token that lands on a row revoked as a reuse signal (guard `IsReuseSignal` at
  `AuthSessionIssuer.cs`, defined) revokes every live session the user holds
  (`AuthSessionIssuer.cs`, through `RevokeFamilyOnReuseAsync`, which calls
  `RevokeLiveSessionsAsync` with `ReasonReuseDetected`), unless the row was
  rotated within the rotation grace window (`IsWithinRotationGrace`, called, defined; `RefreshSessionSettings.ReuseGraceSeconds`, default 10, `Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`), which answers a
  `409 Conflict` `Auth.RefreshSuperseded` (`AuthSessionIssuer.cs`) with nothing revoked. With
  the opt-in lost-response recovery (`RefreshSessionSettings.LostResponseRecoveryMinutes`, default 0, `RefreshSessionSettings.cs`) a row past the grace also escapes the family revoke when its
  never-presented successor is rotated in its place (`AuthSessionIssuer.cs`), or when that
  successor was itself rotated within the grace, which answers the same 409 with nothing revoked
  (conditions in `FindRecoverableSuccessorAsync`). Recovery revokes that successor as `Recovered` rather
  than `Rotated`. Both reasons count as a rotation for the grace window (`RefreshSession.IsRotation`), but
  only a `Rotated` row can be recovered, so a `Recovered` row presented past the grace revokes the family. A
  token that loses the atomic rotation claim branches the same three ways on a re-read of its row: lost
  to a sign-out, a cap eviction or a reuse sweep of that same row, only that request fails
  (`AuthSessionIssuer.cs`); rotated inside the grace, the 409 with nothing revoked; otherwise the whole live family is revoked. A row revoked by sign-out, sign-out-everywhere, a password change, eviction by the session cap, or already swept by an earlier
  reuse event (`ReasonReuseDetected`, excluded from `IsReuseSignal` at `AuthSessionIssuer.cs`)
  fails only that request and leaves the user's other sessions live, `AuthSessionIssuer.cs`; a row carrying a successor hash, or revoked for any reason other than `SignedOut`, `SessionCapExceeded` or `ReuseDetected` (`Rotated`, `Recovered`, `AccountDeleted` at
  `Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`, an unrecognized reason, or none), is a
  reuse signal.)
- **Explicit revocation and account-state changes clear the same slot.** `RevokeTokenAsync` loads the
  user and revokes the stored token on demand (today `AuthenticationServiceBase.Sessions.cs`, delegating to `sessionIssuer.SignOutAsync`). Both apps also
  revoked inside the aggregate on account deactivation and erasure, so those transitions immediately ended
  the refresh chain: ADC in `Delete()` and `Anonymize()`, Store in `Deactivate()` and `Anonymize()`. The
  aggregates stopped doing so on 2026-08-26 (see the Status note): their transitions leave refresh state untouched
  today (ADC's aggregate no longer overrides `Delete()`, so it inherits the base soft delete, `MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`, which carries no
  refresh state; its `Anonymize()` is at
  `MMCA.ADC/.../Identity.Domain/Users/User.cs`, Store
  `MMCA.Store/.../Identity.Domain/Users/User.cs`), and the revocation on an account lock now runs in
  the shared `UserAdministrationServiceBase.SetLockedAsync` instead (`UserAdministrationServiceBase.cs`).
  Account erasure revokes the sessions from the application layer rather than the aggregate: the shared `DeleteUserHandlerBase.HandleAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`), which
  both apps' `DeleteUserHandler` derives from, calls `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs`). That revokes every
  un-revoked session as `AccountDeleted` and anonymizes every session row, in the same save as the erasure.
  A role change revokes nothing.
- **Both apps inherit the workflow through a sealed subclass.** ADC's `AuthenticationService`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, `IAuthSessionIssuer` taken and forwarded to the base) and Store's
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`, taken, forwarded) both pass `IAuthSessionIssuer` into the base constructor and
  supply only app-specific hooks (the claim set, deactivated-account gates, the registration side-effect);
  both constructors also take `IOptions<EmailConfirmationSettings>` (ADC `AuthenticationService.cs`, Store `AuthenticationService.cs`) and forward it to the base unchanged (ADC, Store).
  Neither takes `IRefreshSessionStore` or `IOptions<RefreshSessionSettings>`: session issuing and the
  refresh settings sit behind the framework's `IAuthSessionIssuer`.
  The rotation, reuse-detection, and lifetime logic is identical across both apps because it lives once in
  the base, with no app-level difference at the edge: neither app overrides `CreateRefreshUserMissingError`,
  so a refresh for a vanished user answers the base's 401 in both
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, called at `AuthenticationServiceBase.Sessions.cs`). ADC's
  external OAuth path (ADR-036) issues the same refresh credential when it exchanges an
  external identity for the local token pair, by routing into the protected `IssueTokensAsync`
  (`AuthenticationService.cs`), which runs the base's second-factor challenge before issuing
  (`AuthenticationServiceBase.Sessions.cs`). That challenge answers not-enrolled in ADC because no
  authenticator reaches it: ADC's constructor passes `twoFactor: null` (`AuthenticationService.cs`),
  the virtual `ChallengeSecondFactorAsync` then falls back to `validators.TwoFactor`
  (`AuthenticationServiceBase.SignInGates.cs`, fallback), which is set only when a host calls
  `AddTwoFactorAuthentication`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`), and ADC
  neither calls it nor overrides the challenge. The core then issues for any account that is not a
  service account (it refuses one, `AuthenticationServiceBase.Sessions.cs`).

## Rationale
- **Short access token plus refresh keeps the hot path stateless.** Every service validates the access
  token with no store lookup (ADR-004); the short `exp` bounds the revocation gap, and the refresh token
  is the one place a database round trip is paid, only when the access token has already expired.
- **Rotation makes theft self-limiting.** Because each refresh invalidates the prior refresh token, a
  stolen token is useful for at most one rotation; the legitimate client's next refresh then presents a
  token that no longer matches, which surfaces the compromise instead of letting two parties refresh
  indefinitely from the same secret. (Today that detection has a blind spot: a replay of a stolen
  token that arrives within the rotation grace window of a legitimate rotation is answered 409 with
  nothing revoked, `RefreshSessionSettings.cs`; see the Trade-offs.)
- **Revoke-on-mismatch turns a silent replay into a forced re-login.** Treating any mismatch as reuse and
  clearing the stored token means a captured-and-replayed refresh cannot quietly mint tokens; it ends the
  session for everyone holding that token and requires a password to reopen it. (Today a token
  re-presented within the rotation grace window is treated as a race rather than reuse: it is answered
  409 with nothing revoked, `AuthSessionIssuer.cs`; see the Trade-offs.)
- **Rotation plus a sliding inactivity window, not an absolute cap.** Because the expiry is re-stamped on
  every rotation (`AuthSessionIssuer.cs`), an actively refreshing client is never forced onto
  a fixed re-authentication schedule; the window bounds inactivity instead, lapsing a chain that goes a
  full lifetime with no successful refresh. There is deliberately no absolute session cap: rotation (each
  refresh invalidates its predecessor) and reuse-detection revocation are the backstops that make a
  captured chain self-limiting.
- **One workflow, app-specific edges.** Putting issuance, rotation, and reuse detection in the shared base
  means a future hardening (shorter lifetime, a per-device token table, a different reuse response) is one
  edit both apps inherit, while the claim set and account gates stay in each subclass.

## Trade-offs
- **One refresh token per user means one live session.** A new login overwrites the single stored token,
  so signing in on a second device invalidates the first device's refresh chain; the first device's next
  refresh mismatches and is revoked. Concurrent multi-device sessions that each keep their own refresh
  token are not supported by this model. A per-device or per-session token table would be required for
  that, and is deliberately out of scope here.
- **Reuse detection is aggressive by design.** A benign race (two client tabs refreshing near-simultaneously,
  the second presenting the just-rotated-away token) is indistinguishable from theft, so it revokes the
  stored token and forces a re-login. The safety of failing closed is chosen over the convenience of a
  short reuse grace window. (Today the session issuer does apply such a window: a token rotated less
  than `RefreshSessionSettings.ReuseGraceSeconds` ago (default 10, `Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`) is answered `409 Conflict`
  `Auth.RefreshSuperseded` with nothing revoked, on both the lookup path and the lost-claim path
  (`AuthSessionIssuer.cs`, defined), so a sibling-tab race inside the window fails
  only that request. The cost is the converse: a replay of a stolen token that arrives inside the window
  of a legitimate rotation gets the same 409 and revokes nothing, a trade-off the setting itself
  documents (`RefreshSessionSettings.cs`; set it to `0` to treat every returning rotated token as
  reuse). A re-presentation after the window still revokes the whole live family unless the
  opt-in lost-response recovery described in the Decision applies.)
- **The refresh token is server-side state.** Unlike the fully stateless access token, the refresh token
  is a column that must be written on every login and every refresh, so the refresh path always incurs
  a write to the Identity database; it is not a stateless operation.
- **No absolute session cap.** Because the refresh lifetime is re-stamped on every rotation
  (`AuthSessionIssuer.cs`), the configured window (seven days by default) bounds inactivity,
  not total session age: a continuously active client that refreshes at least once per window stays signed
  in indefinitely without re-entering a password. The flip side is exposure: a captured refresh-token
  chain that keeps refreshing never lapses on its own, so rotation (each refresh invalidates its
  predecessor) and reuse-detection revocation are the only backstops that end it. An absolute cap anchored
  to the opening login would bound that exposure but is deliberately not imposed here.
- **A non-positive configured lifetime fails startup; the issuer's fallback only covers a token
  service.** The refresh lifetime is honored from configuration: `RefreshTokenLifetime`
  (`AuthSessionIssuer.cs`) applies the value `TokenService` derives from
  `JwtSettings.RefreshTokenExpirationDays` (`TokenService.cs`; `JwtSettings.cs`). That setting
  carries `[Range(1, int.MaxValue)]` (`JwtSettings.cs`) and the options are bound with
  `ValidateDataAnnotations().ValidateOnStart()`
  (`Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`),
  so a zero or negative `RefreshTokenExpirationDays` fails host startup rather than reverting to a
  default. The issuer's guard still treats a non-positive reported lifetime as absent and falls back
  to the BR-205 seven-day default, which now matters only for a test double or custom
  `ITokenService` that reports a non-positive lifetime (`TimeSpan.Zero` or negative). The interface
  declares `RefreshTokenLifetime` with no default (`ITokenService.cs`), so every implementation
  supplies its own value.

## Revision (2026-10-01)
No decision or rationale changed. Three statements were corrected against current source. The removed
`UpdateRefreshToken` and `RevokeRefreshToken` no longer appear in either Domain analyzer ledger
(`Source/Core/MMCA.Common.Domain/PublicAPI.Unshipped.txt`, `PublicAPI.Shipped.txt`); their removal is recorded
only in `MMCA.Common/CHANGELOG.md` (Status). `IssueTokensAsync` has login and registration as its only callers
inside the base (`AuthenticationServiceBase.cs`), and ADC's external-login path also calls it
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`) (2026-09-19
note). The interface default for `RefreshTokenLifetime` is seven days
(`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs`), so only a double that
overrides the member can report `TimeSpan.Zero` (Trade-offs). The login, refresh, registration and
`IssueTokensAsync` references in the "Rotation on every issuance" bullet (`AuthenticationServiceBase.cs`)
record the pre-2026-08-26 code shape.

## Revision (2026-10-06)

**Both apps answer a vanished refresh user with 401, and neither constructor takes the refresh-session types.** Store no longer overrides `CreateRefreshUserMissingError`, so both apps inherit the framework's 401 (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`). Both subclass constructors take `IAuthSessionIssuer` (ADC `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, Store `MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`) and `IOptions<EmailConfirmationSettings>` in place of `IRefreshSessionStore` and `IOptions<RefreshSessionSettings>`; the Decision body is corrected to match.

- **The refresh mechanics moved out of the base into `AuthSessionIssuer`.** `RefreshTokenAsync` (`AuthenticationServiceBase.cs`) delegates to `sessionIssuer.RotateAsync`, and `RevokeTokenAsync` to `sessionIssuer.SignOutAsync`. Rotation (`Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`), reuse revocation (a revoked row triggers it only when `IsReuseSignal` holds, so a signed-out or cap-evicted row fails just that request), the private `RefreshTokenLifetime` guard and the sliding expiry stamps are cited there; the base has no `RefreshTokenLifetime` member. The refresh credential compare is a token-hash lookup plus a user-id match (`AuthSessionIssuer.cs`), not a compare in the base.
- **Related no longer describes the single-slot model in the present tense:** ADR-036's path issues a
  per-device session (ADR-097), and the revocation runs against session rows, not the user row.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision, the superseded status and the `AuthenticationServiceBase`
delegation are unchanged (`AuthenticationServiceBase.cs`); what moved is the session issuer, which now applies
a rotation grace window.

1. **A token re-presented within the rotation grace is a race, not reuse.** A revoked row whose reason
   is `Rotated` and whose revocation is younger than `RefreshSessionSettings.ReuseGraceSeconds`
   (default 10, `Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`; `IsWithinRotationGrace`, `Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`)
   is answered `409 Conflict` `Auth.RefreshSuperseded` (`AuthSessionIssuer.cs`) with nothing
   revoked, on the lookup path and on the lost-claim path. The Decision's
   reuse-revocation parenthetical, the Rationale's theft and revoke-on-mismatch bullets and the
   Trade-offs' aggressive-reuse bullet now say so, including the cost: a stolen-token replay inside
   the window is also answered 409 with nothing revoked (`RefreshSessionSettings.cs`).
2. **Losing the atomic rotation claim no longer always revokes the family.** The loser re-reads its row
   and branches three ways: lost to a sign-out or a cap eviction, only that request fails
   (`AuthSessionIssuer.cs`); rotated inside the grace, the 409 above; otherwise the
   whole live family is revoked with `ReasonReuseDetected`. The Decision parenthetical that
   stated an unconditional revoke is corrected.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision, the superseded status, the rotation grace window, the
lifetime defaults (`JwtSettings.AccessTokenExpirationMinutes` 15, `RefreshTokenExpirationDays` 7) and the
`AuthenticationServiceBase` delegation are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision, the superseded status, the rotation grace window
(`ReuseGraceSeconds` default 10, `RefreshSessionSettings.cs`) and the `AuthenticationServiceBase` delegation
are unchanged; what changed is which revoked rows count as a reuse signal.

1. **A row already swept by a reuse event is no longer a reuse signal.** `IsReuseSignal` now treats
   `ReasonReuseDetected` like `ReasonSignedOut` and `ReasonSessionCap`
   (`Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`), so presenting
   a token whose row an earlier reuse event already revoked fails that request alone, on the lookup
   path and on the lost-claim path, instead of revoking the user's newer
   sessions a second time. A row carrying a successor hash, or revoked for any other
   reason (`Rotated`, `AccountDeleted` at `Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`, an unrecognized reason, or none), still triggers the family revoke. This is the Common #612 change
   (v1.261.0). The Decision's list of non-reuse revocations and its lost-claim branch now include it.
2. **The setting's trade-off citation narrows.** `RefreshSessionSettings.cs` still documents the in-window
   stolen-token trade-off; the clause saying a row already flagged as reuse still revokes the family no longer
   matches the code above, so the Rationale and Trade-offs no longer cite it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision, the superseded status, the rotation grace window, the
lifetime defaults (`JwtSettings.AccessTokenExpirationMinutes` 15, `RefreshTokenExpirationDays` 7) and the
issuer's fallback expression are unchanged; what changed is how a non-positive configured refresh lifetime is
handled.

1. **A non-positive configured refresh lifetime fails startup.** `RefreshTokenExpirationDays` carries
   `[Range(1, int.MaxValue)]` (`Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`, default `7`), and `JwtSettings` is bound with `ValidateDataAnnotations().ValidateOnStart()`
   (`Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs`);
   the change is recorded at `MMCA.Common/CHANGELOG.md` (v1.247.0). The fallback to seven days in
   `AuthSessionIssuer.cs` remains, but now covers only a token service (a test double or custom
   `ITokenService`) that reports a non-positive lifetime (`TimeSpan.Zero` or negative). The Trade-offs bullet that said a misconfiguration
   silently reverts to the baseline, and the matching clause in the Decision's sliding-expiry bullet,
   are corrected.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-02)
The Decision's "Today" parenthetical says a rotated token presented past the grace revokes the
user's whole live family. That still holds by default, with one opt-in exception (MMCA.Common
v1.273.0, `MMCA.Common/CHANGELOG.md`).

1. **Lost-response recovery.** `RefreshSessionSettings.LostResponseRecoveryMinutes` (`Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`) defaults to `0` (off). When it is set, a token presented past the grace is recovered instead of revoking the family, but only if all three conditions hold: its row was revoked as `Rotated`, that revocation is no more than that many minutes old, and the row's successor is still live, which means it was never presented. The issuer then rotates the successor in place of the presented token (`AuthSessionIssuer.cs`, conditions in `FindRecoverableSuccessorAsync`). A successor that is used or expired, or a presentation past the window, still revokes the family. ADR-097 carries the full rule.

## Revision (2026-11-23)
Re-verified against current source. The decision, the superseded status and the removal of the refresh-token
members from `IAuthUser` are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision, the superseded status, the lifetime defaults
(`JwtSettings.AccessTokenExpirationMinutes` 15, `RefreshTokenExpirationDays` 7), the rotation grace
(`ReuseGraceSeconds` default 10) and the refresh path's delegation to `AuthSessionIssuer` are unchanged; what
changed is the issuance entry points and four statements of fact.

1. **Login and registration no longer call `IssueTokensAsync`.** They call the private `IssueTokensCoreAsync` (`Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, delegating to `sessionIssuer.IssueAsync`), as do the sign-in link and passkey paths. The protected `IssueTokensAsync` runs the second-factor challenge before calling that core and has no caller inside the base; its caller is ADC's external login (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`), whose constructor passes `twoFactor: null`. The challenge answers not-enrolled there only because the base falls back to `validators.TwoFactor` (`AuthenticationServiceBase.cs`), which ADC leaves unset by never calling `AddTwoFactorAuthentication` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`), and ADC does not override the challenge; the core still refuses a service account. The Decision's rotation and subclass bullets now say so, and the rotation bullet's pre-2026-08-26 sentences are put in the past tense and labeled historical.
2. **`ITokenService.RefreshTokenLifetime` has no interface default.** It is declared abstract
   (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs`), so every
   implementation supplies the value; the issuer's seven-day fallback
   (`Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`) still covers one
   that reports a non-positive lifetime. The Decision's sliding-expiry bullet and the Trade-offs'
   fallback bullet are corrected.
3. **A recovery attempt whose successor was itself just rotated is a race, not reuse.** With
   lost-response recovery on (`RefreshSessionSettings.LostResponseRecoveryMinutes`, `Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`, default 0), a used
   successor rotated within `ReuseGraceSeconds` reports superseded (`AuthSessionIssuer.cs`), and
   the lookup path answers 409 `Auth.RefreshSuperseded` with nothing revoked; only the
   remaining cases reach the family revoke. The 2026-11-02 revision's statement that a used
   successor still revokes the family is narrowed by this; the Decision's reuse parenthetical now
   records recovery and this branch.
4. **The shipped Domain ledger lists `IsServiceAccount` too, and ADC's `User` overrides no
   `Delete()`.** The shipped `IAuthUser` entries are the type, `IsServiceAccount`, `PasswordHash` and
   `PasswordSalt` (`Source/Core/MMCA.Common.Domain/PublicAPI.Shipped.txt`), still with no refresh
   member. ADC's aggregate keeps `Anonymize()`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`) and inherits the
   base soft delete
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`) without
   overriding it; neither touches refresh state.
   Status and the Decision's revocation bullet are corrected.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision, the superseded status, the issuance entry points
(login, registration, sign-in link and passkey through the private `IssueTokensCoreAsync`; the
protected `IssueTokensAsync` with its second-factor challenge and no caller inside the base) and the
refresh path's delegation to `AuthSessionIssuer` are unchanged; what moved is where
`AuthenticationServiceBase<TUser>` keeps its members, now a partial class over six files.

1. **The rotation bullet no longer points at `RevokeTokenAsync`.** `RevokeTokenAsync` is in
   `AuthenticationServiceBase.Sessions.cs`. The bullet now says only that the references record the
   pre-2026-08-26 code shape.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision, the superseded status, the lifetime defaults, the rotation
grace window, the issuance entry points and the refresh path's delegation to `AuthSessionIssuer` are
unchanged.

1. The code references in this ADR were re-checked against the source. ADC still does not call `AddTwoFactorAuthentication`.

## Revision (2026-12-24)
MMCA.Common v1.354.0. The rotation is unchanged. The issuance an app-level sign-in ends in,
`IssueTokensAsync`, takes `twoFactorCode`, `ipAddress` and `userAgent` as required arguments. Without a code, an
account with an enrolled factor is refused with `Authentication.TwoFactorRequired` and no session is opened. With
one, a locked account is refused before the code is looked at, a wrong code counts like a wrong password, and the
new session's token carries the `mfa` claim for the factor that verified
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.SignInGates.cs`). The flow
that brings the code is [ADR-036](036-external-oauth-login.md)'s.

## Revision (2027-01-01)
Re-verified against current source. The decision, the superseded status, the lifetime defaults, the rotation
grace default and the refresh path's delegation to `AuthSessionIssuer` are unchanged. What changed is the
reason a recovered successor is revoked with, and the body now records what account erasure does to sessions.

1. **Account erasure revokes and anonymizes the user's sessions.** The aggregates still touch no refresh
   state, but the administrative lock is not the only place revocation runs. `DeleteUserHandlerBase.HandleAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`) calls
   `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs`) before its save: every
   un-revoked row is revoked as `AccountDeleted`, and every row, revoked ones included, is anonymized. ADC's and
   Store's `DeleteUserHandler` both derive from it and pass it the `IRefreshSessionStore`. The shared
   handler does this since MMCA.Common v1.245.0. The Status paragraph and the Decision's revocation bullet
   now say so; the 2026-09-03 note, which names only the lock, is completed by this item.
2. **A recovered successor is revoked as `Recovered`.** Since MMCA.Common v1.357.0
   (`MMCA.Common/CHANGELOG.md`), `AuthSessionIssuer.RotateAsync`
   (`Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`) marks the never-presented successor
   that lost-response recovery rotates with `RefreshSession.ReasonRecovered`
   (`Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`). `IsWithinRotationGrace` accepts either rotation
   reason through `RefreshSession.IsRotation`, which widens item 1 of the 2026-10-07 revision.
   `FindRecoverableSuccessorAsync` still requires `Rotated`: a `Recovered` token never reached its client, so
   whoever presents it past the grace is a second holder, and the family is revoked. `Recovered` is therefore a
   reuse signal too, and the Decision's reuse parenthetical now lists it.

## Related
ADR-004 (the stateless RS256/JWKS access token this refresh flow reissues, and the algorithm pinning
`GetPrincipalFromExpiredToken` relies on), ADR-032 (the password hashing that gates the login which opens
a refresh session, sharing the same `AuthenticationServiceBase<TUser>`), ADR-036 (the external OAuth path
that exchanges a federated identity for the same rotating refresh credential, today a per-device
session under ADR-097), ADR-047 (the soft-deleted-user middleware that bounds the stateless access
token's revocation gap, complementing the refresh revocation this ADR decided, which ADR-097 runs
against session rows rather than the user row), ADR-097 (the multi-device refresh sessions that
supersede this record).
