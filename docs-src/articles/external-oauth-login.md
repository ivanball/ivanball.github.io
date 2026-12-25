# Google, GitHub and Apple login without leaking tokens: external OAuth behind your own JWTs

> Series: MMCA.Common · Article #26 (deep-dive) · Pillar P2/P4 · Group G08 · Rubric §11 · ADR-036, ADR-043 ·
> Status: grounded in `Website/docs-src/adr/036-external-oauth-login.md`, `MMCA.Common.API`'s `OAuthControllerBase`,
> `OAuthReturnUrls` and `ExternalAuthExtensions`, the abstract `AuthenticationServiceBase.ExternalLoginAsync`, and ADC's
> `AuthenticationService` / `User` / `OAuthController` adoption (Store not adopted: explicit refusal). No em dashes.

**Subtitle:** You want "Sign in with Google," "Sign in with GitHub," and the "Sign in with Apple"
button the store guidelines ask for. So you add the provider packages, wire the callbacks, and
redirect the browser back to your app with the freshly minted session token on the query string,
because that is the easy way to get it into the client. Now your access token is in the address bar,
the browser history, the `Referer` header, and every proxy log between you and the user. The fix is
to terminate federation at the edge and hand the browser a single-use code, never a token.

---

Social login looks like an afternoon's work. Add the Google package, add the GitHub package, add the
Apple package, register a callback URL, and let the middleware run the OAuth dance. The provider
bounces the user back to your app, you read the external identity off the callback, and they are
signed in. The demo works on the first try.

Then you look at what actually crossed the wire. The naive version redirects back to your SPA with the
session token sitting on the URL, because a redirect is the path of least resistance for getting a
value into the browser. But a redirect is a GET. The browser writes that GET into history. Any reverse
proxy or CDN in front of you logs the full path. The `Referer` header carries it into whatever the
landing page loads next. You have taken your most sensitive credential and printed it in four places
you do not control.

There is a second trap under the first. The provider hands you its own access token, and maybe a
refresh token, and it is tempting to save them. But you never wanted a Google session, you wanted your
user signed into your app. Provider tokens you never call are just more secret material to leak. And a
third trap, which runs the opposite way to the one most people plan for: a returning user who
registered with a password last month clicks "Sign in with GitHub" today, and the obvious kindness is
to match the email and drop the provider onto that account. That match is an account-takeover vector.
An incoming assertion proves the provider's side of the address, and nothing proves the local row's
address was ever confirmed, so the account you are about to hand over may belong to whoever typed that
address into your registration form first.

## Why it matters

The invariant the rest of the system leans on is small and load-bearing: inside the app, a user is
always a local `User` carrying the app's own JWT. Every other auth concern is built on that one token.
Cross-service validation checks it against the issuer's JWKS. Permission checks read its role claim.
Ownership checks read its subject. The browser session cookies carry it. If social login introduced a
*second* kind of identity, every one of those consumers would have to learn to validate a Google,
GitHub or Apple token too.

So external identity cannot be a parallel identity system. It has to be an entry path that terminates
in the exact same local token pair a password login produces. The moment the provider vouches for the
user, you exchange that vouching for your own JWT and throw the external principal away. Downstream,
nothing changes, because downstream never sees anything but your token.

And it has to be optional. Most hosts, every test, and local dev have no OAuth secrets. Turning the
framework's OAuth support on with nothing configured must leave the JWT-only pipeline exactly as it
was, the same inert-until-configured posture the permission system uses (ADR-020).

## The MMCA answer: external OAuth behind a local-JWT exchange

The mechanism ships in `MMCA.Common.API`, and adoption is one app deep (more on that below). It has
three moving parts and one rule: the tokens never touch the URL.

**Scheme registration is gated per provider, and inert until configured.** `AddExternalAuthProviders`
reads the `OAuth` config section and turns on the Google scheme only if `OAuth:Google:ClientId` is
set, the GitHub scheme only if `OAuth:GitHub:ClientId` is set, and the Apple scheme only if
`OAuth:Apple:ClientId` is set. Beside those three, every `OAuth:Oidc:<Name>` section that sets a
`ClientId` becomes a generic OpenID Connect scheme named `<Name>` (Entra ID, Okta, any OIDC issuer),
running the authorization code flow with PKCE into the same handoff cookie, with its callback at
`/auth/callback/<Name>`. With the three built-in client ids absent and no OIDC section, it returns the
service collection untouched, so a host with no OAuth secrets keeps exactly the JWT-only pipeline
`AddCommonAuthentication` gave it. It calls `AddAuthentication()` with no argument on purpose, so the
new schemes append rather than displacing the JWT bearer default. Fail-fast is per provider: Google and
GitHub throw when a `ClientId` is set without its matching `ClientSecret`, while Apple has no static
client secret at all (the handler mints a short-lived ES256 assertion instead,
`GenerateClientSecret = true`) and throws on a missing `OAuth:Apple:TeamId`, `OAuth:Apple:KeyId` or
`OAuth:Apple:PrivateKeyPem`. Those throws live in each scheme's options callback, so they fire when the
options are first built (the first request through the authentication middleware), not at host build.
The OIDC sections are read and validated eagerly instead, so a misconfigured one fails startup naming
its key. Either way a half-wired provider fails with a named configuration error before any sign-in
reaches the provider.

**A ten-minute cookie carries the external principal, and it dies at the exchange.** The provider
callback signs into a dedicated `ExternalLogin` cookie scheme (cookie name `mmca_external_login`,
HttpOnly, `SameSite=Lax`, a ten-minute lifetime). That cookie exists only to hand the external claims,
with the stashed `returnUrl` and client state, from the provider callback to the controller. It is
never the app session, and nothing persists provider tokens beyond it. The Google, GitHub and Apple
handlers set `SaveTokens = true`, so their provider tokens do ride inside that cookie's ticket for its
short life, until `CompleteAsync` signs it out; the generic OIDC scheme sets `SaveTokens = false`, so
its ID token never enters the cookie at all. GitHub is asked for the `user:email` scope, because its
default scope omits the email the exchange needs to match an account. Apple returns its callback as a
cross-site form POST (`response_mode=form_post` is forced by the name and email scopes), which the
middleware handles at `/auth/callback/apple` like any other provider callback.

**The exchange swaps the external identity for a local JWT, then hides the tokens behind a single-use
code.** The challenge endpoints (`GET auth/oauth/google`, `GET auth/oauth/github`,
`GET auth/oauth/apple`, and `GET auth/oauth/{provider}` for a configured OIDC scheme, which answers 404
for an unknown name) redirect to the provider and back to `OAuthControllerBase.CompleteAsync`. A fifth
route, `GET auth/oauth/discover?email=`, is home-realm discovery: anonymous and rate limited per client
IP, it maps the address's domain to the OIDC provider whose `Domains` list claims it, so the sign-in
page can offer one "Sign in with your organization" step, and it reveals which provider owns a domain,
never whether an account exists. Each challenge takes an optional opaque `state` value the client
round-trips through the provider, which the challenge stashes in the authentication properties and the
completion redirect hands back, so the client can prove the code belongs to the flow it started. The
server never interprets that value. Each challenge also accepts an optional RFC 7636 `code_challenge`
(method `S256` only), which rides the same authentication properties; when one is present, the token
pair is later stashed under a key that only the matching `code_verifier` reproduces.
`CompleteAsync` authenticates the `ExternalLogin` cookie, reads an `ExternalIdentity`
`(Provider, ProviderKey, Email, FirstName, LastName, EmailVerified)` off the external principal (the
key and email from the standard name-identifier and email claims; the name from the given-name and
surname claims, falling back to GitHub's display-name claim, then the standard name claim, and finally
a `User` placeholder, which a single-token name also gets; Apple's name is added from its callback form
when the ticket is created; `EmailVerified` from the one `email_verified` claim, read fail-closed so an
absent or unparseable value counts as unverified), and calls
`IAuthenticationService.ExternalLoginAsync`. On success it signs the external cookie straight out,
mints a 32-byte opaque code, stashes the token pair server-side in the cache under a two-minute TTL,
and redirects to the UI carrying that code and the client's state (the web redirect also carries the
non-secret `returnUrl`), never a token. The UI then POSTs the code back to `ExchangeAsync` out of band
to collect the tokens. An account with a second factor enrolled takes the same redirect: what waits on
the server under the code is the external identity instead of a token pair, and the exchange asks for the
factor.

```csharp
// Condensed from OAuthControllerBase: ConfigureAwait and some guards are left out.
// CompleteAsync: swap the external identity for a local JWT pair, then hand the UI only a
// single-use code, never the tokens.
var (returnUrl, clientState) = ReadChallengeState(authenticateResult.Properties);  // stashed at challenge time
var mobileReturnUrl = OAuthReturnUrls.GetAllowedMobileReturnUrl(configuration, returnUrl);  // native scheme, or null for web
var codeChallenge = authenticateResult.Properties?.GetString(OAuthProofKey.ChallengeItemKey);  // S256 challenge, if one was sent
if (OAuthReturnUrls.ChallengeRefusal(mobileReturnUrl, codeChallenge, OAuthProofKey.InvalidChallengeMarker, OAuthProofKey.InvalidChallengeErrorCode) is { } refusal)
{
    return Redirect(OAuthReturnUrls.ErrorRedirectUrl(uiBaseUrl, mobileReturnUrl, refusal));  // no token pair is minted
}
if (ExternalIdentity.FromClaims(authenticateResult.Principal) is not { } identity)
{
    return Redirect(OAuthReturnUrls.ErrorRedirectUrl(uiBaseUrl, mobileReturnUrl, "missing_claims"));
}
// SignInAsync calls ExternalLoginAsync with the identity, the code, and the caller's IP and user agent.
var result = await SignInAsync(identity, twoFactorCode: null, CancellationToken.None);   // by provider, guarded link, or create
if (result.IsFailure && !WaitingExternalSignIns.IsCodeRequired(result.Errors))
{
    return Redirect(OAuthReturnUrls.ErrorRedirectUrl(uiBaseUrl, mobileReturnUrl, GetErrorCode(result.Errors)));
}

await HttpContext.SignOutAsync(ExternalLoginScheme);          // the external principal dies with the exchange

// Mints a 32-byte code and stashes the token pair under it for 2 minutes, or, when the account needs
// its second factor, the identity for 5 minutes. The redirect carries only the opaque code plus the
// client's own state, so the client can prove the code belongs to the flow it started.
var exchangeCode = await StashUnderSingleUseCodeAsync(result, identity, codeChallenge);
// Web target normally; the allow-listed native scheme when mobileReturnUrl is non-null (ADR-043).
return Redirect(BuildSuccessRedirectUrl(uiBaseUrl, mobileReturnUrl, exchangeCode, returnUrl, clientState));

// ExchangeAsync (POST, [NonIdempotent], auth-ip rate limit, out of band).
if (string.IsNullOrWhiteSpace(request.Code)) { return InvalidCode(); }
// No verifier: true with a null challenge. A malformed one (not 43 to 128 unreserved chars): false.
if (!OAuthProofKey.TryComputeChallenge(request.CodeVerifier, out var codeChallenge)) { return InvalidCode(); }
// "oauth-exchange:" + code, or "oauth-exchange-pkce:" + challenge + ":" + code
var cacheKey = ExchangeCacheKey(request.Code, codeChallenge);  // a missing or wrong verifier spells a different key
// The read, the second-factor try and the burn are one critical section under a distributed lock.
var handle = await distributedLock.TryAcquireAsync(
    $"lock:{cacheKey}", RedeemLockTimeToLive, RedeemLockWait, cancellationToken);  // 30 s lease, 5 s wait
if (handle is null) { return InvalidCode(); }                 // contended redeem => 400, never a second success
await using (handle) { return await RedeemExchangeCodeAsync(cacheKey, request.TwoFactorCode, cancellationToken); }

// RedeemExchangeCodeAsync: the shared store, not a local copy, so a code burned on another replica
// is a miss here.
var response = await cacheService.GetFromSharedStoreAsync<AuthenticationResponse>(cacheKey, cancellationToken);
if (string.IsNullOrEmpty(response.AccessToken))
{
    // A sign-in waiting for its second factor, or nothing at all (missing/replayed/expired => 400).
    return await RedeemWaitingSignInAsync(cacheKey, twoFactorCode, cancellationToken);
}
await cacheService.RemoveAsync(cacheKey, cancellationToken);              // single-use
return Ok(response);
```

Read the redirect line again: it carries `code=...`, not `access_token=...`. The access and refresh
tokens sit in the server-side cache the whole time. They reach the browser only through a same-origin
POST response body, which history, the `Referer` header, and upstream access logs do not record. The
exchange reads the code from the shared cache store rather than a per-replica copy, so a code already
burned on one replica is a miss on every other. That alone leaves a race: two replicas that both read
before either removes would both hand out the token pair. So the base's only constructor, a
four-parameter primary constructor, takes a non-nullable `IDistributedLock` (`AddCaching` always
registers one, Redis-backed when a multiplexer is present), every redeem runs the read and the burn
inside one lock on `lock:{cacheKey}` (a thirty-second lease, a five-second wait), and a redeem that cannot
take the lock is answered as an invalid code. A completed sign-in's code is burned on first read, so a
replayed code buys nothing. When the account has a second factor, the exchange answers
`Authentication.TwoFactorRequired` and the code waits up to five minutes and five wrong codes for the
factor, checked under the same lockout and failure count as a password sign-in; the right factor burns
it, and the leaked code alone yields no tokens. A blank, missing, replayed, expired, or contended code
returns HTTP 400, and so do a
malformed code verifier and a missing or wrong verifier for a flow whose challenge carried a
`code_challenge` (a verifier sent for a flow that had none is refused the same way); a refused
verifier leaves the code redeemable by its owner until it expires. The exchange is rate limited per
client IP by the `auth-ip` policy, because each request reads the shared store and takes a lock keyed
by a caller-chosen code, and it is marked `[NonIdempotent]`, because replaying a stored response would
defeat the burn.

## The same handshake, now for native heads

A mobile head cannot intercept a redirect to a web URL, and the providers reject OAuth inside an
embedded WebView, so a MAUI app has to run the provider flow in the system browser and then needs
the completion redirect to land back inside the app. ADR-043 adds exactly that without touching the
property above. `CompleteAsync` consults `OAuth:AllowedReturnUrlSchemes` (a config array, empty by
default): when the challenge's stashed `returnUrl` is an absolute URI whose custom scheme is on that
list (for example `atldevcon://oauth-complete`), the success and failure redirects target that URL
instead of `OAuth:UIBaseUrl`, carrying the same single-use code. `http` and `https` schemes never
match even if listed, so a web destination always flows through the config-pinned base URL and the
allowlist cannot become an open redirect. An empty list reproduces the web-only behavior exactly. A
native completion is also bound to a proof key (RFC 8252 section 8.1): a custom scheme is not owned by
one app, so any app registered for it could capture the code. A completion headed for an allow-listed
scheme whose challenge carried no S256 `code_challenge` is refused with `code_challenge_required`
before any token pair is minted, and a challenge that is not a well-formed S256 value is refused with
`invalid_code_challenge`. On the client, the Login page branches on an injected `IExternalAuthBroker`:
the MAUI implementation (`MauiExternalAuthBroker`) generates a code verifier, begins a per-attempt
value bound to that verifier in an `OAuthFlowStateStore`, launches the provider in the system browser
via `WebAuthenticator` with that value plus `code_challenge` and `code_challenge_method=S256` on the
challenge URL, captures `code` and the returned `state` off the custom-scheme callback, and hands both
to the shared `/auth/oauth-complete` page, which already owns the same out-of-band `ExchangeAsync` the
browser uses and sends the stored verifier with the code. A code captured by another app therefore
redeems nothing without that verifier.
The completion page refuses a code that does not belong to an attempt started on this device, so a
deep link carrying someone else's code cannot sign the app in as them. Web heads, where the broker
reports itself unavailable, get a button whose click mints the same per-attempt state in device
storage and then navigates to the challenge URL with that state attached, so the web flow is
state-bound too; if storage will not keep the attempt, the page says so and disables the redirect
buttons instead of leaving for a provider round trip the completion page would refuse. The web
sign-in sends no challenge and redeems with the code alone. The code
still rides the redirect and a token never does, so the invariant holds identically across web and
native: the only thing that differs is where the code lands.

## Finding the local user, three ways

`ExternalLoginAsync` is where the external identity becomes one of your users, and it resolves in a
deliberate order inside a single transaction. First it looks for a user already carrying this
`LoginProvider` + `ProviderKey`: a returning social user. If there is none, it
validates the provider-supplied email with `Email.Create` (this is the one address in the system no
request validator has already gated, and an unparseable claim returns `Auth.ExternalEmailInvalid`
rather than turning the next query into "find the users whose email is null"), then looks the account
up by that validated value.

When an account already owns that email, nothing is linked until three guards pass, and they are
strict on purpose. **One provider link per user:** any account that already carries an external
login is refused with `Auth.ExternalProviderAlreadyLinked`, because the aggregate holds a single
`(LoginProvider, ProviderKey)` pair and a second link would overwrite the first and strand the
original login, which on a pure-OAuth account has no password to fall back on. That includes the
*same* provider under a different key: this branch is reached only after the provider-plus-key lookup
missed, and a different key is a different account at the provider, so re-keying would hand this
account to it. That check runs first and
refuses whatever the provider asserts. **A provider-asserted verified email:** the provider's
assertion arrives as the `emailVerified` argument the framework controller read from the
`email_verified` claim, and an unverified assertion is refused with `Auth.ExternalEmailNotVerified`. **No local
password:** even on a verified assertion, an account whose `HasLocalPassword` is true is refused with
`Auth.ExternalLinkRequiresLocalSignIn`, whose message tells the person to sign in with their email
and password because that provider's sign-in is not available for the account (the login page has
no resource of its own for this code, so a browser shows the generic refusal: try again or use
another sign-in method). The assertion proves only the provider's side of the
address, so only an account nobody can already sign into with a password is claimable by an email
match; everyone else proves possession first. All three guards live in `User.LinkExternalProvider`; once they
pass, it attaches the provider to the existing account and marks its email confirmed, since the link
only ever follows a verified assertion.

When no account owns the email at all, the flow *creates* one through `User.CreateExternal`, an
`Attendee` with empty password hash and salt. The assertion does not gate the create (GitHub's OAuth
flow asserts nothing, and refusing would close GitHub sign-up): it rides into `User.CreateExternal` as
its `emailVerified` argument, which starts the account confirmed when the
provider vouched for the address and unconfirmed otherwise. An unconfirmed account is asked to confirm
its address the way a local registration is: the create schedules the confirmation email on the same
unit of work as the account, so the two commit together or not at all.

An external user is a `User` with an empty password hash and salt, carrying `LoginProvider` and
`ProviderKey`; `IsExternalLogin` is simply `LoginProvider is not null`. The third guard asks a
different question, `HasLocalPassword` (a stored password hash and salt), and the two are not complements:
an account provisioned by an invitation link, a service account, and an account whose password was
cleared all have neither a password nor a provider link, so an external login whose provider verified
the same address can claim any of them by email. The linkage is two nullable columns
(`LoginProvider varchar(50)`, `ProviderKey varchar(256)`) plus a unique index over the pair filtered
to rows where both are non-null and the row is not soft-deleted, so two live external identities
cannot collide onto one account while local (null, null) accounts stay unconstrained. An existing
account, whether matched by provider key or linked by email, then passes two gates before anything is
saved. An administrator lock refuses it outright. Next comes the privileged-account email rule the
password and refresh paths share: a confirmed account passes; an unconfirmed one is confirmed on the
spot when this sign-in's provider asserted the account's own address as verified; otherwise an
Organizer, ContentEditor or speaker-linked account is refused with `Authentication.EmailNotConfirmed`,
and an attendee signs in unconfirmed. A brand-new account cannot be locked and is an attendee, so it
skips both. Whichever of the three paths runs, the exchange finishes through the
shared `IssueTokensAsync` workflow, which settles an enrolled second factor first, then opens a refresh
*session* for the device (hashed at rest, a per-user cap, a rotation chain) rather than stamping a
plaintext refresh token on the aggregate, and hands back the same `AuthenticationResponse` shape a
password login returns. A brand-new external user
also publishes a post-commit `UserRegistered` integration event, and the one field that differs from
the local registration path decides what happens next: the external event carries the provider's
`emailVerified` assertion, while local registration hard-codes it to `false`, so the downstream
speaker auto-link runs only for a proven address and the rest are logged for an organizer to link by
hand. An invitation sign-in link also counts as proof: its redemption raises `UserRegistered` with
`EmailVerified: true`, because delivery to the mailbox proved the address.

The split of responsibility is the point. The handshake, the cookie, and the code exchange are generic
and live in the framework's `OAuthControllerBase`. The `User` factory, the default role, the claim
set, and the link guards are app-specific and live in the app's service subclass and its `User`. The interface member
`ExternalLoginAsync` has no default body, and `AuthenticationServiceBase` declares it abstract, so
every app answers it explicitly (an app with no external sign-in implements it as a refusal) and a
signature change is a compile error in every app, never a silent bypass.

## Trade-offs, honestly

The pattern buys real safety, and ADR-036 is candid about what it costs.

- **Opt-in per app, and easy to half-wire.** The flow needs four cooperating pieces: scheme
  registration, the controller subclass, the service override, and the `OAuth__UIBaseUrl` redirect
  target, plus the migration that adds the provider columns. Register schemes but forget the
  controller, or configure a `ClientId` without the matching UI flags, and you get a broken or
  invisible button. Auditing the whole inventory is on the adopter.
- **The link guards are ADC-level, not framework-provided.** Linking on a bare email match would let
  an unverified address attach to an existing account, so ADC runs all three refusals on its own `User`
  aggregate: already linked elsewhere, not provider-verified, and still holding a local password.
  The framework maps Google's `email_verified` (or legacy `verified_email`) and Apple's
  `email_verified` onto one claim that counts as a verified assertion, and a generic OIDC provider's
  counts only when the operator marks it `TrustEmail` and the token asserts it; GitHub's OAuth flow
  asserts nothing, so a GitHub sign-in whose email matches an existing account is refused rather than
  linked. A verified
  assertion is still not enough on its own: an account that signs in with a password is refused too,
  and the refusal sends that person back to the password they already hold (the API message says so
  outright; the login page shows its generic "use another sign-in method" text). Those guards live in
  ADC's code, not the framework: the framework hands every app the same `emailVerified` assertion
  but applies no rule to it, and a non-adopting app supplies its own refusal for the abstract member,
  so the check is ADC's own edge, not a framework guarantee.
- **Not exactly-once account creation across the redirect.** The exchange commits the `User` before
  the UI redeems the code, so an abandoned redemption still creates (or links) the account. That is
  the intended tradeoff (the identity is real the moment the provider vouched for it), but a completed
  challenge can leave a local account whose token pair was never collected.
- **A second credential shape on `User`.** External accounts carry empty password hash and salt and
  rely on `LoginProvider` / `ProviderKey`. Any code that assumes every `User` has a usable password
  has to check `HasLocalPassword`, not `IsExternalLogin`, because invitation, service-account and
  cleared-password accounts carry no password and no provider link either. The pair is single-valued,
  so a person holds at most one provider link, which is exactly what the first guard enforces.

**Adoption is one app deep, by design.** ADC's Identity module wires the whole flow: a sealed
`OAuthController` subclass carrying the `[ApiController]` / `[Route("auth/oauth")]` / `[ApiVersion("1.0")]`
attributes (the base cannot reliably inherit them) and taking the `IDistributedLock` the base's
only constructor requires, so a code redeems once across Identity replicas, an `AuthenticationService` that overrides
`ExternalLoginAsync`, an Identity service host that calls `AddExternalAuthProviders`, and an AppHost
that passes the UI's HTTPS endpoint to the service as `OAuth__UIBaseUrl` so the post-exchange redirect
lands on the right host. MMCA.Store does none of this. It registers no OAuth schemes, defines no
`OAuthController`, adds no provider columns to its `User`, and implements `ExternalLoginAsync` as a
Store-owned refusal (`Auth.ExternalLoginNotSupported`, "External sign-in is not offered by this
store.") that reads and writes nothing. Store's user sign-in stays local-credential, with RS256 user tokens (the only
other bearer scheme its Identity host registers is the HS256 service token for internal gRPC
callers). That is not a gap
to close: partial adoption is the framework's model (ship the capability, let each app opt in), the
same shape as the permission and polyglot-persistence opt-ins.

## Apply this even without MMCA

The shape ports to any app that wants social login without a second identity system:

1. **Terminate federation at the edge.** Exchange the external principal for your own token the moment
   the callback returns, and keep exactly one internal identity. Downstream code should never see a
   provider token.
2. **Never put tokens on a redirect URL.** Put a single-use, short-TTL, server-side code on the URL and
   swap it for the tokens over an out-of-band POST. A redirect is a GET, and GETs get logged.
3. **Treat an email match as evidence, not proof.** Matching an incoming external email to an existing
   user is where account takeover lives. Link only when the provider asserts the address is verified
   *and* nobody can already sign into that account with a password. Refuse everything else and route
   the person through the credential they already hold.
4. **Make it inert until configured.** Gate each provider on its client id, so a host with no secrets
   behaves exactly as before, and make every app answer the external sign-in call explicitly (a
   refusal where it offers none) rather than inherit a silent default.
5. **Split the handshake from account creation.** The OAuth dance is generic; the user factory, default
   role, claim set, and link guards are yours. Keep them on opposite sides of an interface.

The takeaway: **social login does not have to mean a second identity system or a token in the address
bar. Federate at the edge, exchange the external identity for your own JWT behind a single-use
server-side code, attach a provider to an existing account only when the address is provider-verified
and nobody can already sign into it with a password, and every layer downstream keeps validating the
one token it already understands.**

---

**What we covered:** why rolling your own social login leaks the session token through the redirect URL
(browser history, the `Referer` header, and proxy logs) and why storing provider tokens you never call
is needless risk, how MMCA.Common keeps the session token off the URL and provider tokens out of
storage with a config-gated `AddExternalAuthProviders` for Google, GitHub, Apple and any configured
OpenID Connect issuer, a throwaway ten-minute `ExternalLogin` cookie the exchange signs out, and an
`OAuthControllerBase` that swaps the external identity for a local JWT pair and hands the UI a
single-use, cache-backed code bound to the client's own state value (and, on native heads, to a PKCE
verifier) instead of the tokens, how
`ExternalLoginAsync` resolves a local `User` by provider, then by a guarded email match (already linked
elsewhere, not provider-verified, or still holding a local password are all refusals), then by create,
with every existing account still facing the administrator lock and the privileged-account email rule,
and the honest costs: a per-app opt-in that is easy to half-wire, link guards that are ADC-level rather
than framework ones, a not-exactly-once account creation across the redirect, a second credential shape
on `User`, and adoption that is ADC-only while Store's user sign-in stays local-credential with RS256
tokens.

**Next in the series:** refresh tokens that rotate per device, stored only as hashes in a
`RefreshSession` row, and the reuse detection that turns a replayed token into a self-limiting,
revoke-on-reuse forced re-login.

*MMCA.Common is Apache-2.0 licensed and open source. Star the repo, read ADR-036 for the decision record, or
`dotnet add package MMCA.Common.API` and try it.*
- ⭐ Repo: https://github.com/ivanball/MMCA.Common
- 📚 Full series index: https://ivanball.github.io/writing.html
- 📄 ADR-036 (external OAuth login) in the docs site.

*Tags: .NET, C Sharp, OAuth, Security, Software Architecture*

*Notes: 2026-12-24: checked against `main` (v1.354.0). The code sample is condensed from the current
`OAuthControllerBase.cs` (`CompleteAsync` `:198-241`, `StashUnderSingleUseCodeAsync` `:251-264`,
`SignInAsync` `:267-278`, `ExchangeAsync` `:338-371`, `RedeemExchangeCodeAsync` `:373-389`,
`RedeemWaitingSignInAsync` `:391-401`); redeem lock 30 s / 5 s (`:89-90`); second-factor wait of 5 minutes
and 5 wrong codes (`WaitingExternalSignIns.cs:32`, `:38`); identity record (`ExternalIdentity.cs:16-55`);
proof key helpers (`OAuthProofKey.cs:72-91`); the factor is checked under the password lockout
(`AuthenticationServiceBase.SignInGates.cs:114-138`); the three link guards sit on ADC's `User`
(`User.ExternalLogin.cs:25-72`). Older anchors below are from the earlier passes. Re-verified 2026-12-11 against MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`; ADC, Store and
Helpdesk all pin 1.344.0; FACTS records 30 published packages; the body states no package count). Prior
passes: 2026-11-25 at v1.319.0, 2026-10-29, 2026-10-22 at v1.250.0, 2026-10-08 at v1.233.0, 2026-10-02 at
v1.221.0; their change history is superseded by the anchors below.
Body changes in this pass (2026-12-11, run wf_8bed0277-173), each against source read this pass:
(1) Six-argument call: `CompleteAsync` deconstructs `ExtractClaims` into a 6-tuple including
`emailVerified` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs:235`;
`ExtractClaims` `:405-417`, fail-closed read of the `email_verified` claim `:413-415`) and calls
`ExternalLoginAsync(providerName, providerKey, email, firstName, lastName, emailVerified)` (`:242-243`).
(2) Exchange cache key: `ExchangeCacheKey(exchangeCode, codeChallenge)` on store (`:261-262`) and redeem
(`:338`), defined `:380-383` over the two prefixes `"oauth-exchange:"` (`:69`) and `"oauth-exchange-pkce:"`
(`:82`); the S256 challenge is read from the challenge query (`ReadCodeChallenge` `:496-514`, stashed
`:485`, read back `:227`); `ExchangeAsync` validates the verifier (`:327-336`; `IsWellFormedCodeVerifier`
`:389-391`, bounds 43/128 `:93-94`; `ComputeCodeChallenge` `:386-387`).
(3) No lock-less branch and no three-argument constructor: the class has one primary constructor with a
non-nullable `IDistributedLock` (`:52-56`); class doc says `AddCaching` always registers one (`:42-45`);
`TryAcquireAsync($"lock:{cacheKey}", ...)` (`:343-345`), contended => `InvalidCode()` (`:346-349`), redeem
inside the lock (`:351-354`). ADC's sealed subclass passes it
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/OAuthController.cs:25`).
(4) 400 causes: malformed verifier (`OAuthControllerBase.cs:330-333`), missing or wrong verifier and a
verifier for an unbound flow (doc `:299-303`), per-IP `auth-ip` rate limit (`:316`, doc `:305-308`).
(5) Native PKCE binding: `OAuthReturnUrls.ChallengeRefusal`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs:39-47`,
`code_challenge_required` `:24`, rationale `:26-33`), applied in `CompleteAsync` (`OAuthControllerBase.cs:229-233`,
`invalid_code_challenge` `:83`, doc `:204`). Client: `MauiExternalAuthBroker`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs:90-95`),
`OAuthFlowStateStore.BeginWithCodeVerifierAsync`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs:70`,
`FindCodeVerifierAsync` `:83`), exchange sends `CodeVerifier`
(`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/AuthUIService.cs:94`).
(6) No `IExternalLoginEmailVerifier` / `HttpContextExternalLoginEmailVerifier` (gone from ADC and Common
source per the audit). The assertion is the `bool emailVerified` parameter of ADC's override
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs:283-293`,
doc `:267-273`); one-provider guard first (`:510-516`, reasoning `:504-509`), `if (!emailVerified)` refusal
(`:523-529`), create branch passes it to `User.CreateExternal` (`:359-360`).
(7) Verified-email sources: Google `email_verified` / `verified_email` (`ExternalAuthExtensions.cs:191-192`),
Apple `email_verified` (`:238`), OIDC only with `TrustEmail` AND the assertion
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OidcClaimNormalizer.cs:14-16`, claim name
`:24`); GitHub asserts nothing (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:153-155`).
(8) No default body: `IAuthenticationService.ExternalLoginAsync`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IAuthenticationService.cs:167-174`, remarks
`:152-153`), abstract in `AuthenticationServiceBase.AlternateSignIn.cs:19`, class doc
`AuthenticationServiceBase.cs:39-41`. Store's explicit refusal
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs:73-82`).
(9) `HasLocalPassword => this.HasStoredPassword()`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs:178`), stored means hash AND salt
non-empty (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/Credentials/PasswordCredential.cs:13-14`).
(10) Name fallback: given-name + surname (`OAuthControllerBase.cs:421-427`), `urn:github:name` (`:97`, read
`:431`), `ClaimTypes.Name` (`:432-435`), `User` placeholders (`:101-102`) for a missing or single-token
name (`:448-463`).
(11) Lesson 4 and the closing summary follow (8) and (5).
Anchors re-read this pass for claims that did not change: `ExternalAuthExtensions.cs`: `ExternalLoginScheme`
`:51`, `AddExternalAuthProviders` `:65`, the three `ClientId` reads `:68-70`, untouched early return with
`oidcProviders.Count == 0` `:80`, `AddAuthentication()` `:87`, OIDC `UsePkce` `:134`, sign-in scheme `:135`,
callback `:136`, `SaveTokens = false` `:147`, cookie name `:170`, HttpOnly `:171`, Lax `:174`, 10 minutes
`:175`, Google secret throw `:182-184` and `SaveTokens` `:188`, GitHub secret throw `:199-201`, `user:email`
`:207`, `SaveTokens` `:208`, Apple `GenerateClientSecret = true` `:220`, `TeamId` / `KeyId` / `PrivateKeyPem`
throws `:221-229`, `SaveTokens` `:235`, `AddFromCallbackFormAsync` `:242`. `OAuthControllerBase.cs`:
`ClientStateItemKey` `:73`, lifetime 2 minutes `:104`, lock 10 s / 5 s `:109-110`, challenge routes `google`
`:117`, `github` `:127`, `apple` `:140`, `{provider}` with 404 `:156-164`, `discover` on `auth-ip` `:176-187`,
`CompleteAsync` (`[HttpGet("complete")]` `:207`, method `:210`), `ReadChallengeState` `:225` (method
`:270-271`), `GetAllowedMobileReturnUrl` `:226`, `missing_claims` `:239`, error redirect `:247`,
`SignOutAsync` `:253`, 32-byte code `:260`, success redirect `:264` (builder `:273-287`), `ExchangeAsync`
(`[HttpPost("exchange")]` `:313`, `[NonIdempotent]` `:314`, method `:318`), `GetFromSharedStoreAsync` `:363`,
`RemoveAsync` `:370`, `ChallengeProvider` `:469-489`. `OAuthReturnUrls.cs`: `ErrorRedirectUrl` `:82-85`,
`GetAllowedMobileReturnUrl` `:97-111` with the `http`/`https` refusal `:100-101` and the
`OAuth:AllowedReturnUrlSchemes` read `:109`, `AppendQuery` `:117`. ADC `AuthenticationService.cs`:
`ExecuteInTransactionAsync` `:291`, `ExternalLoginCoreAsync` `:296`, provider lookup `:306-309`,
`Email.Create` `:325` and `Auth.ExternalEmailInvalid` `:328-331`, by-email lookup `:334-337`, link call
`:341`, `CheckExistingExternalAccount` under `!isNewUser` `:376-383` (method `:416-436`: `CheckNotLocked`
`:421`, defined `:167`; confirmed passes `:422`; `ConfirmEmail()` on the provider-verified own address
`:429-434`; otherwise `CheckPrivilegedAccountConfirmed` `:435`, defined `:156`), `IssueTokensAsync` `:399`,
`RecordNewAccountAsync` `:457-486` (`UserRegistered` with `emailVerified` `:468-469`,
`SendEmailConfirmationCommand` `:473-476`), local registration `EmailVerified: false` `:244-245`,
`TryLinkProviderToExistingAccount` `:498-548` (SEC-ADC-01 `:538-544`, `LinkExternalProvider` `:546`).
`User.cs`: `LoginProvider` `:101`, `ProviderKey` `:105`, `IsExternalLogin` `:155`, `CreateExternal` `:279`,
`IsEmailConfirmed = emailVerified` `:304`, `CreateFromInvitation` `:328`, `CreateServiceAccount` `:366`,
`ClearPassword` `:617`. Identity host `AddExternalAuthProviders` (`Program.cs:156`, banner `:145-146`).
Carried from the 2026-11-25 pass and not re-read this pass (confirmed by this run's audit, no text
changed): the index filter (`UserConfiguration.cs:119-121`, snapshot `:151-153`), the invitation
redemption's `EmailVerified: true` (`RedeemSignInLinkHandler.cs:113-114`), prod `OAuth__UIBaseUrl`
(`MMCA.ADC/infra/main.bicep:2518`, `hasAnyOAuth` `:194`), the ADR-036 and ADR-043 section and revision
anchors, the `Auth.ExternalLinkRequiresLocalSignIn` generic-refusal resource behavior, and Store's RS256
user tokens plus the HS256 `ServiceToken` scheme.
Flag (2026-11-25, still open): the AppHost line that sets `OAuth__UIBaseUrl` was not located; the class doc
says the AppHost sets it through `WithUiLinks` (`OAuthControllerBase.cs:58-62`). The body claim is left as
written.*
