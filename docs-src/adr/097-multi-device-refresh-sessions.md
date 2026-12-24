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
the interface (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs:9-14`).

And a single column has **no history**. Rotation overwrites, so the row cannot say what replaced
what, who signed out, when, or from where. A replayed token and an expired one are indistinguishable
after the fact, which leaves an operator with nothing to look at after a reported account compromise.

## Decision
Refresh tokens become rows in their own table: one row per signed-in device, hashed at rest,
chained on rotation.

- **`RefreshSession` is a flat framework record, not an aggregate.**
  `MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:48` (a `sealed class`
  implementing `IAnonymizable`) carries `Id`, `UserId`, `TokenHash`, `CreatedAt`, `ExpiresAt`,
  `RevokedAt`, `ReplacedByTokenHash`, `ReasonRevoked`, the optional `IpAddress` / `UserAgent`, and
  seven optional `Device*` members a native client reports for its session (from `:139`, each capped
  at `DeviceFieldMaxLength` = 256, `:66`). Like `OutboxMessage` and `AuditTrailEntry` it has no audit
  stamps, no soft-delete flag and no concurrency token, and a global query filter hiding a revoked
  row would break the reuse check that depends on finding it (`:28-34`). Rows change in exactly three
  ways (`:30-32`): `RecordDevice`, which stores the reported device metadata (`:275`); `Revoke`; and
  `Anonymize`, which nulls the `[Pii]`-marked `IpAddress` and `UserAgent` (`:124`, `:131`) and the
  seven `[Pii]` `Device*` members (from `:139`) for an erasure request (`:341`; account erasure
  calls it on every row the account holds, `.../Application/Auth/RefreshSessionRevocation.cs:92`)
  while keeping the hashes, timestamps and revocation chain, so reuse detection still works on an
  anonymized row (`:41-45`). A rotation successor copies the device metadata, so a native client
  reports it once per sign-in (`CreateSuccessor`, `:235`).
- **The store holds a hash, never a token.** `RefreshSession.HashToken` is SHA-256 over the token's
  UTF-8 bytes, hex encoded in upper case (`:303`), and `Create` hashes on the way in so the
  plaintext never reaches a property (`:213`, factory at `:186`). The digest is deliberately
  unsalted and deterministic, because every lookup is *by hash*: a salted digest could not be found
  (`:16-18`). The encoding is part of the contract rather than an implementation detail, and the
  method's remarks give the byte-for-byte SQL Server equivalent,
  `CONVERT(char(64), HASHBYTES('SHA2_256', CONVERT(varchar(max), Token)), 2)`, so a consumer's data
  migration can reproduce it (`:297`); the digest width is a constant the mapping reads (`:51`).
- **Rotation leaves a walkable chain.** `Revoke(revokedAt, reason, replacedByTokenHash)` records the
  successor's hash (`:317`, the link at `:329`), and refuses to revoke an already-revoked session
  rather than overwriting the first reason and instant recorded (`:319-325`). The five reasons are
  constants on the entity: `Rotated`, `SignedOut`, `ReuseDetected`, `SessionCapExceeded` and
  `AccountDeleted` (`:69-81`), the last written only by account erasure.
- **The rotation write is a claim the store arbitrates, not a mutation.**
  `IRefreshSessionStore.TryRotateAsync` is a write that is not a revoke on a tracked instance (since
  v1.352.0 `RevokeSignInAsync` is the second, see Revision 2026-12-23): two requests presenting the same live token both read an un-revoked row, so a
  check-then-act rotation would mint two successors from one token and the presented row could never
  fire reuse detection again (`.../Application/Auth/IRefreshSessionStore.cs:14-16`, the return value
  argued at `:173-180`). The shipped EF store claims the row with a conditional
  `UPDATE ... WHERE Id = @id AND RevokedAt IS NULL`, so the database arbitrates: the winner affects
  one row, the loser affects none and writes nothing
  (`.../Persistence/Auth/EFRefreshSessionStore.cs:349-357`, argued at `:316-331`). The update and the
  successor insert share one transaction, so a loser cannot observe a half-finished rotation
  (`TryRotateAsync` at `:333`, the transaction at `:346`). The member has no default body: every
  store implements the claim, and the contract states that a revoke on a tracked copy followed by a
  save is not a claim, since two requests holding two copies both succeed at it, while an in-memory
  store revokes the one instance every reader shares (`IRefreshSessionStore.cs:183-186`, member at
  `:198-202`). The caller that loses the claim
  re-reads the row as the database now holds it, through `IRefreshSessionStore.FindByIdUntrackedAsync`
  (`IRefreshSessionStore.cs:161`; the EF store's `AsNoTracking` implementation at
  `EFRefreshSessionStore.cs:306-309`), and is answered by what that row says
  (`RotateSessionAsync`, `.../Application/Auth/Sessions/AuthSessionIssuer.cs:438`, the losing branch
  at `:465-493`): a sign-out, a cap eviction or an earlier reuse sweep of the same row fails that
  request alone (`:474-480`), a rotation less than `ReuseGraceSeconds` ago answers
  `409 Auth.RefreshSuperseded` with nothing revoked (`:482-485`), and anything else gets the replay
  answer, every live session of that user going and `Auth.InvalidRefreshToken` coming back
  (`:487-492`). The re-read has no default body either (`IRefreshSessionStore.cs:161`); a store that
  answers null ("cannot tell") lands on that last branch and keeps the conservative family revoke
  (`:154-155`).
- **Reuse detection revokes the live family, and only on the right signal.** The session workflow
  lives in the sealed `AuthSessionIssuer`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs:52`), which
  `AuthenticationServiceBase<TUser>` (`.../Application/Auth/AuthenticationServiceBase.cs:71`) takes
  as a required `IAuthSessionIssuer` constructor parameter (`:76`): the base decides who is signed
  in, the issuer decides what they are handed (`:44-47`). The issuer resolves a presented token to its
  session (`ResolveRotatableSessionAsync`, `AuthSessionIssuer.cs:326-390`) and separates the
  rejections, which answer the caller with the same `Auth.InvalidRefreshToken` failure except for the
  rotation race below. An unknown hash (or one belonging to another account) fails alone
  (`:341-344`), because revoking the family on it would let anyone holding one of a user's expired
  access tokens sign them out everywhere by posting a random string. A **revoked** row splits by why
  it was revoked (`:346-385`): one already rotated away (it carries a successor hash or the `Rotated`
  reason) has come back, which is the reuse signal that revokes every live session the user holds
  (`IsReuseSignal` at `:507`, the family sweep `RevokeFamilyOnReuseAsync` at `:595`, called at
  `:382`, which also counts the event once on the `mmca.auth.refresh_reuse` metric, `:602`), while
  one that was signed out, evicted by the session cap or already swept by an earlier
  reuse event only lost its session, so that request fails alone and the user's other devices keep
  working (`:348-355`). A row flagged `ReuseDetected` is dead by construction: re-revoking on it
  would only sign the user out of the sessions they re-established, on demand of anyone holding a
  swept token, and a genuine replay lands on a rotated row instead (`IsReuseSignal`, `:507`). Any
  other or missing reason, `AccountDeleted` included, counts as the reuse signal, the conservative
  answer for a row the code does not recognize. An **expired** row is an ordinary end of life: that
  device re-authenticates and the user's other devices keep working (`:387-389`). The cases are
  argued together in the summary above the method.
- **A rotation race inside the reuse grace revokes nothing (since 1.233.0).** A row revoked as
  `Rotated` less than `RefreshSessions:ReuseGraceSeconds` ago (default 10, `[Range(0, 300)]`,
  `.../Application/Auth/RefreshSessionSettings.cs:98-99`, the trade-off argued at `:82-96`) is a
  sibling request (another tab, or the same browser served by another replica) that rotated the token
  a moment ago, so instead of the family revoke it answers `409 Conflict` with
  `Auth.RefreshSuperseded` (`RefreshSupersededError`, `AuthSessionIssuer.cs:304`) and nothing is
  revoked, on the lookup path (`:357-362`) as on the lost rotation claim above. The predicate
  (`IsWithinRotationGrace`) admits only the `Rotated` reason, and a row already flagged as reuse never
  reaches it: `IsReuseSignal` fails that request alone first, however recent. A grace of `0` restores
  the original answer for every rotated row; it does not restore the family revoke for a lost claim
  whose row was signed out, cap-evicted or already swept by reuse detection, which fails alone at any
  grace (`:474-480`, pinned by `AuthSessionIssuerReuseGraceTests.cs:98`). `AuthControllerBase`'s
  refresh action documents and declares the 409 (`AuthControllerBase.cs:158-163`, `:170`), and the
  clients treat it as transient: `CookieSessionRefresher` keeps the cookie
  (`.../MMCA.Common.API/SessionCookies/CookieSessionRefresher.cs:131-134`, only 400, 401 and 403
  classified as rejected by `ClassifyFailure`, the 409 reasoning at `:126-129`), and
  `DirectApiTokenRefresher` never reports it as signed out: it returns the newer stored pair when
  another refresh in the same process already stored one, and reports unavailable with the stored pair
  untouched otherwise (`.../MMCA.Common.UI/Services/Auth/Tokens/DirectApiTokenRefresher.cs:26`, the
  409 branch at `:86-89`, `ReadSupersededOutcomeAsync` at `:123`, documented at `:120`). Renewal on
  the client belongs to the token storages and `AuthDelegatingHandler`, not to `AuthUIService`: a 401
  to a request that carried a bearer is reported to the storage that holds the token
  (`.../MMCA.Common.UI/Services/Auth/AuthDelegatingHandler.cs:244`, `:391`, contract `:21-24`), and
  the storage keeps its pair on an unavailable outcome, a 409 superseded included, clearing it only on
  a definitive "no session" (`.../MMCA.Common.UI/Services/Auth/Tokens/SecureStoreTokenStorageService.cs:15-23`,
  `:342-345`).
- **A lost rotation response can be recovered (opt-in, since 1.273.0).** A mobile client can lose the
  response to a refresh that succeeded on the server, for example when the app is suspended
  mid-request or the network drops. It still holds the old pair and presents it again minutes later,
  past the grace. With `RefreshSessions:LostResponseRecoveryMinutes` set
  (`.../Application/Auth/RefreshSessionSettings.cs:122-123`, `[Range(0, 1440)]`, default `0` = off,
  the trade-off argued at `:101-121`), that presentation is recovered instead of revoking the family.
  The conditions are checked in `FindRecoverableSuccessorAsync` (`AuthSessionIssuer.cs:547`): the
  presented row was revoked as `Rotated` no more than that many minutes ago, and its successor (found
  by `ReplacedByTokenHash`) belongs to the same user and is still live. A live successor means nobody
  ever presented it. The issuer then returns the successor (`:364-373`), the caller's normal rotation
  claim rotates it, and a Warning records each recovery (`:371`). A successor that is used or
  expired, or a presentation past the window, keeps the family revoke (`:382`). A sibling that has
  just recovered the same stale token answers 409 (`:375-380`), so only one pair is issued. The cost is that detection is delayed by one
  refresh, never lost: a thief replaying inside the window while the owner is idle gets a session,
  and the owner's next refresh then presents a rotated-away successor, which revokes the whole
  family, the thief included.
- **Sign-out has both scopes.** `RevokeTokenAsync(userId, refreshToken)`
  (`AuthenticationServiceBase.Sessions.cs:89`) delegates to `IAuthSessionIssuer.SignOutAsync`
  (`:100`; `AuthSessionIssuer.cs:140`), which signs out one device when the token resolves to a live
  session of that user; an unknown token, another account's token or an already-revoked row leaves
  the caller unidentifiable, so the request degrades to signing every device out rather than
  reporting success for a revocation that reached nothing. `RevokeAllSessionsAsync(userId)` is the
  explicit everywhere case, for a password change, an admin lockout or a "sign out everywhere"
  action (`AuthenticationServiceBase.Sessions.cs:106`, delegating to `IAuthSessionIssuer.SignOutEverywhereAsync`
  at `:116`; `AuthSessionIssuer.cs:194`; the contract states both scopes at
  `.../Application/Auth/IAuthenticationService.cs:71` and `:84`).
  `AuthControllerBase`'s `POST auth/revoke` carries no body and signs out everywhere
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:224-242`, call
  at `:235-237`); its own summary names it the explicit "sign out of all devices" action (`:218-223`).
  The everyday sign-out is **`POST auth/revoke/current`** (since 1.295.0,
  `MMCA.Common/CHANGELOG.md`; `AuthControllerBase.cs:254-272`), which names the device through
  the access token's own `sid` claim rather than a body: it revokes that session through
  `RevokeSessionByIdAsync` (`:265-266`), falls back to every session for a token minted before `sid`
  shipped (`:267`), and answers 204 when the session is already revoked or gone (`:269-271`, reasoning
  at `:249-252`), because a sign-out is never a failure to show the user. It is `[NonIdempotent]` and
  `[Authorize]` (`:255-256`), and the shared UI client's sign-out posts it
  (`LogoutAsync`, `.../MMCA.Common.UI/Services/Auth/AuthUIService.cs:98-133`, through `TryRevokeAsync`
  at `:161-162`, path at `:63`), except that a view-as token posts `auth/view-as/end` instead
  (`:115-122`, path at `:64`). Since 2026-08-27 a further scope
  ships beside those, revoke-by-session-id, so a consumer no longer has to write its own action for
  per-device sign-out from a device list. Since 1.331.0 a token-only scope ships too
  (`MMCA.Common/CHANGELOG.md`): the anonymous **`POST auth/session/end`**
  (`AuthControllerBase.cs:202-216`, `[AllowAnonymous]` at `:204`) takes the refresh token as its
  only proof and calls `IAuthSessionIssuer.SignOutByRefreshTokenAsync` (`:214`;
  `AuthSessionIssuer.cs:169-191`), which revokes only the live session that token names and never
  falls back to the user's other sessions, a miss or a revoked row being a no-op so the path is never
  a reuse signal (`:181-190`). It always answers 204, so the answer reveals nothing about the token,
  and the Blazor web head calls it server-to-server when the browser deletes its session cookies
  (`AuthControllerBase.cs:184-197`).
- **A configurable cap bounds the table without ever failing a login.**
  `RefreshSessions:MaxActiveSessionsPerUser`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs:35`, default 10,
  `[Range(1, 1000)]` at `:34`, reasoning at `:27-33`; `AuthSessionIssuer` requires
  `IOptions<RefreshSessionSettings>` (`AuthSessionIssuer.cs:55`) and reads the cap straight from the
  bound settings (`:637`), and because the issuer is sealed (`:52`) the bound value is the only source)
  is enforced before a new session is staged (`:418`): while the user is at or over the cap, the
  oldest live session is revoked with reason `SessionCapExceeded` (`EnforceSessionCapAsync`, `:635`). Ordering is `CreatedAt` then `Id` (`:640-641`, matched by the store's own ordering,
  `.../Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs:71-72`), so two sessions opened in the
  same clock tick still evict deterministically. Expired-but-unrevoked rows do not count against the
  cap: they authenticate nobody (`EnforceSessionCapAsync`, `AuthSessionIssuer.cs:626-634`).
- **IP and user-agent capture is optional and informational.** `AuthControllerBase` reads them from
  the connection and the request headers (`AuthControllerBase.cs:65`, `:71`) and passes them into
  login, registration and refresh (`:88`, `:115`, `:176`), and the entity truncates them to their
  column widths of 45 and 512 (`RefreshSession.cs:216-217`, widths at `:54`, `:57`). Neither value is
  ever part of a validation decision, so a mobile client changing networks is not signed out
  (`:120-122`).
- **Mapping is opt-in per data source.** `RefreshSessionSettings.Enabled` defaults to `false`
  (`RefreshSessionSettings.cs:25`, reasoning at `:14-24`), so a host that has not opted in keeps the
  model it had and its migrations never see the table. `ApplicationDbContext` carries no
  session-specific code: the table arrives through a model contributor
  ([ADR-148](148-model-contributors-for-optional-framework-tables.md)),
  `RefreshSessionModelContributor`, whose `AppliesTo` is true only when `Enabled` is true **and** the
  context instance's physical source name equals
  `RefreshSessions:DataSourceName` (default `Default`, `RefreshSessionSettings.cs:52`, reasoning at
  `:41-49`), a two-part gate like the scheduler table's, whose source part is fixed to `Default`
  rather than configurable (`.../Scheduling/ScheduledJobModelContributor.cs:25-27`)
  (`.../Persistence/Auth/RefreshSessionModelBuilderExtensions.cs:140-152`, gate at `:146-148`). It is
  registered by `AddInfrastructure` (`.../MMCA.Common.Infrastructure/DependencyInjection.cs:202-203`)
  and run by `ApplicationDbContext.ApplyModelContributors` in its after-entity-passes phase
  (`.../Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:180`, method at
  `:189-196`; rationale at `ApplicationDbContext.cs:53-68`). That keeps the table in exactly one database in a
  host that splits its modules across sources, instead of putting an empty `RefreshSessions` table in
  every module's migrations. A host with its own context class calls the public
  `ApplyRefreshSessionConfiguration` directly
  (`RefreshSessionModelBuilderExtensions.cs:50`, the opt-in-unlike-the-outbox
  argument at `:13-21`); Cosmos never reaches either path, because its context overrides
  `OnModelCreating` (`.../Persistence/DbContexts/CosmosDbContext.cs:119`).
- **The shipped store routes to that same database.** `EFRefreshSessionStore`
  (`.../Persistence/Auth/EFRefreshSessionStore.cs:35`) resolves the physical source through the
  entity registry first (a consumer that ships a real entity configuration for the session entity is
  routed like any other entity), falling back to the source named by `DataSourceName`
  (`ResolveDataSourceKey`, `:379-380`, one call to `FrameworkTableTargets.ResolveHome`, the same
  resolution the retention sweep uses; reasoning at `:15-22`), and is registered scoped beside its
  bound options (`.../MMCA.Common.Infrastructure/DependencyInjection.cs:193-197`), with the
  `AuthSessionIssuer` over it registered scoped for the same reason (`:212`); the same block registers
  `RefreshSessionUserDataExportSection`, a user-data export section over that store (`:208`). Every
  read the caller can revoke through is
  tracked on purpose: `IRefreshSessionStore` returns instances the caller revokes by mutating, and a
  no-tracking read would drop those revocations at save time
  (`.../Application/Auth/IRefreshSessionStore.cs:18-20`, restated at `EFRefreshSessionStore.cs:25-32`).
  The two entity exceptions are read-only and nothing revokes through them:
  `FindByIdUntrackedAsync`, an `AsNoTracking` re-read for the rotation loser
  (`EFRefreshSessionStore.cs:306-309`, declared at `IRefreshSessionStore.cs:161`), and
  `GetRecentSignInsAsync`, the sign-in history page (`EFRefreshSessionStore.cs:97`, untracked at
  `:104`). The scalar projections behind an administrator's sessions
  view, `GetUserIdsWithLiveSessionsAsync`, `QueryUserIdsWithLiveSessions` and
  `CountLiveSessionsByUserAsync` (`IRefreshSessionStore.cs:98`, `:116`, `:127`;
  `EFRefreshSessionStore.cs:223`, `:244`, `:265`), return ids, an unexecuted id query and counts
  rather than sessions, so there is nothing to track. The read-only
  `IUserSessionsAdministrationService`, which uses those projections and lists sessions through
  the tracked `GetUnrevokedByUserAsync` (`UserSessionsAdministrationService.cs:46`), is registered
  scoped beside the issuer (`DependencyInjection.cs:216`) and never revokes.
- **The table carries five indexes**, one per question it answers: a unique index on `TokenHash`
  (`IX_RefreshSessions_TokenHash`, `RefreshSessionModelBuilderExtensions.cs:91-93`, name at `:29`),
  the validation path, unique so a hash collision across users cannot validate one account's token
  against another's session; `(UserId, RevokedAt)` (`IX_RefreshSessions_UserId`, `:97-98`, name at
  `:32`), the family path used by the cap, by reuse detection and by sign-out-everywhere;
  `(UserId, SignInId, CreatedAt)` (`IX_RefreshSessions_UserId_SignInId`, `:108-109`, name at `:41`),
  the sign-in history path the 2026-11-07 amendment adds; and `(ExpiresAt)`
  (`IX_RefreshSessions_ExpiresAt`, `:118-119`, name at `:35`) and `(RevokedAt)`
  (`IX_RefreshSessions_RevokedAt`, `:121-122`, name at `:38`), one per leg of the retention sweep's
  predicate, so a batch seeks the dead rows instead of scanning the table (`:111-117`; pinned by
  `RefreshSessionModelBuilderExtensionsTests.cs:173-175`). `TokenHash` is fixed-length non-unicode,
  because the value is always a 64-character hex digest (`:59-65`). The seven `Device*` columns are
  nullable and capped at `DeviceFieldMaxLength` (`:79-85`).
- **Design time has its own flag, and it must agree with the host.**
  `DesignTimeDbContextOptions.EnableRefreshSessions` (default `false`,
  `.../Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs:73`) belongs in the **Identity**
  migrations project only (`:58-72`). `DesignTimeDbContextHelper` adds the same
  `RefreshSessionModelContributor` the runtime registers, over settings carrying the **physical**
  source name this context actually resolved to
  (`.../Design/DesignTimeDbContextHelper.cs:191`, `:196-197`, reasoning at `:182-190`, in
  `BuildDesignTimeServices` at `:134-135` that `CreateSqlServer`, `CreatePostgreSQL` and
  `CreateSqlite` share, `:64`, `:86`, `:107`), so the gate opens for exactly the context
  `--datasource` selected, including a logical name that collapses onto `Default` (`:154-158`). A flag
  that disagrees with the host's `RefreshSessions:Enabled` shows up as `has-pending-model-changes`
  (`DesignTimeDbContextOptions.cs:69-71`).
- **The access token carries `sub` and nothing else that names the user.** `TokenService` mints
  `JwtRegisteredClaimNames.Sub` as the single carrier of the user id
  (`.../MMCA.Common.Infrastructure/Auth/TokenService.cs:151`); the duplicate custom claim that used
  to ride alongside it is gone, so there are no longer two values that can disagree and two claim
  names every reader has to know. `AuthClaimTypes.Subject` names the claim
  (`.../MMCA.Common.Shared/Auth/AuthClaimTypes.cs:34`) and `ClaimsPrincipalExtensions` reads both
  `sub` and the `NameIdentifier` form the JWT bearer handler maps it to
  (`.../Shared/Auth/ClaimsPrincipalExtensions.cs:27-29`), parsing through `IParsable` so the
  solution-wide identifier alias (ADR-048) can change shape without editing the readers (`:36-44`).
  RS256 tokens now carry the JWKS `KeyId` in their `kid` header (`TokenService.cs:69-70`, passed at `:98`, stamped at
  `:296`), so a validator reading the published JWKS document (ADR-004) selects the right key by name
  instead of trying each in turn (`:292-295`, the same id on the validation key at `:307-310`).

### The session becomes visible and finite (2026-08-27)

- **An access token names the session that issued it, through a claim nothing validates.**
  `AuthClaimTypes.SessionId` is `sid`
  (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs:47`, the additive-and-never-validated
  contract at `:36-46`), read back through `ClaimsPrincipalExtensions.FindSessionId`, which returns
  `Guid?` and answers null for an absent or unparsable claim rather than throwing
  (`.../Shared/Auth/ClaimsPrincipalExtensions.cs:172-176`). Its only job is to let a request say which
  of the caller's own devices it came from.

  **`TokenService` knows nothing about sessions.** Neither it nor `ITokenService` has a session
  parameter (`.../MMCA.Common.Infrastructure/Auth/TokenService.cs:113`,
  the contract at `.../MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs:17-22`).
  What the framework knows about the token being minted travels in an `AccessTokenContext`
  (`.../Application/Auth/Sessions/AccessTokenContext.cs:20`): the session id, the display name, the
  verified second-factor method and the sign-in instant. The app's abstract
  `CreateAccessToken(TUser, AccessTokenContext)` hook
  (`.../Application/Auth/AuthenticationServiceBase.cs:134`) returns `MintAccessToken`
  (`AuthenticationServiceBase.Sessions.cs:252`) with the app's role and own claims, and that method
  adds the claims of `AccessTokenContext.ToClaims` (`AccessTokenContext.cs:30-50`): `sid` always,
  `mfa` and `auth_time` when there is a value. The base exposes no token service, so `MintAccessToken`
  is the only way to mint it offers.

  The display name comes from a second abstract hook, `GetDisplayNameAsync`
  (`AuthenticationServiceBase.cs:125`), read once per token before the session is opened or rotated
  (`AuthenticationServiceBase.Sessions.cs:232`, `:75`), so it may query the store. ADC returns the name
  on its `User`; Store reads the linked customer
  (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:99-106`).
- **The session is created before the token is minted, because a token cannot name an id that does
  not exist yet.** The ordering is explicit in the code and explained there
  (`IssueAsync`, `AuthSessionIssuer.cs:70`): `OpenSessionAsync` returns the new row's id (`:397-422`,
  the `IssuedSession` record at `:655`), the session is saved, and only then is the token minted,
  through a callback that receives that id and the sign-in instant.
  Every sign-in path reaches it through the private `IssueTokensCoreAsync` helper: login
  (`AuthenticationServiceBase.Login.cs:147`), registration (`AuthenticationServiceBase.Registration.cs:116`),
  `SignInVerifiedEmailOwnerAsync` and `SignInWithPasskeyAsync`
  (`AuthenticationServiceBase.AlternateSignIn.cs:69`, `:108`), and the protected `IssueTokensAsync` a
  subclass's own sign-in calls (`AuthenticationServiceBase.Sessions.cs:205`); the helper at
  `AuthenticationServiceBase.Sessions.cs:219` calls `IssueAsync` at `:234`. On refresh the rotation mints against the
  **successor's** id, not the session it just revoked (`RotateAsync`, `AuthSessionIssuer.cs:100`, rotation at
  `:438-496`), so the `sid` in a freshly refreshed token names a live row.
- **Three endpoints put the device list, the per-device revoke and the device report in the
  framework.** All are on `AuthControllerBase` and all are `[Authorize]`:
  - `GET auth/my-sessions` (`AuthControllerBase.cs:285`) returns
    `IReadOnlyList<RefreshSessionSummaryResponse>` (`:289`) for the caller's own live sessions,
    passing the caller's own `sid` straight into the application layer (`:297`).
  - `POST auth/revoke/{sessionId:guid}` (`:458`) answers 204, or 404 as ProblemDetails when the
    id names nothing the caller owns or a session already revoked. It is explicitly
    `[NonIdempotent]` (`:459`), so a replayed request cannot be served a cached 204 and report success
    for a revoke that never ran.
  - `PUT auth/sessions/current/device` (`:321`, since 1.298.0, `MMCA.Common/CHANGELOG.md`)
    records the `DeviceMetadata` a native client reports for the session its own `sid` names,
    through `IAuthSessionIssuer.RecordDeviceAsync` (`AuthSessionIssuer.cs:258-285`). It answers 404
    for a token with no `sid` or for a session that is not the caller's live one
    (`AuthControllerBase.cs:338`; `AuthSessionIssuer.cs:266-274`), and is a PUT, so a retried
    call records the same values again.

  `RefreshSessionSummaryResponse` carries exactly seven fields:
  `SessionId`, `CreatedAt`, `ExpiresAt`, `IpAddress`, `UserAgent`, `IsCurrent` and the optional
  `Device` (`DeviceMetadata?`, null for every browser session, documented at `:23-27`)
  (`.../MMCA.Common.Shared/Auth/Responses/RefreshSessionSummaryResponse.cs:28-35`). `TokenHash` and
  `ReplacedByTokenHash` are deliberately absent, because returning either would hand a caller a
  queryable index of credentials at rest for no gain (`:6-11`). **`IsCurrent` is computed
  server-side from the caller's own `sid`**, never supplied by the client
  (`ListActiveAsync`, `AuthSessionIssuer.cs:208`, which filters to sessions live at `now` and orders
  newest first, `:220-221`).
- **Revoking a session you do not own is indistinguishable from revoking one that does not exist,
  and revoking one whose sign-in already ended says so without writing.** (Revised 2026-12-23: a row that was
  only rotated away still names its sign-in, which is then ended.) `RevokeSessionByIdAsync`
  (`AuthenticationServiceBase.Sessions.cs:151-155`) delegates to `IAuthSessionIssuer.RevokeSessionAsync`
  (`AuthSessionIssuer.Revocation.cs:29-59`), which resolves through the user-scoped
  `IRefreshSessionStore.FindByIdAsync` (`.../Application/Auth/IRefreshSessionStore.cs:142`), whose
  EF implementation puts the user in the predicate rather than in a post-read check
  (`.../Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs:292-297`), so another account's id
  returns the same `Auth.SessionNotFound` as a random one (`AuthSessionIssuer.Revocation.cs:34-42`). A row whose
  sign-in **already ended** returns `NotFound` with the code `Auth.SessionAlreadyRevoked` and writes
  nothing (`:44-56`): the list the user clicked through rendered it as live, so after a double
  click, or a session the cap evicted between rendering the list and clicking the button, the client
  needs to say it was signed out earlier rather than claim this click signed it out; the lookup is
  user-scoped, so the answer reveals nothing about another account (`:20-27`). The page shows that
  `NotFound` as an informational "already signed out" toast (`Sessions.razor.cs:182-187`).
- **The device list ships as a page, not as a sample.** `/profile/sessions`
  (`.../MMCA.Common.UI/Pages/Auth/Sessions.razor:1`, `[Authorize]` at `:5`, code-behind at
  `Sessions.razor.cs:29`) renders a table of Device, IP, signed-in and expiry columns (`:37-93`)
  over `IAuthUIService.GetSessionsAsync` / `RevokeSessionAsync`, both of which return `Result`
  (`.../MMCA.Common.UI/Services/Auth/AuthUIService.cs:305`, `:333`) rather than throwing
  ([ADR-013](013-result-pattern.md)). A **sign-out-everywhere** button sits below the table
  (`Sessions.razor:95-106`, its hint at `:107-109`) and runs through
  `IAuthUIService.RevokeAllSessionsAsync` (`AuthUIService.cs:206`), which
  is the account-wide revoke followed, only once the server confirmed it, by the local sign-out; the
  page runs it through `SignOutNavigator.SignOutAsync`, which then redirects to the login page, and a
  failed revoke shows the error and stays on the page (`RevokeAllAsync`, `Sessions.razor.cs:216`,
  reasoning at `:209-215`, the navigator call at `:246`); those two revoke
  paths are why the current row carries no button of its own (`:18-26`). Both paths ask first through
  `IAppDialogService.ConfirmAsync`: a row's revoke names the device it is about to sign out
  (`:155`), and sign-out-everywhere confirms because it also ends the session in use
  (`:223`). Any host using the shared
  router gets the route with **zero registration**, because the router's `AppAssembly` *is* `MMCA.Common.UI`
  (`.../MMCA.Common.UI/Routes.razor:11`); `AdditionalAssemblies` (`:12`) is the separate mechanism that
  discovers a consumer module's own pages. Nav entry at `Layout/NavMenu.razor:91` (narrowed to one role when a host sets `Layout:SessionsNavRequiredRole`, `:86`, `:89`), route constant at
  `Common/RoutePaths.cs:16`, 30 localized `Auth.Sessions.*` keys in both `SharedResource.resx` and its `.es` sibling.

  Three of its choices are decisions rather than styling. The current device is marked with a **text**
  chip, not a colour (`Sessions.razor:54-60`), for WCAG 1.4.1. The current row offers **no revoke
  button at all**, only a hint (`:68-75`), because ending your own session would leave the app signed
  in until the access token expired, which reads as a broken sign-out; the page-level button is
  where ending it belongs, because that path signs out locally too. And a load failure renders
  **inline** through `ErrorSummary` with a retry button (`:17`, `:23-29`) rather than as a snackbar,
  because once a toast expires an empty table and a failed load look identical (`:15-16`); a failed
  reload clears the list rather than leaving stale rows a user could act on (`Sessions.razor.cs:111`).
- **A retention sweep ages the table out.** `RefreshSessionCleanupService`
  (`.../MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionCleanupService.cs:53`) derives from
  `PeriodicBackgroundService` and waits one full interval before its first sweep, so cleanup never competes
  with startup or migration work (`StartupDelay` at `:81`, reasoning at `:77-80`). Each cycle
  takes the `IDistributedLock` `AddInfrastructure` registers (`CycleLock`, `:72`), which runs it on one
  replica per interval only when that lock is `RedisDistributedLock` (an `IConnectionMultiplexer` is
  registered); otherwise it is the process-local `InProcessDistributedLock` and every replica sweeps
  (`.../MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:119-132`), which is harmless
  because the purge is idempotent. It deletes rows that **stopped
  being usable** more than `RetentionDays` ago, through `BatchedDelete.DeleteAsync` in batches ordered
  by `Id`, each leg of the predicate seeking its own index
  (`:137-147`, cutoff at `:120`). The predicate ages each row from the instant it stopped being
  usable: its revocation if it was revoked, otherwise its expiry, which is the wording the setting
  itself uses (`RefreshSessionSettings.cs:55-58`). That is a conditional, not the later of the two: a
  row revoked minutes ago survives even if it expired long before
  (`RefreshSessionCleanupService.cs:112-117`), and a row revoked 31
  days ago is deleted even if its `ExpiresAt` is still in the future.

  `RetentionDays` defaults to 30 with `[Range(0, 3650)]`
  (`RefreshSessionSettings.cs:71-72`), swept every `CleanupIntervalHours` (default 6,
  `[Range(1, 168)]`, `:79-80`). Zero disables the sweep and logs that it did
  (`IsEnabled`, `RefreshSessionCleanupService.cs:96-100`), as does `Enabled` being false (`:90-94`).
  Every sweep logs its count **including zero**, deliberately, because a log that speaks only when it
  deleted something gives an operator no evidence that retention is running at all (`:146`, message
  at `:164`, argued at `:139-140`):

  ```text
  Purged {Count} refresh sessions that stopped being usable more than {RetentionDays} days ago
  ```

  Registration is gated on `Enabled` alone, not on `DataSourceName`
  (`.../MMCA.Common.Infrastructure/DependencyInjection.cs:247-250`): registering unconditionally would
  start a sweep in every service of a modular host, all but one of which has no table to sweep
  (`:243-246`). `DataSourceName` is used only to resolve the source at sweep time, as the fallback
  when the entity registry has no entry (`FrameworkTableTargets.ResolveHome`,
  `RefreshSessionCleanupService.cs:155-156`, the same call the store makes), and a source that
  does not map the table warns once per sweep instead of failing with a translation error (`:128-135`).

## Rationale
- **A credential at rest is a credential.** Hashing is what turns a database read from "mint tokens
  for every signed-in user" into "hold a list of digests". The unsalted digest is the deliberate part:
  the token is 64 bytes of `RandomNumberGenerator` output (`TokenService.cs:190-192`), not a guessable
  password, so the property a salt buys (resistance to offline guessing of the input) is worth nothing
  here, while the property it costs (lookup by hash) is the entire access path
  (`IRefreshSessionStore.cs:30-39`).
- **One row per device is what a session actually is.** The single column made "signed in" an account
  fact and forced every second device through the compromise path. Rows make it a device fact, which
  is what both the user's mental model and any future "your devices" screen need
  (`RefreshSession.cs:11-14`).
- **A rotation chain is what makes replay detectable at all.** Because using a session revokes it and
  records its successor, a replayed token lands on a revoked row carrying a successor hash instead of
  on nothing, and that is a signal an unknown hash can never produce (`RefreshSession.cs:20-27`, and
  the store returning revoked rows on purpose, `IRefreshSessionStore.cs:31-34`). That distinction is
  what lets reuse revoke the family while a random string, or a token whose device was merely signed
  out, cannot.
- **Failing closed on reuse, open on the unknown.** Both branches return the same error, so a caller
  learns nothing about which one it hit (`AuthSessionIssuer.cs:287-297`), but they behave
  differently where it matters: the branch an attacker can reach at will (post a random token) is the
  one that revokes nothing. The one distinct answer is the grace window's `409 Auth.RefreshSuperseded`
  (`:299-308`), which tells a caller only that its token was rotated within the last
  `ReuseGraceSeconds`: the signal a racing sibling tab needs to retry instead of signing out, and one
  a holder of a copied token learns too.
- **A cap that evicts beats a cap that refuses.** Refusing the eleventh sign-in would fail a
  legitimate login to protect a table; evicting the oldest live session bounds the growth and costs
  the user the device they used least recently (`RefreshSessionSettings.cs:27-33`).
- **Opt-in mapping is what keeps this one module's data.** Sessions belong to Identity. The outbox is
  configured on the base context because it is genuinely cross-cutting; copying that would have put an
  empty table in every other database's migrations
  (`RefreshSessionModelBuilderExtensions.cs:13-21`).
- **The behavior is pinned by tests at all three layers**: the entity's hashing, creation and
  revocation rules
  (`MMCA.Common/Tests/Core/MMCA.Common.Domain.Tests/Auth/RefreshSessionTests.cs:13`), the login,
  rotation, reuse and cap workflow
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/AuthenticationServiceBaseTests.cs:32`,
  hash-only storage at `:264`, other devices left alone at `:278` and `:707`, cap eviction at `:294`,
  rotation at `:680`, replay revoking the family at `:727`, a signed-out or evicted session failing
  alone at `:753`, a rotated one revoking the family at `:777` and a flagged-as-reuse one failing alone
  and keeping the family at `:799`, the lost and the won rotation claim at `:820` and `:845`, expiry
  and unknown tokens failing alone at `:864` and `:887`, per-device and all-device sign-out at `:936`,
  `:952` and `:968`), the reuse grace
  (`.../MMCA.Common.Application.Tests/Auth/Sessions/AuthSessionIssuerReuseGraceTests.cs:25`, the
  10-second default at `:34`, a lost claim inside the grace answering 409 and keeping the family at
  `:39`, a lost claim to an earlier reuse sweep failing alone at `:78`, a rotated token inside the
  grace answering 409 and keeping the family at `:116`, a flagged-as-reuse row failing alone and
  keeping the family at any age at `:154`, and a zero grace treating every rotated token as
  reuse at `:200`), and the mapping
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Auth/RefreshSessionModelBuilderExtensionsTests.cs:14`).
- **The 2026-08-27 additions are pinned at five layers**, which is what lets the trade-offs above be
  stated as facts: the claim and the projection
  (`MMCA.Common/Tests/Core/MMCA.Common.Application.Tests/Auth/RefreshSessionManagementTests.cs:33`,
  successor-not-predecessor `sid` at `:89`, a token with no `sid` still refreshing at `:111`,
  only-the-caller's-row-is-current at `:164`, no token material in the response at `:190`, another
  user's session answering not-found at `:251`, already-revoked answering not-found without a write
  at `:269`);
  the claim reader
  (`.../MMCA.Common.Shared.Tests/Auth/ClaimsPrincipalExtensionsTests.cs:13`); the endpoints, including
  reflection theories that pin the route templates (`revoke/current` and `sessions/current/device` included) and the `[Authorize]` attribute
  (`.../MMCA.Common.API.Tests/Controllers/Auth/AuthControllerBaseTests.cs:20`, routes at `:498-502`,
  authorization at `:516`, the non-idempotent declaration at `:528`); the sweep, whose predicate
  semantics are settled by a test rather than by prose
  (`.../MMCA.Common.Infrastructure.Tests/Persistence/Auth/RefreshSessionCleanupServiceTests.cs:35`,
  `PurgeSweep_MeasuresARevokedRowFromItsRevocationNotItsExpiry` at `:126`, the zero-count log at
  `:157`, registration gating at `:184` and `:196`), with ownership scoping pinned against real SQLite
  (`.../Persistence/Auth/EFRefreshSessionStoreFindByIdTests.cs:21`, another user's session at `:41`,
  the tracked-instance requirement at `:75`); and the page
  (`.../MMCA.Common.UI.Tests/Pages/Auth/SessionsTests.cs:31`, the current row offering no revoke at
  `:178`, a failed reload not leaving stale rows at `:242`, a not-found revoke reading as
  already-signed-out at `:320`, both revoke paths confirming first and doing nothing when cancelled at
  `:377`, `:395`, `:415` and `:433`, sign-out-everywhere signing out through the auth service at
  `:453`, calling no per-device revoke at `:467` and staying on the page when it fails at `:479`). A WCAG 2.1 AA scan of the page runs in the out-of-solution gallery
  suite (`.../MMCA.Common.UI.E2E.Tests/Auth/SessionsPageE2ETests.cs:13`), which means it runs in the
  `ui-e2e` CI job and **not** in a local `dotnet test --solution MMCA.Common.slnx`.

## Trade-offs
- **This is a breaking change with a data migration attached.** `IAuthUser` loses `RefreshToken`,
  `RefreshTokenExpiry`, `UpdateRefreshToken` and `RevokeRefreshToken` (`IAuthUser.cs:9-14`, the
  interface now being the password material at `:19` and `:22` plus the defaulted
  `IsServiceAccount` flag at `:32`, which marks the account behind a machine client,
  [ADR-140](140-machine-clients-oauth-client-credentials.md)), so every consumer's `User` aggregate
  changes shape. The migration path is expand then contract (ADR-057): create the `RefreshSessions`
  table, carry the live tokens over by hashing them **in place** with the SQL equivalent of
  `HashToken` (which is why the encoding is documented as a contract, `RefreshSession.cs:294-300`),
  and only then drop the two user columns, with the `EXPAND-CONTRACT-OVERRIDE` marker that drop
  requires. A consumer that skips the carry step is not broken, but every signed-in user is signed
  out at deploy.
- **Reuse detection still revokes a family on a benign race that outlasts the grace.** Two client
  tabs refreshing near simultaneously reach that outcome, once the reuse grace has passed, through
  either of two branches: the second tab presents the just-rotated-away token and lands on its revoked
  row, which carries its successor's hash (`AuthSessionIssuer.cs:346-385`, `IsReuseSignal` at `:507`), or both
  present the same still-live token and the one that loses the store's rotation claim re-reads a row
  rotated longer ago than the grace (`:482-492`). Neither is distinguishable from theft, so both sign
  out every device rather than one. A loser whose row was signed out, cap-evicted or already swept by
  reuse detection instead fails alone (`:474-480`), and inside the grace both branches answer 409 with
  nothing revoked (next
  bullet). This is ADR-050's aggressive-by-design trade-off with a wider blast radius. As first
  recorded it was taken in full, rejecting a grace window because a genuinely stolen token works
  inside one; that window is now adopted (see the 2026-10-07 revision below), so the trade-off holds
  past the grace, and for every rotated row when `ReuseGraceSeconds` is `0`.
- **A replay inside the reuse grace revokes nothing (2026-10-07).** A stolen refresh token presented
  within `ReuseGraceSeconds` (default 10) of a legitimate rotation is answered 409 like a racing
  sibling tab instead of revoking the user's whole session family, because the two cannot be told
  apart in that window (`RefreshSessionSettings.cs:90-94`). Past the window the family revoke applies
  unchanged to a rotated row (`IsWithinRotationGrace`); a row flagged as reuse fails alone at any
  age, because an earlier reuse event already revoked that device (`IsReuseSignal`,
  `AuthSessionIssuer.cs:507`). The price
  buys a concurrent refresh from two tabs or two replicas that no longer signs every device out.
- **"Nothing ages the table out" is retired (2026-08-27).** `RefreshSessionCleanupService` ships the
  sweep, so a consumer no longer schedules its own. The cap still bounds only the *live* set; the
  sweep is what bounds the dead one.
- **The retention window is also the reuse-detection window, and the shorter one wins.** Reuse
  detection works because a replayed token lands on a **revoked row**; delete that row and the same
  replay lands on nothing, which is the branch that deliberately fails alone. So retention silently
  caps how long a stolen token remains detectable as theft rather than as an unknown value. Both the
  setting and the service say so (`RefreshSessionSettings.cs:59-66`,
  `RefreshSessionCleanupService.cs:25-33`); the cap's summary names the same sweep only as where
  expired rows age out (`AuthSessionIssuer.cs:629-633`). The 30-day default is comfortably longer than the 7-day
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
  (`.../MMCA.Common.Application.Tests/Auth/RefreshSessionManagementTests.cs:178`), and passkey
  registration and two-factor enrollment refuse the token for want of `auth_time`. The price is an
  abstract signature that every consumer had to change in v1.353.0, which the first form of this
  decision avoided by stamping the claims from outside the hook.
- **Nothing validates `sid`, by design, so it is a hint and not an authorization input.** It is
  documented as additive and never validated (`AuthClaimTypes.cs:36-46`) and the reader answers null
  rather than throwing on a malformed value (`ClaimsPrincipalExtensions.cs:172-176`). A future
  temptation to authorize on it would need its own record: today a token whose session was revoked
  still validates until it expires, which is exactly ADR-047's revocation-gap posture.
- **Every revoke on the sessions page costs a confirmation.** Both a row's revoke and
  sign-out-everywhere open an `IAppDialogService.ConfirmAsync` dialog before anything is sent
  (`Sessions.razor.cs:155`, `:223`), with the in-flight disable still guarding a double click
  (`Sessions.razor:80`, `:97`). Tidying up several old devices therefore takes two clicks per row;
  the price buys a named, cancellable step in front of an action that has no undo.
- **Two gates have to agree, and only a scaffold says when they do not.** `RefreshSessions:Enabled`
  drives the runtime model through `RefreshSessionModelContributor.AppliesTo`
  (`RefreshSessionModelBuilderExtensions.cs:146-148`) and `EnableRefreshSessions` drives the
  design-time one (`DesignTimeDbContextOptions.cs:73`); a mismatch produces no startup error, just a
  migration that does not match the running model (`:69-71`).
- **The refresh path writes more than it did.** A rotation inserts one row and revokes another
  (`AuthSessionIssuer.cs:438-496`), and every issue reads the user's live set to enforce the
  cap (`:635`), where the previous model wrote one column. The reads are index-covered
  (`RefreshSessionModelBuilderExtensions.cs:97-98`), but the refresh endpoint is no longer a
  single-row update.
- **The hash is confirmable, by design.** Anyone holding both a database read and a candidate token
  can verify the pairing, since the digest is deterministic and unsalted (`RefreshSession.cs:303-307`).
  That is the accepted cost of lookup-by-hash and it holds only because the input is high-entropy
  random; the same scheme applied to anything guessable would be wrong.

## Revision (2026-09-07)
Credential rotation now ends the session family (SEC-Common-02). A stolen refresh chain otherwise
survived the exact remediation a user performs on discovering it: the rotation replaced the password
and left every live refresh session minting tokens.

`RefreshSessionRevocation.RevokeAllAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs:27`, in the
internal helper at `:17`) reads the account's un-revoked sessions through
`GetUnrevokedByUserAsync` (`:39`), revokes them and saves (`:50`). It is called after a successful
save by `ChangePasswordHandlerBase`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs:93`)
and `ResetPasswordHandlerBase`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ResetPassword/ResetPasswordHandlerBase.cs:105`).

Both bases take the store as an **optional** constructor parameter with a `TimeProvider`
(`ChangePasswordHandlerBase.cs:40`, `ResetPasswordHandlerBase.cs:49`), so this is not a breaking
signature change: a consumer that has not wired `IRefreshSessionStore` keeps compiling and keeps the
old behaviour, and injecting it is what turns the revocation on. The revocation runs after the
password save rather than before it, so a failure to revoke cannot leave an account whose password
changed but whose caller was told it did not.

## Revision (2026-10-01)
No decision or rationale changed; the current-state sections now match the code. Content corrected
in place: the session cap is read through a `protected virtual` `MaxActiveSessionsPerUser` property, so
a subclass can override the bound value (`AuthenticationServiceBase.cs:153`); the `sid` decorator also
stamps an `mfa` claim and forwards untouched only when neither is armed (`:966-970`, `:986-1005`); the
sessions page's sign-out-everywhere runs through `IAuthUIService.RevokeAllSessionsAsync`, which signs
out locally only after the server confirmed the revoke, and a failure keeps the user on the page
(`Sessions.razor.cs:156-185`, `AuthUIService.cs:118-139`); the nav entry is role-gatable through
`Layout:SessionsNavRequiredRole` (`NavMenu.razor:81-84`, `:249-250`) and the page has 24 localized
keys; the retention sweep derives from `PeriodicBackgroundService`
(`RefreshSessionCleanupService.cs:53`); the design-time settings registration lives in a builder that
`CreateSqlServer`, `CreatePostgreSQL` and `CreateSqlite` share (`DesignTimeDbContextHelper.cs:116`,
`:173-178`); and both password handler bases now take `IRefreshSessionStore` as a required
constructor parameter, only the `TimeProvider` staying optional (`ChangePasswordHandlerBase.cs:46-48`,
`ResetPasswordHandlerBase.cs:47-48`), which corrects the Status line (the 2026-09-07 Revision above
records the original optional shape). Every other `path:line` citation in Status through Related was
re-anchored to current source, including moved files (`Interfaces/Infrastructure/Auth/ITokenService.cs`,
`Shared/Auth/Responses/RefreshSessionSummaryResponse.cs`, `Controllers/Auth/AuthControllerBaseTests.cs`,
`UI.E2E.Tests/Auth/SessionsPageE2ETests.cs`).

## Revision (2026-10-06)
No decision changed; the current-state sections now match the code again. Content corrected in place:
- The session workflow (issue, rotation, reuse detection, the cap, sign-out, listing, revoke-by-id and
  the `sid`/`mfa` stamping decorator) moved out of `AuthenticationServiceBase` into the sealed
  `AuthSessionIssuer` (`AuthSessionIssuer.cs:39`). The base now takes a required `IAuthSessionIssuer`
  (`AuthenticationServiceBase.cs:64-71`), a breaking constructor change in 1.218.0
  (`MMCA.Common/CHANGELOG.md:283-284`), so the 2026-08-27 Status note that no consumer signature
  changed holds only for that revision.
- The 2026-10-01 Revision's `protected virtual` `MaxActiveSessionsPerUser` property no longer exists:
  the issuer reads the cap from the bound settings (`AuthSessionIssuer.cs:450`) and cannot be
  subclassed.
- A revoked row is a reuse signal only when it was rotated or already flagged as reuse; a signed-out or
  cap-evicted token now fails alone (`AuthSessionIssuer.cs:301-309`, `:415-423`;
  `MMCA.Common/CHANGELOG.md:260`, 1.219.0).
- Revoking an already-revoked session by id answers `NotFound` (`Auth.SessionAlreadyRevoked`) instead
  of success (`AuthSessionIssuer.cs:244-251`; `MMCA.Common/CHANGELOG.md:216`, 1.222.0).
- `RefreshSession` implements `IAnonymizable`, so `Anonymize` is a second mutation beside `Revoke`
  (`RefreshSession.cs:39`, `:210-215`).
- Both sessions-page revokes confirm first, so the "no confirmation step" trade-off is replaced
  (`Sessions.razor.cs:129-138`, `:188-197`); the page has 28 localized `Auth.Sessions.*` keys, not 24.
- Every other `path:line` citation in Status through Related was re-verified against current source and
  re-anchored where it had moved.

## Revision (2026-10-07)
Re-verified against current source. The storage model, the hashing, the cap, the sign-out scopes,
the device list and the retention sweep are unchanged; what moved is the reuse answer to a rotation
race, which reverses this record's original rejection of a grace window. This is an amendment, not
a supersede: reuse detection still revokes the family past the grace.
1. **The reuse grace window is adopted (1.233.0).** `RefreshSessions:ReuseGraceSeconds` defaults to
   10 with `[Range(0, 300)]` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs:82-98`).
   A token whose row was revoked as `Rotated` less than the grace ago answers `409 Conflict`
   (`Auth.RefreshSuperseded`, `AuthSessionIssuer.cs:276-280`) and revokes nothing, on the lookup path
   (`:326-331`) and on the lost rotation claim (`:436-439`); the predicate is `:477-485`
   (`MMCA.Common/CHANGELOG.md:12`). Why: two tabs, or one browser served by two replicas, refreshing
   a moment apart no longer burns the whole session family, which the original trade-off accepted.
   The cost is that a replay inside the window revokes nothing; it is recorded as a new trade-off,
   and the original rejected-alternative bullet is narrowed to the race that outlasts the grace,
   re-anchored, and points here. A grace of `0` restores the family revoke for every rotated row but
   not for a lost claim on a signed-out or cap-evicted row, which fails alone
   (`AuthSessionIssuer.cs:428-434`, `AuthSessionIssuerReuseGraceTests.cs:96`).
2. **The rotation loser re-reads its row.** `IRefreshSessionStore.FindByIdUntrackedAsync`
   (`IRefreshSessionStore.cs:64-80`, a default member returning null) is overridden by the EF store
   with an `AsNoTracking` read (`EFRefreshSessionStore.cs:87-97`), so the loser of the claim fails
   alone on a sign-out or cap eviction (`AuthSessionIssuer.cs:428-434`), answers 409 inside the grace,
   and otherwise gets the replay answer (`:441-448`). The "every read is tracked" statement now
   names that exception (`EFRefreshSessionStore.cs:25-29`).
3. **The 409 is part of the HTTP contract and the clients honour it.** The refresh action documents
   and declares it (`AuthControllerBase.cs:116-121`, `:128`); `CookieSessionRefresher.cs:117`,
   `DirectApiTokenRefresher.cs:64-67` and the then-current `AuthUIService` refresh method (`:151`,
   `:165`; removed in v1.331.0, Revision 2026-12-03) treat it as transient (`MMCA.Common/CHANGELOG.md:21`). `DirectApiTokenRefresher` answers a 409
   with the newer stored pair when another in-process refresh already stored one, and as unavailable
   otherwise (`DirectApiTokenRefresher.cs:26-32`, `:88-97`). The grace is pinned by
   `AuthSessionIssuerReuseGraceTests.cs:24`.
4. The everywhere sign-out delegates to `IAuthSessionIssuer.SignOutEverywhereAsync`
   (`AuthSessionIssuer.cs:179-184`), not to `SignOutAsync`; the `AuthSessionIssuer` registration
   beside the store is cited (`DependencyInjection.cs:176`).
5. Anchors re-verified against current source: `AuthSessionIssuer.cs` (class `:41`, options `:44`,
   cap `:510-523`, rotation `:392-452`, `IsReuseSignal` `:460-468`, family sweep `:488-499`,
   decorator `:542`), `RefreshSession.cs` (`:41`, `:55-65`, `:127-160`, `:175-179`, `:189-204`,
   `:212-217`), `EFRefreshSessionStore.cs` (`:31-35`, `:134-163`, `:169-174`),
   `IRefreshSessionStore.cs` (`:92-94`, `:113-131`), `AuthControllerBase.cs` (`:142-169`,
   `:182-187`, `:215-221`), `DependencyInjection.cs:168-185`, `ApplicationDbContext.cs:336-339`,
   `:882-883`, `IAuthenticationService.cs:58-62,72-75`, `Sessions.razor.cs:155-161`, `:187-230`,
   `:194-203`, `AuthUIService.cs:127`, `:261`, `:275`, `AuthenticationServiceBaseTests.cs:615` through
   `:836`, and `050-jwt-refresh-token-rotation.md:207-209`. Dated revisions above keep their anchors
   as written.

## Revision (2026-10-21)
Re-verified against current source. The storage model, the hashing, the rotation claim, the reuse
rules and grace, the cap, the sign-out scopes, the device list and the retention sweep are
unchanged; what moved is account erasure, the order of the password-rotation revoke, an
administrator's read-only view over the same store, and most anchors.
1. **Account erasure ends and anonymizes the account's sessions (1.245.0, breaking).**
   `DeleteUserHandlerBase` takes an optional `IRefreshSessionStore` and `TimeProvider`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs:78-79`)
   and calls `RefreshSessionRevocation.RevokeAndAnonymizeAllAsync` before its unit-of-work save
   (`:155-159`). The helper reads every row through the new `IRefreshSessionStore.GetAllByUserAsync`
   (`IRefreshSessionStore.cs:60`, tracked in `EFRefreshSessionStore.cs:74-82`), revokes the un-revoked
   ones with the new fifth reason `AccountDeleted` (`RefreshSession.cs:70`) and anonymizes every row,
   revoked ones too, saving nothing itself (`RefreshSessionRevocation.cs:69-91`;
   `MMCA.Common/CHANGELOG.md:143`). `Anonymize` therefore has a framework caller, and the ADR-047
   entry in Related no longer says the delete handler leaves the sessions alone.
2. **A password reset persists the revocation before the password; a password change saves it first
   (1.247.0, M240).** This reverses the order the 2026-09-07 Revision records.
   `ChangePasswordHandlerBase` has the aggregate take the new password first
   (`ChangePasswordHandlerBase.cs:119`), then revokes and saves the sessions (`:127-129`) before its
   explicit password save (`:131`). That revoke save goes through the shared context factory and
   already carries the mutated user (`:124-126`), so on a single data source the password and the
   revocation commit in the same save, and across data sources the saves run in sequence with no
   two-phase commit (`:27-37`). `ResetPasswordHandlerBase` revokes
   (`ResetPasswordHandlerBase.cs:106-108`) before it even applies the new password (`:110-111`), so the revoke stands when the aggregate then rejects that password,
   and a revoke failure throws with the password unchanged (`MMCA.Common/CHANGELOG.md:75`). Both still
   require the store (`ChangePasswordHandlerBase.cs:60`, `ResetPasswordHandlerBase.cs:48`).
3. **`RefreshSessionRevocation` is public.** The class is `public static`
   (`RefreshSessionRevocation.cs:22`) and `RevokeAllAsync` is public (`:31`), so an app-side
   `IUserAdministrationService` can run the same step after a lockout (`:17-18`); a role change does
   not need it, since the refresh path mints from the stored role (`:18-19`);
   only the erasure helper is internal (`:69`). `RevokeAllAsync` reads through
   `GetUnrevokedByUserAsync` (`:43`), revokes as `SignedOut` (`:51`) and saves (`:54`).
4. **An administrator's read-only sessions view sits over the same store.**
   `IUserSessionsAdministrationService`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Administration/IUserSessionsAdministrationService.cs:10`)
   is registered scoped beside the issuer (`DependencyInjection.cs:180`). It lists another account's
   live sessions with `IsCurrent` false, and backs a roster's signed-in filter and per-user counts
   through the store's two scalar projections, `GetUserIdsWithLiveSessionsAsync` and
   `CountLiveSessionsByUserAsync` (`IRefreshSessionStore.cs:72`, `:85`;
   `UserSessionsAdministrationService.cs:53`, `:72`; the two store members are a 1.236.0 breaking
   addition, `MMCA.Common/CHANGELOG.md:265`). It never revokes. The projections return ids and counts,
   not sessions, so the "every read is tracked" rule and its one exception still cover every read
   that returns a session; the Decision bullet on the shipped store now says so.
5. The sessions page carries 29 localized `Auth.Sessions.*` keys in each of `SharedResource.resx`
   and `SharedResource.es.resx`, not 28.
6. Anchors re-verified against current source: `RefreshSession.cs` (class `:43`, constants
   `:46-70`, properties `:73-112`, `Create` `:132-165`, `HashToken` `:180-184`, `Revoke` `:194-209`,
   `Anonymize` `:217-222`), `IRefreshSessionStore.cs` (`FindByIdAsync` `:90-103`,
   `FindByIdUntrackedAsync` `:105-121`, `TryRotateAsync` `:156-174`), `EFRefreshSessionStore.cs`
   (`:62-70`, `:125-136`, `:144-147`, `:171-214`, `:219-224`), `AuthSessionIssuer.cs` (shifted by two
   from `:260` on: `:267-271`, `:278-282`, `:298-345`, `:352-378`, `:394-454`, `:462-470`,
   `:479-487`, `:489-501`, `:512-525`, decorator `:544`), `AuthControllerBase.cs` (`:107`, `:129`,
   `:135`, `:143-170`, `:185`, `:195`, `:217`), `DependencyInjection.cs:180-190`,
   `ApplicationDbContext.cs:888-889`, `:899-907`, `Sessions.razor.cs` (`:28`, `:104`, `:188-231`),
   `AuthenticationServiceBaseTests.cs:257` through `:868`, and `050-jwt-refresh-token-rotation.md:211-213`.
   Dated revisions above keep their anchors as written.

## Revision (2026-10-26)
Re-verified against current source. No decision, default or behavior changed: the cap (default 10,
`[Range(1, 1000)]`, `RefreshSessionSettings.cs:34-35`), the eviction reason, the rotation claim, the
reuse rules and grace, the 409 handling in both clients and the sign-out scopes read as before. What
moved is line numbers in `AuthSessionIssuer.cs`, `AuthenticationServiceBase.cs` and
`EFRefreshSessionStore.cs`, plus two client anchors that had landed beside the code they cite.
1. Anchors re-verified against current source: `AuthSessionIssuer.cs` (`OpenSessionAsync` `:355-380`,
   cap call before staging `:376-377`, rotation `:396-455`, `EnforceSessionCapAsync` `:519-532` with
   the cap read at `:521`, filter `:523`, ordering `:524-525`, eviction loop `:528-531`, the
   expired-rows and retention remarks `:513-517`, `IssuedSession` `:539`, the additive-claim remarks
   `:546-550`, `SessionStampingTokenService` `:551`, forward untouched `:576-579`, `sid` `:583-588`,
   `mfa` `:590-593`), `AuthenticationServiceBase.cs` (base and issuer split `:43-48`, constructor
   `:67-74`, `TokenService` `:105` with its no-`sid` remarks `:97-103`, `IssueTokensAsync` callers
   `:230` and `:325`, helper `:463-477`, `RevokeTokenAsync` `:398`, `RevokeAllSessionsAsync` `:415`,
   `RevokeSessionByIdAsync` `:448-452`, `CreateAccessToken` `:496`, `CreateAccessTokenForSession`
   remarks `:502-511` and method `:515-516`, the ADR-029 lockout check `:152-157` and registration rate
   limit `:263-268`), `EFRefreshSessionStore.cs` (class `:33-37`, ordering `:64-72`, projections `:91`
   and `:106`, `FindByIdAsync` `:127-138`, `FindByIdUntrackedAsync` `:147-150`, claim argument
   `:159-164`, transaction reasoning `:167-171`, `TryRotateAsync` `:174-217`, conditional UPDATE
   `:190-198`, data-source fallback `:222-227`), `CookieSessionRefresher.cs` (the 409 remark
   `:118-121`, `ClassifyFailure` `:123-126`) and `DirectApiTokenRefresher.cs` (the 409 branch
   `:86-89`, `ReadSupersededOutcomeAsync` `:108-122`). Dated revisions above keep their anchors as
   written, including their `CHANGELOG.md` line citations.

## Revision (2026-11-02)
Behavior added in MMCA.Common 1.273.0 (`MMCA.Common/CHANGELOG.md:17`); every other decision and default
is unchanged.
1. **Lost-response recovery.** A rotated token presented past the reuse grace no longer always
   revokes the family. When `LostResponseRecoveryMinutes` is above zero, the presented row was revoked
   as `Rotated` inside that window, and its successor is live and was never rotated, the issuer rotates
   the successor in its place (`AuthSessionIssuer.cs:345-354`, `:531-555`). The setting defaults to `0`
   (`RefreshSessionSettings.cs:122-123`), so a host that sets nothing sees the original BR-206 answer.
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
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:106`). `Create` sets it to the
   row's own `Id` (`:176`), so a fresh sign-in opens a group, and `CreateSuccessor` (`:192`) copies the
   predecessor's value to the successor (`:200-204`), which the issuer's rotation now calls
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs:450`). A row
   written before the column existed holds null; its successor keeps the group it opened in `Create`, so
   from the first rotation after the upgrade the chain is grouped like any other.
2. **The store aggregates; one row per sign-in, never one per rotation.**
   `IRefreshSessionStore.GetRecentSignInsAsync` (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs:81`)
   returns `RefreshSessionSignIn` aggregates. The EF store runs at most three statements, each bounded
   by the cap and none by the user's row count
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs:88-95`):
   a grouped query that returns each `SignInId` with the MIN and MAX of its rows' `CreatedAt`, ordered
   and limited in the database (`SignInChainsQuery`, `:158-173`); a load of only the row at each
   group's MAX, the head (`SignInHeadsQuery`, `:186-193`, matched exactly in memory with the key as the
   tie-break, `:120-131`); and the capped legacy rows, where each null-`SignInId` row that was not
   revoked as `Rotated` counts as its own sign-in (`LegacySignInsQuery`, `:204-214`). All three are
   untracked (`:103`). That fallback ages out with the retention sweep.
3. **One index.** `IX_RefreshSessions_UserId_SignInId` on `(UserId, SignInId, CreatedAt)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionModelBuilderExtensions.cs:28`,
   `:83-85`). `CreatedAt` is the trailing key, so the per-group MIN and MAX and the head lookup are
   answered from the index rather than by visiting every row of a long chain (`:75-81`). It declares no
   filter or INCLUDE list, so one configuration serves every relational engine.
4. **The shaping is shared.** `SignInHistory`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/SignInHistory.cs:20`) turns each
   aggregate into a `SignInSummaryResponse`, capped at `MaxEntries` = 50 (`:23`), newest first
   (`:57-59`). A sign-in starts at its earliest retained row and was last active at its head's issue
   instant (`:94-97`); the head decides how it ended: live (no end), revoked (the revocation instant and
   the stored reason, reported as it is) or expired (its expiry, `SignInEndReasons.Expired`) (`:105-115`).
   `IsCurrent` marks the sign-in the caller's own `sid` belongs to, found among the heads or by one
   user-scoped primary-key lookup (`:67-87`). Self-service (`AuthSessionIssuer.ListSignInsAsync`,
   `AuthSessionIssuer.cs:238`) and administration (`UserSessionsAdministrationService.GetSignInsAsync`,
   `.../Auth/Administration/UserSessionsAdministrationService.cs:59`) both go through it.
5. **The response.** `SignInSummaryResponse(SignInId, StartedAt, LastActiveAt, IpAddress, UserAgent,
   EndedAt, EndReason, IsCurrent, Kind)`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/SignInSummaryResponse.cs:35-44`).
   `EndReason` takes the values of `SignInEndReasons`: `SignedOut`, `ReuseDetected`,
   `SessionCapExceeded`, `AccountDeleted` and `Expired`
   (`.../Shared/Auth/Responses/SignInEndReasons.cs:11-23`), the first four shared with the session's own
   revocation reasons. `Kind` is an extension point serialized by name
   (`.../Shared/Auth/Responses/SignInHistoryEntryKind.cs:9-10`), so a later entry kind reads as an
   unknown string to an older client rather than as a bare number; besides `SignIn` (`:13`), view-as
   grants now appear in the viewed user's history as `SignInHistoryEntryKind.ViewAs` rows (`:19`,
   "Viewed by support", ended `ViewAsEnded` or `Expired`, `SignInEndReasons.cs:26`), merged by
   `SignInHistory` (`SignInHistory.cs:55-56`) as [ADR-137](137-read-only-view-as-support-access.md)
   decides.
6. **Two endpoints.** `GET auth/my-sign-ins` on `AuthControllerBase`, `[Authorize]` and scoped to the
   caller (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:215-227`),
   and `GET {userId}/sign-ins` on `UsersAdminControllerBase` (`.../Controllers/Administration/UsersAdminControllerBase.cs:104-118`),
   which the class-level `[HasPermission(AdministrationPermissions.ManageUsers)]` gates to `users:manage`
   (`:46`). The admin route prefix is the consumer's (`[Route("Admin/Users")]` in the class example,
   `:22`).
7. **One shared component.** `SignInHistoryTable`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Components/Auth/SignInHistoryTable.razor`) renders the
   list read-only, with the current sign-in marked by a text chip rather than a colour, and the shared
   `/profile/sessions` page shows it below the live devices
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Sessions.razor:1`, `:125`). The
   administrator's client is `IUserAdminUIService<TUserDto>.GetSignInsAsync`; a consumer places the
   component on its own user-detail page.
8. **Reuse is logged.** When a replayed token revokes the family, `RevokeFamilyOnReuseAsync` logs one
   Warning, "Refresh token reuse detected for user {UserId}; {RevokedCount} live sessions revoked"
   (`AuthSessionIssuer.cs:584-587`, called at `:601`). Both reuse paths end in that method, so each event
   logs once (`:590-593`). It carries the user id and the count only, never the client IP or user agent,
   which are personal data on the session row (`:582-583`). The lockout Warning that pairs with it is
   [ADR-029](029-authentication-brute-force-protection.md)'s.

**Consequences.**
- Every host that maps `RefreshSessions` adds one migration: a nullable column and one index, with no
  data rewrite (`MMCA.Common/CHANGELOG.md:11`).
- History depth equals `RefreshSessions:RetentionDays` (default 30,
  `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs:72`): the sweep that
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
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/JwtSettings.cs:66`) writes about 96 rows a
  day. Revisit only if a host cannot take the migration.
- **A failed-attempts table** (2026-11-07): failed sign-ins stay counters in the cache, as
  [ADR-029](029-authentication-brute-force-protection.md) decided; a sign-in history lists sessions
  that were issued, not attempts that failed.

## Revision (2026-11-23)
Re-verified against current source. The storage model, the hashing, the rotation claim, the reuse
rules and grace, lost-response recovery, the cap, the retention sweep and the sign-in history read
as before; what moved is device metadata on the session row, a single-device sign-out endpoint,
the index count, one wrong-file citation and most anchors. Content corrected in place:
1. **A session row records the device a native client reports (1.298.0).** `RefreshSession` gains
   seven `[Pii]` `Device*` members (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:137-162`)
   and a third mutation, `RecordDevice` (`:273`), beside `Revoke` and `Anonymize` (`:30-32`);
   `Anonymize` clears the seven as well (`:343-349`) and a rotation successor copies them
   (`:252-258`). `PUT auth/sessions/current/device`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/AuthControllerBase.cs:286-319`)
   reaches it through `IAuthSessionIssuer.RecordDeviceAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs:330-357`),
   `RefreshSessionSummaryResponse` carries a seventh field, `DeviceMetadata? Device = null`
   (`MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/Responses/RefreshSessionSummaryResponse.cs:28-35`),
   and the mapping adds seven nullable columns (`RefreshSessionModelBuilderExtensions.cs:68-74`).
   The "exactly two ways" and "exactly six fields" statements in the Decision are corrected.
2. **`POST auth/revoke/current` is the everyday sign-out (1.295.0, `MMCA.Common/CHANGELOG.md:404`).**
   It revokes the session the caller's own `sid` names, falls back to every session for a token
   with no `sid`, and answers 204 on an already-revoked or missing session
   (`AuthControllerBase.cs:219-237`). `POST auth/revoke` still signs out everywhere, and its own
   summary now calls it the explicit all-devices action (`:183-188`), so the Decision no longer says
   a sign-out cannot name the device it is called from.
3. **The table carries three indexes, not two.** The body bullet now lists the
   `(UserId, SignInId, CreatedAt)` index the 2026-11-07 amendment added
   (`RefreshSessionModelBuilderExtensions.cs:97-98`, name at `:30`) beside `TokenHash`
   (`:80-82`) and `(UserId, RevokedAt)` (`:86-87`).
4. **The Cosmos citation named the wrong file.** The override that keeps Cosmos off both mapping
   paths is `CosmosDbContext.OnModelCreating`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:119`),
   not a line of `ApplicationDbContext.cs`.
5. The same DI block also registers `RefreshSessionUserDataExportSection` over the session store
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:178`), and the
   sessions page carries 30 localized `Auth.Sessions.*` keys in each of `SharedResource.resx` and
   `SharedResource.es.resx`, not 29.
6. Anchors re-verified against current source: `RefreshSession.cs` (class `:46`, constants
   `:67-79`, `Create` `:184`, hash on the way in `:211`, truncation `:214-215`, `HashToken`
   `:301-305`, `Revoke` `:315` with refusal `:317-323` and link `:327`, `Anonymize` `:339`),
   `AuthSessionIssuer.cs` (class `:54`, options `:57`, `TokenService` `:77`, `IssueAsync` `:86`,
   `RotateAsync` `:124`, `MintForSession` `:164`/`:173`, `SignOutAsync` `:193`,
   `SignOutEverywhereAsync` `:222`, `ListActiveAsync` `:236`, `RevokeSessionAsync` `:293`,
   `RefreshSupersededError` `:376`, `ResolveRotatableSessionAsync` `:398-462`, `OpenSessionAsync`
   `:469-494`, `RotateSessionAsync` `:510`, losing branch `:537-565`, `IsReuseSignal` `:579`,
   `FindRecoverableSuccessorAsync` `:619`, `RevokeFamilyOnReuseAsync` `:666`,
   `EnforceSessionCapAsync` `:705` with the cap read at `:707`, `IssuedSession` `:725`,
   `SessionStampingTokenService` `:737`), `AuthenticationServiceBase.cs` (class `:74`, issuer
   parameter `:79`, `TokenService` `:120`, `RevokeTokenAsync` `:476`, `RevokeAllSessionsAsync`
   `:493`, `RevokeSessionByIdAsync` `:538-542`, `IssueTokensCoreAsync` `:725` (callers `:281`, `:397`), `CreateAccessToken`
   `:798`, `CreateAccessTokenForSession` `:818-819`), `IAuthenticationService.cs` (`:60-63`, `:69`,
   `:74-77`, `:81`), `AuthControllerBase.cs` (`:64`, `:70`, `:87`, `:114`, `:158-161`, `:169`,
   `:175`, `:189-207`, `:250-268`, `:423`), `EFRefreshSessionStore.cs` (class `:34`,
   `GetUnrevokedByUserAsync` `:65`, projections `:221`/`:236`, `FindByIdAsync` `:263`,
   `FindByIdUntrackedAsync` `:277-279`, `TryRotateAsync` `:304`, conditional UPDATE `:321-322`),
   `IRefreshSessionStore.cs` (projections `:93`/`:106`, `FindByIdAsync` `:121`,
   `FindByIdUntrackedAsync` `:141`, `TryRotateAsync` `:177`), `DependencyInjection.cs`
   (`:169-173`, `:182`, `:186`, `:205-212`), `ApplicationDbContext.cs` (gate `:424-427`, remarks
   `:104-113`, call `:575`, `ConfigureRefreshSessions` `:1048-1056`),
   `RefreshSessionModelBuilderExtensions.cs:39`, `TokenService.cs` (`:67`, `:91`, `:108`, `:146`,
   `:185-187`, `:292`, `:314`), `Sessions.razor.cs` (`:110`, `:154`, `:181-186`, `:222`, `:241`),
   `AuthUIService.cs` (`:143`, `:167`, `:286`, `:314`), `CookieSessionRefresher.cs` (`:117`,
   `:122`), `DirectApiTokenRefresher.cs` (`:25`, `:85-87`, `:108`, `:111`), `NavMenu.razor`
   (`:88`, `:91`, `:93`), `DeleteUserHandlerBase.cs:178` and `AuthControllerBaseTests.cs`
   (`:484-488`, `:506`, `:518`). Dated revisions and the 2026-11-07 amendment above keep their
   anchors as written.

## Revision (2026-12-03)
MMCA.Common v1.331.0. No decision changed.

1. **`AuthUIService` no longer refreshes.** Its public refresh method and the `ITokenRefresher`
   constructor parameter are removed (`MMCA.Common/Source/Presentation/MMCA.Common.UI/PublicAPI.Unshipped.txt:10-11`).
   Client renewal is owned by the token storages, which a 401 reaches through `AuthDelegatingHandler`
   (`AuthDelegatingHandler.cs:244`, `:391`), and a storage keeps its pair on a 409 superseded
   (`SecureStoreTokenStorageService.cs:14-22`, `:260-263`). The refresh-race bullet of the Decision is
   restated accordingly, and its `CookieSessionRefresher` and `DirectApiTokenRefresher` anchors are
   refreshed (`CookieSessionRefresher.cs:124-132`; `DirectApiTokenRefresher.cs:26`, `:86-89`, `:120`,
   `:123`).

## Revision (2026-12-06)
Re-verified against current source (MMCA.Common v1.331.0). The storage model, the hashing, the
rotation claim, the reuse rules and grace, lost-response recovery, the cap and the sign-in history
read as before; what moved is the index count, how the table is mapped, the retention sweep's
delete, the store contract's defaults, a token-only sign-out scope and most anchors. Content
corrected in place:
1. **Five indexes, not three.** Beside `TokenHash`, `(UserId, RevokedAt)` and
   `(UserId, SignInId, CreatedAt)`, the mapping declares `IX_RefreshSessions_ExpiresAt` and
   `IX_RefreshSessions_RevokedAt`, one per leg of the retention sweep's predicate
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/RefreshSessionModelBuilderExtensions.cs:118-122`,
   names `:35`, `:38`, rationale `:111-117`), pinned by `RefreshSessionModelBuilderExtensionsTests.cs:173-175`.
   The index bullet and the "refresh path writes more" trade-off are corrected; the 2026-11-07
   amendment's "one index" and the 2026-11-23 Revision's "three indexes" stay as written.
2. **The mapping arrives through a model contributor.** `ApplicationDbContext` carries no
   session-specific code. `RefreshSessionModelContributor` (`RefreshSessionModelBuilderExtensions.cs:140-152`,
   the unchanged two-part gate at `:146-148`) is registered at `DependencyInjection.cs:196-197` and run
   by `ApplicationDbContext.ApplyModelContributors` (`ApplicationDbContext.cs:669`, `:678-685`), as
   [ADR-148](148-model-contributors-for-optional-framework-tables.md) decides; design time adds the
   same contributor over the physical source name (`DesignTimeDbContextHelper.cs:191`, `:196-197`).
   The opt-in mapping and design-time bullets, the "two gates" trade-off and the ADR-006 entry in
   Related are restated.
3. **The store's claim and re-read have no default body.** `FindByIdUntrackedAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IRefreshSessionStore.cs:161`) and
   `TryRotateAsync` (`:198-202`) are abstract, so every store implements both; the contract says a
   revoke on a tracked copy plus a save is not a claim (`:183-186`). A null re-read still gets the
   family revoke (`:154-155`; `AuthSessionIssuer.cs:584-589`).
4. **The retention sweep deletes in batches under a cycle lock.** `RefreshSessionCleanupService`
   purges through `BatchedDelete.DeleteAsync`, ordered by `Id` (`RefreshSessionCleanupService.cs:137-147`),
   under `CycleLock` (`:72`), which confines a cycle to one replica only when the registered lock is
   Redis-backed (`DependencyInjection.Caching.cs:118-131`), with its two disabled checks in `IsEnabled` (`:84-104`); the store and
   the sweep share `FrameworkTableTargets.ResolveHome` (`EFRefreshSessionStore.cs:379-380`,
   `RefreshSessionCleanupService.cs:155-156`).
5. **A token-only sign-out scope.** The anonymous `POST auth/session/end` (1.331.0,
   `MMCA.Common/CHANGELOG.md:175`; `AuthControllerBase.cs:202-216`) calls
   `IAuthSessionIssuer.SignOutByRefreshTokenAsync` (`AuthSessionIssuer.cs:222-244`), which revokes only
   the live session the token names and never falls back to every session (`:234-243`).
   `AuthUIService.LogoutAsync` posts `auth/view-as/end` instead of `auth/revoke/current` under a
   view-as token (`AuthUIService.cs:115-122`).
6. **Two untracked entity reads, not one.** The store's remarks name `FindByIdUntrackedAsync` and
   `GetRecentSignInsAsync` (`EFRefreshSessionStore.cs:25-32`), and list a third scalar projection,
   `QueryUserIdsWithLiveSessions` (`IRefreshSessionStore.cs:116`, `EFRefreshSessionStore.cs:244`).
7. **The decorator also stamps `auth_time`** (`AuthSessionIssuer.cs:754-760`), and the reuse sweep
   counts each event on `mmca.auth.refresh_reuse` (`:699`). The sessions page's sign-out-everywhere
   runs through `SignOutNavigator.SignOutAsync`, which also redirects (`Sessions.razor.cs:246`).
8. Anchors re-verified against current source: `RefreshSession.cs` (class `:48`, `TokenHashLength`
   `:51`, widths `:54`/`:57`, `DeviceFieldMaxLength` `:66`, reasons `:69-81`, `[Pii]` `:124`/`:131`,
   `Device*` from `:139`, `Create` `:186`, `CreateSuccessor` `:235`, `RecordDevice` `:275`,
   `HashToken` `:303`, `Revoke` `:317`, `Anonymize` `:341`), `RefreshSessionRevocation.cs:92`,
   `AuthSessionIssuer.cs` (`SignOutEverywhereAsync` `:247`, `ListActiveAsync` `:261`,
   `RevokeSessionAsync` `:318`, `RecordDeviceAsync` `:355`, errors `:384-405`,
   `ResolveRotatableSessionAsync` `:423-487`, `OpenSessionAsync` `:494-519`, `RotateSessionAsync`
   `:535`, losing branch `:562-590`, `IsReuseSignal` `:604`, `FindRecoverableSuccessorAsync` `:644`,
   `RevokeFamilyOnReuseAsync` `:692`, `EnforceSessionCapAsync` `:732` with the cap read at `:734`,
   `IssuedSession` `:752`, `SessionStampingTokenService` `:766`), `AuthenticationServiceBase.cs`
   (class `:78`, issuer `:83`, `TokenService` `:126`, `RevokeTokenAsync` `:474`,
   `RevokeAllSessionsAsync` `:491`, `RevokeSessionByIdAsync` `:536-540`, `IssueTokensCoreAsync` `:740`,
   `CreateAccessToken` `:806`, `CreateAccessTokenForSession` `:826`), `IAuthenticationService.cs`
   (`:71`, `:84`), `AuthControllerBase.cs` (`:65`, `:71`, `:88`, `:115`, `:158-163`, `:170`, `:176`,
   `:224-242`, `:254-272`, `:285`, `:321`, `:458`), `EFRefreshSessionStore.cs` (class `:35`,
   ordering `:71-72`, projections `:223`/`:265`, `FindByIdAsync` `:292-297`, `FindByIdUntrackedAsync`
   `:306-309`, `TryRotateAsync` `:333`, conditional UPDATE `:349-357`), `IRefreshSessionStore.cs`
   (projections `:98`/`:127`, `FindByIdAsync` `:142`), `DependencyInjection.cs` (`:187-191`, `:202`,
   `:206`, `:210`, `:241-244`), `RefreshSessionModelBuilderExtensions.cs:50`, `TokenService.cs`
   (`:69-70`, `:98`, `:113`, `:151`, `:190-192`, `:296`, `:307-310`), `ClaimsPrincipalExtensions.cs`
   (`:27-29`, `:36-44`, `:172-176`), `DesignTimeDbContextHelper.cs` (`:64`, `:86`, `:107`,
   `:134-135`, `:154-158`), `RefreshSessionSettings.cs:98-99`, `CookieSessionRefresher.cs`
   (`:126-129`, `:131-134`), `UserSessionsAdministrationService.cs:46`, `AuthUIService.cs` (`:98-133`,
   `:206`, `:305`, `:333`), `Sessions.razor.cs` (`:29`, `:111`, `:155`, `:182-187`, `:216`, `:223`),
   and the test anchors in `AuthenticationServiceBaseTests.cs`, `RefreshSessionManagementTests.cs`,
   `ClaimsPrincipalExtensionsTests.cs:13`, `AuthControllerBaseTests.cs` (`:498-502`, `:516`, `:528`)
   and `SessionsTests.cs`. Dated revisions and the 2026-11-07 amendment above keep their anchors as
   written.

## Revision (2026-12-08)
Re-verified against current source. The storage model, rotation, reuse rules, sign-out scopes,
retention sweep and model contributor read as before; what moved is that `AuthenticationServiceBase`
and `ApplicationDbContext` are now split across partial files (MMCA.Common v1.340.0), which re-homes
most of their anchors, plus two statements that no longer held. Content corrected in place:
1. **Every sign-in path issues through one helper, not two.** Beside login
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs:151`) and
   registration (`AuthenticationServiceBase.Registration.cs:116`), `SignInVerifiedEmailOwnerAsync` and
   `SignInWithPasskeyAsync` (`AuthenticationServiceBase.AlternateSignIn.cs:69`, `:111`) and the
   protected `IssueTokensAsync` (`AuthenticationServiceBase.Sessions.cs:210`) call the private
   `IssueTokensCoreAsync` (`:223`), which calls `IssueAsync` (`:235`). The session-ordering bullet is
   restated.
2. **Account erasure always revokes and anonymizes sessions.** `DeleteUserHandlerBase` takes
   `IRefreshSessionStore` as a required constructor parameter
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs:99`,
   documented "Required ... a subclass cannot skip it" at `:72-78`); only `TimeProvider` is optional
   (`:102`). The call is at `:176-178`. The ADR-047 entry in Related is corrected; the 2026-10-21
   Status sentence ("when the host passes the session store") and that Revision's "optional" wording
   stay as written and no longer describe current behavior.
3. **The model contributors run in two phases.** `ApplyModelContributors` lives in the partial
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:182-189`
   and runs from `OnModelCreating` before the entity passes (`:156`) and after them (`:173`); refresh
   sessions are an after-phase table (`:171-172`). The opt-in mapping bullet is restated; the
   2026-12-06 Revision's item 2 keeps its anchors as written.
4. Anchors re-verified against current source: `AuthenticationServiceBase.cs` (class `:70`, issuer
   `:75`, base and issuer split `:43-46`, sid opt-out doc `:113-115`, `TokenService` `:118`,
   `CreateAccessToken` `:151`), `AuthenticationServiceBase.Sessions.cs` (`RevokeTokenAsync` `:94`
   with `SignOutAsync` `:105`, `RevokeAllSessionsAsync` `:111` with `SignOutEverywhereAsync` `:121`,
   `RevokeSessionByIdAsync` `:156-160`, `CreateAccessTokenForSession` `:261`), ADR-029 checks
   (`AuthenticationServiceBase.Login.cs:45-53`, `AuthenticationServiceBase.Registration.cs:40-45`),
   `DependencyInjection.cs` (options and store `:193-197`, contributor `:202-203`, export section
   `:208`, issuer `:212`, administration service `:216`, sweep reasoning `:243-246`, gate `:247-250`),
   `ApplicationDbContext.cs:53-68`, `EFRefreshSessionStore.cs` (class `:35`, `GetRecentSignInsAsync`
   `:97`/`:104`, projections `:223`/`:265`, `FindByIdAsync` `:292`, `FindByIdUntrackedAsync` `:306`,
   `TryRotateAsync` `:333`, `ResolveHome` `:379-380`) and the `AuthControllerBase.cs` routes
   (`session/end` `:202`, `revoke` `:224`, `revoke/current` `:254`, `my-sessions` `:285`,
   `sessions/current/device` `:321`, `revoke/{sessionId}` `:458`). Test, `CHANGELOG.md` and client-side
   anchors were not re-checked in this pass.

## Revision (2026-12-18)
Re-verified against current source. No decision, default or behavior of the session model changed;
what moved is one statement about the shape of `IAuthUser` and a handful of anchors. Content corrected
in place:
1. **`IAuthUser` is no longer password material only.** Beside `PasswordHash` and `PasswordSalt`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs:19`, `:22`) it declares
   `bool IsServiceAccount => false` (`:32`), the flag for the account behind a machine client
   ([ADR-140](140-machine-clients-oauth-client-credentials.md)). The default body means an app without
   machine clients implements nothing, and the sign-in workflow refuses a flagged account
   (`AuthenticationServiceBase.Login.cs:181`, `AuthenticationServiceBase.Sessions.cs:229`,
   `AuthenticationServiceBase.AlternateSignIn.cs:50`, `:96`). The refresh-token members stay absent
   (`IAuthUser.cs:9-14`). The breaking-change trade-off is restated.
2. Anchors re-verified against current source: `ApplicationDbContext.Model.cs` (after-phase call `:180`,
   `ApplyModelContributors` `:189-196`), `Routes.razor` (`AppAssembly` `:11`, `AdditionalAssemblies`
   `:12`) and `NavMenu.razor` (link `:91`, setting comment `:86`, gate `:89`). The live sections cite
   `MMCA.Common/CHANGELOG.md` by version, because every release shifts its lines (today 1.295.0 is at
   `:1193`, 1.298.0 at `:1143` and 1.331.0 at `:352`), and cite ADR-050's trade-off by name. Dated
   revisions and the 2026-11-07 amendment above keep their anchors as written.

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
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AccessTokenContext.cs:20`) and returns
   `MintAccessToken(user, role, context, additionalClaims)`. The armed wrapper, its fields,
   `CreateAccessTokenForSession`, `MintForSession` and the base's `TokenService` property are removed.
2. **The display name has its own hook.** `GetDisplayNameAsync` is abstract and may query the store.
3. **`IAuthSessionIssuer.IssueAsync` hands its callback the sign-in instant** beside the session id
   (`.../Auth/Sessions/IAuthSessionIssuer.cs:48`). A caller that uses the issuer directly builds the
   context from both. The issuer's own `TokenService` stays, because under multi-tenancy it adds the
   tenant claim.

A class derived from `AuthenticationServiceBase` implements the two hooks and drops any field that held
the name (`MMCA.Common/UPGRADING.md`, 1.353.0). ADC and Store have both done so.

## Related
[ADR-050](050-jwt-refresh-token-rotation.md) (the single-column model this record replaces, and the
source of the rotation and reuse-detection policy it keeps),
[ADR-004](004-authentication-dual-fetch.md) (the stateless RS256 access token this flow reissues, and
the JWKS document the new `kid` header points into),
[ADR-006](006-database-per-service.md) (one sealed context class per engine, which is why the mapping
gate lives in a model contributor the base context runs rather than in a consumer subclass),
[ADR-029](029-authentication-brute-force-protection.md) (the lockout and rate-limit checks that run
before a session is ever opened, in the same shared workflow,
`AuthenticationServiceBase.Login.cs:45-53` for login and `AuthenticationServiceBase.Registration.cs:40-45`
for registration),
[ADR-047](047-soft-deleted-user-session-revocation.md) (the middleware that bounds the access token's
revocation gap; a soft-deleted user's sessions stop refreshing because the refresh flow re-fetches
through the same query filter; the delete handler, which requires the session store, also revokes
them as `AccountDeleted` and anonymizes every row in the erasure's own save,
`.../Application/Users/UseCases/DeleteUser/DeleteUserHandlerBase.cs:176`),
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
