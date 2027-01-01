# ADR-097: Multi-Device Refresh Sessions (Hashed, Rotating, Per Device)

## Status
Accepted (2026-08-26). Supersedes the storage model of [ADR-050](050-jwt-refresh-token-rotation.md)
(one plaintext refresh-token column on the user row); the rotation and reuse-detection policy that
record decided is kept and generalized to a per-device set.

**Revised 2026-08-27 (v1.164.0):** the model gains the parts that make a per-device session
*visible* and *finite*. An access token now names the session that issued it (a `sid` claim), a user
can list and revoke their own devices through two endpoints and a shared page, and a retention sweep
ages the table out. Three of this record's original trade-offs are retired as a result, and the
sweep introduces one of its own. Every addition is additive: no consumer signature changes.

**Revised 2026-09-01:** rotation is a claim the store arbitrates rather than an in-memory revoke, so
two requests presenting the same live token cannot both walk away with a successor: the one that
loses the claim is answered exactly like a replay. The sessions page carries a sign-out-everywhere
action beside its per-device revokes.
Revised 2026-09-07 (a password change or reset revokes the whole session family, through a
refresh-session store the two handler bases require).
Revised 2026-10-01 (current-state sections re-anchored; the password handler bases require the
store).
Revised 2026-10-06: the session workflow now lives in the sealed `AuthSessionIssuer` behind a breaking
`AuthenticationServiceBase` constructor change (1.218.0), a signed-out or cap-evicted token no longer
revokes the family, an already-revoked revoke-by-id answers 404, and both page revokes confirm first.
Revised 2026-10-07: the reuse grace window this record originally rejected is adopted (1.233.0):
a token rotated less than `RefreshSessions:ReuseGraceSeconds` ago (default 10) answers 409
`Auth.RefreshSuperseded` and revokes nothing, on both the lookup path and the lost rotation claim,
so the 2026-09-01 note that a lost claim is answered exactly like a replay now holds only past the
grace and only when the row was not signed out or cap-evicted.
Revised 2026-10-21: account erasure revokes (as `AccountDeleted`) and anonymizes the account's
sessions when the host passes the session store, a password reset persists the session revocation
before it applies the password while a password change saves the revocation before its own password
save (atomic with the password only on a single data source), an administrator's read-only sessions
view sits over the same store, and anchors are refreshed after 1.250.0.
Revised 2026-10-25: a token already swept by reuse detection fails alone instead of re-revoking the
user's newer sessions (1.261.0), because the flagged row is dead by construction and re-revoking
bought no theft containment, only an extra sign-out per stale device.
Revised 2026-10-26: anchors refreshed after 1.261.0.
Revised 2026-11-02: opt-in lost-response recovery (1.273.0, `RefreshSessions:LostResponseRecoveryMinutes`,
default 0 = off) rotates a never-presented successor instead of revoking the family (see Revision below).
Amended 2026-11-07: sign-in history. A nullable `SignInId` groups a rotation chain into one sign-in,
users and administrators read the last `RetentionDays` of sign-ins (ended ones included, newest 50)
through two endpoints and a shared table, and a reuse revocation logs a Warning without IP or user
agent. One nullable column and one index per host that maps the table (see Amendment (2026-11-07)).
Revised 2026-11-23: a native client's device metadata is recorded per session (`RecordDevice`,
`PUT auth/sessions/current/device`, seven nullable `Device*` columns and a seventh summary field,
1.298.0), `POST auth/revoke/current` is the everyday single-device sign-out (1.295.0), the table
carries three indexes, the Cosmos mapping citation names `CosmosDbContext`, and anchors are
refreshed after 1.298.0.
Revised 2026-12-03 (MMCA.Common v1.331.0): client renewal belongs to the token storages and
`AuthDelegatingHandler`; `AuthUIService` no longer refreshes. See the Revision (2026-12-03).
Revised 2026-12-06: the table carries five indexes (two serve the retention sweep, which now deletes
in batches, on one replica per interval where the lock is Redis-backed), the mapping arrives through a model contributor rather than
code on `ApplicationDbContext`, the store's rotation claim and re-read have no default body, an
anonymous `POST auth/session/end` ends only the session a refresh token names, and anchors are
refreshed after 1.331.0.
Revised 2026-12-08: account erasure always revokes and anonymizes the account's sessions (the
delete handler requires the store), every sign-in path (login, registration, verified-email,
passkey, the protected `IssueTokensAsync`) issues through one helper, and anchors are refreshed
after the v1.340.0 partial-file split.
Revised 2026-12-18: `IAuthUser` carries a service-account flag beside the password material, and
anchors are refreshed.
Revised 2026-12-23 (MMCA.Common v1.352.0): signing one device out ends its sign-in, not only the row named, so
a device that renewed since the list was drawn is signed out too; see Revision (2026-12-23).
Revised 2026-12-24 (MMCA.Common v1.353.0): the session claims reach the app's mint hook in an
`AccessTokenContext` instead of through an armed token service, and the display name is a hook of its
own; see Revision (2026-12-24).
Revised 2026-12-25 (MMCA.Common v1.356.0): the device lists show when a device signed in, not its last
renewal, through the new `IRefreshSessionStore.GetSignInStartsAsync`, which a custom store must implement
(Decision, the device-list bullet).
Revised 2026-12-26 (MMCA.Common v1.357.0): a session that a lost-response recovery rotates is revoked as
`Recovered`, which never qualifies for a further recovery; see Revision (2026-12-26).
Revised 2027-01-01: the reuse grace covers a `Recovered` row as well as a `Rotated` one, the
administrator's sessions service can sign an account out everywhere, and the retention sweep visits each
tenant's own database; see Revision (2027-01-01).

## Context
ADR-050 stores a user's refresh token as a single nullable `RefreshToken` string plus its
`RefreshTokenExpiry` on the app's `User` aggregate. That model settles rotation and reuse detection
correctly and costs three things it names but cannot fix from inside itself.

The token is a **bearer credential kept in plaintext**. Anything that can read the Identity database
(a backup, a support query, a log of a row dump, a compromised read replica) can mint access tokens
for any user who is signed in, because the stored value is exactly what the client presents.

There is **one slot per user**, so a session is an account-wide fact rather than a device fact.
Signing in on a phone overwrites the laptop's token, and the laptop's next refresh presents a value
that no longer matches, which the same record's reuse rule then treats as theft: the second device
is not merely signed out, it is signed out through the compromise path. ADR-050 records this as a
trade-off and names "a per-device or per-session token table" as the thing that would fix it
(`050-jwt-refresh-token-rotation.md`, the "One refresh token per user" trade-off). The contract itself now says the same thing from the
other side: refresh tokens are "deliberately absent" from `IAuthUser`, with the reason written into
the interface (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`).

And a single column has **no history**. Rotation overwrites, so the row cannot say what replaced
what, who signed out, when, or from where. A replayed token and an expired one are indistinguishable
after the fact, which leaves an operator with nothing to look at after a reported account compromise.

## Decision
Refresh tokens become rows in their own table: one row per signed-in device, hashed at rest,
chained on rotation.

- **`RefreshSession` is a flat framework record, not an aggregate.**
  `MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs` (a `sealed class`
  implementing `IAnonymizable`) carries `Id`, `UserId`, `TokenHash`, `CreatedAt`, `ExpiresAt`,
  `RevokedAt`, `ReplacedByTokenHash`, `ReasonRevoked`, the optional `IpAddress` / `UserAgent`, and
  seven optional `Device*` members a native client reports for its session (each capped
  at `DeviceFieldMaxLength` = 256). Like `OutboxMessage` and `AuditTrailEntry` it has no audit
  stamps, no soft-delete flag and no concurrency token, and a global query filter hiding a revoked
  row would break the reuse check that depends on finding it. Rows change in exactly three
  ways: `RecordDevice`, which stores the reported device metadata; `Revoke`; and
  `Anonymize`, which nulls the `[Pii]`-marked `IpAddress` and `UserAgent` and the
  seven `[Pii]` `Device*` members for an erasure request (account erasure
  calls it on every row the account holds, `.../Application/Auth/RefreshSessionRevocation.cs`)
  while keeping the hashes, timestamps and revocation chain, so reuse detection still works on an
  anonymized row. A rotation successor copies the device metadata, so a native client
  reports it once per sign-in (`CreateSuccessor`).
- **The store holds a hash, never a token.** `RefreshSession.HashToken` is SHA-256 over the token's
  UTF-8 bytes, hex encoded in upper case, and `Create` hashes on the way in so the
  plaintext never reaches a property. The digest is deliberately
  unsalted and deterministic, because every lookup is *by hash*: a salted digest could not be found. The encoding is part of the contract rather than an implementation detail, and the
  method's remarks give the byte-for-byte SQL Server equivalent,
  `CONVERT(char(64), HASHBYTES('SHA2_256', CONVERT(varchar(max), Token)), 2)`, so a consumer's data
  migration can reproduce it; the digest width is a constant the mapping reads.
- **Rotation leaves a walkable chain.** `Revoke(revokedAt, reason, replacedByTokenHash)` records the
  successor's hash (the link), and refuses to revoke an already-revoked session
  rather than overwriting the first reason and instant recorded. The six reasons are
  constants on the entity: `Rotated`, `Recovered` (a rotation made by a lost-response recovery, see Revision
  2026-12-26), `SignedOut`, `ReuseDetected`, `SessionCapExceeded` and
  `AccountDeleted`, the last written only by account erasure.
- **The rotation write is a claim the store arbitrates, not a mutation.**
  `IRefreshSessionStore.TryRotateAsync` is a write that is not a revoke on a tracked instance (since
  v1.352.0 `RevokeSignInAsync` is the second, see Revision 2026-12-23): two requests presenting the same live token both read an un-revoked row, so a
  check-then-act rotation would mint two successors from one token and the presented row could never
  fire reuse detection again (`.../Application/Auth/IRefreshSessionStore.cs`, the return value
  argued). The shipped EF store claims the row with a conditional
  `UPDATE ... WHERE Id = @id AND RevokedAt IS NULL`, so the database arbitrates: the winner affects
  one row, the loser affects none and writes nothing
  (`.../Persistence/Auth/EFRefreshSessionStore.cs`, argued). The update and the
  successor insert share one transaction, so a loser cannot observe a half-finished rotation
  (`TryRotateAsync`, the transaction). The member has no default body: every
  store implements the claim, and the contract states that a revoke on a tracked copy followed by a
  save is not a claim, since two requests holding two copies both succeed at it, while an in-memory
  store revokes the one instance every reader shares (`IRefreshSessionStore.cs`, member). The caller that loses the claim
  re-reads the row as the database now holds it, through `IRefreshSessionStore.FindByIdUntrackedAsync`
  (`IRefreshSessionStore.cs`; the EF store's `AsNoTracking` implementation at
  `EFRefreshSessionStore.cs`), and is answered by what that row says
  (`RotateSessionAsync`, `.../Application/Auth/Sessions/AuthSessionIssuer.cs`, the losing branch): a sign-out, a cap eviction or an earlier reuse sweep of the same row fails that
  request alone, a rotation less than `ReuseGraceSeconds` ago answers
  `409 Auth.RefreshSuperseded` with nothing revoked, and anything else gets the replay
  answer, every live session of that user going and `Auth.InvalidRefreshToken` coming back. The re-read has no default body either (`IRefreshSessionStore.cs`); a store that
  answers null ("cannot tell") lands on that last branch and keeps the conservative family revoke.
- **Reuse detection revokes the live family, and only on the right signal.** The session workflow
  lives in the sealed `AuthSessionIssuer`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`), which
  `AuthenticationServiceBase<TUser>` (`.../Application/Auth/AuthenticationServiceBase.cs`) takes
  as a required `IAuthSessionIssuer` constructor parameter: the base decides who is signed
  in, the issuer decides what they are handed. The issuer resolves a presented token to its
  session (`ResolveRotatableSessionAsync`, `AuthSessionIssuer.cs`) and separates the
  rejections, which answer the caller with the same `Auth.InvalidRefreshToken` failure except for the
  rotation race below. An unknown hash (or one belonging to another account) fails alone, because revoking the family on it would let anyone holding one of a user's expired
  access tokens sign them out everywhere by posting a random string. A **revoked** row splits by why
  it was revoked: one already rotated away (it carries a successor hash or the `Rotated`
  reason) has come back, which is the reuse signal that revokes every live session the user holds
  (`IsReuseSignal`, the family sweep `RevokeFamilyOnReuseAsync`, called, which also counts the event once on the `mmca.auth.refresh_reuse` metric), while
  one that was signed out, evicted by the session cap or already swept by an earlier
  reuse event only lost its session, so that request fails alone and the user's other devices keep
  working. A row flagged `ReuseDetected` is dead by construction: re-revoking on it
  would only sign the user out of the sessions they re-established, on demand of anyone holding a
  swept token, and a genuine replay lands on a rotated row instead (`IsReuseSignal`). Any
  other or missing reason, `AccountDeleted` included, counts as the reuse signal, the conservative
  answer for a row the code does not recognize. An **expired** row is an ordinary end of life: that
  device re-authenticates and the user's other devices keep working. The cases are
  argued together in the summary above the method.
- **A rotation race inside the reuse grace revokes nothing (since 1.233.0).** A row revoked as
  `Rotated` or `Recovered` less than `RefreshSessions:ReuseGraceSeconds` ago (default 10, `[Range(0, 300)]`, `.../Application/Auth/RefreshSessionSettings.cs`, the trade-off argued) is a
  sibling request (another tab, or the same browser served by another replica) that rotated the token
  a moment ago, so instead of the family revoke it answers `409 Conflict` with
  `Auth.RefreshSuperseded` (`RefreshSupersededError`, `AuthSessionIssuer.cs`) and nothing is
  revoked, on the lookup path as on the lost rotation claim above. The predicate
  (`IsWithinRotationGrace`) admits only the two rotation reasons (`RefreshSession.IsRotation`), and a row
  already flagged as reuse never reaches it: `IsReuseSignal` fails that request alone first, however recent. A grace of `0` restores
  the original answer for every rotated row; it does not restore the family revoke for a lost claim
  whose row was signed out, cap-evicted or already swept by reuse detection, which fails alone at any
  grace (pinned by `AuthSessionIssuerReuseGraceTests.cs`). `AuthControllerBase`'s
  refresh action documents and declares the 409 (`AuthControllerBase.cs`), and the
  clients treat it as transient: `CookieSessionRefresher` keeps the cookie
  (`.../MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs`, only 400, 401 and 403
  classified as rejected by `ClassifyFailure`, the 409 reasoning), and
  `DirectApiTokenRefresher` never reports it as signed out: it returns the newer stored pair when
  another refresh in the same process already stored one, and reports unavailable with the stored pair
  untouched otherwise (`.../MMCA.Common.UI/Services/Auth/Tokens/DirectApiTokenRefresher.cs`, the
  409 branch, `ReadSupersededOutcomeAsync`, documented). Renewal on
  the client belongs to the token storages and `AuthDelegatingHandler`, not to `AuthUIService`: a 401
  to a request that carried a bearer is reported to the storage that holds the token
  (`.../MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs`, contract), and
  the storage keeps its pair on an unavailable outcome, a 409 superseded included, clearing it only on
  a definitive "no session" (`.../MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs`).
- **A lost rotation response can be recovered (opt-in, since 1.273.0).** A mobile client can lose the
  response to a refresh that succeeded on the server, for example when the app is suspended
  mid-request or the network drops. It still holds the old pair and presents it again minutes later,
  past the grace. With `RefreshSessions:LostResponseRecoveryMinutes` set
  (`.../Application/Auth/RefreshSessionSettings.cs`, `[Range(0, 1440)]`, default `0` = off, the trade-off argued), that presentation is recovered instead of revoking the family.
  The conditions are checked in `FindRecoverableSuccessorAsync` (`AuthSessionIssuer.cs`): the
  presented row was revoked as `Rotated` no more than that many minutes ago, and its successor (found
  by `ReplacedByTokenHash`) belongs to the same user and is still live. A live successor means nobody
  ever presented it. The issuer then returns the successor, the caller's normal rotation
  claim rotates it, and a Warning records each recovery. A successor that is used or
  expired, or a presentation past the window, keeps the family revoke. A sibling that has
  just recovered the same stale token answers 409, so only one pair is issued. The cost is that detection is delayed by one
  refresh, never lost: a thief replaying inside the window while the owner is idle gets a session,
  and the owner's next refresh then presents a rotated-away successor, which revokes the whole
  family, the thief included.
- **Sign-out has both scopes.** `RevokeTokenAsync(userId, refreshToken)`
  (`AuthenticationServiceBase.Sessions.cs`) delegates to `IAuthSessionIssuer.SignOutAsync`
  (`AuthSessionIssuer.cs`), which signs out one device when the token resolves to a live
  session of that user; an unknown token, another account's token or an already-revoked row leaves
  the caller unidentifiable, so the request degrades to signing every device out rather than
  reporting success for a revocation that reached nothing. `RevokeAllSessionsAsync(userId)` is the
  explicit everywhere case, for a password change, an admin lockout or a "sign out everywhere"
  action (`AuthenticationServiceBase.Sessions.cs`, delegating to `IAuthSessionIssuer.SignOutEverywhereAsync`; `AuthSessionIssuer.cs`; the contract states both scopes at
  `.../Application/Auth/IAuthenticationService.cs`).
  `AuthControllerBase`'s `POST auth/revoke` carries no body and signs out everywhere
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`, call); its own summary names it the explicit "sign out of all devices" action.
  The everyday sign-out is **`POST auth/revoke/current`** (since 1.295.0, `MMCA.Common/CHANGELOG.md`; `AuthControllerBase.cs`), which names the device through
  the access token's own `sid` claim rather than a body: it revokes that session through
  `RevokeSessionByIdAsync`, falls back to every session for a token minted before `sid`
  shipped, and answers 204 when the session is already revoked or gone, because a sign-out is never a failure to show the user. It is `[NonIdempotent]` and
  `[Authorize]`, and the shared UI client's sign-out posts it
  (`LogoutAsync`, `.../MMCA.Common.UI/Services/Auth/AuthUIService.cs`, through `TryRevokeAsync`), except that a view-as token posts `auth/view-as/end`
  instead. Since 2026-08-27 a further scope
  ships beside those, revoke-by-session-id, so a consumer no longer has to write its own action for
  per-device sign-out from a device list. Since 1.331.0 a token-only scope ships too
  (`MMCA.Common/CHANGELOG.md`): the anonymous **`POST auth/session/end`**
  (`AuthControllerBase.cs`, `[AllowAnonymous]`) takes the refresh token as its
  only proof and calls `IAuthSessionIssuer.SignOutByRefreshTokenAsync` (`AuthSessionIssuer.cs`), which revokes only the live session that token names and never
  falls back to the user's other sessions, a miss or a revoked row being a no-op so the path is never
  a reuse signal. It always answers 204, so the answer reveals nothing about the token,
  and the Blazor web head calls it server-to-server when the browser deletes its session cookies
  (`AuthControllerBase.cs`).
- **A configurable cap bounds the table without ever failing a login.**
  `RefreshSessions:MaxActiveSessionsPerUser`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`, default 10, `[Range(1, 1000)]`, reasoning; `AuthSessionIssuer` requires
  `IOptions<RefreshSessionSettings>` (`AuthSessionIssuer.cs`) and reads the cap straight from the
  bound settings, and because the issuer is sealed the bound value is the only source)
  is enforced before a new session is staged: while the user is at or over the cap, the
  oldest live session is revoked with reason `SessionCapExceeded` (`EnforceSessionCapAsync`). Ordering is `CreatedAt` then `Id` (matched by the store's own ordering, `.../Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs`), so two sessions opened in the
  same clock tick still evict deterministically. Expired-but-unrevoked rows do not count against the
  cap: they authenticate nobody (`EnforceSessionCapAsync`, `AuthSessionIssuer.cs`).
- **IP and user-agent capture is optional and informational.** `AuthControllerBase` reads them from
  the connection and the request headers (`AuthControllerBase.cs`) and passes them into
  login, registration and refresh, and the entity truncates them to their
  column widths of 45 and 512 (`RefreshSession.cs`, widths). Neither value is
  ever part of a validation decision, so a mobile client changing networks is not signed out.
- **Mapping is opt-in per data source.** `RefreshSessionSettings.Enabled` defaults to `false`
  (`RefreshSessionSettings.cs`, reasoning), so a host that has not opted in keeps the
  model it had and its migrations never see the table. `ApplicationDbContext` carries no
  session-specific code: the table arrives through a model contributor
  ([ADR-148](148-model-contributors-for-optional-framework-tables.md)),
  `RefreshSessionModelContributor`, whose `AppliesTo` is true only when `Enabled` is true **and** the
  context instance's physical source name equals
  `RefreshSessions:DataSourceName` (default `Default`, `RefreshSessionSettings.cs`, reasoning), a two-part gate like the scheduler table's, whose source part is fixed to `Default`
  rather than configurable (`.../Scheduling/ScheduledJobModelContributor.cs`)
  (`.../Persistence/Auth/RefreshSessionModelBuilderExtensions.cs`, gate). It is
  registered by `AddInfrastructure` (`.../MMCA.Common.Infrastructure/DependencyInjection.cs`)
  and run by `ApplicationDbContext.ApplyModelContributors` in its after-entity-passes phase
  (`.../Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`, method; rationale at `ApplicationDbContext.cs`). That keeps the table in exactly one database in a
  host that splits its modules across sources, instead of putting an empty `RefreshSessions` table in
  every module's migrations. A host with its own context class calls the public
  `ApplyRefreshSessionConfiguration` directly
  (`RefreshSessionModelBuilderExtensions.cs`, the opt-in-unlike-the-outbox
  argument); Cosmos never reaches either path, because its context overrides
  `OnModelCreating` (`.../Persistence/DbContexts/CosmosDbContext.cs`).
- **The shipped store routes to that same database.** `EFRefreshSessionStore`
  (`.../Persistence/Auth/EFRefreshSessionStore.cs`) resolves the physical source through the
  entity registry first (a consumer that ships a real entity configuration for the session entity is
  routed like any other entity), falling back to the source named by `DataSourceName`
  (`ResolveDataSourceKey`, one call to `FrameworkTableTargets.ResolveHome`, the same
  resolution the retention sweep uses; reasoning), and is registered scoped beside its
  bound options (`.../MMCA.Common.Infrastructure/DependencyInjection.cs`), with the
  `AuthSessionIssuer` over it registered scoped for the same reason; the same block registers
  `RefreshSessionUserDataExportSection`, a user-data export section over that store. Every
  read the caller can revoke through is
  tracked on purpose: `IRefreshSessionStore` returns instances the caller revokes by mutating, and a
  no-tracking read would drop those revocations at save time
  (`.../Application/Auth/IRefreshSessionStore.cs`, restated at `EFRefreshSessionStore.cs`).
  The two entity exceptions are read-only and nothing revokes through them:
  `FindByIdUntrackedAsync`, an `AsNoTracking` re-read for the rotation loser
  (`EFRefreshSessionStore.cs`, declared at `IRefreshSessionStore.cs`), and
  `GetRecentSignInsAsync`, the sign-in history page (`EFRefreshSessionStore.cs`, untracked). The scalar projections behind an administrator's sessions
  view, `GetUserIdsWithLiveSessionsAsync`, `QueryUserIdsWithLiveSessions`,
  `CountLiveSessionsByUserAsync` and `GetSignInStartsAsync` (`IRefreshSessionStore.cs`; `EFRefreshSessionStore.cs`, the last in
  `EFRefreshSessionStore.SignInStarts.cs`), return ids, an unexecuted id query, counts
  and sign-in instants rather than sessions, so there is nothing to track.
  `IUserSessionsAdministrationService`, which uses those projections and lists sessions through
  `SignedInDevices.ReadAsync`, a reader over the tracked `GetUnrevokedByUserAsync`
  (`.../Application/Auth/Sessions/SignedInDevices.cs`), is registered
  scoped beside the issuer (`DependencyInjection.cs`). Its members only read, except
  `SignOutEverywhereAsync`, which revokes every un-revoked session of the account as `SignedOut` through
  `RefreshSessionRevocation.RevokeAllAsync`. That member has no endpoint of its own: it serves an
  administrative workflow that has already decided who may call it, such as the removal of a lost second
  factor (`.../Application/Auth/Administration/TwoFactorRemovalServiceBase.cs`).
- **The table carries five indexes**, one per question it answers: a unique index on `TokenHash`
  (`IX_RefreshSessions_TokenHash`, `RefreshSessionModelBuilderExtensions.cs`, name),
  the validation path, unique so a hash collision across users cannot validate one account's token
  against another's session; `(UserId, RevokedAt)` (`IX_RefreshSessions_UserId`, name), the family path used by the cap, by reuse detection and by sign-out-everywhere;
  `(UserId, SignInId, CreatedAt)` (`IX_RefreshSessions_UserId_SignInId`, name),
  the sign-in history path the 2026-11-07 amendment adds; and `(ExpiresAt)`
  (`IX_RefreshSessions_ExpiresAt`, name) and `(RevokedAt)`
  (`IX_RefreshSessions_RevokedAt`, name), one per leg of the retention sweep's
  predicate, so a batch seeks the dead rows instead of scanning the table (pinned by
  `RefreshSessionModelBuilderExtensionsTests.cs`). `TokenHash` is fixed-length non-unicode,
  because the value is always a 64-character hex digest. The seven `Device*` columns are
  nullable and capped at `DeviceFieldMaxLength`.
- **Design time has its own flag, and it must agree with the host.**
  `DesignTimeDbContextOptions.EnableRefreshSessions` (default `false`, `.../Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs`) belongs in the **Identity**
  migrations project only. `DesignTimeDbContextHelper` adds the same
  `RefreshSessionModelContributor` the runtime registers, over settings carrying the **physical**
  source name this context actually resolved to
  (`.../Design/DesignTimeDbContextHelper.cs`, in
  `BuildDesignTimeServices`, which `CreateSqlServer`, `CreatePostgreSQL` and `CreateSqlite` share), so the gate opens for exactly the context
  `--datasource` selected, including a logical name that collapses onto `Default`. A flag
  that disagrees with the host's `RefreshSessions:Enabled` shows up as `has-pending-model-changes`
  (`DesignTimeDbContextOptions.cs`).
- **The access token carries `sub` and nothing else that names the user.** `TokenService` mints
  `JwtRegisteredClaimNames.Sub` as the single carrier of the user id
  (`.../MMCA.Common.Infrastructure/Auth/TokenService.cs`); the duplicate custom claim that used
  to ride alongside it is gone, so there are no longer two values that can disagree and two claim
  names every reader has to know. `AuthClaimTypes.Subject` names the claim
  (`.../MMCA.Common.Shared/Auth/AuthClaimTypes.cs`) and `ClaimsPrincipalExtensions` reads both
  `sub` and the `NameIdentifier` form the JWT bearer handler maps it to
  (`.../Shared/Auth/ClaimsPrincipalExtensions.cs`), parsing through `IParsable` so the
  solution-wide identifier alias (ADR-048) can change shape without editing the readers.
  RS256 tokens now carry the JWKS `KeyId` in their `kid` header (`TokenService.cs`, passed, stamped), so a validator reading the published JWKS document (ADR-004) selects the right key by name
  instead of trying each in turn (the same id on the validation key).

### The session becomes visible and finite (2026-08-27)

- **An access token names the session that issued it, through a claim nothing validates.**
  `AuthClaimTypes.SessionId` is `sid`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`, the additive-and-never-validated
  contract), read back through `ClaimsPrincipalExtensions.FindSessionId`, which returns
  `Guid?` and answers null for an absent or unparsable claim rather than throwing
  (`.../Shared/Auth/ClaimsPrincipalExtensions.cs`). Its only job is to let a request say which
  of the caller's own devices it came from.

  **`TokenService` knows nothing about sessions.** Neither it nor `ITokenService` has a session
  parameter (`.../MMCA.Common.Infrastructure/Auth/TokenService.cs`, the contract at `.../MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs`).
  What the framework knows about the token being minted travels in an `AccessTokenContext`
  (`.../Application/Auth/Sessions/AccessTokenContext.cs`): the session id, the display name, the
  verified second-factor method and the sign-in instant. The app's abstract
  `CreateAccessToken(TUser, AccessTokenContext)` hook
  (`.../Application/Auth/AuthenticationServiceBase.cs`) returns `MintAccessToken`
  (`AuthenticationServiceBase.Sessions.cs`) with the app's role and own claims, and that method
  adds the claims of `AccessTokenContext.ToClaims` (`AccessTokenContext.cs`): `sid` always,
  `mfa` and `auth_time` when there is a value. The base exposes no token service, so `MintAccessToken`
  is the only way to mint it offers.

  The display name comes from a second abstract hook, `GetDisplayNameAsync`
  (`AuthenticationServiceBase.cs`), read once per token before the session is opened or rotated
  (`AuthenticationServiceBase.Sessions.cs`), so it may query the store. ADC returns the name
  on its `User`; Store reads the linked customer
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`).
- **The session is created before the token is minted, because a token cannot name an id that does
  not exist yet.** The ordering is explicit in the code and explained there
  (`IssueAsync`, `AuthSessionIssuer.cs`): `OpenSessionAsync` returns the new row's id (the `IssuedSession` record), the session is saved, and only then is the token minted,
  through a callback that receives that id and the sign-in instant.
  Every sign-in path reaches it through the private `IssueTokensCoreAsync` helper: login
  (`AuthenticationServiceBase.Login.cs`), registration (`AuthenticationServiceBase.Registration.cs`),
  `SignInVerifiedEmailOwnerAsync` and `SignInWithPasskeyAsync`
  (`AuthenticationServiceBase.AlternateSignIn.cs`), and the protected `IssueTokensAsync` a
  subclass's own sign-in calls (`AuthenticationServiceBase.Sessions.cs`); the helper at
  `AuthenticationServiceBase.Sessions.cs` calls `IssueAsync`. On refresh the rotation mints against the
  **successor's** id, not the session it just revoked (`RotateAsync`, `AuthSessionIssuer.cs`, rotation), so the `sid` in a freshly refreshed token names a live row.
- **Three endpoints put the device list, the per-device revoke and the device report in the
  framework.** All are on `AuthControllerBase` and all are `[Authorize]`:
  - `GET auth/my-sessions` (`AuthControllerBase.cs`) returns
    `IReadOnlyList<RefreshSessionSummaryResponse>` for the caller's own live sessions,
    passing the caller's own `sid` straight into the application layer.
  - `POST auth/revoke/{sessionId:guid}` answers 204, or 404 as ProblemDetails when the
    id names nothing the caller owns or a session already revoked. It is explicitly
    `[NonIdempotent]`, so a replayed request cannot be served a cached 204 and report success
    for a revoke that never ran.
  - `PUT auth/sessions/current/device` (since 1.298.0, `MMCA.Common/CHANGELOG.md`)
    records the `DeviceMetadata` a native client reports for the session its own `sid` names,
    through `IAuthSessionIssuer.RecordDeviceAsync` (`AuthSessionIssuer.cs`). It answers 404
    for a token with no `sid` or for a session that is not the caller's live one
    (`AuthControllerBase.cs`; `AuthSessionIssuer.cs`), and is a PUT, so a retried
    call records the same values again.

  `RefreshSessionSummaryResponse` carries exactly seven fields:
  `SessionId`, `CreatedAt`, `ExpiresAt`, `IpAddress`, `UserAgent`, `IsCurrent` and the optional
  `Device` (`DeviceMetadata?`, null for every browser session, documented)
  (`.../MMCA.Common.Shared/Auth/Responses/RefreshSessionSummaryResponse.cs`). `TokenHash` and
  `ReplacedByTokenHash` are deliberately absent, because returning either would hand a caller a
  queryable index of credentials at rest for no gain. **`IsCurrent` is computed
  server-side from the caller's own `sid`**, never supplied by the client
  (`ListActiveAsync`, `AuthSessionIssuer.cs`, through `SignedInDevices.ReadAsync`,
  `.../Application/Auth/Sessions/SignedInDevices.cs`, which filters to sessions live at `now` and orders
  the most recently renewed first). **`CreatedAt` is when the device signed in**, not the live row's own
  instant, which is only its last renewal: it is the earliest row the store still keeps of that sign-in
  (`IRefreshSessionStore.GetSignInStartsAsync`), so a sign-in older than the retention period shows its
  oldest kept row. The administrator's list reads through the same helper.
- **Revoking a session you do not own is indistinguishable from revoking one that does not exist,
  and revoking one whose sign-in already ended says so without writing.** (Revised 2026-12-23: a row that was
  only rotated away still names its sign-in, which is then ended.) `RevokeSessionByIdAsync`
  (`AuthenticationServiceBase.Sessions.cs`) delegates to `IAuthSessionIssuer.RevokeSessionAsync`
  (`AuthSessionIssuer.Revocation.cs`), which resolves through the user-scoped
  `IRefreshSessionStore.FindByIdAsync` (`.../Application/Auth/IRefreshSessionStore.cs`), whose
  EF implementation puts the user in the predicate rather than in a post-read check
  (`.../Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs`), so another account's id
  returns the same `Auth.SessionNotFound` as a random one (`AuthSessionIssuer.Revocation.cs`). A row whose
  sign-in **already ended** returns `NotFound` with the code `Auth.SessionAlreadyRevoked` and writes
  nothing: the list the user clicked through rendered it as live, so after a double
  click, or a session the cap evicted between rendering the list and clicking the button, the client
  needs to say it was signed out earlier rather than claim this click signed it out; the lookup is
  user-scoped, so the answer reveals nothing about another account. The page shows that
  `NotFound` as an informational "already signed out" toast (`Sessions.razor.cs`).
- **The device list ships as a page, not as a sample.** `/profile/sessions`
  (`.../MMCA.Common.UI/Pages/Auth/Sessions.razor`, `[Authorize]`, code-behind at
  `Sessions.razor.cs`) renders a table of Device, IP, signed-in and expiry columns
  over `IAuthUIService.GetSessionsAsync` / `RevokeSessionAsync`, both of which return `Result`
  (`.../MMCA.Common.UI/Services/Auth/AuthUIService.cs`) rather than throwing
  ([ADR-013](013-result-pattern.md)). A **sign-out-everywhere** button sits below the table
  (`Sessions.razor`, its hint) and runs through
  `IAuthUIService.RevokeAllSessionsAsync` (`AuthUIService.cs`), which
  is the account-wide revoke followed, only once the server confirmed it, by the local sign-out; the
  page runs it through `SignOutNavigator.SignOutAsync`, which then redirects to the login page, and a
  failed revoke shows the error and stays on the page (`RevokeAllAsync`, `Sessions.razor.cs`, reasoning, the navigator call); those two revoke
  paths are why the current row carries no button of its own. Both paths ask first through
  `IAppDialogService.ConfirmAsync`: a row's revoke names the device it is about to sign out, and sign-out-everywhere confirms because it also ends the session in use. Any host using the shared
  router gets the route with **zero registration**, because the router's `AppAssembly` *is* `MMCA.Common.UI`
  (`.../MMCA.Common.UI/Routes.razor`); `AdditionalAssemblies` is the separate mechanism that
  discovers a consumer module's own pages. Nav entry at `Layout/NavMenu.razor` (narrowed to one role when a host sets `Layout:SessionsNavRequiredRole`), route constant at
  `Common/RoutePaths.cs`, 30 localized `Auth.Sessions.*` keys in both `SharedResource.resx` and its `.es` sibling.

  Three of its choices are decisions rather than styling. The current device is marked with a **text**
  chip, not a colour (`Sessions.razor`), for WCAG 1.4.1. The current row offers **no revoke
  button at all**, only a hint, because ending your own session would leave the app signed
  in until the access token expired, which reads as a broken sign-out; the page-level button is
  where ending it belongs, because that path signs out locally too. And a load failure renders
  **inline** through `ErrorSummary` with a retry button rather than as a snackbar,
  because once a toast expires an empty table and a failed load look identical; a failed
  reload clears the list rather than leaving stale rows a user could act on (`Sessions.razor.cs`).
- **A retention sweep ages the table out.** `RefreshSessionCleanupService`
  (`.../MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionCleanupService.cs`) derives from
  `PeriodicBackgroundService` and waits one full interval before its first sweep, so cleanup never competes
  with startup or migration work (`StartupDelay`, reasoning). Each cycle
  takes the `IDistributedLock` `AddInfrastructure` registers (`CycleLock`), which runs it on one
  replica per interval only when that lock is `RedisDistributedLock` (an `IConnectionMultiplexer` is
  registered); otherwise it is the process-local `InProcessDistributedLock` and every replica sweeps
  (`.../MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`), which is harmless
  because the purge is idempotent. It deletes rows that **stopped
  being usable** more than `RetentionDays` ago, through `BatchedDelete.DeleteAsync` in batches ordered
  by `Id`, each leg of the predicate seeking its own
  index. The predicate ages each row from the instant it stopped being
  usable: its revocation if it was revoked, otherwise its expiry, which is the wording the setting
  itself uses (`RefreshSessionSettings.cs`). That is a conditional, not the later of the two: a
  row revoked minutes ago survives even if it expired long before
  (`RefreshSessionCleanupService.cs`), and a row revoked 31
  days ago is deleted even if its `ExpiresAt` is still in the future.

  `RetentionDays` defaults to 30 with `[Range(0, 3650)]`
  (`RefreshSessionSettings.cs`), swept every `CleanupIntervalHours` (default 6, `[Range(1, 168)]`). Zero disables the sweep and logs that it did
  (`IsEnabled`, `RefreshSessionCleanupService.cs`), as does `Enabled` being false.
  Every sweep logs its count for each database it purges, **including zero**, deliberately, because a log that speaks only when it
  deleted something gives an operator no evidence that retention is running at all (message, argued):

  ```text
  Purged {Count} refresh sessions that stopped being usable more than {RetentionDays} days ago from {DataSourceName}
  ```

  Registration is gated on `Enabled` alone, not on `DataSourceName`
  (`.../MMCA.Common.Infrastructure/DependencyInjection.cs`): registering unconditionally would
  start a sweep in every service of a modular host, all but one of which has no table to sweep. The setting `RefreshSessions:DataSourceName` is used to resolve the home source at sweep time, as the fallback
  when the entity registry has no entry (`FrameworkTableTargets.ResolveHome`, `RefreshSessionCleanupService.cs`, the same call the store makes).
  `TenantDataSourceTargets.ExpandHome`
  (`.../Persistence/DataSources/TenantDataSourceTargets.cs`) then expands that source into the shared
  database plus one target for each tenant that keeps its own copy of it, and the sweep purges them in
  turn. The purge line names the database, with the tenant appended for a tenant's own copy. A failure on
  one database is logged as an Error and the sweep goes on to the next. A database whose model does not
  map the table gets a Warning, which names the configured setting rather than the tenant, instead of a
  translation error.

## Rationale
- **A credential at rest is a credential.** Hashing is what turns a database read from "mint tokens
  for every signed-in user" into "hold a list of digests". The unsalted digest is the deliberate part:
  the token is 64 bytes of `RandomNumberGenerator` output (`TokenService.cs`), not a guessable
  password, so the property a salt buys (resistance to offline guessing of the input) is worth nothing
  here, while the property it costs (lookup by hash) is the entire access path
  (`IRefreshSessionStore.cs`).
- **One row per device is what a session actually is.** The single column made "signed in" an account
  fact and forced every second device through the compromise path. Rows make it a device fact, which
  is what both the user's mental model and any future "your devices" screen need
  (`RefreshSession.cs`).
- **A rotation chain is what makes replay detectable at all.** Because using a session revokes it and
  records its successor, a replayed token lands on a revoked row carrying a successor hash instead of
  on nothing, and that is a signal an unknown hash can never produce (`RefreshSession.cs`, and
  the store returning revoked rows on purpose, `IRefreshSessionStore.cs`). That distinction is
  what lets reuse revoke the family while a random string, or a token whose device was merely signed
  out, cannot.
- **Failing closed on reuse, open on the unknown.** Both branches return the same error, so a caller
  learns nothing about which one it hit (`AuthSessionIssuer.cs`), but they behave
  differently where it matters: the branch an attacker can reach at will (post a random token) is the
  one that revokes nothing. The one distinct answer is the grace window's `409 Auth.RefreshSuperseded`, which tells a caller only that its token was rotated within the last
  `ReuseGraceSeconds`: the signal a racing sibling tab needs to retry instead of signing out, and one
  a holder of a copied token learns too.
- **A cap that evicts beats a cap that refuses.** Refusing the eleventh sign-in would fail a
  legitimate login to protect a table; evicting the oldest live session bounds the growth and costs
  the user the device they used least recently (`RefreshSessionSettings.cs`).
- **Opt-in mapping is what keeps this one module's data.** Sessions belong to Identity. The outbox is
  configured on the base context because it is genuinely cross-cutting; copying that would have put an
  empty table in every other database's migrations
  (`RefreshSessionModelBuilderExtensions.cs`).
- **The behavior is pinned by tests at all three layers**: the entity's hashing, creation and
  revocation rules
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Auth/RefreshSessionTests.cs`), the login,
  rotation, reuse and cap workflow
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/AuthenticationServiceBaseTests.cs`, hash-only storage, other devices left alone and cap eviction, rotation, replay revoking the family, a signed-out or evicted session failing
  alone, a rotated one revoking the family and a flagged-as-reuse one failing alone
  and keeping the family, the lost and the won rotation claim and expiry
  and unknown tokens failing alone and per-device and all-device sign-out), the reuse grace
  (`.../MMCA.Common.Application.Tests/Auth/Sessions/AuthSessionIssuerReuseGraceTests.cs`, the
  10-second default, a lost claim inside the grace answering 409 and keeping the family, a lost claim to an earlier reuse sweep failing alone, a rotated token inside the
  grace answering 409 and keeping the family, a flagged-as-reuse row failing alone and
  keeping the family at any age, and a zero grace treating every rotated token as
  reuse), and the mapping
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Auth/RefreshSessionModelBuilderExtensionsTests.cs`).
- **The 2026-08-27 additions are pinned at five layers**, which is what lets the trade-offs above be
  stated as facts: the claim and the projection
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/RefreshSessionManagementTests.cs`, successor-not-predecessor `sid`, a token with no `sid` still refreshing, only-the-caller's-row-is-current, no token material in the response, another
  user's session answering not-found, already-revoked answering not-found without a write);
  the claim reader
  (`.../MMCA.Common.Shared.Tests/Auth/ClaimsPrincipalExtensionsTests.cs`); the endpoints, including
  reflection theories that pin the route templates (`revoke/current` and `sessions/current/device` included) and the `[Authorize]` attribute
  (`.../MMCA.Common.API.Tests/Controllers/Auth/AuthControllerBaseTests.cs`, routes, authorization, the non-idempotent declaration); the sweep, whose predicate
  semantics are settled by a test rather than by prose
  (`.../MMCA.Common.Infrastructure.Tests/Persistence/Auth/RefreshSessionCleanupServiceTests.cs`, `PurgeSweep_MeasuresARevokedRowFromItsRevocationNotItsExpiry`, the zero-count log, registration gating), with ownership scoping pinned against real SQLite
  (`.../Persistence/Auth/EFRefreshSessionStoreFindByIdTests.cs`, another user's session, the tracked-instance requirement); and the page
  (`.../MMCA.Common.UI.Tests/Pages/Auth/SessionsTests.cs`, the current row offering no revoke, a failed reload not leaving stale rows, a not-found revoke reading as
  already-signed-out, both revoke paths confirming first and doing nothing when cancelled, sign-out-everywhere signing out through the auth service, calling no per-device revoke and staying on the page when it fails). A WCAG 2.1 AA scan of the page runs in the out-of-solution gallery
  suite (`.../MMCA.Common.UI.E2E.Tests/Auth/SessionsPageE2ETests.cs`), which means it runs in the
  `ui-e2e` CI job and **not** in a local `dotnet test --solution MMCA.Common.slnx`.

## Trade-offs
- **This is a breaking change with a data migration attached.** `IAuthUser` loses `RefreshToken`,
  `RefreshTokenExpiry`, `UpdateRefreshToken` and `RevokeRefreshToken` (`IAuthUser.cs`, the
  interface now being the password material and plus the defaulted
  `IsServiceAccount` flag, which marks the account behind a machine client, [ADR-140](140-machine-clients-oauth-client-credentials.md)), so every consumer's `User` aggregate
  changes shape. The migration path is expand then contract (ADR-057): create the `RefreshSessions`
  table, carry the live tokens over by hashing them **in place** with the SQL equivalent of
  `HashToken` (which is why the encoding is documented as a contract, `RefreshSession.cs`),
  and only then drop the two user columns, with the `EXPAND-CONTRACT-OVERRIDE` marker that drop
  requires. A consumer that skips the carry step is not broken, but every signed-in user is signed
  out at deploy.
- **Reuse detection still revokes a family on a benign race that outlasts the grace.** Two client
  tabs refreshing near simultaneously reach that outcome, once the reuse grace has passed, through
  either of two branches: the second tab presents the just-rotated-away token and lands on its revoked
  row, which carries its successor's hash (`AuthSessionIssuer.cs`, `IsReuseSignal`), or both
  present the same still-live token and the one that loses the store's rotation claim re-reads a row
  rotated longer ago than the grace. Neither is distinguishable from theft, so both sign
  out every device rather than one. A loser whose row was signed out, cap-evicted or already swept by
  reuse detection instead fails alone, and inside the grace both branches answer 409 with
  nothing revoked (next
  bullet). This is ADR-050's aggressive-by-design trade-off with a wider blast radius. As first
  recorded it was taken in full, rejecting a grace window because a genuinely stolen token works
  inside one; that window is now adopted (see the 2026-10-07 revision below), so the trade-off holds
  past the grace, and for every rotated row when `ReuseGraceSeconds` is `0`.
- **A replay inside the reuse grace revokes nothing (2026-10-07).** A stolen refresh token presented
  within `ReuseGraceSeconds` (default 10) of a legitimate rotation is answered 409 like a racing
  sibling tab instead of revoking the user's whole session family, because the two cannot be told
  apart in that window (`RefreshSessionSettings.cs`). Past the window the family revoke applies
  unchanged to a rotated row (`IsWithinRotationGrace`); a row flagged as reuse fails alone at any
  age, because an earlier reuse event already revoked that device (`IsReuseSignal`, `AuthSessionIssuer.cs`). The price
  buys a concurrent refresh from two tabs or two replicas that no longer signs every device out.
- **"Nothing ages the table out" is retired (2026-08-27).** `RefreshSessionCleanupService` ships the
  sweep, so a consumer no longer schedules its own. The cap still bounds only the *live* set; the
  sweep is what bounds the dead one.
- **The retention window is also the reuse-detection window, and the shorter one wins.** Reuse
  detection works because a replayed token lands on a **revoked row**; delete that row and the same
  replay lands on nothing, which is the branch that deliberately fails alone. So retention silently
  caps how long a stolen token remains detectable as theft rather than as an unknown value. Both the
  setting and the service say so (`RefreshSessionSettings.cs`, `RefreshSessionCleanupService.cs`); the cap's summary names the same sweep only as where
  expired rows age out (`AuthSessionIssuer.cs`). The 30-day default is comfortably longer than the 7-day
  `Jwt:RefreshTokenExpirationDays` it has to outlive, but the two settings are independent and
  nothing fails a build when an operator sets retention below the refresh lifetime: it just quietly
  starts deleting rows whose tokens could still come back.
- **"Nothing in the framework reads `IpAddress` and `UserAgent`" is retired (2026-08-27).**
  `GET auth/my-sessions` returns both and `/profile/sessions` renders them. They remain
  informational, never part of a validation decision, which is the property that keeps a mobile client
  changing networks signed in.
- **A subclass can still leave the session claims out, but only on purpose.** The one way to mint that
  the base offers, `MintAccessToken`, adds them. A `CreateAccessToken` override that injects its own
  `ITokenService` and ignores the context still produces a valid token with no `sid`, `mfa` or
  `auth_time`: the device list then marks no row as current, which is pinned by
  `GetSessionsAsync_WithNoCurrentSessionId_MarksNothingCurrent`
  (`.../MMCA.Common.Application.Tests/Auth/RefreshSessionManagementTests.cs`), and passkey
  registration and two-factor enrollment refuse the token for want of `auth_time`. The price is an
  abstract signature that every consumer had to change in v1.353.0, which the first form of this
  decision avoided by stamping the claims from outside the hook.
- **Nothing validates `sid`, by design, so it is a hint and not an authorization input.** It is
  documented as additive and never validated (`AuthClaimTypes.cs`) and the reader answers null
  rather than throwing on a malformed value (`ClaimsPrincipalExtensions.cs`). A future
  temptation to authorize on it would need its own record: today a token whose session was revoked
  still validates until it expires, which is exactly ADR-047's revocation-gap posture.
- **Every revoke on the sessions page costs a confirmation.** Both a row's revoke and
  sign-out-everywhere open an `IAppDialogService.ConfirmAsync` dialog before anything is sent
  (`Sessions.razor.cs`), with the in-flight disable still guarding a double click
  (`Sessions.razor`). Tidying up several old devices therefore takes two clicks per row;
  the price buys a named, cancellable step in front of an action that has no undo.
- **Two gates have to agree, and only a scaffold says when they do not.** `RefreshSessions:Enabled`
  drives the runtime model through `RefreshSessionModelContributor.AppliesTo`
  (`RefreshSessionModelBuilderExtensions.cs`) and `EnableRefreshSessions` drives the
  design-time one (`DesignTimeDbContextOptions.cs`); a mismatch produces no startup error, just a
  migration that does not match the running model.
- **The refresh path writes more than it did.** A rotation inserts one row and revokes another
  (`AuthSessionIssuer.cs`), and every issue reads the user's live set to enforce the
  cap, where the previous model wrote one column. The reads are index-covered
  (`RefreshSessionModelBuilderExtensions.cs`), but the refresh endpoint is no longer a
  single-row update.
- **The hash is confirmable, by design.** Anyone holding both a database read and a candidate token
  can verify the pairing, since the digest is deterministic and unsalted (`RefreshSession.cs`).
  That is the accepted cost of lookup-by-hash and it holds only because the input is high-entropy
  random; the same scheme applied to anything guessable would be wrong.

## Revision (2026-09-07)
Credential rotation now ends the session family (SEC-Common-02). A stolen refresh chain otherwise
survived the exact remediation a user performs on discovering it: the rotation replaced the password
and left every live refresh session minting tokens.

`RefreshSessionRevocation.RevokeAllAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs`, in the
internal helper) reads the account's un-revoked sessions through
`GetUnrevokedByUserAsync`, revokes them and saves. It is called after a successful
save by `ChangePasswordHandlerBase`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`)
and `ResetPasswordHandlerBase`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs`).

Both bases take the store as an **optional** constructor parameter with a `TimeProvider`
(`ChangePasswordHandlerBase.cs`, `ResetPasswordHandlerBase.cs`), so this is not a breaking
signature change: a consumer that has not wired `IRefreshSessionStore` keeps compiling and keeps the
old behaviour, and injecting it is what turns the revocation on. The revocation runs after the
password save rather than before it, so a failure to revoke cannot leave an account whose password
changed but whose caller was told it did not.

## Revision (2026-10-01)
No decision or rationale changed; the current-state sections now match the code. Content corrected in place:
the session cap is read through a `protected virtual` `MaxActiveSessionsPerUser` property, so a subclass can
override the bound value (`AuthenticationServiceBase.cs`); the `sid` decorator also stamps an `mfa` claim and
forwards untouched only when neither is armed; the sessions page's sign-out-everywhere runs through
`IAuthUIService.RevokeAllSessionsAsync`, which signs out locally only after the server confirmed the revoke,
and a failure keeps the user on the page (`Sessions.razor.cs`, `AuthUIService.cs`); the nav entry is
role-gatable through `Layout:SessionsNavRequiredRole` (`NavMenu.razor`) and the page has 24 localized keys;
the retention sweep derives from `PeriodicBackgroundService` (`RefreshSessionCleanupService.cs`); the
design-time settings registration lives in a builder that `CreateSqlServer`, `CreatePostgreSQL` and
`CreateSqlite` share (`DesignTimeDbContextHelper.cs`); and both password handler bases now take
`IRefreshSessionStore` as a required constructor parameter, only the `TimeProvider` staying optional
(`ChangePasswordHandlerBase.cs`, `ResetPasswordHandlerBase.cs`), which corrects the Status line (the
2026-09-07 Revision above records the original optional shape). Citations in Status through Related were
updated to current source for moved files (`Interfaces/Infrastructure/Auth/ITokenService.cs`,
`Shared/Auth/Responses/RefreshSessionSummaryResponse.cs`, `Controllers/Auth/AuthControllerBaseTests.cs`,
`UI.E2E.Tests/Auth/SessionsPageE2ETests.cs`).

## Revision (2026-10-06)
No decision changed; the current-state sections now match the code again. Content corrected in place:
- The session workflow (issue, rotation, reuse detection, the cap, sign-out, listing, revoke-by-id and
  the `sid`/`mfa` stamping decorator) moved out of `AuthenticationServiceBase` into the sealed
  `AuthSessionIssuer` (`AuthSessionIssuer.cs`). The base now takes a required `IAuthSessionIssuer`
  (`AuthenticationServiceBase.cs`), a breaking constructor change in 1.218.0
  (`MMCA.Common/CHANGELOG.md`), so the 2026-08-27 Status note that no consumer signature
  changed holds only for that revision.
- The 2026-10-01 Revision's `protected virtual` `MaxActiveSessionsPerUser` property no longer exists:
  the issuer reads the cap from the bound settings (`AuthSessionIssuer.cs`) and cannot be
  subclassed.
- A revoked row is a reuse signal only when it was rotated or already flagged as reuse; a signed-out or
  cap-evicted token now fails alone (`AuthSessionIssuer.cs`; `MMCA.Common/CHANGELOG.md`, 1.219.0).
- Revoking an already-revoked session by id answers `NotFound` (`Auth.SessionAlreadyRevoked`) instead
  of success (`AuthSessionIssuer.cs`; `MMCA.Common/CHANGELOG.md`, 1.222.0).
- `RefreshSession` implements `IAnonymizable`, so `Anonymize` is a second mutation beside `Revoke`
  (`RefreshSession.cs`).
- Both sessions-page revokes confirm first, so the "no confirmation step" trade-off is replaced
  (`Sessions.razor.cs`); the page has 28 localized `Auth.Sessions.*` keys, not 24.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The storage model, the hashing, the cap, the sign-out scopes,
the device list and the retention sweep are unchanged; what moved is the reuse answer to a rotation
race, which reverses this record's original rejection of a grace window. This is an amendment, not
a supersede: reuse detection still revokes the family past the grace.
1. **The reuse grace window is adopted (1.233.0).** `RefreshSessions:ReuseGraceSeconds` defaults to 10 with
   `[Range(0, 300)]` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`). A
   token whose row was revoked as `Rotated` less than the grace ago answers `409 Conflict`
   (`Auth.RefreshSuperseded`, `AuthSessionIssuer.cs`) and revokes nothing, on the lookup path and on the lost
   rotation claim; see `MMCA.Common/CHANGELOG.md`. Why: two tabs, or one browser served by two replicas,
   refreshing a moment apart no longer burns the whole session family, which the original trade-off accepted.
   The cost is that a replay inside the window revokes nothing; it is recorded as a new trade-off, and the
   original rejected-alternative bullet is narrowed to the race that outlasts the grace, and points here. A
   grace of `0` restores the family revoke for every rotated row but not for a lost claim on a signed-out or
   cap-evicted row, which fails alone (`AuthSessionIssuer.cs`, `AuthSessionIssuerReuseGraceTests.cs`).
2. **The rotation loser re-reads its row.** `IRefreshSessionStore.FindByIdUntrackedAsync`
   (`IRefreshSessionStore.cs`, a default member returning null) is overridden by the EF store
   with an `AsNoTracking` read (`EFRefreshSessionStore.cs`), so the loser of the claim fails
   alone on a sign-out or cap eviction (`AuthSessionIssuer.cs`), answers 409 inside the grace,
   and otherwise gets the replay answer. The "every read is tracked" statement now
   names that exception (`EFRefreshSessionStore.cs`).
3. **The 409 is part of the HTTP contract and the clients honour it.** The refresh action documents
   and declares it (`AuthControllerBase.cs`); `CookieSessionRefresher.cs`,
   `DirectApiTokenRefresher.cs` and the then-current `AuthUIService` refresh method (removed in v1.331.0, Revision 2026-12-03) treat it as transient (`MMCA.Common/CHANGELOG.md`). `DirectApiTokenRefresher` answers a 409
   with the newer stored pair when another in-process refresh already stored one, and as unavailable
   otherwise (`DirectApiTokenRefresher.cs`). The grace is pinned by
   `AuthSessionIssuerReuseGraceTests.cs`.
4. The everywhere sign-out delegates to `IAuthSessionIssuer.SignOutEverywhereAsync`
   (`AuthSessionIssuer.cs`), not to `SignOutAsync`; the `AuthSessionIssuer` registration
   beside the store is cited (`DependencyInjection.cs`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The storage model, the hashing, the rotation claim, the reuse rules and
grace, the cap, the sign-out scopes, the device list and the retention sweep are unchanged; what moved is
account erasure, the order of the password-rotation revoke, and an administrator's read-only view over the
same store.
1. **Account erasure ends and anonymizes the account's sessions (1.245.0, breaking).**
   `DeleteUserHandlerBase` takes an optional `IRefreshSessionStore` and `TimeProvider`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`)
   and calls `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync` before its unit-of-work save. The helper reads every row through the new `IRefreshSessionStore.GetAllByUserAsync`
   (`IRefreshSessionStore.cs`, tracked in `EFRefreshSessionStore.cs`), revokes the un-revoked
   ones with the new fifth reason `AccountDeleted` (`RefreshSession.cs`) and anonymizes every row,
   revoked ones too, saving nothing itself (`RefreshSessionRevocation.cs`; `MMCA.Common/CHANGELOG.md`). `Anonymize` therefore has a framework caller, and the ADR-047
   entry in Related no longer says the delete handler leaves the sessions alone.
2. **A password reset persists the revocation before the password; a password change saves it first
   (1.247.0, M240).** This reverses the order the 2026-09-07 Revision records.
   `ChangePasswordHandlerBase` has the aggregate take the new password first
   (`ChangePasswordHandlerBase.cs`), then revokes and saves the sessions before its
   explicit password save. That revoke save goes through the shared context factory and
   already carries the mutated user, so on a single data source the password and the
   revocation commit in the same save, and across data sources the saves run in sequence with no
   two-phase commit. `ResetPasswordHandlerBase` revokes
   (`ResetPasswordHandlerBase.cs`) before it even applies the new password, so the revoke stands when the aggregate then rejects that password,
   and a revoke failure throws with the password unchanged (`MMCA.Common/CHANGELOG.md`). Both still
   require the store (`ChangePasswordHandlerBase.cs`, `ResetPasswordHandlerBase.cs`).
3. **`RefreshSessionRevocation` is public.** The class is `public static`
   (`RefreshSessionRevocation.cs`) and `RevokeAllAsync` is public, so an app-side
   `IUserAdministrationService` can run the same step after a lockout; a role change does
   not need it, since the refresh path mints from the stored role;
   only the erasure helper is internal. `RevokeAllAsync` reads through
   `GetUnrevokedByUserAsync`, revokes as `SignedOut` and saves.
4. **An administrator's read-only sessions view sits over the same store.**
   `IUserSessionsAdministrationService`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IUserSessionsAdministrationService.cs`)
   is registered scoped beside the issuer (`DependencyInjection.cs`). It lists another account's
   live sessions with `IsCurrent` false, and backs a roster's signed-in filter and per-user counts
   through the store's two scalar projections, `GetUserIdsWithLiveSessionsAsync` and
   `CountLiveSessionsByUserAsync` (`IRefreshSessionStore.cs`; `UserSessionsAdministrationService.cs`; the two store members are a 1.236.0 breaking
   addition, `MMCA.Common/CHANGELOG.md`). It never revokes. The projections return ids and counts,
   not sessions, so the "every read is tracked" rule and its one exception still cover every read
   that returns a session; the Decision bullet on the shipped store now says so.
5. The sessions page carries 29 localized `Auth.Sessions.*` keys in each of `SharedResource.resx`
   and `SharedResource.es.resx`, not 28.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. No decision, default or behavior changed: the cap (default 10, `[Range(1,
1000)]`, `RefreshSessionSettings.cs`), the eviction reason, the rotation claim, the reuse rules and grace, the
409 handling in both clients and the sign-out scopes read as before.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-02)
Behavior added in MMCA.Common 1.273.0 (`MMCA.Common/CHANGELOG.md`); every other decision and default
is unchanged.
1. **Lost-response recovery.** A rotated token presented past the reuse grace no longer always
   revokes the family. When `LostResponseRecoveryMinutes` is above zero, the presented row was revoked
   as `Rotated` inside that window, and its successor is live and was never rotated, the issuer rotates
   the successor in its place (`AuthSessionIssuer.cs`). The setting defaults to `0`
   (`RefreshSessionSettings.cs`), so a host that sets nothing sees the original BR-206 answer.
   MMCA.ADC sets it to 120 minutes. The Decision has a new bullet for it.
2. Anchors outside that bullet were not re-verified in this revision.

## Amendment (2026-11-07): sign-in history
**Context.** Sessions were visible only while live: `GET auth/my-sessions` and the administrator's
sessions view list un-revoked rows, so a user or an operator reviewing a suspected compromise had no
record of a sign-in once it ended. A rotation chain was linked only by `ReplacedByTokenHash`, so
grouping one sign-in meant walking the chain row by row. And a refresh-token reuse that revoked a
whole family was silent.

**Decision.**
1. **`SignInId` groups a rotation chain.** `RefreshSession.SignInId` is a nullable `Guid`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`). `Create` sets it to the
   row's own `Id`, so a fresh sign-in opens a group, and `CreateSuccessor` copies the
   predecessor's value to the successor, which the issuer's rotation now calls
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`). A row
   written before the column existed holds null; its successor keeps the group it opened in `Create`, so
   from the first rotation after the upgrade the chain is grouped like any other.
2. **The store aggregates; one row per sign-in, never one per rotation.**
   `IRefreshSessionStore.GetRecentSignInsAsync` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs`)
   returns `RefreshSessionSignIn` aggregates. The EF store runs at most three statements, each bounded
   by the cap and none by the user's row count
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs`):
   a grouped query that returns each `SignInId` with the MIN and MAX of its rows' `CreatedAt`, ordered
   and limited in the database (`SignInChainsQuery`); a load of only the row at each
   group's MAX, the head (`SignInHeadsQuery`, matched exactly in memory with the key as the
   tie-break); and the capped legacy rows, where each null-`SignInId` row that was not
   revoked as `Rotated` counts as its own sign-in (`LegacySignInsQuery`). All three are
   untracked. That fallback ages out with the retention sweep.
3. **One index.** `IX_RefreshSessions_UserId_SignInId` on `(UserId, SignInId, CreatedAt)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionModelBuilderExtensions.cs`). `CreatedAt` is the trailing key, so the per-group MIN and MAX and the head lookup are
   answered from the index rather than by visiting every row of a long chain. It declares no
   filter or INCLUDE list, so one configuration serves every relational engine.
4. **The shaping is shared.** `SignInHistory`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/SignInHistory.cs`) turns each
   aggregate into a `SignInSummaryResponse`, capped at `MaxEntries` = 50, newest first. A sign-in starts at its earliest retained row and was last active at its head's issue
   instant; the head decides how it ended: live (no end), revoked (the revocation instant and
   the stored reason, reported as it is) or expired (its expiry, `SignInEndReasons.Expired`).
   `IsCurrent` marks the sign-in the caller's own `sid` belongs to, found among the heads or by one
   user-scoped primary-key lookup. Self-service (`AuthSessionIssuer.ListSignInsAsync`, `AuthSessionIssuer.cs`) and administration (`UserSessionsAdministrationService.GetSignInsAsync`, `.../Auth/Administration/UserSessionsAdministrationService.cs`) both go through it.
5. **The response.** `SignInSummaryResponse(SignInId, StartedAt, LastActiveAt, IpAddress, UserAgent,
   EndedAt, EndReason, IsCurrent, Kind)`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/SignInSummaryResponse.cs`).
   `EndReason` takes the values of `SignInEndReasons`: `SignedOut`, `ReuseDetected`,
   `SessionCapExceeded`, `AccountDeleted` and `Expired`
   (`.../Shared/Auth/Responses/SignInEndReasons.cs`), the first four shared with the session's own
   revocation reasons. `Kind` is an extension point serialized by name
   (`.../Shared/Auth/Responses/SignInHistoryEntryKind.cs`), so a later entry kind reads as an
   unknown string to an older client rather than as a bare number; besides `SignIn`, view-as
   grants now appear in the viewed user's history as `SignInHistoryEntryKind.ViewAs` rows ("Viewed by support", ended `ViewAsEnded` or `Expired`, `SignInEndReasons.cs`), merged by
   `SignInHistory` (`SignInHistory.cs`) as [ADR-137](137-read-only-view-as-support-access.md)
   decides.
6. **Two endpoints.** `GET auth/my-sign-ins` on `AuthControllerBase`, `[Authorize]` and scoped to the
   caller (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`),
   and `GET {userId}/sign-ins` on `UsersAdminControllerBase` (`.../Controllers/Administration/UsersAdminControllerBase.cs`),
   which the class-level `[HasPermission(AdministrationPermissions.ManageUsers)]` gates to `users:manage`. The admin route prefix is the consumer's (`[Route("Admin/Users")]` in the class example).
7. **One shared component.** `SignInHistoryTable`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/SignInHistoryTable.razor`) renders the
   list read-only, with the current sign-in marked by a text chip rather than a colour, and the shared
   `/profile/sessions` page shows it below the live devices
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Sessions.razor`). The
   administrator's client is `IUserAdminUIService<TUserDto>.GetSignInsAsync`; a consumer places the
   component on its own user-detail page.
8. **Reuse is logged.** When a replayed token revokes the family, `RevokeFamilyOnReuseAsync` logs one
   Warning, "Refresh token reuse detected for user {UserId}; {RevokedCount} live sessions revoked"
   (`AuthSessionIssuer.cs`, called). Both reuse paths end in that method, so each event
   logs once. It carries the user id and the count only, never the client IP or user agent,
   which are personal data on the session row. The lockout Warning that pairs with it is
   [ADR-029](029-authentication-brute-force-protection.md)'s.

**Consequences.**
- Every host that maps `RefreshSessions` adds one migration: a nullable column and one index, with no
  data rewrite (`MMCA.Common/CHANGELOG.md`).
- History depth equals `RefreshSessions:RetentionDays` (default 30, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`): the sweep that
  bounds reuse detection also bounds what a user can review, and nothing here extends it.
- "Last active" is the last refresh, not the last request: an access token used for its full lifetime
  without a refresh does not move it.
- A sign-in that began before the upgrade loses its start: once its live pre-upgrade row rotates, that
  row is `Rotated` and leaves the legacy query, and the history shows the sign-in as starting at the
  first post-upgrade rotation. A pre-upgrade row that never rotates again shows as its own sign-in
  until it ages out.

**Rejected.**
- **Walking `ReplacedByTokenHash` chains per request** (2026-11-07): unbounded rows per active device,
  since a device that refreshes at the default 15-minute access-token lifetime
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs`) writes about 96 rows a
  day. Revisit only if a host cannot take the migration.
- **A failed-attempts table** (2026-11-07): failed sign-ins stay counters in the cache, as
  [ADR-029](029-authentication-brute-force-protection.md) decided; a sign-in history lists sessions
  that were issued, not attempts that failed.

## Revision (2026-11-23)
Re-verified against current source. The storage model, the hashing, the rotation claim, the reuse rules and
grace, lost-response recovery, the cap, the retention sweep and the sign-in history read as before; what moved
is device metadata on the session row, a single-device sign-out endpoint, the index count, and one wrong-file
citation. Content corrected in place:
1. **A session row records the device a native client reports (1.298.0).** `RefreshSession` gains
   seven `[Pii]` `Device*` members (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`)
   and a third mutation, `RecordDevice`, beside `Revoke` and `Anonymize`;
   `Anonymize` clears the seven as well and a rotation successor copies them. `PUT auth/sessions/current/device`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs`)
   reaches it through `IAuthSessionIssuer.RecordDeviceAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`),
   `RefreshSessionSummaryResponse` carries a seventh field, `DeviceMetadata? Device = null`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/RefreshSessionSummaryResponse.cs`),
   and the mapping adds seven nullable columns (`RefreshSessionModelBuilderExtensions.cs`).
   The "exactly two ways" and "exactly six fields" statements in the Decision are corrected.
2. **`POST auth/revoke/current` is the everyday sign-out (1.295.0, `MMCA.Common/CHANGELOG.md`).**
   It revokes the session the caller's own `sid` names, falls back to every session for a token
   with no `sid`, and answers 204 on an already-revoked or missing session
   (`AuthControllerBase.cs`). `POST auth/revoke` still signs out everywhere, and its own
   summary now calls it the explicit all-devices action, so the Decision no longer says
   a sign-out cannot name the device it is called from.
3. **The table carries three indexes, not two.** The body bullet now lists the
   `(UserId, SignInId, CreatedAt)` index the 2026-11-07 amendment added
   (`RefreshSessionModelBuilderExtensions.cs`, name) beside `TokenHash` and `(UserId, RevokedAt)`.
4. **The Cosmos citation named the wrong file.** The override that keeps Cosmos off both mapping
   paths is `CosmosDbContext.OnModelCreating`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs`),
   not a line of `ApplicationDbContext.cs`.
5. The same DI block also registers `RefreshSessionUserDataExportSection` over the session store
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and the
   sessions page carries 30 localized `Auth.Sessions.*` keys in each of `SharedResource.resx` and
   `SharedResource.es.resx`, not 29.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed.

1. **`AuthUIService` no longer refreshes.** Its public refresh method and the `ITokenRefresher` constructor
   parameter are removed (`MMCA.Common/Source/Presentation/MMCA.Common.UI/PublicAPI.Unshipped.txt`). Client
   renewal is owned by the token storages, which a 401 reaches through `AuthDelegatingHandler`
   (`AuthDelegatingHandler.cs`), and a storage keeps its pair on a 409 superseded
   (`SecureStoreTokenStorageService.cs`). The refresh-race bullet of the Decision is restated accordingly
   (`CookieSessionRefresher.cs`, `DirectApiTokenRefresher.cs`).

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.331.0). The storage model, the hashing, the rotation claim,
the reuse rules and grace, lost-response recovery, the cap and the sign-in history read as before; what moved
is the index count, how the table is mapped, the retention sweep's delete, the store contract's defaults, and
a token-only sign-out scope. Content corrected in place:
1. **Five indexes, not three.** Beside `TokenHash`, `(UserId, RevokedAt)` and
   `(UserId, SignInId, CreatedAt)`, the mapping declares `IX_RefreshSessions_ExpiresAt` and
   `IX_RefreshSessions_RevokedAt`, one per leg of the retention sweep's predicate
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionModelBuilderExtensions.cs`, names, rationale), pinned by `RefreshSessionModelBuilderExtensionsTests.cs`.
   The index bullet and the "refresh path writes more" trade-off are corrected; the 2026-11-07
   amendment's "one index" and the 2026-11-23 Revision's "three indexes" stay as written.
2. **The mapping arrives through a model contributor.** `ApplicationDbContext` carries no
   session-specific code. `RefreshSessionModelContributor` (`RefreshSessionModelBuilderExtensions.cs`, the unchanged two-part gate) is registered at `DependencyInjection.cs` and run
   by `ApplicationDbContext.ApplyModelContributors` (`ApplicationDbContext.cs`), as
   [ADR-148](148-model-contributors-for-optional-framework-tables.md) decides; design time adds the
   same contributor over the physical source name (`DesignTimeDbContextHelper.cs`).
   The opt-in mapping and design-time bullets, the "two gates" trade-off and the ADR-006 entry in
   Related are restated.
3. **The store's claim and re-read have no default body.** `FindByIdUntrackedAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs`) and
   `TryRotateAsync` are abstract, so every store implements both; the contract says a
   revoke on a tracked copy plus a save is not a claim. A null re-read still gets the
   family revoke (`AuthSessionIssuer.cs`).
4. **The retention sweep deletes in batches under a cycle lock.** `RefreshSessionCleanupService`
   purges through `BatchedDelete.DeleteAsync`, ordered by `Id` (`RefreshSessionCleanupService.cs`),
   under `CycleLock`, which confines a cycle to one replica only when the registered lock is
   Redis-backed (`DependencyInjection.Caching.cs`), with its two disabled checks in `IsEnabled`; the store and
   the sweep share `FrameworkTableTargets.ResolveHome` (`EFRefreshSessionStore.cs`, `RefreshSessionCleanupService.cs`).
5. **A token-only sign-out scope.** The anonymous `POST auth/session/end` (1.331.0, `MMCA.Common/CHANGELOG.md`; `AuthControllerBase.cs`) calls
   `IAuthSessionIssuer.SignOutByRefreshTokenAsync` (`AuthSessionIssuer.cs`), which revokes only
   the live session the token names and never falls back to every session.
   `AuthUIService.LogoutAsync` posts `auth/view-as/end` instead of `auth/revoke/current` under a
   view-as token (`AuthUIService.cs`).
6. **Two untracked entity reads, not one.** The store's remarks name `FindByIdUntrackedAsync` and
   `GetRecentSignInsAsync` (`EFRefreshSessionStore.cs`), and list a third scalar projection,
   `QueryUserIdsWithLiveSessions` (`IRefreshSessionStore.cs`, `EFRefreshSessionStore.cs`).
7. **The decorator also stamps `auth_time`** (`AuthSessionIssuer.cs`), and the reuse sweep
   counts each event on `mmca.auth.refresh_reuse`. The sessions page's sign-out-everywhere
   runs through `SignOutNavigator.SignOutAsync`, which also redirects (`Sessions.razor.cs`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The storage model, rotation, reuse rules, sign-out scopes, retention sweep
and model contributor read as before; what moved is that `AuthenticationServiceBase` and
`ApplicationDbContext` are now split across partial files (MMCA.Common v1.340.0), which re-homes most of their
code references, plus two statements that no longer held. Content corrected in place:
1. **Every sign-in path issues through one helper, not two.** Beside login
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`) and
   registration (`AuthenticationServiceBase.Registration.cs`), `SignInVerifiedEmailOwnerAsync` and
   `SignInWithPasskeyAsync` (`AuthenticationServiceBase.AlternateSignIn.cs`) and the
   protected `IssueTokensAsync` (`AuthenticationServiceBase.Sessions.cs`) call the private
   `IssueTokensCoreAsync`, which calls `IssueAsync`. The session-ordering bullet is
   restated.
2. **Account erasure always revokes and anonymizes sessions.** `DeleteUserHandlerBase` takes
   `IRefreshSessionStore` as a required constructor parameter
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`, documented "Required ... a subclass cannot skip it"); only `TimeProvider` is optional. The ADR-047 entry in Related is corrected; the 2026-10-21
   Status sentence ("when the host passes the session store") and that Revision's "optional" wording
   stay as written and no longer describe current behavior.
3. **The model contributors run in two phases.** `ApplyModelContributors` lives in the partial
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs`
   and runs from `OnModelCreating` before the entity passes and after them; refresh sessions are an
   after-phase table. The opt-in mapping bullet is restated; the 2026-12-06 Revision's item 2 is left as
   written.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision, default or behavior of the session model changed; what moved
is one statement about the shape of `IAuthUser`. Content corrected in place:
1. **`IAuthUser` is no longer password material only.** Beside `PasswordHash` and `PasswordSalt`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`) it declares
   `bool IsServiceAccount => false`, the flag for the account behind a machine client
   ([ADR-140](140-machine-clients-oauth-client-credentials.md)). The default body means an app without
   machine clients implements nothing, and the sign-in workflow refuses a flagged account
   (`AuthenticationServiceBase.Login.cs`, `AuthenticationServiceBase.Sessions.cs`, `AuthenticationServiceBase.AlternateSignIn.cs`). The refresh-token members stay absent
   (`IAuthUser.cs`). The breaking-change trade-off is restated.
2. The live sections cite `MMCA.Common/CHANGELOG.md` by version, and cite ADR-050's trade-off by name.

## Revision (2026-12-23)
**The defect.** The device list and the `sid` claim name a row, and every renewal replaces that row. A
device that renewed after the list was drawn, or while the sign-out ran, lived on in the successor, and the
request that named the old row answered `Auth.SessionAlreadyRevoked`. The user read "already signed out" and
the device stayed signed in.

1. **A sign-out ends the sign-in.** `RevokeSessionAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.Revocation.cs`) still resolves the row
   through the user-scoped lookup, then calls the new `IRefreshSessionStore.RevokeSignInAsync`, which revokes
   every un-revoked row of the same user with the same `SignInId`. A row whose reason is `Rotated` is no
   longer "already signed out"; any other reason still is.
2. **The database arbitrates it.** The EF store issues one conditional UPDATE and repeats it while a live
   row of the sign-in remains
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFRefreshSessionStore.Revocation.cs`), because a
   rotation that commits while the UPDATE waits leaves a successor the statement did not see. The user is in
   the predicate, and a null `SignInId` is never compared, so rows from before the column stand alone.
3. **No default body.** Like `TryRotateAsync`, the member has none: a read followed by a save loses exactly
   the race it exists for. A store of your own must implement it (`MMCA.Common/UPGRADING.md`).

`POST auth/revoke/current` takes the same path. Another account's session id still answers as an unknown one.

## Revision (2026-12-24)
The claims themselves, the session rows and every answer on the wire are unchanged. What changed is how
the session claims reach the token.

The first form armed a token service for the length of one mint call: fields on the issuer and on the
base held the session id, the second-factor method and the sign-in instant, and a wrapper read them. It
kept `CreateAccessToken(TUser)` unchanged, but the value a token carried depended on state set elsewhere,
a subclass that minted from its own token service lost the claims in silence, and Store had to keep its
display name in a field of its own because the hook could not read the database.

1. **The claims are an argument.** `CreateAccessToken` takes an `AccessTokenContext`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AccessTokenContext.cs`) and returns
   `MintAccessToken(user, role, context, additionalClaims)`. The armed wrapper, its fields,
   `CreateAccessTokenForSession`, `MintForSession` and the base's `TokenService` property are removed.
2. **The display name has its own hook.** `GetDisplayNameAsync` is abstract and may query the store.
3. **`IAuthSessionIssuer.IssueAsync` hands its callback the sign-in instant** beside the session id
   (`.../Auth/Sessions/IAuthSessionIssuer.cs`). A caller that uses the issuer directly builds the
   context from both. The issuer's own `TokenService` stays, because under multi-tenancy it adds the
   tenant claim.

A class derived from `AuthenticationServiceBase` implements the two hooks and drops any field that held
the name (`MMCA.Common/UPGRADING.md`, 1.353.0). ADC and Store have both done so.

## Revision (2026-12-26)
A session that a lost-response recovery rotates is now revoked as `Recovered`, not `Rotated` (Common
v1.357.0). The recovery hands out a new pair in place of a successor whose token never reached the client,
so whoever presents that successor's token past the grace is a second holder, and the presentation revokes
the family.
A row marked `Recovered` does not qualify for a further recovery.

`IRefreshSessionStore.TryRotateAsync` takes the reason as its `rotationReason` parameter
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs`), and
`RefreshSession.IsRotation(reason)` answers for both values
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs`). Code that lists ended sessions
asks that method instead of comparing with `Rotated`.

## Revision (2027-01-01)
Re-verified against current source. The storage model, the hashing, the rotation claim, the cap, the
self-service sign-out scopes and every default are unchanged; what moved is which rows the reuse grace
covers, one member of the administrator's service, and which databases the retention sweep visits.
Content corrected in place:
1. **The reuse grace covers both rotation reasons (v1.357.0).** `IsWithinRotationGrace`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`) asks
   `RefreshSession.IsRotation`, so a `Recovered` row presented again inside the grace answers
   `409 Auth.RefreshSuperseded` and revokes nothing, like a `Rotated` one. Past the grace it revokes the
   family, as the 2026-12-26 Revision says. Pinned by `AuthSessionIssuerLostResponseRecoveryTests.cs`.
2. **The administrator's sessions service can revoke (v1.359.0).**
   `IUserSessionsAdministrationService.SignOutEverywhereAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IUserSessionsAdministrationService.cs`)
   ends every session of an account, and `TwoFactorRemovalServiceBase` calls it after it removes a lost
   second factor. Every other member only reads. The 2026-10-21 Revision's "It never revokes" stays as
   written and no longer describes current behavior.
3. **The retention sweep reaches a tenant's own database (v1.355.0).** `RefreshSessionCleanupService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionCleanupService.cs`)
   purges the shared database and then each tenant database that holds its own copy of the home source,
   logs one count per database, and continues past a database that fails. Before, those rows were kept
   for ever.
4. **The store names four scalar projections.** `GetSignInStartsAsync` joins the three the shipped-store
   bullet listed (`EFRefreshSessionStore.SignInStarts.cs`).
5. **Two details of the sign-in history.** `SignInSummaryResponse` also carries `DeviceMetadata? Device`,
   taken from the sign-in's newest session and null for a browser sign-in and for a view-as row
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/SignInSummaryResponse.cs`).
   `LegacySignInsQuery` leaves out rows revoked as `Recovered` as well as `Rotated`; it compares the two
   constants in the query rather than calling `IsRotation` (`EFRefreshSessionStore.cs`). The 2026-11-07
   Amendment and the 2026-12-26 Revision stay as written.

## Related
[ADR-050](050-jwt-refresh-token-rotation.md) (the single-column model this record replaces, and the
source of the rotation and reuse-detection policy it keeps),
[ADR-004](004-authentication-dual-fetch.md) (the stateless RS256 access token this flow reissues, and
the JWKS document the new `kid` header points into),
[ADR-006](006-database-per-service.md) (one sealed context class per engine, which is why the mapping
gate lives in a model contributor the base context runs rather than in a consumer subclass),
[ADR-029](029-authentication-brute-force-protection.md) (the lockout and rate-limit checks that run
before a session is ever opened, in the same shared workflow, `AuthenticationServiceBase.Login.cs` for login and `AuthenticationServiceBase.Registration.cs`
for registration),
[ADR-047](047-soft-deleted-user-session-revocation.md) (the middleware that bounds the access token's
revocation gap; a soft-deleted user's sessions stop refreshing because the refresh flow re-fetches
through the same query filter; the delete handler, which requires the session store, also revokes
them as `AccountDeleted` and anonymizes every row in the erasure's own save, `.../Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs`),
[ADR-051](051-client-auth-token-lifecycle.md) (the client half: the rotated pair each head persists
and replays),
[ADR-057](057-expand-contract-schema-evolution-gate.md) (the gate the column drop has to be marked
for),
[ADR-048](048-primitive-identifier-type-aliases.md) (the identifier alias the sessions and the `sub`
reader are typed against),
[ADR-013](013-result-pattern.md) (the `Result`-returning UI client the sessions page branches on, and
the `ErrorSummary` component it renders a failed load through),
[ADR-074](074-recurring-job-scheduler.md) (the scheduler a consumer would have used for its own
retention job before the framework shipped one, and whose table is mapped behind a similar two-part
gate, `Enabled` plus a source fixed to `Default`, where this table's source is `DataSourceName`),
[ADR-020](020-permission-based-authorization.md) (why these two endpoints are `[Authorize]` and
self-scoped rather than permission-gated: a user listing and revoking their own devices needs no
permission, and the ownership scope is enforced in the query),
[ADR-063](063-accessibility-conformance-gate.md) (the WCAG gate the sessions page is scanned under,
and the reason the current-device marker is text rather than colour).
