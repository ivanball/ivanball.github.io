# ADR-036: External OAuth Login (Federated Google/GitHub/Apple) with Local-JWT Exchange

## Status
Accepted (2026-07-02, migration attribution corrected 2026-07-06, native-callback redirect branch added 2026-07-17 per ADR-043, email-verified account-takeover guard before linking added 2026-07-21, provider-email validation ahead of the by-email lookup documented 2026-07-25, one-provider-link-per-user conflict branch documented and the provider-columns migration attribution corrected 2026-09-01).
Revised 2026-09-07 (an external account's empty credential is explicitly non-authenticating on both
login and change-password, an OAuth completion must match a flow this client started, ADC's
link-by-email requires both a provider-verified address and a local
account that has no password, and ADC's speaker auto-link takes the same verified-email
requirement).
Revised 2026-09-19 (Apple joins Google and GitHub as a third config-gated provider, the by-email
link runs three guards rather than two, token issuance goes through the shared refresh-session
workflow, and an external create carries the provider's assertion into the new account's
confirmation state).
Revised 2026-10-21: anchors refreshed after the `User.cs` and `ChangePasswordHandlerBase.cs` lines
moved.
Revised 2026-10-26: the exchange's administrator-lock gate on existing accounts is now recorded,
the one-provider guard refuses any already-externally-linked account (the same provider under a
different key included), and anchors refreshed after ADC's `AuthenticationService.cs` and `User.cs`
lines and the framework's `AuthenticationServiceBase.cs` lines moved.
Revised 2026-11-08 (MMCA.Common v1.281.0): any OpenID Connect provider joins by configuration
(`OAuth:Oidc:<Name>`), with a provider key of `{tid}|{oid}` or `{iss}|{sub}`, `email_verified` passed
through only under `TrustEmail`, reserved names, and home-realm discovery. See the Revision
(2026-11-08) at the end.
Revised 2026-11-23: an existing account now also passes the privileged-account email rule on
external sign-in (a provider-verified own address confirms it, otherwise an unconfirmed Organizer,
ContentEditor or speaker-linked account is refused), Apple and trusted OIDC providers join Google as
verified-email sources, the provider-key index excludes soft-deleted rows, invitation-link,
cleared-password and service accounts are password-less shapes beside external ones (so the
password check is `HasLocalPassword`, not `IsExternalLogin`), invitation-link accounts are claimable
by email and a second `EmailVerified` source for the speaker auto-link, and anchors refreshed.
Revised 2026-12-06: the provider's verified-email assertion now reaches `ExternalLoginAsync` as a
`bool emailVerified` parameter read fail-closed by the framework controller (the ADC verifier
interface is gone), the member is abstract with no not-supported default (Store refuses explicitly),
the exchange honors an optional PKCE verifier, and anchors refreshed.
Revised 2026-12-08: the Decision now records the protected virtual `HasExternalLoginAsync` hook an
account-linking app overrides (default false, asked before an account's last passkey is deleted),
and anchors refreshed after `AuthenticationServiceBase` split into partial files.
Revised 2026-12-19: a completion whose `code_challenge` is malformed is refused before any account or
token is created, a native (custom-scheme) completion that sent none is refused with `code_challenge_required` (in
effect since v1.347.0), both redirects echo the client's opaque `state`, the
client's flow binding refuses every completion on a host without device-local storage, and a password
account refused by the link guard has no link-from-profile path.
Revised 2026-12-23 (MMCA.Common v1.352.0): a built-in provider without credentials answers 404 instead of
failing with a 500; see Revision (2026-12-23).
Revised 2026-12-24 (MMCA.Common v1.353.0): ADC's three by-email link guards moved from the sign-in service
into `User.LinkExternalProvider`, which returns the refusal; see Revision (2026-12-24).

Revised 2026-12-24 (MMCA.Common v1.354.0): an account with an enrolled second factor is asked for the code on
the completion page and signs in there, instead of being refused; see Revision (2026-12-24): second factor.
Revised 2027-01-01: linking by email also confirms the account's address and announces it, a refused completion
leaves the external cookie to its 10-minute expiry, the UI shows a provider's button on an `OAuth:<Provider>Enabled`
flag as well as on a `ClientId`, Helpdesk implements the sign-in contract with an explicit refusal, and the ADC
workflow is cited in its partial file `AuthenticationService.ExternalLogin.cs`.

## Context
The framework's Identity story so far is entirely first-party: a user registers with an email and
password, the credentials are hashed (ADR-032), and Identity mints its own RS256 JWT pair. Every auth
ADR to date sits inside that first-party boundary: ADR-004 validates Identity's own tokens across
extracted services, ADR-020 layers permissions over the token's role, ADR-022 carries the same token
in browser cookies, ADR-029 throttles the anonymous credential surface, ADR-032 hashes the password,
and ADR-033 checks resource ownership from a token claim. None of them lets a **third-party identity
provider** vouch for the user. The word "federated" already appears in the ADR set (ADR-007 / ADR-008),
but it means service-to-service JWKS trust between our own hosts, not a Google or GitHub account
signing a person in.

We wanted social sign-in (Google and GitHub at the outset, Apple since) without giving up the invariant that the rest of the system
depends on: **inside the app, a user is always our local `User` carrying our own JWT.** External
identity should be an *entry path* that terminates in the same local token pair every other flow
produces, not a parallel identity system that downstream services would have to learn to validate. It
also had to be optional: most hosts, tests, and local dev runs have no OAuth secrets and must keep the
JWT-only pipeline untouched, the same inert-until-configured posture as `AddPermissions` (ADR-020).

## Decision
Add an opt-in external-login path that federates Google, GitHub and Apple sign-in at the edge and immediately
**exchanges the external identity for the app's own local JWT pair**, linking the external account to
a local `User`.

- **Scheme registration is config-gated per provider.** `AddExternalAuthProviders` reads the `OAuth` section
  and enables Google, GitHub and/or Apple, each one only when that provider's `OAuth:<Provider>:ClientId` is
  present (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/ExternalAuthExtensions.cs`); with
  none of the three configured and no `OAuth:Oidc:<Name>` provider either it returns without touching the
  pipeline, so `AddCommonAuthentication`'s JWT-only default is left exactly as it was. `AddAuthentication()`
  is called with no argument so it appends schemes rather than resetting the JWT bearer default. For Google
  and GitHub a configured `ClientId` with a missing `ClientSecret` fails fast at startup. Apple carries no
  static client secret: the handler mints a short-lived ES256 JWT from the developer's private key
  (`GenerateClientSecret`, `ExternalAuthExtensions.cs`), so its fail-fast set is `OAuth:Apple:TeamId`,
  `OAuth:Apple:KeyId` and `OAuth:Apple:PrivateKeyPem` instead, and its callback path is
  `/auth/callback/apple`. The UI decides its Google/GitHub/Apple buttons (`GoogleEnabled` / `GitHubEnabled` /
  `AppleEnabled`) from its own configuration: `ConfigurationOAuthUISettings`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/ConfigurationOAuthUISettings.cs`) shows
  one when the host has that provider's `ClientId` or when a boolean `OAuth:<Provider>Enabled` flag is true. The
  flag serves heads that never hold a client id (WebAssembly and native), so a button can show for a provider
  whose scheme the API has not registered, and its challenge then answers 404.
- **A short-lived cookie carries the external principal, nothing more.** The provider callback signs
  into a dedicated `ExternalLogin` cookie scheme (`mmca_external_login`, HttpOnly, SameSite=Lax, a
  10-minute lifetime). It exists only to hand the external claims from the provider callback to the
  controller; it is never the app session. GitHub is asked for the `user:email` scope because its
  default scope omits the email the exchange needs.
- **`OAuthControllerBase.CompleteAsync` performs the exchange.** The challenge endpoints redirect to
  the provider and back to `CompleteAsync`, which authenticates the `ExternalLogin` cookie, extracts
  `(provider, providerKey, email, firstName, lastName, emailVerified)` from the standard claims
  (`ExternalIdentity.FromClaims`, `MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/ExternalIdentity.cs`; `emailVerified` fails closed, so an absent or unparseable `email_verified` reads as unverified), and calls `IAuthenticationService.ExternalLoginAsync` with all six, the second-factor code (none
  yet) and the caller's address and user agent
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`, `SignInAsync`). On success, or when the only thing missing is a second-factor code, it signs the external cookie
  out. A refused completion (a refused `code_challenge`, missing claims or a sign-in failure) redirects
  before that sign-out, so the cookie then lasts until its 10-minute expiry.
- **Tokens never ride the redirect URL.** `CompleteAsync` mints a single-use opaque code, stashes the
  minted token pair server-side in the cache under a short TTL, and redirects carrying that code and
  never a token: the web redirect adds the `returnUrl`, and both targets echo the client's opaque
  `state` when the challenge carried one (`OAuthControllerBase.cs`).
  The redirect target defaults to `OAuth:UIBaseUrl`, but when the stashed `returnUrl` is an absolute URI
  whose custom scheme is allow-listed in `OAuth:AllowedReturnUrlSchemes` it targets that native-app URL
  instead, so a system-browser `WebAuthenticator` window captures the code and closes (ADR-043); an
  empty allowlist (the default) keeps the web-only behavior exactly, and http/https `returnUrl`s never
  match, so the allowlist cannot become an open redirect. Completion errors follow the same branch,
  except that when the `ExternalLogin` ticket does not authenticate the stashed `returnUrl` is gone
  and the error always goes to the web login page. A provider round trip that fails
  before the completion is redirected with `error=oauth_failed` instead of surfacing as a 500
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs`). The
  UI calls `ExchangeAsync` (`POST`) out of band to swap the code for the tokens; the
  code is burned on first use, and a missing, replayed, or expired code yields HTTP 400. A client
  that sent an S256 `code_challenge` with its challenge request (RFC 7636) redeems only with the
  matching `code_verifier`, and a web flow started without one redeems with the code alone
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthProofKey.cs`, `ExchangeAsync` at `OAuthControllerBase.cs`, verifier check). A malformed
  challenge is refused with `invalid_code_challenge` on web and native alike before
  `ExternalLoginAsync` runs, so no account is created or linked and no token pair is minted
  (`OAuthControllerBase.cs`, `OAuthReturnUrls.cs`). The same helper
  refuses a native completion that sent no challenge with `code_challenge_required`, because any app
  can register the same custom scheme and capture the code (`OAuthReturnUrls.cs`). Only a web flow
  can therefore start without one. The framework's MAUI broker sends the challenge. Access and
  refresh tokens never land in the address bar, browser history, the `Referer` header, or
  upstream access logs.
- **An enrolled second factor is asked for, not refused.** When `ExternalLoginAsync` answers exactly
  `Authentication.TwoFactorRequired`, `CompleteAsync` keeps the identity the provider vouched for on the
  server, under the same single-use code, and redirects as it does for a success, so nothing in the address says
  that a code is needed (`OAuthControllerBase.cs`). The first exchange then answers
  `Authentication.TwoFactorRequired`, the shared `/auth/oauth-complete` page asks for an authenticator or
  recovery code, and the next exchange carries it in the body as `TwoFactorCode` and runs
  `ExternalLoginAsync` again with it. The app passes the code, the address and the user agent to
  `IssueTokensAsync`, which checks the lockout before it looks at the code, counts a wrong one toward the
  account's sign-in lockout and clears the count only when the factor verified
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Sessions.cs`, `AuthenticationServiceBase.SignInGates.cs`). One sign-in waits 5 minutes and ends at the fifth wrong
  code, and a wrong code never renews the wait
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/WaitingExternalSignIns.cs`). A lockout or a server fault leaves it waiting, and any other refusal ends it.
- **The exchange resolves to a local `User`, three ways, and guards the by-email link.**
  `ExternalLoginAsync` (app-level, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.ExternalLogin.cs`)
  receives the provider's assertion as its `bool emailVerified` parameter, the contract's only proof
  of the address
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IAuthenticationService.cs`, parameter doc), opens the transaction (`AuthenticationService.ExternalLogin.cs`) and runs the
  workflow body in `ExternalLoginCoreAsync` (`AuthenticationService.ExternalLogin.cs`), which
  first looks the user up by `LoginProvider` + `ProviderKey` (`AuthenticationService.ExternalLogin.cs`). Missing,
  it **validates the provider-supplied email before it searches on it**: `Email.Create(email)`
  (`AuthenticationService.ExternalLogin.cs`) is checked as a `Result`, and an unparseable claim value **rejects**
  the sign-in with an `Error.Validation` carrying code `Auth.ExternalEmailInvalid`
  (`AuthenticationService.ExternalLogin.cs`). This address is the one email in the system no request-level
  validator has already gated (it arrives in an OAuth claim, not in a validated request), and the
  by-email lookup that follows (`AuthenticationService.ExternalLogin.cs`) compares against the validated `Email`
  value object rather than the raw claim string. When an account already owns that email, the service asks
  the account itself for the link (`AuthenticationService.ExternalLogin.cs`). `User.LinkExternalProvider`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.ExternalLogin.cs`) returns a
  `Result` and runs three guards
  before anything is linked. First, **one provider link per user**: an account that is already
  externally linked at all (`IsExternalLogin`, `User.ExternalLogin.cs`) is **rejected** with
  an `Error.Conflict` carrying code `Auth.ExternalProviderAlreadyLinked` (`User.ExternalLogin.cs`),
  because the aggregate holds a single `(LoginProvider, ProviderKey)` pair and linking a second
  provider would overwrite the first and strand the original login. The same refusal covers the
  *same* provider under a different key: the service asks only after the provider-plus-key
  lookup missed, so the key differs, and a different key is a different account at the provider,
  which re-keying would hand this account to (`User.ExternalLogin.cs`). The check runs
  first, so it refuses whatever the provider asserts. Second, the account-takeover guard: when
  `emailVerified` is false (`User.ExternalLogin.cs`) it **rejects** the sign-in with
  `Auth.ExternalEmailNotVerified` (`User.ExternalLogin.cs`)
  instead of linking, so an unverified provider assertion cannot claim an existing local account.
  Third, the **pre-registration takeover guard**: an account that still signs in with a password
  (`User.HasLocalPassword`, checked at `User.ExternalLogin.cs`) is **rejected** with
  `Auth.ExternalLinkRequiresLocalSignIn`, because a provider-verified address proves only
  the provider's side and nothing proves the local row's address was ever confirmed (the reasoning is
  in the 2026-09-07 revision, item 3). The refusal message tells the person to sign in with email and
  password and that the provider's sign-in is not available for this account: there is no
  flow that links a provider from a signed-in profile. Only
  when all three guards pass does it **link** the external provider to that account
  (`User.ExternalLogin.cs`). The link also marks the account's address confirmed and raises
  `UserEmailVerified`, even when it was confirmed before, because every link is a fresh proof of the
  address (BR-272). When no account owns the email it
  **creates** a new `Attendee` via `User.CreateExternal` (`AuthenticationService.ExternalLogin.cs`; an external
  user has empty password hash/salt and carries `LoginProvider` / `ProviderKey`). The same
  `emailVerified` value reaches both branches: the provider's assertion does not gate the create
  (GitHub asserts nothing, and refusing would close GitHub sign-up), but it is passed to
  `User.CreateExternal` as a sixth `emailVerified` argument and rides the `UserRegistered` event,
  which `RecordNewAccountAsync` has the new account raise through `User.AnnounceRegistration`
  (`AuthenticationService.ExternalLogin.cs`, `User.Announcements.cs`). It also settles the account's confirmation state
  (ADR-116): a verified assertion starts the account confirmed
  (`IsEmailConfirmed = emailVerified`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`), while a provider
  that asserts nothing starts it unconfirmed and `RecordNewAccountAsync` schedules a confirmation
  link like a local registration's (`AuthenticationService.ExternalLogin.cs`). An existing account
  (matched by provider key, or linked by email) then passes
  `CheckExistingExternalAccount` before anything is saved (`AuthenticationService.ExternalLogin.cs`, called under `!isNewUser`). Its first gate is the administrator lock: `CheckNotLocked`
  refuses a locked account with an `Error.Unauthorized` carrying code
  `Auth.AccountLocked`, the same check the password and refresh hooks apply. Its second gate is the privileged-account email rule: a confirmed account passes
  untouched, which includes one just linked by email, so the rule only ever decides for an account matched by
  provider key; an unconfirmed one is marked confirmed through `user.ConfirmEmail()` when this sign-in's
  provider asserted the account's own address as verified, and otherwise
  `CheckPrivilegedAccountConfirmed` refuses an Organizer,
  ContentEditor or speaker-linked account with `Authentication.EmailNotConfirmed` while an attendee
  signs in unconfirmed, the same rule password sign-in and refresh apply. A brand-new
  account cannot be locked and is an attendee, so the create case skips both. On every success path
  (provider-key match, link, or create) the exchange then calls
  `IssueTokensAsync` (`AuthenticationService.ExternalLogin.cs`), which opens a refresh **session** for the device through the
  shared workflow (hash at rest, per-user cap, rotation chain) instead of stamping a plaintext
  refresh token on the aggregate, so the caller receives the same `AuthenticationResponse` shape as a
  local login.
- **The linkage is two nullable columns and a filtered unique index.** `User.LoginProvider`
  (`varchar(50)`) and `User.ProviderKey` (`varchar(256)`) are null for local accounts;
  `IsExternalLogin` is derived from `LoginProvider is not null`. In ADC's per-service Identity database
  both columns are created by the Identity `InitialCreate` migration
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260606053130_InitialCreate.cs`),
  which also created the unique index over the pair. A later migration re-creates that index
  with the soft-delete filter appended, so it now covers only live linked rows
  (`[LoginProvider] IS NOT NULL AND [ProviderKey] IS NOT NULL AND [IsDeleted] = 0`, `20260827015341_MultiDeviceRefreshSessionsAndAuditDeletionColumns.cs`, model snapshot
  `SQLServerDbContextModelSnapshot.cs`), so one external identity cannot map to two live local
  accounts while local (null,null) accounts are unconstrained (a single account holds at most one
  identity because the pair on the row is single-valued, not because of the index). (ADC's `Source/Hosting/` carries
  four per-module migration projects, Identity, Conference, Engagement and Notification, alongside
  `MMCA.ADC.AppHost`, so the
  Identity database's own `InitialCreate` is the only place these columns are created: there is no
  standalone provider-fields migration and no combined single-DB migration project in the repo.)
  `User.Anonymize` clears both fields on erasure (ADR-005).
- **New external users re-use the local registration side-effect.** A brand-new external `User`
  publishes the same post-commit `UserRegistered` integration event the local `RegisterAsync` path
  publishes, so Conference runs the BR-207 speaker email-match auto-link asynchronously. The first
  token does not yet carry `speaker_id`; it is picked up on the next refresh (the same eventual
  consistency the local path accepts).

The contract lives in the framework but the behavior is app-supplied: the `IAuthenticationService`
interface member `ExternalLoginAsync` has no default body, and `AuthenticationServiceBase` declares
it abstract in its partial `AuthenticationServiceBase.AlternateSignIn.cs`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.AlternateSignIn.cs`; class doc `AuthenticationServiceBase.cs`), so every app implements it and a
signature change is a compile error rather than a silent bypass. The interface remarks state the
link-only-when-verified contract
(`IAuthenticationService.cs`): a new account's address is confirmed, and an existing account
found by address is linked, only when `emailVerified` is true. An app that offers no external
sign-in implements the member as an explicit refusal, so a host that never wires the flow degrades
safely rather than silently succeeding. An app whose `ExternalLoginAsync` links accounts also
overrides the protected virtual `HasExternalLoginAsync`
(`AuthenticationServiceBase.AlternateSignIn.cs`), which defaults to false
and is asked only by `HasSignInMethodBesidesPasskeysAsync` before an account's last
passkey is deleted, so an externally linked account still counts as having another sign-in method
(ADR-139). ADC overrides it with `user.IsExternalLogin` (`AuthenticationService.cs`); Store,
which links nothing, keeps the default.

Adoption is **ADC only**, and partial adoption is by design (ADR-018 / ADR-020 model the same "shipped
in the framework, adopted by one app" shape). ADC's Identity module supplies a sealed `OAuthController`
subclass carrying the class-level `[ApiController]` / `[Route("auth/oauth")]` / `[ApiVersion("1.0")]`
attributes (not reliably inherited), its `AuthenticationService` overrides `ExternalLoginAsync`, its
Identity service host calls `AddExternalAuthProviders`, and the AppHost passes the UI's HTTPS endpoint
to the Identity service as `OAuth__UIBaseUrl` so the post-exchange redirect lands on the UI host.
**MMCA.Store does not adopt external login:** it registers no OAuth schemes, defines no `OAuthController`,
adds no provider fields to its `User`, and implements `ExternalLoginAsync` as an explicit refusal, an
`Error.Validation` carrying code `Auth.ExternalLoginNotSupported`
(`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`). Its Identity story stays local-credential + RS256 only.
**MMCA.Helpdesk does not adopt it either:** it has no `OAuthController` and no `AddExternalAuthProviders` call, and
its `IdentityAuthenticationService`
(`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Application/Users/Authentication/IdentityAuthenticationService.cs`)
refuses with an `Error.Unauthorized` carrying code `User.ExternalLoginUnavailable`.

## Rationale
- **Terminate federation at the edge, keep one internal identity.** Exchanging the external principal
  for a local JWT the moment the callback returns means every downstream concern (JWKS validation,
  permissions, ownership, session cookies) sees the token it already understands. External identity
  never leaks past the controller, so the rest of the system needs no changes.
- **Code-in-cache beats tokens-in-URL.** A redirect is a `GET` that the browser records and proxies
  log; putting the tokens behind a single-use, short-TTL, server-side code keeps credentials out of
  every place a URL is written down, at the cost of one extra out-of-band `POST`.
- **Link-by-email, do not fork the account.** Matching an incoming external email to an existing
  account and attaching the provider (rather than minting a second `User`) keeps a person's bookmarks,
  notifications, and speaker link on one identity regardless of how they signed in.
- **Inert until configured mirrors the framework's other opt-ins.** Gating each provider on its
  `ClientId`, and an app with no external sign-in answering `ExternalLoginAsync` with an explicit
  refusal, means a host with no OAuth secrets (most tests, local dev, Store and Helpdesk) behaves exactly as
  before, the same posture as ADR-020.
- **The app owns account creation, the framework owns the handshake.** The OAuth handshake, cookie,
  and code exchange are generic and live in the framework; the `User` factory surface, default role,
  and claim set are app-specific and stay in the subclass, so the flow composes with each app's
  existing registration rules instead of duplicating them.

## Trade-offs
- **Opt-in per app, and easy to half-wire.** The flow needs four cooperating pieces (scheme
  registration, the controller subclass, the service override, and the `OAuth__UIBaseUrl` redirect
  target). A host that registers schemes but forgets the controller, or configures a `ClientId`
  without the matching UI flags, gets a broken or invisible button, the same audit-the-inventory
  caveat as ADR-020. Adopting it also requires the migration that adds the provider columns.
- **The verified-email guard is enforced by ADC, not by the framework.** Link-by-email would let an
  unverified address attach to an existing account, so ADC gates the auto-link on a provider-asserted
  verified email rather than trusting the address outright. The framework supplies the assertion
  and states the contract: its provider registrations map the provider's claim onto one
  `email_verified` claim, for Google
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/ExternalAuthExtensions.cs`, legacy `verified_email`) and for Apple, `ExternalIdentity.FromClaims`
  reads it fail-closed (`ExternalIdentity.cs`) and passes it as the `emailVerified` argument,
  and the interface remarks say an implementation links by address only when it is true
  (`IAuthenticationService.cs`). ADC's Identity service host only calls
  `AddExternalAuthProviders`
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`). Google and Apple can pass
  the guard, as can an OpenID Connect provider marked `TrustEmail` (Revision
  2026-11-08); GitHub's OAuth flow asserts nothing, so a GitHub sign-in
  whose email matches an existing account is rejected with `Auth.ExternalEmailNotVerified`, not linked.
  The enforcement itself is app code: `Auth.ExternalEmailNotVerified` is defined in ADC's `User`
  aggregate (`User.ExternalLogin.cs`), and Store and Helpdesk, which offer no external sign-in,
  refuse every call (`Auth.ExternalLoginNotSupported` and `User.ExternalLoginUnavailable`), so the guard is
  ADC's own edge, not a framework guarantee.
- **Not exactly-once account creation across the redirect.** The exchange commits the `User` before
  the UI redeems the code; an abandoned redemption still creates (or links) the account. That is the
  intended tradeoff (the identity is real once the provider vouched for it), but it means a completed
  challenge can leave a local account whose token pair was never collected.
- **A second credential shape on `User`.** External accounts carry empty password hash/salt and rely
  on `LoginProvider` / `ProviderKey`. They are not the only password-less accounts (invitation-link,
  cleared-password and service accounts carry no provider link either; Revision 2026-11-23, item 3),
  so code that assumes every `User` has a usable password must check `User.HasLocalPassword`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`), as the link guard
  does (`User.ExternalLogin.cs`), not `IsExternalLogin`. The pair is single-valued, so a person holds at most one provider link: any
  provider identity arriving with the email of an already-externally-linked account (a second
  provider, or the same provider under a different key) is rejected
  (`Auth.ExternalProviderAlreadyLinked`) rather than relinked, and the rejection message points the
  person back at the provider already linked, or at Forgot password to set a local one
  (`User.ExternalLogin.cs`).

## Revision (2026-09-07)
Four changes from the 2026-09-07 security review.

1. **The empty credential an external account carries is explicitly non-authenticating**
   (SEC-Common-01). This record already said an external-login account is created with no password;
   what it did not say is what the password paths do with that shape.
   `AuthenticationServiceBase.LoginAsync` now refuses password login for an account with no stored
   credential before it verifies anything
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, predicate), answering exactly as it does for an unknown address, cost included.
   `ChangePasswordHandlerBase` refuses ahead of its own verify
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Users/UseCases/ChangePassword/ChangePasswordHandlerBase.cs`):
   an account with no current password has no current password to prove, so it has no
   change-password path either. The consequence for adopters is that linking a local password to an
   external account is an explicit flow, never a side effect of change-password.
2. **A completion is bound to the flow this client started** (SEC-Common-85). `OAuthFlowStateStore`
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs`)
   mints a per-attempt value before the challenge (`BeginAsync`) into device-local storage
   under one key, and the completion page round-trips it (`TryCompleteAsync`).
   A code that arrives without a matching local attempt is dropped, so a deep-linked or emailed
   completion URL cannot force the browser to sign in as the attacker's account. Enforcement follows
   the store's availability (`IsEnforced`).
3. **ADC's link-by-email requires a provider-verified address AND a password-less local account.**
   Both halves are load-bearing, and each answers a different failure. The verifier proves only the
   provider side of the address, so `ExternalLoginAsync` first refuses a link when the provider did
   not assert the email as verified
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, answering `Auth.ExternalEmailNotVerified`). It then refuses when the matched local
   account already signs in with a password (answering `Auth.ExternalLinkRequiresLocalSignIn`), because nothing proves that local row's address was ever confirmed: the account may
   have been opened by whoever merely typed the address into the registration form, and linking would
   hand that person the provider owner's account while leaving their chosen password in place. Only an account nobody can sign into with a password is claimable by an email match,
   which the aggregate states as `User.HasLocalPassword`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`, with the reasoning); the state lives on the aggregate rather than being inferred from the raw hash at
   the call site. Everyone else proves possession by signing in with the password first and linking
   the provider from their profile, which is what the refusal message tells them.
4. **The same verified-email requirement gates ADC's speaker auto-link.** The `UserRegistered` integration
   event carries `EmailVerified` (default `false`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Shared/Users/IntegrationEvents/UserRegistered.cs`),
   and the Conference-side handler links a speaker only when that flag says an external provider
   asserted the address
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`, match). An address typed into a local registration form proves nothing, and a speaker
   profile carries rights over that speaker's own record and sessions, so a local password
   registration under a speaker's address links nothing and is logged as an organizer cue instead. Sessionize-imported speakers, whose email is always null, are linked deliberately by
   an organizer through `PUT /Speakers/{id}/link` (BR-209).

## Revision (2026-10-01)
The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
Anchor refresh only: no decision or rationale changed.

- The password-login refusal in `AuthenticationServiceBase.cs` burns the cost and uses the
  `HasStoredCredential` predicate.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision or rationale changed: the by-email link guards, the external
create, and the empty-credential refusals behave as recorded.

1. The code references in this ADR were re-checked against the source. `IsEmailConfirmed = emailVerified` sits in the
   `User.CreateExternal` object initializer (the Decision citation is re-pointed in place),
   `User.HasLocalPassword` is `PasswordHash.Length > 0`, and the change-password refusal for an account with
   no stored credential (`ChangePasswordHandlerBase`) is still ahead of the lockout check and the verify.

## Revision (2026-10-26)
Re-verified against current source (ADC `main`). The external create and the empty-credential
refusals behave as recorded; the one-provider guard is now wider than recorded, one gate the
Decision omitted is now described, and ADC's `AuthenticationService.cs` and `User.cs` lines moved
after the 2026-10-21 refresh, as did the framework's password-login refusal (so the 2026-10-21
lead's "only `User.cs` and `ChangePasswordHandlerBase.cs` lines moved" no longer describes current
source).

1. **The exchange refuses an administrator-locked existing account.** After the provider-key
   lookup or the by-email link resolves an existing `User`, and before the first save,
   `ExternalLoginCoreAsync` runs `CheckNotLocked`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, guarded by `!isNewUser`), which answers `Auth.AccountLocked` when
   `User.IsLocked` holds (`LockedOn is not null`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`). The same check
   backs the password and refresh hooks (`AuthenticationService.cs`), so external sign-in
   is not a way around a lock. The Decision now says so.
2. **The one-provider guard refuses any already-externally-linked account.** The condition is
   `existingUser.IsExternalLogin` alone
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`),
   no longer paired with a `LoginProvider` mismatch, so the same provider arriving under a different
   key is refused too: the by-email link runs only after the provider-plus-key lookup missed, and a
   different key is a different account at the provider. The
   `Auth.ExternalProviderAlreadyLinked` message now names the linked provider "under a
   different account" and points at signing in with that account or Forgot password. The Decision
   and Trade-offs now say so.
3. The code references in this ADR were re-checked against the source. In `User.cs`,
   `IsEmailConfirmed = emailVerified` is in `CreateExternal` (`bool emailVerified = false`) and
   `HasLocalPassword` is `PasswordHash.Length > 0`. The password-login refusal for an account with no stored
   credential (`AuthenticationServiceBase.cs`) burns the cost through `BurnPasswordVerificationCost` on the
   `HasStoredCredential` predicate.

## Revision (2026-11-08): generic OIDC providers
**Context.** Sign-in supported exactly Google, GitHub and Apple, one hard-coded scheme and one
literal route each. An enterprise adopter needs its own identity provider (Entra ID, Okta, any
OpenID Connect issuer) by configuration, and the app's `ExternalLoginAsync` should not have to learn
a new claim shape per provider. MMCA.Common v1.281.0 (`MMCA.Common/CHANGELOG.md`) adds that.

**Decision.**
- **One scheme per configuration section.** `AddExternalAuthProviders` reads every `OAuth:Oidc:<Name>`
  section that sets a `ClientId` (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/ExternalAuthExtensions.cs`) and registers `AddOpenIdConnect(<Name>)` with the authorization code flow, PKCE, the existing
  `ExternalLogin` cookie as the sign-in scheme and the callback `/auth/callback/<Name>`.
  `Authority` and `ClientSecret` are required, and a missing one fails startup naming the key
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OidcProviderSettings.cs`); `Scopes`, `DisplayName`, `Domains` and `TrustEmail` (default false) are optional. Google, GitHub and Apple are unchanged.
- **Reserved and validated names.** `google`, `github`, `apple`, `complete`, `exchange` and `discover`
  are refused, because a name becomes a route segment beside those literal routes, and a name must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`. A domain
  claimed by two providers fails startup.
- **One claim shape for every provider.** `OnTokenValidated` replaces the principal with
  `OidcClaimNormalizer.Normalize` (`ExternalAuthExtensions.cs`), so the controller's claim
  extraction (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`)
  and the app's `ExternalLoginAsync` need no change:
  - **Provider key `{tid}|{oid}` when both claims exist, else `{iss}|{sub}`, never the email**
    (`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OidcClaimNormalizer.cs`).
    Entra ID's `sub` is pairwise per application while `oid` is the user's stable id inside the
    tenant; `iss|sub` is unique across issuers; an email can be changed by its owner or an
    administrator.
  - **`email_verified=true` survives only when the provider sets `TrustEmail` AND the token asserts
    it**. Entra ID asserts nothing, so ADC's existing link guard refuses to link an Entra
    login to an existing account by email
    (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`),
    and the SEC-ADC-01 reasoning above still applies.
  - **No `preferred_username` fallback.** The email is read from `email` alone. Entra ID puts
    `email` in the ID token only when that optional claim is configured on the app registration;
    without it the completion ends with `missing_claims` (`OAuthControllerBase.cs`). Falling back
    to `preferred_username`, which Entra does not verify, would hand the app an unverified address as
    if it were an email.
- **Generic routes.** `OAuthControllerBase` gains `GET auth/oauth/{provider}`, which challenges a
  configured OIDC scheme and answers 404 for an unknown name (since v1.352.0 the built-in routes
  answer 404 too when their provider is not configured); the literal `google`, `github` and
  `apple` routes keep precedence (`OAuthControllerBase.cs`). MAUI already builds
  `/auth/oauth/{provider}`
  (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`),
  so the mobile flow needs no change.
- **Home-realm discovery.** `GET auth/oauth/discover?email=` is anonymous on the `auth-ip` policy and
  answers `OidcDiscoveryResponse` (provider and display name) for an exact domain match, else 404
  (`OAuthControllerBase.cs`). The Common.UI login renders one button per provider and, when
  any provider declares `Domains`, an email-first "Sign in with your organization" step.
- **No proxy change.** The token still leaves through `auth/oauth/exchange`, already a default
  token-issuing path (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`).

**Consequences.**
- An adopter adds a section per identity provider; sign-up and role policy stay in the app's
  `ExternalLoginAsync`.
- An app that links external logins by verified email links an OIDC login only for a provider the
  operator marked `TrustEmail`.
- Real identity providers differ in claim shape; the framework's tests run against an in-process
  OIDC stub, so the first adopter should try its own provider before relying on it.
- Out of scope, and still in the *Enterprise-scale register* of
  [the Common backlog](../governance/common-RemediationBacklog.md): SCIM provisioning. Also out: SAML
  and per-tenant identity providers.

## Revision (2026-11-23)
Re-verified against current source. The exchange, the three by-email link guards, the external
create, the code-in-cache handoff and the framework's empty-credential refusals behave as recorded;
the existing-account check gained a second gate, the set of verified-email sources and password-less
account shapes is wider than recorded, the provider-key index now excludes soft-deleted rows, and
ADC's `AuthenticationService.cs` and `User.cs` lines and several framework lines moved.

1. **An existing account passes the privileged-account email rule, not only the lock.**
   `ExternalLoginCoreAsync` runs `CheckExistingExternalAccountAsync`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`, under `!isNewUser`) before the save. After `CheckNotLocked`, a confirmed
   account passes; an unconfirmed one is confirmed through `user.ConfirmEmail()` when the provider
   asserted the account's own address as verified, and otherwise
   `CheckPrivilegedAccountConfirmed` refuses an Organizer,
   ContentEditor or speaker-linked account with `Authentication.EmailNotConfirmed`, the
   owner decision recorded that password sign-in and refresh apply
   too. An attendee still signs in unconfirmed. The Decision now says so.
2. **Google is not the only verified-email source.** The Identity service host maps
   `email_verified` for Google
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`) and Apple,
   and an OIDC provider passes it through under `TrustEmail` (Revision 2026-11-08). The Trade-offs
   now name all three; GitHub still asserts nothing.
3. **More password-less shapes and a second `EmailVerified` source.** An invitation link
   provisions an attendee with no local password and its address confirmed
   (`User.CreateFromInvitation`, `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.cs`, doc),
   which a later external login asserting the same verified address can claim by email, because the
   SEC-ADC-01 guard keys on `HasLocalPassword` (`User.cs`, checked at
   `AuthenticationService.cs`). Two other ways reach that shape: `User.ClearPassword`
   (`User.cs`) and `User.CreateServiceAccount` (`User.cs`, empty credentials, unconfirmed), and `TryLinkProviderToExistingAccountAsync` has no service-account check
   (`AuthenticationService.cs`). A machine client's address sits under
   `clients.adc.invalid` (`ServiceAccounts.cs`), so only an OIDC provider marked `TrustEmail` that
   asserts such an address could claim one, and machine clients are off by default. None of these
   shapes sets `IsExternalLogin`, so the Trade-offs now name `HasLocalPassword` as the check. The
   redemption raises `UserRegistered` with `EmailVerified: true`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/UseCases/RedeemSignInLink/RedeemSignInLinkHandler.cs`),
   so the Conference speaker auto-link (gate at
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Application/Users/IntegrationEventHandlers/UserRegisteredHandler.cs`)
   also runs for an invited account: the flag means the address was proven (by a provider or by
   mailbox delivery), not only that an external provider asserted it, as the 2026-09-07 revision,
   item 4, words it.
4. **The provider-key index excludes soft-deleted rows.** The columns are still created only by
   `InitialCreate` (`20260606053130_InitialCreate.cs`), but the index is dropped and re-created
   with `[IsDeleted] = 0` appended
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260827015341_MultiDeviceRefreshSessionsAndAuditDeletionColumns.cs`, snapshot `SQLServerDbContextModelSnapshot.cs`). The Decision now says so.
5. The code references in this ADR were re-checked against the source. The `mmca_external_login` cookie is
   HttpOnly, Lax and lasts 10 minutes, `Anonymize` clears both provider fields, the `IAuthenticationService` member
   defaults to not supported, and `UserRegistered`'s `EmailVerified` defaults to `false`.

## Revision (2026-12-06)
Re-verified against current source. The exchange to a local JWT pair, the code-in-cache handoff, the
three ordered by-email link guards with their codes, one provider link per user, the external create
and the existing-account gates behave as recorded; how the verified-email assertion reaches ADC
changed, the not-supported default is gone, the exchange gained an optional proof key, and ADC's
`AuthenticationService.cs`, `User.cs` and the framework's `ExternalAuthExtensions.cs` lines moved.

1. **The verified-email assertion is a parameter, not an ADC verifier.** `IExternalLoginEmailVerifier` and
   `HttpContextExternalLoginEmailVerifier` no longer exist as types in any repo.
   `IAuthenticationService.ExternalLoginAsync` takes `bool emailVerified`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/IAuthenticationService.cs`), whose remarks state the
   contract: confirm a new account's address, and link an existing account found by address, only when it is
   true. `OAuthControllerBase.ExtractClaims` returns it as a sixth tuple field, reading the normalized
   `email_verified` claim fail-closed
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`), and `CompleteAsync`
   passes it on. The Google and Apple claim mapping lives in the framework (`ExternalAuthExtensions.cs`), not
   in ADC's Identity service host, which only calls `AddExternalAuthProviders` (`Program.cs`). ADC passes the
   value through `ExternalLoginCoreAsync` to `TryLinkProviderToExistingAccount`, which checks it, and
   `User.CreateExternal`. The enforcement is still ADC code. The Decision's "runs ahead of the verifier, so
   saying no costs no external round trip" no longer applies (there is no verifier call) and now reads that
   the one-provider check refuses whatever the provider asserts. The Decision and Trade-offs now say so.
2. **`ExternalLoginAsync` has no framework default.** The interface member has no body, and
   `AuthenticationServiceBase` declares it abstract
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`, class doc), so `Auth.ExternalLoginNotSupported` is no longer a framework code. Store implements an
   explicit refusal carrying that code
   (`MMCA.Store/Source/Modules/Identity/MMCA.Store.Identity.Application/Users/AuthenticationService.cs`, code); Helpdesk implements no `IAuthenticationService`, so it no longer appears in the
   non-adopting-host list. "Degrades safely" still holds, because each app refuses explicitly. The
   Decision, Rationale and Trade-offs now say so.
3. **The code exchange accepts an optional PKCE verifier.** A client whose challenge request carried
   an S256 `code_challenge` redeems only with the matching `code_verifier`; a flow started without
   one redeems with the code alone (`OAuthControllerBase.cs`, `ExchangeAsync`, verifier check). The Decision now says so.
4. **The link and existing-account helpers are synchronous.** `TryLinkProviderToExistingAccountAsync` is now
   the private static `TryLinkProviderToExistingAccount`, and `CheckExistingExternalAccountAsync` is
   `CheckExistingExternalAccount`; order, codes and logic are unchanged. A new account's `UserRegistered`
   event and, when the provider asserted nothing, its confirmation link are raised by `RecordNewAccountAsync`
   (`AuthenticationService.cs`).
5. The code references in this ADR were re-checked against the source. `User.HasLocalPassword` is now
   `=> this.HasStoredPassword()`, and `Anonymize` clears both provider fields.

## Revision (2026-12-08)
Re-verified against current source. The exchange, the link guards, the existing-account gates and the abstract
`ExternalLoginAsync` with no framework default behave as recorded; the framework's `AuthenticationServiceBase`
is now a partial class, and one external-login extension point was missing from the Decision.

1. **An account-linking app overrides `HasExternalLoginAsync`.** `AuthenticationServiceBase` has a
   protected virtual `HasExternalLoginAsync` that answers false by default
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.AlternateSignIn.cs`, which names an app whose `ExternalLoginAsync` links accounts as the overrider).
   Its only caller is `HasSignInMethodBesidesPasskeysAsync`, which counts a stored
   password hash or an external login before an account's last passkey is deleted (ADR-139). ADC
   overrides it with `user.IsExternalLogin`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`); Store does not override it. The Decision now says so.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-19)
Re-verified against current source. The exchange to a local JWT pair, the code-in-cache handoff, the
three ordered by-email link guards with their codes, the external create and the existing-account
gates behave as recorded. The completion now checks the proof-key challenge before the exchange,
the redirect description was incomplete, and two
statements in the 2026-09-07 revision (what the flow binding does without storage, and how a password
account links a provider) no longer describe current source.

1. **A malformed challenge is refused, and so is a missing native one.** `CompleteAsync` asks
   `ChallengeRefusal` before `ExternalLoginAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`, code
   constant; helper
   `MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/OAuthReturnUrls.cs`). A
   malformed challenge answers `invalid_code_challenge` on web and native alike, and creates, links and
   mints nothing. The helper also refuses an allow-listed custom-scheme completion that sent no
   challenge, with `code_challenge_required` (`OAuthReturnUrls.cs`). The check treats null and
   empty alike (`OAuthReturnUrls.cs`), because the challenge stashes a null item when none was sent
   (`OAuthControllerBase.cs`) and ASP.NET Core's properties serializer reads it back
   as an empty string. v1.343.0 introduced the refusal and v1.347.0 made it hold after a real provider
   round trip; the tests now pass the properties through that serializer
   (`MMCA.Common/Tests/Presentation/MMCA.Common.API.Tests/Controllers/Auth/OAuthControllerBaseProofKeyTests.cs`).
   This supersedes item 3 of the 2026-12-06 revision for native flows: only a web flow that sent no
   challenge redeems with the code alone.
   The framework's MAUI broker sends the challenge
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Maui/Capabilities/Auth/MauiExternalAuthBroker.cs`),
   so its flow is bound; any other native client must do the same to sign in. The Decision now says so.
2. **The redirect carries more than the code, and not every error reaches the native URL.** The web
   redirect adds `returnUrl` and both targets echo the client's `state`
   (`OAuthControllerBase.cs`). When the `ExternalLogin` ticket does not authenticate, the
   error goes to the web login page whatever the client was. A round trip that fails
   before the completion is redirected with `oauth_failed` through `OnRemoteFailure`
   (`OAuthReturnUrls.cs`, wired at `ExternalAuthExtensions.cs`). The
   Decision now says so.
3. **The flow binding fails closed.** On a host with no device-local storage
   `OAuthFlowStateStore.TryCompleteAsync` refuses every completion
   (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Auth/OAuth/OAuthFlowStateStore.cs`, refusal, `IsEnforced`), and an absent or empty returned state is refused too. This supersedes "Enforcement follows the store's availability" in the 2026-09-07
   revision, item 2. The one key holds up to five concurrent attempts, each good for
   ten minutes. The native flow starts with
   `BeginWithCodeVerifierAsync`, which keeps the proof-key verifier beside the state, and the
   completion page reads it back through `FindCodeVerifierAsync`.
4. **A password account has no link-from-profile path.** The
   `Auth.ExternalLinkRequiresLocalSignIn` message says to sign in with email and password and that
   the provider's sign-in is not available for this account
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`).
   The only caller of `User.LinkExternalProvider` is the by-email link itself, so the last
   sentence of the 2026-09-07 revision, item 3 (link from the profile after signing in) does not
   describe current source. The guard and its reasoning are unchanged. The Decision now says so.
5. **Password login refuses a second account shape the same way.** The refusal for an account with no
   stored credential is now part of `CanSignInWithPassword`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Login.cs`, called, cost burned, `HasStoredCredential`), which also refuses a machine
   client's service account whatever it stores (ADR-140). Both answer as an unknown address does.
6. The code references in this ADR were re-checked against the source.

## Revision (2026-12-23)
The `google`, `github` and `apple` routes exist on every host, but their schemes are registered only
when credentials are configured. Challenging an absent scheme threw, so `GET auth/oauth/google` answered
500 on a host without Google sign-in. The challenge is now a `RegisteredSchemeChallengeResult`
(`MMCA.Common/Source/Presentation/MMCA.Common.API/Authentication/RegisteredSchemeChallengeResult.cs`), which looks the scheme up when
it executes and answers 404 when it is not registered, the answer an unknown name on the generic route
already got. The action signatures did not change.

## Revision (2026-12-24)
The takeover rules did not change, and neither did their order, error codes or messages. What changed is
who applies them. ADC's `AuthenticationService` checked the three guards and then called a
`User.LinkExternalProvider` that linked whatever it was given, so any other caller could link an account
past the guards. `User.LinkExternalProvider(loginProvider, providerKey, emailVerified)` now runs the guards
itself and returns a `Result`: the link, or the refusal
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.ExternalLogin.cs`). The service
passes the provider's assertion and returns the failure as it is
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.cs`).
An app that links by address should do the same: put the rules on its own `User`, not in the caller.

The registration event moved the same way. Since v1.353.0 only the aggregate may raise its domain events,
so the service calls `User.AnnounceRegistration`
(`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.Announcements.cs`). The Decision
and Trade-offs are corrected in place. Store still offers no external sign-in.

## Revision (2026-12-24): second factor on an outside sign-in
MMCA.Common v1.354.0. An outside sign-in of an account with an enrolled second factor used to end in a redirect
to the sign-in page with `error=Authentication.TwoFactorRequired`, where nothing could take the code, so such an
account could not sign in through a provider at all. It now signs in with the code.

1. **The identity waits on the server, not the token pair.** No session is opened before the factor is proved.
   The entry sits under the key of the exchange code, so a flow started with a proof key needs its verifier here
   too, and a call without it finds nothing and uses up no try.
2. **The limits are constants.** 5 minutes and 5 wrong codes for one sign-in. The account's own lockout still
   applies on top, across every sign-in.
3. **The contract changed.** `ExternalLoginAsync` takes `twoFactorCode`, `ipAddress` and `userAgent`, and
   `IssueTokensAsync` takes the same three. An app returns the errors of `IssueTokensAsync` unchanged, because
   the completion waits only when the missing code is the one error
   (`WaitingExternalSignIns.cs`). `ExternalLoginAsync` runs twice for such an account, with the same
   identity, so its account checks apply both times. The address and the user agent also reach the session, which
   recorded neither for an outside sign-in before.
4. **Adoption.** ADC is still the only app with external sign-in. It registers no two-factor store, so no account
   there is asked for a code. The step itself lives in the framework's page and works on web and native heads.

From `OAuthControllerBase.cs`, the claims reading moved to `ExternalIdentity`, the proof key to
`OAuthProofKey` and the wait is `WaitingExternalSignIns`.

## Revision (2027-01-01)
Re-verified against current source. The exchange to a local JWT pair, the three by-email link guards with their
order and codes, the existing-account gates, the second-factor step and ADC as the only adopter behave as
recorded. Four statements in the live sections were incomplete or out of date and are corrected in place, and
the ADC workflow is cited in the file that holds it.

1. **Linking by email confirms the address.** `User.LinkExternalProvider`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.ExternalLogin.cs`) sets
   `IsEmailConfirmed` and calls `RaiseEmailVerified`, which raises `UserEmailVerified` for a saved account even
   when its address was already confirmed. `CheckExistingExternalAccount` therefore applies only the
   administrator lock to an account just linked; `ConfirmEmail()` and the privileged-account refusal concern
   accounts matched by provider key.
2. **A refused completion keeps the external cookie.** `CompleteAsync`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/OAuthControllerBase.cs`) signs the
   `ExternalLogin` scheme out only on a success or a second-factor wait. The refusal redirects return first, so
   `mmca_external_login` then ends at its 10-minute expiry (`ExternalAuthExtensions.cs`).
3. **The buttons have their own signal.** `ConfigurationOAuthUISettings.IsProviderEnabled` accepts the
   `OAuth:<Provider>Enabled` flag or the `ClientId`. ADC's native head sets all three flags
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI/appsettings.json`), so its buttons do not depend on which schemes the
   API registered.
4. **Helpdesk implements the contract and refuses.** `IdentityAuthenticationService` derives from
   `AuthenticationServiceBase` and answers `User.ExternalLoginUnavailable`. This supersedes the Helpdesk
   statement in the 2026-12-06 revision, item 2.
5. **The ADC workflow has its own partial file.** `ExternalLoginAsync`, `ExternalLoginCoreAsync`,
   `CheckExistingExternalAccount` and `RecordNewAccountAsync` are in
   `MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Application/Users/AuthenticationService.ExternalLogin.cs`;
   `CheckNotLocked`, `CheckPrivilegedAccountConfirmed` and `HasExternalLoginAsync` stay in
   `AuthenticationService.cs`.

## Related
ADR-004 (the RS256/JWKS token this flow exchanges the external identity *for*, and validates
everywhere after), ADR-022 (the browser cookies that carry the resulting session), ADR-029 (the
brute-force protection on the first-party credential surface this flow sits beside), ADR-032 (the
password hashing external accounts deliberately skip), ADR-020 (the inert-until-configured opt-in
posture this mirrors), ADR-005 (`User.Anonymize` clears the provider fields on erasure), ADR-043 (the
native-app callback that adds the allow-listed custom-scheme redirect branch to this flow's
`CompleteAsync`).
