# ADR-139: Passkeys (WebAuthn) as an Opt-In Sign-In and Second Factor

## Status
Accepted (2026-11-08). Ships in MMCA.Common v1.281.0 as a new package, `MMCA.Common.Passkeys`
(the package list and count are owned by `MMCA.Common/FACTS.md`). Off unless the host calls
`AddPasskeys` and sets `Passkeys:Enabled`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeySettings.cs`, default
false).
Amended 2026-11-12: MMCA.ADC is the first consumer to carry the code path,
switched off in production (see Consequences).
Revised 2026-11-23: a passkey sign-in mints through the private `IssueTokensCoreAsync` (the
issuance choke point), not the protected `IssueTokensAsync` wrapper that now runs a second-factor challenge
first; Fido2 is at 4.3.3. Revised 2026-12-06: the `PasskeyCredentials` gate is a model contributor registered
by `AddInfrastructure` ([ADR-148](148-model-contributors-for-optional-framework-tables.md)), not code in
`ApplicationDbContext`, and the `auth_time` step-up also gates two-factor enrollment. Revised 2026-12-08:
`AuthenticationServiceBase` was split into partial files by concern. Revised 2026-12-18: deleting a passkey
needs the same recent sign-in as registering one, and startup validation refuses an http origin outside
loopback and an origin outside the relying party. Revised 2026-12-25 (MMCA.Common v1.356.0): a passkey sign-in
applies the confirmed-address rule a password sign-in applies (Decision 7). Revised 2027-01-01: Decision 7
separates the sign-in refusals: a refused assertion answers `AssertionFailed` and a spent or unknown
challenge answers `Passkeys.ChallengeInvalid`, both logged, while the account checks after the assertion
log nothing in the framework.

## Context
A password plus a TOTP code is phishable: a convincing proxy page collects both and replays them
within the code's window. The only passwordless path the framework offered was the emailed sign-in
link ([ADR-116](116-identity-completions-opt-in.md), item 14), which is as strong as the mailbox.
Nothing in MMCA.Common spoke WebAuthn.

Five forces shaped the decision:

- **The token path already has one choke point.** Every interactive sign-in mints through the
  private `AuthenticationServiceBase.IssueTokensCoreAsync`, which refuses a service account and
  hands off to `AuthSessionIssuer.IssueAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.Sessions.cs`),
  which opens a refresh session ([ADR-097](097-multi-device-refresh-sessions.md)). The framework's own
  sign-ins call it directly (`AuthenticationServiceBase.Login.cs`, `AuthenticationServiceBase.Registration.cs`, `AuthenticationServiceBase.AlternateSignIn.cs`); an app-level sign-in goes through the protected `IssueTokensAsync` wrapper, which runs the
  second-factor challenge first (`AuthenticationServiceBase.Sessions.cs`). A new app-level sign-in method that mints
  through `IssueTokensAsync` (and so reaches `IssueTokensCoreAsync`) inherits sessions, sign-in history and revocation with no second path.
- **The second-factor claim already exists.** `mfa` is an amr-style claim whose presence is the
  assertion and whose value names the method (`otp`, `recovery`; `MMCA.Common/Source/Core/MMCA.Common.Shared/Auth/AuthClaimTypes.cs`), and a refresh carries it
  over (`AuthenticationServiceBase.Sessions.cs`).
- **WebAuthn verification is security-critical parsing.** Attestation and assertion verification means
  CBOR, COSE keys, signature formats and origin binding. The maintained .NET library for it,
  Fido2NetLib, pulls `NSec.Cryptography` and the native libsodium.
- **Native code stays out of the core.** [ADR-134](134-cloud-neutral-core-vendor-adapters.md) keeps
  third-party SDKs in adapter packages a host opts into, and every consumer references
  Infrastructure, so a dependency there ships in every host whether or not it uses passkeys.
- **Common has no user entity.** The user row is the app's ([ADR-116](116-identity-completions-opt-in.md)),
  so a credential table owned by the framework has to key on the user id alone and ask the app
  whatever it needs to know about the account.

## Decision
**Passkeys are a framework opt-in: WebAuthn verification lives in its own package, credentials in a
gated framework table, and a passkey sign-in mints the normal token pair with `mfa=passkey`.
Registering or deleting a passkey needs an interactive sign-in at most ten minutes old, judged by a new
`auth_time` claim. Web heads only.**

1. **One package holds the WebAuthn library, behind a core contract.** `MMCA.Common.Passkeys` references
   Application and the `Fido2` package and nothing else
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/MMCA.Common.Passkeys.csproj`), at 4.3.3
   (`MMCA.Common/Directory.Packages.props`; the comment there states why it is kept to one reviewed version
   and inside this package). The CPM entry is a bare version, which NuGet reads as a floor (`[4.3.3, )`); what
   holds it to 4.3.3 is the committed lock file
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/packages.lock.json`) restored with `--locked-mode` in CI
   (`MMCA.Common/.github/workflows/ci.yml`). It supplies the internal `Fido2PasskeyCeremony` behind the core
   `IPasskeyCeremony` (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/Fido2PasskeyCeremony.cs`). Two gates keep
   the boundary true:
   - **Build time.** `EnforcePasskeysBoundary` fails any other `MMCA.Common.*` project that references
     `MMCA.Common.Passkeys` or declares a package reference whose id starts with `Fido2` or is
     `NSec.Cryptography` or `libsodium`; `*.Tests` projects are exempt as the package's consumers
     (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`).
   - **Test time.** `PasskeysIsolationTests` asserts that no core layer, nor Aspire, the testing
     packages or the MCP package, names a type from `MMCA.Common.Passkeys`, `Fido2NetLib` or `NSec`,
     or references an assembly with those prefixes or `libsodium`
     (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Passkeys/PasskeysIsolationTests.cs`).
2. **One call registers it.** `services.AddPasskeys(configuration)` binds the `Passkeys` section with
   `ValidateOnStart` and a validator, and registers the ceremony, the challenge store and
   `IPasskeyService`
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeysServiceCollectionExtensions.cs`). The
   section carries `Enabled`, `RelyingPartyId`, `RelyingPartyName`, `Origins` and `DataSourceName`
   (`PasskeySettings.cs`). While `Enabled` is true the validator names each missing key and
   refuses an origin that is not absolute, an `http` origin whose host is not loopback (`localhost`,
   `*.localhost`, `127.0.0.1` and `[::1]` are), and an origin whose host is neither `RelyingPartyId`
   nor a subdomain of it
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeySettingsValidator.cs`; the two host rules).
3. **A startup tripwire catches the silent half-configuration.** `Passkeys:Enabled` true with no
   `IPasskeyCeremony` registered fails startup naming the package and the call
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`), the same check native push already had, because without it every passkey route would
   answer 404 and nothing would say why.
4. **Credentials live in a gated, hard-deleted framework table.** `PasskeyCredential` is flat
   bookkeeping beside `RefreshSession`: no audit stamps, no soft-delete flag, deleted outright
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Auth/PasskeyCredential.cs`); the EF store removes
   the row (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/EFPasskeyCredentialStore.cs`, `Remove`).
   Nothing in the row is secret (`PasskeyCredential.cs`). `PasskeyCredentials` is mapped only
   while `Passkeys:Enabled` is true and only on the source `Passkeys:DataSourceName` names, decided
   by the internal `PasskeyCredentialModelContributor`, an `IModelContributor` in the
   `AfterEntityPasses` phase
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/PasskeyCredentialModelBuilderExtensions.cs`, `AppliesTo`) that `AddInfrastructure` registers with `TryAddEnumerable`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), the
   optional-table shape of [ADR-148](148-model-contributors-for-optional-framework-tables.md). With
   no `AddPasskeys` call the settings read as their disabled defaults, so no model changes.
   `DesignTimeDbContextOptions.EnablePasskeys`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextOptions.cs`)
   adds the same contributor for `dotnet ef` (`DesignTimeDbContextHelper.cs`).
5. **Challenges are single-use, five minutes, in the shared store.** `PasskeyChallenges.IssueAsync`
   stores the issued options under a random 32-hex flow id for `Lifetime` (5 minutes), and
   `RedeemAsync` reads and burns the entry inside `lock:passkeys:challenge:{flowId}`, reading the
   shared store so a flow burned on one replica misses on every other
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyChallenges.cs`), the OAuth exchange-code pattern ([ADR-036](036-external-oauth-login.md)).
6. **The signature counter must advance.** `PasskeyCredential.IsSignCountAcceptable` admits a counter
   above the stored one, or zero on both sides (an authenticator that does not count, which synced
   passkeys are); anything else is a cloned key and `RecordUse` refuses it
   (`PasskeyCredential.cs`). `PasskeyService` applies the rule itself as well as through the
   library, so it does not depend on the library's own check
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyService.cs`).
7. **A passkey sign-in is a normal sign-in with `mfa=passkey`.**
   `AuthenticationServiceBase.SignInWithPasskeyAsync` runs the app's login-candidate check, then the
   confirmed-address check (`CheckEmailConfirmed`, which refuses with `Authentication.EmailNotConfirmed`
   when `RequireConfirmedEmail` is on, because a passkey says nothing about the mailbox), and mints
   through `IssueTokensCoreAsync`, passing the method `AuthClaimTypes.MultiFactorMethodPasskey`
   (`AuthenticationServiceBase.AlternateSignIn.cs`, candidate check, method and
   mint; `AuthClaimTypes.cs`), so the token pair, the refresh session and the sign-in history are
   the ones every other sign-in produces. A passkey is possession plus the authenticator's own user
   verification, so it satisfies the second factor itself, which is why it skips the second-factor
   challenge `IssueTokensAsync` would run (`AuthenticationServiceBase.AlternateSignIn.cs`). A refused
   assertion (malformed, unknown credential, bad signature, counter) answers one vague `AssertionFailed`
   and logs the specific reason as a Warning with no key material; an unknown, expired or already used
   challenge answers `Passkeys.ChallengeInvalid`, also logged as a Warning (`PasskeyService.cs`,
   `CompleteSignInAsync` and `VerifyAssertionAsync`; `PasskeyErrors.cs`). After the assertion verifies,
   a missing or service account answers `AssertionFailed`, and the login-candidate and confirmed-address
   refusals answer their own errors; `SignInWithPasskeyAsync` logs none of these
   (`AuthenticationServiceBase.AlternateSignIn.cs`).
8. **Registration and deletion need a recent interactive sign-in, judged by `auth_time`.** Every
   interactive sign-in that opens a session stamps `auth_time` (Unix seconds), and a refresh carries it UNCHANGED
   (`AuthClaimTypes.cs`; carried at `AuthenticationServiceBase.Sessions.cs`, stamped at
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Sessions/AuthSessionIssuer.cs`, and
   written as a claim by `AccessTokenContext.cs` beside it; [ADR-097](097-multi-device-refresh-sessions.md)).
   `PasskeyStepUp.IsSatisfiedBy` admits a caller whose `auth_time` is at most `MaxSignInAge` (10
   minutes) old; a token with no `auth_time` never qualifies
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyStepUp.cs`, `MaxSignInAge`, `IsSatisfiedBy`). Both registration actions check it
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Passkeys/PasskeysControllerBase.cs`), and so does deleting a passkey, which answers 403 with the same
   `Passkeys.StepUpRequired` code (`PasskeyErrors.cs`): removing a way into the account
   is as sensitive as adding one, and a stolen or refreshed token alone must not strip the owner's
   passkeys (`PasskeysControllerBase.cs`). Renaming is not gated. The same rule
   gates starting and confirming two-factor enrollment, since that also adds a way into the account
   (`PasskeyStepUp.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/TwoFactor/TwoFactorControllerBase.cs`). This is stricter than "a token under 10 minutes old, or one that carries `mfa`": both of
   those ride every refresh (a refresh resets `iat` and carries `mfa` over), so either would let a
   stolen refresh token keep a session fresh enough to plant its own passkey indefinitely
   (`PasskeyStepUp.cs`).
9. **The controller base.** `PasskeysControllerBase` (abstract; the app routes it at `auth/passkeys`)
   serves `register/options` and `register` for a signed-in caller, `GET`, `PATCH {id}` and
   `DELETE {id}`, and anonymous `signin/options` and `signin` on the `auth-ip` rate-limit policy with
   discoverable credentials (`PasskeysControllerBase.cs`). Every action answers 404 while passkeys are
   disabled. The last passkey can be deleted only while the account still has a password or
   an external login, under a per-account lock so two concurrent deletes cannot both see "one more
   remains" (`PasskeyService.cs`; `PasskeyChallenges.cs`); the app answers the external
   half by overriding `HasExternalLoginAsync`, which `HasSignInMethodBesidesPasskeysAsync` asks
   (`AuthenticationServiceBase.AlternateSignIn.cs`; the virtual, default false).
10. **One more token-issuing proxy path.** `auth/passkeys/signin` joins the same-origin proxy's
    default token-issuing paths
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/SameOriginProxy/SameOriginApiProxySettings.cs`, [ADR-131](131-same-origin-api-proxy.md)).
11. **Web only.** `IPasskeyCapability` defaults to `UnavailablePasskeyCapability`, so a MAUI head
    hides the passkey button and the add-passkey action; `AddBrowserDeviceCapabilities` swaps in the
    browser implementation over `passkeys.js`
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Capabilities/DependencyInjection.cs`). The login page offers passkeys only when `SignIn:OfferPasskeys` is true, the
    capability is available and an `IPasskeyUIService` is registered
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor.cs`),
    and browser autofill asks for a challenge only where conditional mediation is available
    (`MMCA.Common/Source/Presentation/MMCA.Common.UI/wwwroot/passkeys.js`).
12. **Service accounts never sign in with a passkey.** `SignInWithPasskeyAsync` treats an account
    whose `IAuthUser.IsServiceAccount` is true as vanished (`AuthenticationServiceBase.AlternateSignIn.cs`; [ADR-140](140-machine-clients-oauth-client-credentials.md)).

## Rationale
- **A library over hand-rolled verification.** The parsing is where WebAuthn implementations fail, and
  a maintained library with its own conformance work is the cheaper and safer owner of it.
- **A separate package keeps native code where ADR-134 puts vendor code.** A host that does not
  reference `MMCA.Common.Passkeys` restores no Fido2, NSec or libsodium, and the core layers stay
  free of a native dependency; the two gates make that a build failure rather than a review comment.
- **The existing choke point and claim.** Minting through `IssueTokensCoreAsync` with a new `mfa` value
  means sessions, sign-in history, revocation and every `IRequiresMfa` use case treat a passkey sign-in
  correctly with no change.
- **`auth_time` measures the thing that matters.** "Recently signed in" is a property of the sign-in,
  not of the access token; the claim that survives a refresh unchanged is the only one that cannot be
  kept fresh by refreshing.
- **Hard delete matches the meaning.** A removed passkey must never sign in again; a soft-deleted row
  is one query-filter mistake from doing so, and the row is a public key, not an audit record.

## Trade-offs
- **A new third-party dependency in the auth path,** with a native library behind it. Mitigated by the
  committed lock file restored in locked mode (decision 1), the package boundary and the fact that a host opts in by reference.
- **Passkeys are bound to the relying party id.** A credential registered under one
  `Passkeys:RelyingPartyId` is never offered for another, so a later domain change orphans every
  passkey (`PasskeySettings.cs`). The production domain has to be settled before the feature
  is turned on.
- **One gated table migration where enabled,** on the Identity database only.
- **Login protection does not meter passkey failures by account.** Login protection is keyed by email,
  which a discoverable sign-in does not carry before the assertion, so failures are metered per IP by
  the `auth-ip` policy instead, and a refused assertion or challenge is logged as a Warning
  (`PasskeyService.cs`).
- **A token minted before the claim shipped cannot register or delete a passkey** until its holder
  signs in again, because it has no `auth_time` (`PasskeyStepUp.cs`).
- **An app with external logins must override `HasExternalLoginAsync`,** or the last-passkey rule
  ignores the external login and refuses a delete it could allow.

## Alternatives rejected
- **Writing CBOR/COSE attestation and assertion verification ourselves** (2026-11-08). A
  security-critical parser for no gain over a maintained library.
- **ASP.NET Core Identity's passkey support** (2026-11-08). It is built on Identity's `UserManager`
  and stores, which MMCA.Common does not use; the user row is the app's.
- **Fido2NetLib inside `MMCA.Common.Infrastructure`** (2026-11-08). Every host references
  Infrastructure, so every host would carry NSec and the native libsodium whether it offers passkeys
  or not.
- **Judging registration by token age, or by the presence of `mfa`** (2026-11-08). Both survive a
  refresh, so a stolen refresh token could keep either satisfied forever; `auth_time` cannot be
  refreshed.
- **A sign-in method column on `RefreshSession`** (2026-11-08). It would be a migration in every
  consumer's Identity database for a fact the token's `mfa` value already carries.
- **MAUI native passkeys now** (2026-11-08). Credential Manager on Android, associated domains on iOS
  and asset links for a need no user has raised. Recorded in the *Enterprise-scale register* of
  [the Common backlog](../governance/common-RemediationBacklog.md). **Revisit:** mobile users asking
  for passkeys, or a store-review requirement.

## Consequences
- A host opts in by referencing `MMCA.Common.Passkeys` from its Identity service, calling
  `AddPasskeys`, setting `Passkeys:Enabled`, `Passkeys:RelyingPartyId`,
  `Passkeys:RelyingPartyName` and `Passkeys:Origins` (the last three are required once enabled, or the
  host fails at startup: `PasskeySettingsValidator.cs`), adding the `PasskeyCredentials`
  migration with `EnablePasskeys`, routing a `PasskeysControllerBase` subclass, setting
  `SignIn:OfferPasskeys` and placing `PasskeysPanel` on the profile page (`MMCA.Common/UPGRADING.md`).
- MMCA.ADC is the first consumer to carry the code path, and carries it switched OFF in
  production. Its Identity service references
  the package (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/MMCA.ADC.Identity.Service.csproj`)
  and calls `AddPasskeys` (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`),
  but its base `appsettings.json` sets `Passkeys:Enabled` false
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`). Only the service's
  `appsettings.Development.json` and the AppHost (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) turn
  it on, and no file under `MMCA.ADC/infra/` sets `Passkeys` or `SignIn:OfferPasskeys`, so in production every
  passkey route answers 404 (`PasskeysControllerBase.cs`). `SignIn:OfferPasskeys` is true only in the web
  head's Development settings (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.Development.json`) and
  through the AppHost (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`). The base web-head settings
  state it as false so the client config always carries it
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`), and the framework client-config endpoint
  forwards the `SignIn` section to the browser with no ADC line
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; on net11.0 and on the gated net10.0 line), so the
  framework login page's passkey button and ADC's profile Passkeys card
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.UI/Pages/Users/Profile/Profile.razor`) never render
  where it is false; the login button also needs an available passkey capability and a registered passkey UI
  service (`Login.razor.cs`). The controller is a sealed `PasskeysControllerBase` subclass routed at
  `auth/passkeys`
  (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.API/Controllers/Passkeys/PasskeysController.cs`). The
  `AddPasskeyCredentials` migration creates the one `PasskeyCredentials` table with a unique index on
  `CredentialId` and an index on `UserId`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20261112192534_AddPasskeyCredentials.cs`),
  so once the migration runs the table exists, unused, while the switch is off (`Program.cs` of the Identity
  service). ADC also overrides `HasExternalLoginAsync`. Turning passkeys on in production waits on a decision
  about ADC's production domain, because a passkey is bound to the relying-party id (`appsettings.json` of the
  Identity service; recorded in [the ADC backlog](../governance/adc-RemediationBacklog.md)). Store and
  Helpdesk leave it off.
- `MMCA.Common/FACTS.md` lists the new package.

## Revision (2026-11-23)
Re-verified against current source. The package boundary, the gated hard-deleted table, the
single-use challenges, the signature-counter rule, `mfa=passkey`, the `auth_time` step-up, the
controller base, web-only capability and ADC's switched-off adoption are unchanged. What moved is the name of
the issuance choke point and the Fido2 version.

1. **The choke point is `IssueTokensCoreAsync`.** `IssueTokensAsync` is now a protected wrapper that
   runs a second-factor challenge with no code before issuing
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.cs`); the
   issuance itself is the private `IssueTokensCoreAsync`, which refuses a service account and calls
   `AuthSessionIssuer.IssueAsync` (`AuthenticationServiceBase.cs`). The framework's own
   sign-ins call it directly, and so does `SignInWithPasskeyAsync`, so a passkey sign-in deliberately skips the second-factor challenge. Context, decision 7 and Rationale now name it.
2. **Fido2 is at 4.3.3** (`MMCA.Common/Directory.Packages.props`). The entry is a bare CPM
   version (a floor, `[4.3.3, )` in `MMCA.Common/Source/Core/MMCA.Common.Passkeys/packages.lock.json`),
   held to one version by the lock file and the CI `--locked-mode` restore
   (`MMCA.Common/.github/workflows/ci.yml`); decision 1 and Trade-offs say so.
3. **The login gate names its third condition.** `OffersPasskeys()` also requires a registered
   `IPasskeyUIService` (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Pages/Auth/Login.razor.cs`);
   decision 11 now states it, as Consequences already did.
4. **The web head forwards `SignIn` through the framework.** ADC's web head has no line of its own for
   `OfferPasskeys`: the framework client-config endpoint forwards the host's `SignIn` section
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; on net11.0, on
   net10.0), and the base
   `appsettings.json` states it as false (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/appsettings.json`).
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The package boundary, the hard-deleted table, the single-use
challenges, the signature-counter rule, `mfa=passkey` minted through `IssueTokensCoreAsync`, the
`auth_time` step-up, the controller base, web-only capability, Fido2 4.3.3 and ADC's switched-off adoption are
unchanged. What moved is where the table gate lives and the scope of the step-up rule.

1. **The table gate is a model contributor.** `ApplicationDbContext` no longer maps passkeys. The
   internal `PasskeyCredentialModelContributor` maps `PasskeyCredentials` only while
   `Passkeys:Enabled` is true and only on `Passkeys:DataSourceName`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Auth/PasskeyCredentialModelBuilderExtensions.cs`), `AddInfrastructure` registers it
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`), and
   `EnablePasskeys` adds it at design time (`DesignTimeDbContextHelper.cs`). Decision 4 now
   states it and links [ADR-148](148-model-contributors-for-optional-framework-tables.md).
2. **The step-up rule also gates two-factor enrollment.** `PasskeyStepUp.IsSatisfiedBy` is checked
   by `TwoFactorControllerBase` when starting and confirming enrollment
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/TwoFactor/TwoFactorControllerBase.cs`; `PasskeyStepUp.cs`); decision 8 now says so.
3. **The build gate's match is stated precisely.** `EnforcePasskeysBoundary` matches a `fido2*`
   package id prefix and `NSec.Cryptography` and `libsodium` exactly, and exempts `*.Tests`
   projects (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`); decision 1 now says so.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The package boundary, Fido2 4.3.3 held by the lock file and the
CI `--locked-mode` restore, the startup tripwire, the gated hard-deleted table and its model
contributor, `mfa=passkey` minted through `IssueTokensCoreAsync` with no second-factor challenge,
the `auth_time` step-up, the service-account refusal, the last-passkey rule, web-only capability
and the login gate's three conditions are unchanged. What moved is where the `AuthenticationServiceBase`
members live (the class is now split into partial files by concern).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The package boundary, the startup tripwire, the single-use
challenges, the signature-counter rule, `mfa=passkey`, the registration and two-factor step-up, the
last-passkey rule, the controller's routes and rate-limit policy, and ADC's switched-off adoption are
unchanged. What moved is the scope of the step-up rule and what startup validation refuses, both
shipped in MMCA.Common v1.343.0 (`MMCA.Common/UPGRADING.md`).

1. **Deleting a passkey needs a recent sign-in.** `DeleteAsync` checks `PasskeyStepUp.IsSatisfiedBy`
   and answers 403 `Passkeys.StepUpRequired` otherwise
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Controllers/Passkeys/PasskeysControllerBase.cs`; `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyErrors.cs`); renaming
   is not gated. The Decision summary, decision 8 and Trade-offs now say so.
2. **Startup validation judges each origin.** With passkeys enabled, the validator refuses an `http`
   origin on a host that is not loopback and an origin outside the relying party
   (`MMCA.Common/Source/Core/MMCA.Common.Passkeys/PasskeySettingsValidator.cs`); decision 2
   now states both.
3. **The opt-in list names `Passkeys:RelyingPartyName`.** It is required when enabled and has no
   default (`PasskeySettingsValidator.cs`; `PasskeySettings.cs`), so Consequences now
   lists it.
4. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The order of the passkey sign-in checks and the `mfa=passkey` mint
through `IssueTokensCoreAsync` are unchanged. What changed is how this ADR describes a refused sign-in:
it said every failure answers `AssertionFailed` and is logged.

1. **Sign-in refusals do not all answer or log alike.** `CompleteSignInAsync` answers
   `Passkeys.ChallengeInvalid` for an unknown, expired or already used challenge and `AssertionFailed`
   for a refused assertion, and logs both as Warnings
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyService.cs`;
   `MMCA.Common/Source/Core/MMCA.Common.Application/Auth/Passkeys/PasskeyErrors.cs`).
   `SignInWithPasskeyAsync` then answers `AssertionFailed` for a missing or service account and passes
   on the login-candidate and confirmed-address errors, without logging any of them
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Auth/AuthenticationServiceBase.AlternateSignIn.cs`).
   Decision 7 and Trade-offs now say so.

## Related
[ADR-036](036-external-oauth-login.md) (the exchange-code burn the challenge store copies),
[ADR-050](050-jwt-refresh-token-rotation.md) (the rotation that carries `mfa` and `auth_time`),
[ADR-097](097-multi-device-refresh-sessions.md) (the sessions a passkey sign-in opens),
[ADR-116](116-identity-completions-opt-in.md) (the opt-in shape and the second factor this complements),
[ADR-131](131-same-origin-api-proxy.md) (the token-issuing proxy list),
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) (the adapter-package shape),
[ADR-140](140-machine-clients-oauth-client-credentials.md) (the service accounts this refuses),
[ADR-148](148-model-contributors-for-optional-framework-tables.md) (the model contributor that gates
the `PasskeyCredentials` table).
