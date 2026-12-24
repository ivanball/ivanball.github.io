# Refresh tokens that rotate per device, and reuse detection that makes theft self-limiting

> Series: MMCA.Common · Article #27 (deep-dive) · Pillar P2 · Group G08 · Rubric §11 · ADR-097 ·
> Status: grounded in `Website/docs-src/adr/097-multi-device-refresh-sessions.md`,
> `MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`,
> `MMCA.Common.Application/Auth/RefreshSessionSettings.cs`,
> `MMCA.Common.Application/Auth/AuthenticationServiceBase.cs` (and its `.Sessions.cs` partial),
> `MMCA.Common.Domain/Auth/RefreshSession.cs`, and
> `MMCA.Common.Infrastructure/Auth/TokenService.cs`. No em dashes.

**Subtitle:** A stateless JWT you cannot revoke has to be short-lived, which forces a refresh token,
which is a long-lived bearer credential that can be stolen and replayed. Here is the hashed, per-device,
rotate-on-every-use model that turns a captured refresh token into a session that ends itself.

---

You sign in and the server hands you a JWT access token. Every service validates it by signature and
expiry with no database lookup, which is exactly why it is fast, and exactly why you cannot revoke it. A
stateless token is valid until its `exp` passes, full stop. So you keep the lifetime short to bound the
damage of a leak.

Short-lived access tokens are unusable on their own: nobody wants to re-enter a password every fifteen
minutes. The standard answer is a refresh token, a second credential the client presents to mint a fresh
access token without a password. And there is the catch. A refresh token is long-lived by definition, it is
a bearer credential (whoever holds it can use it), and if it is captured it can be replayed for its whole
lifetime. You have traded a fifteen-minute exposure window for a seven-day one.

The naive fixes make it worse. A refresh token that never changes is a static long-lived secret sitting in
client storage. A refresh token that is checked but not rotated lets a thief and the legitimate user both
refresh from the same secret indefinitely, and nothing ever notices. A refresh token kept in plaintext hands
every signed-in account to anything that can read the database. What you actually want is a refresh token
that changes on every use, is stored as a digest you cannot present, and a server that treats a spent one as
evidence.

## Why it matters

The two credentials pull in opposite directions, and you cannot collapse them. The access token wants to be
stateless (no lookup on the hot path) which means it cannot be revoked before it expires, which means it
must be short. The refresh token wants to be long-lived (a usable session) which means it is exactly the
kind of durable secret an attacker wants to steal.

So the design question is not "how do I avoid a refresh token" (you cannot) but "how do I make a stolen
refresh token fail fast." The property to aim for is detectability: if a captured token is ever used
alongside the real client, the server should be able to tell that two parties are refreshing from the same
lineage, and end the session for both rather than let the theft run quietly to the token's natural expiry.

That is what rotation plus reuse detection buys, and MMCA.Common decides it once so every consuming Identity
module inherits the same answer instead of re-litigating it per app.

## The MMCA answer: one hashed session per device, rotated on every use

The workflow is split in two, and the split is the first design decision. `AuthenticationServiceBase<TUser>`
(`AuthenticationServiceBase.cs:70`) decides who is signed in: credentials, lockout, the app's gates.
`IAuthSessionIssuer` (`IAuthSessionIssuer.cs:27`) decides what they are handed: the multi-device refresh
sessions, rotation, reuse detection, the per-user cap and the session claims on the access token, "so this
workflow never touches a session row" (`AuthenticationServiceBase.cs:43-46`). The framework's implementation
is the sealed `AuthSessionIssuer` (`AuthSessionIssuer.cs:54`), registered scoped by `AddInfrastructure`
(`MMCA.Common.Infrastructure/DependencyInjection.cs:212`). Both apps' Identity modules subclass the base,
hand it the issuer, and change nothing about the token logic. Here is the model, piece by piece.

**The access token is stateless; the refresh side is one row per signed-in device.** The access token is a
signed JWT whose `exp` comes from `JwtSettings.AccessTokenExpirationMinutes` (default 15 minutes,
`JwtSettings.cs:97`), written by `TokenService.GenerateAccessToken` (`TokenService.cs:113`, expiry stamped at
`:183`). The refresh side is `RefreshSession`, a sealed framework class kept as a flat bookkeeping record,
with one row per signed-in device (`RefreshSession.cs:48`): the user id, a token hash, an issue instant, an
expiry, and revocation bookkeeping (`:87,90,93,96,99,105,108`). Refresh tokens are deliberately absent from the
credential contract the user aggregate exposes to the workflow: `IAuthUser` carries password material and a
service-account flag only (`IAuthUser.cs:10-12,19,22,32`). A user holds as many live sessions as they have
signed-in devices, bounded by a per-user cap (`AuthSessionIssuer.cs:19-20,31-32`). Every access token
the workflow mints names the session behind it in a `sid` claim. The app's `CreateAccessToken` hook is handed an
`AccessTokenContext` and passes it to the base's `MintAccessToken`, which adds the context's claims beside the
app's own (`AuthenticationServiceBase.Sessions.cs:252-267`; `AccessTokenContext.cs:30-50`, `sid` at `:34`), so
the app's claim code never has to build the claim.

**The stored value is a digest, not the token.** `TokenService.GenerateRefreshToken` draws 64 bytes from
`RandomNumberGenerator.GetBytes` and base64-encodes them (`TokenService.cs:190,192,193`). That plaintext
lives only in the response that hands it to the client. What the store keeps is `RefreshSession.TokenHash`,
an unsalted hex SHA-256 digest of the token's UTF-8 bytes (`RefreshSession.cs:90,303-306`), exactly 64
characters wide (`:51`). The digest is deterministic on purpose, because lookup is by hash: a presented
token finds its row through `FindByTokenHashAsync(RefreshSession.HashToken(token))`
(`AuthSessionIssuer.cs:434-436`). A database read therefore yields digests, and a digest is not something
you can present.

**Issuing opens a session; refreshing rotates one.** Login (`AuthenticationServiceBase.Login.cs:30`, issuing
at `:151`) and registration (`AuthenticationServiceBase.Registration.cs:20`, issuing at `:116`) both route
through `IssueTokensCoreAsync` (`AuthenticationServiceBase.Sessions.cs:223`), which hands the user to
`IAuthSessionIssuer.IssueAsync` (`:235`). The issuer opens a fresh session
(`AuthSessionIssuer.cs:86`, opened at `:99`, body `OpenSessionAsync` at `:494`) before the access token is
minted, because the token carries the session's id, then saves it (`:105`) and returns the token pair
(`:112-115`). Refresh runs its own path. `RefreshTokenAsync` (`AuthenticationServiceBase.Sessions.cs:19`) calls
`RotateAsync` (`:78`; `AuthSessionIssuer.cs:124`), which resolves the presented token to its session
(`ResolveRotatableSessionAsync`, called at `:135`, body `:423`) and then rotates it (`RotateSessionAsync`,
called at `:143`, body `:535`). Rotation mints a successor session that continues the presented one's sign-in
(`CreateSuccessor`, `:546-551`; `SignInId`, `RefreshSession.cs:117`) and claims the presented row through
`IRefreshSessionStore.TryRotateAsync` (`AuthSessionIssuer.cs:558-560`), which revokes it with reason `Rotated`
and links it to that successor via `ReplacedByTokenHash` (`EFRefreshSessionStore.cs:350-355`;
`RefreshSession.cs:69,105`). The successor is a new row with a new id, so the access token handed back carries
a new `sid` too (`AuthSessionIssuer.cs:150-156`). The consequence is the important part: the instant a
successor is issued, the token that bought it is spent, and the rotated row it leaves behind is precisely
what makes a replay visible. One carve-out keeps ordinary concurrency from reading as theft: a spent token
that comes back within a few seconds of its rotation (`RefreshSessions:ReuseGraceSeconds`, default 10, range
0-300, `RefreshSessionSettings.cs:98-99`) is treated as a race, not a replay.

**Refresh binds to the same principal through the expired access token.** `RefreshTokenAsync` requires the
client to present the just-expired access token alongside the refresh token, and runs it through
`TokenService.GetPrincipalFromExpiredToken` (`AuthenticationServiceBase.Sessions.cs:33`). That method
validates issuer, audience, signing key, and the pinned algorithm, and skips only the lifetime check
(`TokenService.cs:210,218,220,221,222,224`, with the algorithm re-checked against the header at `:234`).
An unsigned, wrong-audience, or algorithm-swapped token yields no principal and the refresh fails
(`AuthenticationServiceBase.Sessions.cs:34-38`). The user id rides the standard `sub` claim
(`TokenService.cs:151`), read at `AuthenticationServiceBase.Sessions.cs:43` and used to load the account at
`:50`. A second factor the user already verified rides across the rotation too: the `mfa` claim is read off
the signature-validated presented token and stamped on the successor (`:64-69`). The sign-in instant rides
it the same way and unchanged, as `auth_time` (`:71-74`), so a refresh never makes a session look freshly
signed in; both travel in the successor's `AccessTokenContext` (`:82`; `AccessTokenContext.cs:36-47`).

**Five outcomes, two answers, and one opt-in recovery.** `ResolveRotatableSessionAsync`
(`AuthSessionIssuer.cs:423`) is the reuse-detection step, and it separates cases that mostly look identical
from outside. A blank token, an unknown hash, or one belonging to another account says nothing about a live
session and fails alone (`:429-432`, `:438-441`): revoking the family on it would let anyone holding one of
this user's expired access tokens sign them out everywhere by posting a random string. A **revoked** row
splits by why it died (`IsReuseSignal`, `:604-614`). A row that was signed out, evicted by the session cap, or
already swept by an earlier reuse event only lost its session, which is not a new theft signal, so that
request fails alone and the user's other devices keep working (`:445-452`). A swept row is dead by
construction, and revoking the family again would buy no containment, only another sign-out for each stale
device. A row that was rotated away (it carries a successor hash) has come back, and what that means depends
on when. Rotated less than `ReuseGraceSeconds` ago, it is a race between sibling requests (another tab, or
one browser served by two replicas), answered `409 Conflict` with `Auth.RefreshSuperseded` and nothing
revoked (`:454-459`; `IsWithinRotationGrace` at `:624-632`). Rotated longer ago, it is the BR-206 reuse
signal, so every live session the user holds is revoked with reason `ReuseDetected` and one Warning is logged
(`RevokeFamilyOnReuseAsync`, called at `:479`, body `:692-700`; `RefreshSession.cs:75`). One opt-in branch
sits between the grace and that revoke. With `RefreshSessions:LostResponseRecoveryMinutes` above zero
(default 0, so off; range 0-1440, `RefreshSessionSettings.cs:122-123`), a row revoked as `Rotated` inside
that window whose successor belongs to the same user and is still live (so nobody ever presented it) reads as
a client that never received the rotation's response: the successor is rotated in its place through the
normal claim, with a Warning logged (`FindRecoverableSuccessorAsync`, called at `:461-470`, body `:644-668`),
and a successor a sibling request recovered within the grace answers the same 409 (`:472-477`, `:665-667`).
Only the `Rotated` reason qualifies for the grace, a revocation stamped slightly ahead of the local clock
(another replica's) counts as inside it, and a grace of `0` turns it off (`:619-622,628-631`). Any other or
missing reason counts as reuse, `AccountDeleted` included (the reason account erasure writes,
`RefreshSession.cs:81`, `RefreshSessionRevocation.cs:89`), the conservative answer for a row the code does
not recognize (`AuthSessionIssuer.cs:601-602,611-613`). An **expired** row
is an ordinary end of life, so that device re-authenticates and the rest are untouched (`:484-486`). Four of
the five outcomes answer with the same `Auth.InvalidRefreshToken` error (`:390-394`), so an unknown token, an
expired one and a replayed one look identical to the caller and the distinction lives in what happens behind
it. The race is the one deliberate exception: `Auth.RefreshSuperseded` (`:401-405`) tells the client its
session is intact and to retry with the token the winning request received.

**A simultaneous refresh is a race first, and a replay only past the grace.** Two requests presenting the
same still-live token both read an un-revoked row, so the store arbitrates rather than memory:
`TryRotateAsync` (`EFRefreshSessionStore.cs:333`) is a conditional update on `RevokedAt IS NULL` (`:350`),
and only one request claims the row. The loser's tracked copy was read before that claim and still shows the
row live, so it re-reads the row untracked, as the database holds it now (`AuthSessionIssuer.cs:568-570`),
and branches the way the lookup path does. A row that a sign-out, a cap eviction or a reuse sweep reached
first fails that request alone (`:571-577`). A row the winning request rotated inside the grace answers 409
with nothing revoked (`:579-582`). A row rotated longer ago than the grace, or unreadable, is
indistinguishable from a replay and gets the replay answer: the whole live family is revoked (`:584-589`).

**The expiry slides on every rotation.** Every session is stamped with its issue instant plus
`RefreshTokenLifetime`, both when one is opened (`AuthSessionIssuer.cs:506`) and when a successor is minted
(`:549`). That property reads `TokenService.RefreshTokenLifetime` (`TokenService.cs:200`), derived from
`JwtSettings.RefreshTokenExpirationDays` (`JwtSettings.cs:104`, default 7 days). A device that refreshes at
least once inside each window stays signed in indefinitely; re-authentication is required only after a full
lifetime passes with no successful refresh, or after a revocation. Both configured lifetimes must be at
least 1 (`[Range(1, int.MaxValue)]`, `JwtSettings.cs:96,103`), and `AddCommonAuthentication` binds the
settings with `ValidateDataAnnotations().ValidateOnStart()`
(`MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:144-147`), so a zero or
negative value fails host startup rather than every sign-in. The issuer still guards itself against an
`ITokenService` that reports a non-positive lifetime: it falls back to the seven-day BR-205 default for the
refresh side (`AuthSessionIssuer.cs:82-83`) and to fifteen minutes for the access side (`:79-80`), and that
second fallback sets only the expiry the response reports (`:115`, `:156`), never the JWT's own `exp`.

**A per-user cap bounds the family.** `RefreshSessionSettings.MaxActiveSessionsPerUser` binds
`RefreshSessions:MaxActiveSessionsPerUser`, default 10, range 1-1000 (`RefreshSessionSettings.cs:34-35`),
validated at startup (`MMCA.Common.Infrastructure/DependencyInjection.cs:193-196`). Opening one session past
the cap revokes the user's oldest live session with reason `SessionCapExceeded` rather than refusing the
sign-in (`EnforceSessionCapAsync` at `AuthSessionIssuer.cs:732`, eviction loop `:741-744`, constant
`ReasonSessionCap` at `RefreshSession.cs:78`). Expired-but-unrevoked rows authenticate nobody and do not
count against the cap; they age out with the framework's retention sweep, `RefreshSessionCleanupService`
over the `RefreshSessions:RetentionDays` window (default 30, `RefreshSessionSettings.cs:71-72`), which the
host runs once `RefreshSessions:Enabled` is set (`DependencyInjection.cs:247-250`).

**Explicit revocation names one device or takes them all.** `RevokeTokenAsync`
(`AuthenticationServiceBase.Sessions.cs:94`) hands an optional refresh token to `SignOutAsync`
(`AuthSessionIssuer.cs:193`). A live session belonging to that user is revoked alone with reason
`SignedOut`, which is the sign-out-this-device path (`:207-214`). Anything else (an unknown token, another
account's token, an already-revoked row) leaves the caller unidentifiable, so the request degrades to
revoking every live session the user holds rather than reporting success for a revocation that reached
nothing (`:217`). Beside it sit a deliberate sign-out-everywhere (`RevokeAllSessionsAsync`,
`AuthenticationServiceBase.Sessions.cs:111`, into `SignOutEverywhereAsync`, `AuthSessionIssuer.cs:247`), a
device list (`GetSessionsAsync` `:128`, `ListActiveAsync` `:261`), and a revoke-by-session-id
(`RevokeSessionByIdAsync` `:156`, `RevokeSessionAsync` `:318`) whose ownership check is the store query
itself, so another account's session id and one that never existed both answer `NotFound` (`:323-331`).

```csharp
// AuthSessionIssuer.ResolveRotatableSessionAsync: five outcomes, two answers, one opt-in recovery
// (shape, not byte-for-byte).
if (string.IsNullOrWhiteSpace(refreshToken))
{
    return Failure(InvalidRefreshTokenError());
}

var session = await refreshSessions.FindByTokenHashAsync(RefreshSession.HashToken(refreshToken), ct);
if (session is null || !session.UserId.Equals(userId))
{
    return Failure(InvalidRefreshTokenError());     // says nothing about a live session: fail alone
}

if (session.IsRevoked)
{
    if (!IsReuseSignal(session))
    {
        return Failure(InvalidRefreshTokenError()); // signed out, cap-evicted or reuse-swept: this device alone
    }

    if (IsWithinRotationGrace(session, now))
    {
        return Failure(RefreshSupersededError());   // 409: a sibling rotated it a moment ago, nothing revoked
    }

    var (recovered, superseded) = await FindRecoverableSuccessorAsync(session, now, ct);
    if (recovered is not null)
    {
        return Success(recovered);                  // opt-in: the response was lost, rotate the unused successor
    }

    if (superseded)
    {
        return Failure(RefreshSupersededError());   // a sibling recovered that successor a moment ago
    }

    await RevokeFamilyOnReuseAsync(userId, now, ct); // BR-206: revoke every live session, save, log a Warning
    return Failure(InvalidRefreshTokenError());
}

return session.ExpiresAt <= now                     // an ordinary end of life: this device alone
    ? Failure(InvalidRefreshTokenError())
    : Success(session);

// IsReuseSignal: rotated (a successor hash), or any reason other than SignedOut / SessionCapExceeded / ReuseDetected.
static bool IsReuseSignal(RefreshSession s) =>
    s.ReplacedByTokenHash is not null
    || s.ReasonRevoked is not (RefreshSession.ReasonSignedOut
        or RefreshSession.ReasonSessionCap
        or RefreshSession.ReasonReuseDetected);

// IsWithinRotationGrace: only a Rotated row, revoked less than ReuseGraceSeconds ago (0 turns it off).
bool IsWithinRotationGrace(RefreshSession s, DateTime now) =>
    grace > TimeSpan.Zero
    && s.ReasonRevoked == RefreshSession.ReasonRotated
    && s.RevokedAt is { } revokedAt
    && now - revokedAt < grace;

// RotateSessionAsync: the store, not memory, decides which request owns the rotation.
var refreshToken = tokenService.GenerateRefreshToken();
var successor = session.CreateSuccessor(refreshToken, now, now.Add(RefreshTokenLifetime), ipAddress, userAgent);
if (!await refreshSessions.TryRotateAsync(session, successor.Value!, now, ct))
{
    var current = await refreshSessions.FindByIdUntrackedAsync(session.Id, ct); // the row as stored now
    if (current is not null && !IsReuseSignal(current))
    {
        return Failure(InvalidRefreshTokenError()); // lost to a sign-out, cap eviction or reuse sweep: this device alone
    }

    if (current is not null && IsWithinRotationGrace(current, now))
    {
        return Failure(RefreshSupersededError());   // lost to a sibling inside the grace: 409, nothing revoked
    }

    await RevokeFamilyOnReuseAsync(userId, now, ct);
    return Failure(InvalidRefreshTokenError());     // past the grace, or unreadable: the replay answer
}
```

## Both apps inherit it; the OAuth path opens the same session

The rotation, reuse detection, session cap, and lifetime logic are identical in ADC and Store because
neither one owns a copy. ADC's `AuthenticationService` (`AuthenticationService.cs:54`) and Store's
(`AuthenticationService.cs:27`) each take an `IAuthSessionIssuer` (ADC `:59`, Store `:32`) and forward it into
the base constructor (ADC `:68`, Store `:39`); the token lifetimes and the cap are configuration (the `Jwt`
and `RefreshSessions` sections), not constructor arguments (ADC `:49-50`). What the subclasses supply is
app-specific hooks: the claim set (ADC's `speaker_id`, Store's `customer_id`), the deactivated-account
gates, the registration side effect. They mint through the base's `MintAccessToken` (ADC `:229-230`, Store
`:109-110`), and the base exposes no token service, so a hook that mints there cannot leave the session claims
out (`AuthenticationServiceBase.Sessions.cs:242-246`). The security-relevant token workflow is not in either
subclass.

That single-source property is what makes ADC's external OAuth login (ADR-036) fall in line for free. The
external-login body (`ExternalLoginCoreAsync`, ADC `AuthenticationService.cs:296`) ends by calling the shared
`IssueTokensAsync` (`:399`), which runs the second-factor challenge an external sign-in owes
(`AuthenticationServiceBase.Sessions.cs:196-208`) and then reaches the same `IAuthSessionIssuer.IssueAsync`
call a password sign-in reaches (`:210`, `:235`). A federated sign-in therefore opens a refresh session hashed at
rest, counted against the same per-user cap, rotated through the same chain. A user who signed in with
Google gets the same guarantees as one who typed a password, because both go through the same issuer.

## Trade-offs, honestly

This model is a deliberate set of choices, and ADR-097 names the edges rather than hiding them.

- **Every device is its own row, so sign-ins grow a table.** A session is a device fact rather than an
  account fact, which is the point: signing in on a second device leaves the first signed in
  (`AuthSessionIssuer.cs:19-20`). The cost is unbounded growth without two guards, and both are there: a
  per-user cap that evicts the oldest live session (`:732,741-744`) and a retention sweep that hard-deletes
  dead rows after `RetentionDays` (`RefreshSessionSettings.cs:54-58`). A revoked row survives that window
  because it is the evidence the reuse check reads; once it is swept, the same replay reads as an unknown
  token and fails alone. The thirty-day default sits well past the seven-day token lifetime, so a token still
  capable of being replayed always has its row, and lowering the window below that lifetime gives the
  guarantee up (`:60-66`).
- **Reuse detection is aggressive, past a short grace.** Two browser tabs refreshing at nearly the same
  instant present the same token. Inside `ReuseGraceSeconds` (default 10, `RefreshSessionSettings.cs:98-99`)
  the second request is answered 409 and retries, whether it lands on the rotated row or loses the
  `TryRotateAsync` claim (`AuthSessionIssuer.cs:454-459`, `:579-582`). The grace cuts both ways: a stolen token
  replayed within that window of a legitimate rotation gets the same 409 instead of revoking the family,
  because the two cannot be told apart there (`RefreshSessionSettings.cs:89-96`). Past the window a benign
  race is again indistinguishable from theft and still revokes the family (`AuthSessionIssuer.cs:479`,
  `:584-589`), while a row already flagged as reuse fails that request alone, without revoking the family
  again, however recent (`RefreshSessionSettings.cs:93-94`). A grace of `0` fails closed on every rotated
  token that comes back.
- **Lost-response recovery trades a refresh of delay for fewer false sign-outs.** It is off by default. With
  `LostResponseRecoveryMinutes` set, a thief replaying a stolen token while the legitimate client is idle
  inside the window is handed a session; the legitimate client's next refresh then presents a successor that
  was rotated away, which is reuse, and the whole family (thief included) is revoked. Detection is delayed by
  one refresh, never lost, and a successor that was already used is never recovered
  (`RefreshSessionSettings.cs:114-120`).
- **Only a rotated token is evidence.** A token from a device that was signed out, cap-evicted, or already
  swept by an earlier reuse event fails alone
  (`:445-452`, and `:571-577` when it loses the rotation claim), so an ordinary sign-out never ends the user's
  other sessions. The flip side is that a thief replaying a token whose device was already signed out triggers
  nothing beyond that one rejection; the family-wide response is reserved for the case that proves two parties
  held the same lineage.
- **The refresh path is server-side write state.** Unlike the fully stateless access token, every issue
  inserts a row and every refresh revokes one and inserts its successor (`OpenSessionAsync` `:494-519`,
  `RotateSessionAsync` `:535-593`), so refresh always costs a write to the Identity database. That is the
  price of being able to revoke.
- **No absolute cap anchored to the opening login.** Because the expiry is re-stamped on every rotation
  (`:549`), the seven-day window bounds inactivity, not total session age, and a continuously active client
  stays signed in indefinitely. The per-user cap bounds how many devices, and the retention sweep bounds how
  long a dead row lingers, but neither ends a chain that keeps refreshing. An absolute cap on session age is
  deliberately not imposed.
- **A lifetime fallback survives below configuration.** A zero or negative configured lifetime never gets
  that far: both `Jwt` lifetimes carry `[Range(1, int.MaxValue)]` (`JwtSettings.cs:96,103`) and validate at
  startup (`WebApplicationBuilderExtensions.Authentication.cs:144-147`), so the host refuses to boot. What
  remains sits behind `ITokenService`, which declares both lifetimes with no default, so every token
  service implements them (`ITokenService.cs:58`, `:64`): a token service other than the framework's (a test
  double, a custom implementation) that reports a non-positive `RefreshTokenLifetime` is quietly treated as
  seven days by the issuer (`AuthSessionIssuer.cs:82-83`) instead of surfacing an error. Its fifteen-minute access-side fallback (`:79-80`) reaches only the expiry the
  response reports, not the token, whose `exp` is whatever that token service stamps.

None of these are reasons to skip rotation. They are the reasons to wire it knowing what it does and does not
promise.

## Apply this even without MMCA

The pattern ports to any stack with a JWT story:

1. **Keep the access token short and stateless.** Validate it by signature and expiry with no lookup, and set
   a lifetime measured in minutes so the un-revocable window stays small.
2. **Give each device its own server-side session row, and rotate it on every refresh.** One row per
   sign-in, revoked and replaced the moment it is used, with the successor's identity recorded on the row it
   replaced. The revoked row is not garbage: it is the detector, so keep it longer than the token could live.
3. **Store a digest, never the token.** Make the refresh token opaque random bytes (sixty-four is plenty),
   hand the plaintext to the client once, and keep only an unsalted hash so the lookup stays a single indexed
   read and a database dump mints nothing.
4. **Bind refresh to the presented (expired) access token, and pin the algorithm.** Read the principal from
   the expired token while skipping only the lifetime check, and re-verify issuer, audience, key, and
   algorithm so the token cannot tell you how to trust it.
5. **Split your rejections behind one error message, and give the race its own answer.** An unknown token
   fails alone, an expired session fails alone, a signed-out session fails alone, and a rotated-away session
   that comes back revokes the user's whole live family. Record why and when each row was revoked so the
   detector can tell those apart, and return one indistinguishable error for all of them so the detector does
   not double as an oracle. If two tabs or two replicas legitimately race, answer a token rotated a few seconds
   ago with a distinct, retryable conflict rather than a sign-out, knowing a thief inside that window gets the
   same pass.

The takeaway: **a refresh token you rotate on every use, store only as a hash, and answer with a family-wide
revoke the instant a rotated-away one reappears past a few seconds' race grace, turns a long-lived stealable
secret into a session that ends itself.** The stateless access token stays fast; the write on refresh is what
buys you the ability to revoke one device or all of them.

---

**What we covered:** why a stateless access token forces a refresh token and a refresh token forces a theft
story, how MMCA.Common splits who-is-signed-in from what-they-are-handed and keeps one hashed
`RefreshSession` row per signed-in device, rotated through a store-arbitrated claim, how a rotated-away row
is the reuse signal that revokes a user's whole live family once a short race grace has passed (inside it the
answer is a retryable 409, and an opt-in, default-off lost-response recovery rotates a never-presented
successor instead) while a signed-out, cap-evicted, reuse-swept or expired one fails alone, and the honest
trade-offs (a growing table, aggressive reuse detection softened by a grace a thief can also use, recovery
that delays detection by one refresh, a server-side write per refresh, no absolute session-age cap, a
lifetime fallback only a custom token service reaches) that come with
choosing to fail closed past the grace.

**Next in the series:** the write-once REST surface every entity inherits: generic entity controllers that
give a new aggregate its full CRUD API without a hand-written controller per type.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read the 2-minute ADR-097 behind this
pattern, or `dotnet add package MMCA.Common.Application` and try it.*
- ⭐ Repo: `https://github.com/ivanball/MMCA.Common`
- 📄 ADR-097 (multi-device refresh sessions): `Website/docs-src/adr/097-multi-device-refresh-sessions.md` in the docs site.

*Tags: .NET, C Sharp, Software Architecture, Authentication, Security*

*Notes (evidence refresh, re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`;
ADC, Store and Helpdesk pin 1.344.0): every anchor the 2026-12-11 audit flagged re-read from source this run.
Changes this run (2026-12-11): (1) `AuthenticationServiceBase` is split into partials, so its citations move
to the partial that holds each member: class `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs:70`
(class doc :43-46, `TokenService` property :118); `LoginAsync` `AuthenticationServiceBase.Login.cs:30` (issue
:151); `RegisterAsync` `AuthenticationServiceBase.Registration.cs:20` (issue :116); `ValidateRefreshCandidateAsync`
virtual `AuthenticationServiceBase.SignInGates.cs:107`; everything else in `AuthenticationServiceBase.Sessions.cs`.
Header blockquote names the `.Sessions.cs` partial. (2) `AuthSessionIssuer.cs` grew to 847 lines and every anchor
from :193 onward was re-read and re-anchored. (3) The lifetime-fallback trade-off bullet is corrected: `ITokenService`
declares `AccessTokenLifetime` (:58) and `RefreshTokenLifetime` (:64) with no default implementation, so no
interface default exists to land on; the issuer fallback (:79-83) is what a custom token service reaching a
non-positive value hits. (4) `TokenService`, `JwtSettings`, `RefreshSession`, `EFRefreshSessionStore`,
`DependencyInjection`, `WebApplicationBuilderExtensions.Authentication`, `IAuthSessionIssuer`,
`RefreshSessionRevocation` and both subclasses re-anchored. Standing inventory: `AuthSessionIssuer` (sealed
partial, `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs:54`, 847 lines;
class doc device :19-20, recovery :29-31, cap :31-32) behind `IAuthSessionIssuer`
(`Auth/Sessions/IAuthSessionIssuer.cs:27`; `TokenService` :36, `IssueAsync` :48, `RotateAsync` :77, `SignOutAsync`
:123, `SignOutEverywhereAsync` :140), registered `TryAddScoped` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:212`. Issuer anchors: fallbacks
:79-80 (15 min) and :82-83 (7 days); `IssueAsync` :86 (open :99, save :105, response :112-115); `RotateAsync`
:124 (resolve :135, rotate :143, new `sid` :150-156); `SignOutAsync` :193 (single device :207-214, degrade
:217); `SignOutEverywhereAsync` :247; `ListActiveAsync` :261; `RevokeSessionAsync` :318 (ownership doc :306-308,
NotFound :323-331, already revoked `Auth.SessionAlreadyRevoked` :333-340); `InvalidRefreshTokenError` :390-394,
`RefreshSupersededError` :401-405; `ResolveRotatableSessionAsync` :423 (blank :429-432, lookup :434-436,
unknown or wrong user :438-441, revoked :443, fail alone :445-452, grace 409 :454-459, recovery :461-470,
recovered-successor 409 :472-477, family revoke :479-481, expired :484-486); `OpenSessionAsync` :494 (generate
:501, expiry :506, cap :515, staged insert :516); `RotateSessionAsync` :535 (successor :546-551, expiry :549,
`TryRotateAsync` :558-560, untracked re-read :568-570, fail alone :571-577, 409 :579-582, family revoke
:584-589); `IsReuseSignal` :604-614 (doc :595-603, conservative reason :601-602, return :611-613);
`IsWithinRotationGrace` :624-632 (doc :616-623, clock note :621-622, predicate :628-631);
`FindRecoverableSuccessorAsync` :644-668 (sibling-recovered 409 :665-667, recovery Warning :670-676);
reuse Warning without IP or user agent :678-683; `RevokeFamilyOnReuseAsync` :692-700; `RevokeLiveSessionsAsync`
:704; `EnforceSessionCapAsync` :732 (cap read :734, loop :741-744); `SessionStampingTokenService` :766 (`sid`
:824-829, `mfa` :831-834, `auth_time` :836-842). Base partial `AuthenticationServiceBase.Sessions.cs`:
`RefreshTokenAsync` :19 (`GetPrincipalFromExpiredToken` :33, null principal :34-38, `GetUserId` :43, user load
:50, `ValidateRefreshCandidateAsync` call :57, `mfa` carry :63-68, `auth_time` carry :70-73, `RotateAsync`
call :78), `RevokeTokenAsync` :94 (`SignOutAsync` :105), `RevokeAllSessionsAsync` :111, `GetSessionsAsync` :128,
`RevokeSessionByIdAsync` :156, protected `IssueTokensAsync` :189 (second-factor challenge for non-service
accounts :196-208, core call :210), private `IssueTokensCoreAsync` :223 (`IssueAsync` call :235). Store claim:
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFRefreshSessionStore.cs` `TryRotateAsync`
:333 (`ExecuteInTransactionAsync` :346, predicate `RevokedAt == null` :350,
`RevokedAt`/`ReasonRotated`/`ReplacedByTokenHash` :353-355). Session record:
`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/RefreshSession.cs:48`, `TokenHashLength` 64 :51, reasons
`ReasonRotated` :69, `ReasonSignedOut` :72, `ReasonReuseDetected` :75, `ReasonSessionCap` = "SessionCapExceeded"
:78, `ReasonAccountDeleted` :81, fields `Id` :84, `UserId` :87, `TokenHash` :90, `CreatedAt` :93, `ExpiresAt`
:96, `RevokedAt` :99, `ReplacedByTokenHash` :105, `ReasonRevoked` :108, `SignInId` :117, `IsRevoked` :167,
`IsActiveAt` :171, `Create` :186, `CreateSuccessor` :235, `HashToken` (SHA-256 over UTF-8,
`Convert.ToHexString`, upper-case hex) :303-306, `Revoke` :317; `AccountDeleted` written at
`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionRevocation.cs:89` (doc :62). `IAuthUser`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/IAuthUser.cs`, doc :10-12, `PasswordHash` :19, `PasswordSalt`
:22, `IsServiceAccount` :32). Settings (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/RefreshSessionSettings.cs`):
`MaxActiveSessionsPerUser` [Range(1,1000)] = 10 :34-35, `RetentionDays` = 30 :71-72 (hard-delete doc :54-58,
reuse-bound doc :60-66), `ReuseGraceSeconds` [Range(0,300)] = 10 :98-99 (doc :82-97, trade-off :89-96, flagged
row fails alone :93-94), `LostResponseRecoveryMinutes` [Range(0,1440)], default 0 :122-123 (doc :101-121,
trade-off :114-120); options bound and validated at `DependencyInjection.cs:193-196`;
`RefreshSessionCleanupService` added only when `RefreshSessions:Enabled` :247-250. Tokens:
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Auth/TokenService.cs` `GenerateAccessToken` :113 (lifetime
:119), `sub` :151, `expires` :183, `GenerateRefreshToken` :190 (64 bytes :192, base64 :193),
`RefreshTokenLifetime` :200, `GetPrincipalFromExpiredToken` :210 (lifetime off :218, issuer :220, audience
:221, key :222, `ValidAlgorithms` :224, header alg re-check :234); `JwtSettings.cs` [Range(1, int.MaxValue)]
:96 and :103, 15 min :97, 7 days :104; `JwtSettings` bound with `ValidateDataAnnotations().ValidateOnStart()` at
`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.Authentication.cs:144-147`;
`MMCA.Common.Application/Interfaces/Infrastructure/Auth/ITokenService.cs` `GenerateRefreshToken` :52,
`AccessTokenLifetime` :58 and `RefreshTokenLifetime` :64 (no default implementation). Subclasses: ADC
`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs:54`
(`IAuthSessionIssuer` :59, base :63, forwarded :68, configuration doc :49-50, `ExternalLoginAsync` :283,
`ExternalLoginCoreAsync` :296, `IssueTokensAsync` :399); Store
`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:27`
(`IAuthSessionIssuer` :32, base :34, forwarded :39, `customer_id` builder doc :197). Governing record:
ADR-097, Accepted 2026-08-26 (:4), supersedes ADR-050's storage model (:4), revised through 2026-12-08
(:39-57); lost-response recovery revision 2026-11-02, 1.273.0 (:39); reason paragraph "`AccountDeleted`
included" (:161), lost-response recovery (:194, :835), trade-off "still revokes a family on a benign race
that outlasts the grace" (:569). Numbers: 15 min, 7 days, 64 bytes, 64-char hash, cap 10, range 1-1000,
retention 30 days, reuse grace 10 seconds, range 0-300, lost-response recovery default 0 minutes, range
0-1440, outcomes five plus the opt-in recovery branch (four share `Auth.InvalidRefreshToken`, the race
answers 409 `Auth.RefreshSuperseded`), lifetime range 1 to int.MaxValue on both `Jwt` lifetimes, revocation
reasons five, reasons excluded from the reuse signal three. The code block is illustrative of the shape,
condensed from `ResolveRotatableSessionAsync` (:429-486), `IsReuseSignal` (:604-614),
`IsWithinRotationGrace` (:624-632) and `RotateSessionAsync` (:545-589), all re-read this run; it is not
byte-for-byte. Prior passes: 2026-11-25 at v1.319.0 (lost-response recovery adopted into the body,
`RevokeFamilyOnReuseAsync`, `CreateSuccessor`/`SignInId`, `auth_time` carry-over, `IssueTokensCoreAsync`
split, `IsServiceAccount`); 2026-10-29 (`ReasonReuseDetected` excluded from the reuse signal, ADR-097
2026-10-25 revision); 2026-10-22 at v1.250.0 (lifetime range checks, `AccountDeleted`); 2026-10-08 at
v1.233.0 (reuse grace window adopted into the body); 2026-10-02 at v1.221.0 (session logic moved into
`AuthSessionIssuer`, `IsReuseSignal` split). Prose verified free of em dashes and the banned boundary-noun.*

- Full series index: https://ivanball.github.io/writing.html
